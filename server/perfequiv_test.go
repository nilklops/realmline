package main

import (
	"bytes"
	"cmp"
	"encoding/json"
	"fmt"
	"math/rand"
	"reflect"
	"slices"
	"sort"
	"strings"
	"testing"

	"ryoiki/combat"
	"ryoiki/devbot"
	"ryoiki/netframe"
	"ryoiki/sim"
	"ryoiki/war"
)

// Equivalence tests of the perf-server refactors: the reworked
// replicate (grid, slots, partial selection, cached entity states, arena
// datagrams), sendBuildings (one list per team) and observeBuildings send
// exactly what the code before them sent. The reference implementations
// below are the code before the change, kept here verbatim apart from
// their state living in the test.

// refRepl is replicate + sendSnapshots of perf-net (before the
// perf-server rework: per viewer a map of the tick each entity was last
// sent, a scan of every entity, entityState per viewer, sort.Slice, a new
// buffer per datagram), with its own encoders (snapWire) and sent maps.
type refRepl struct {
	sentTick map[*entity]map[uint32]int64
	w        snapWire
}

func (r *refRepl) run(g *Game) map[uint32][][]byte {
	out := map[uint32][][]byte{}
	cfg := &g.m.Config
	nearDue := due(g.tick, int64(cfg.NearReplicationHz), g.hz)
	farDue := due(g.tick, int64(cfg.FarReplicationHz), g.hz)
	midHz := cfg.MidReplicationHz
	if midHz <= 0 {
		midHz = cfg.NearReplicationHz
	}
	midDue := due(g.tick, int64(midHz), g.hz)
	if !nearDue && !farDue {
		return out
	}
	near2 := g.m.Tuning.NearM * g.m.Tuning.NearM
	ring2 := near2
	if r := cfg.ReplicationCloseM; r > 0 && r*r < near2 {
		ring2 = r * r
	}
	close2 := float64(tierCloseM * tierCloseM)
	vis2 := g.m.Tuning.EnemyVisibleM * g.m.Tuning.EnemyVisibleM
	r.w.begin(g)
	for _, v := range g.order {
		if !v.online() {
			continue
		}
		if r.sentTick[v] == nil {
			r.sentTick[v] = map[uint32]int64{}
		}
		sent := r.sentTick[v]
		var cand []candidate
		for _, o := range g.order {
			if o == v {
				continue
			}
			dx, dz := o.actor.X-v.actor.X, o.actor.Z-v.actor.Z
			d2 := dx*dx + dz*dz
			if o.actor.Team != v.actor.Team && (d2 > vis2 || g.hiddenFrom(o, v)) {
				continue
			}
			w := int64(tierFarWeight)
			if d2 <= near2 {
				if d2 <= ring2 || inAction(o.actor) {
					if !nearDue {
						continue
					}
				} else if !midDue {
					continue
				}
				w = tierNearWeight
				if d2 <= close2 {
					w = tierCloseWeight
				}
			} else if !farDue {
				continue
			}
			stale := int64(neverSent)
			if t, ok := sent[o.id]; ok {
				stale = min(g.tick-t, neverSent)
			}
			cand = append(cand, candidate{d2: d2, pri: stale * w, e: o})
		}
		out[v.id] = r.send(g, v, cand, sent)
	}
	return out
}

// send is perf-net's sendSnapshots returning the datagrams.
func (r *refRepl) send(g *Game, v *entity, cand []candidate, sent map[uint32]int64) [][]byte {
	var out [][]byte
	enc := r.w.of(v)
	tick := uint32(g.tick)
	size := g.mp.World.Size
	total := 0
	for i := range cand {
		c := &cand[i]
		ent := g.entityState(c.e)
		c.q = sim.QuantEntity(&ent, size)
		c.n = enc.RecordLen(c.e.id, c.q, tick)
		total += c.n
	}
	self := g.selfState(v)
	first, at0 := enc.AppendHead(make([]byte, 0, 256), tick, v.lastSeq, &self)
	maxDg := enc.MaxDatagrams()
	headN := len(first)
	if !enc.SelfEvery() {
		probe, _ := enc.AppendHead(nil, tick, v.lastSeq, nil)
		headN = len(probe)
	}
	room := func(k int) int {
		if k == 0 {
			return sim.MaxDatagram - len(first)
		}
		return sim.MaxDatagram - headN
	}
	if total > room(0)+(maxDg-1)*room(1) {
		sort.Slice(cand, func(i, j int) bool {
			a, b := &cand[i], &cand[j]
			if a.pri != b.pri {
				return a.pri > b.pri
			}
			if a.d2 != b.d2 {
				return a.d2 < b.d2
			}
			return a.e.id < b.e.id
		})
	}
	var buckets [sim.SnapDMaxDatagramsDelta][]*candidate
	var used [sim.SnapDMaxDatagramsDelta]int
	for i := range cand {
		c := &cand[i]
		placed := false
		for k := 0; k < maxDg; k++ {
			if used[k]+c.n <= room(k) {
				buckets[k] = append(buckets[k], c)
				used[k] += c.n
				placed = true
				break
			}
		}
		if !placed {
			r.w.deferred.Add(1)
		}
	}
	for k := 0; k < maxDg; k++ {
		part := buckets[k]
		if k > 0 && len(part) == 0 {
			break
		}
		b, at := first, at0
		if k > 0 {
			var s *sim.SnapSelf
			if enc.SelfEvery() {
				s = &self
			}
			b, at = enc.AppendHead(make([]byte, 0, headN+used[k]), tick, v.lastSeq, s)
		}
		slices.SortFunc(part, func(a, b *candidate) int { return cmp.Compare(a.e.id, b.e.id) })
		var prev uint32
		for _, c := range part {
			b = enc.AppendEntity(b, prev, c.e.id, c.q, tick)
			prev = c.e.id
			sent[c.e.id] = g.tick
		}
		sim.SetCount(b, at, len(part))
		out = append(out, b)
	}
	return out
}

// TestReplicateSameBytes: a crowd of 240 bodies (two teams, some
// stealthed, some offline, some removed and others added on the way; half
// on WebSocket sessions that turn to delta snapshots) that moves at random
// for 300 ticks; every client's datagrams are byte for byte what the
// reference (perf-net's replicate and sendSnapshots) sends, through near,
// mid and far ticks, crowds over several datagrams and over the byte
// budget (the staleness order then decides who waits), and slot reuse. The
// bytes carry the selected entities, their order and the encoders' bases,
// so equal bytes mean the same selection as the reference's.
func TestReplicateSameBytes(t *testing.T) {
	g, cp := newTestGame(t)
	rng := rand.New(rand.NewSource(7))
	// joins without a step of their own (addTestClient steps): every step
	// below goes through the reference too; a new body stands at its spawn
	// until the random walk below moves it into the crowd
	join := func(team int) *Client {
		st, lo, err := g.ResolveLoadout("vanguard", nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		nextTestID++
		c := NewClient(&fakeConn{}, "p")
		t.Cleanup(c.Stop)
		c.ID, c.Team, c.Style, c.Loadout = nextTestID, team, st, lo
		if nextTestID%2 == 0 {
			c.Transport = "ws"
		}
		g.AddClient(c)
		return c
	}
	var cs []*Client
	for i := 0; i < 240; i++ {
		cs = append(cs, join(i%2))
	}
	ref := &refRepl{sentTick: map[*entity]map[uint32]int64{}}
	deferred0 := g.snapW.deferred.Load()
	g.step()
	ref.run(g)
	for _, c := range cs {
		place(g, c.ID, 100+rng.Float64()*60, 60+rng.Float64()*60)
	}
	cmpTicks, multi, joined := 0, 0, len(cs)
	var left *Client
	for tick := 0; tick < 300; tick++ {
		// churn: a client leaves now and then (offline, then its body is
		// removed as an expired seat would be), another joins (its slot)
		if tick%40 == 20 {
			k := rng.Intn(len(cs))
			left = cs[k]
			g.RemoveClient(left)
			cs = append(cs[:k], cs[k+1:]...)
		}
		if tick%40 == 25 {
			g.remove(g.ents[left.ID])
		}
		if tick%40 == 30 {
			cs = append(cs, join(rng.Intn(2)))
			joined++
		}
		if tick == 10 { // the WebSocket sessions' first input: delta mode from now on
			for _, e := range g.order {
				e.lastSeq++
			}
		}
		for _, e := range g.order {
			if rng.Intn(4) == 0 {
				x, z := float64(e.body.X), float64(e.body.Z)
				if x < 90 || x > 170 || z < 50 || z > 130 { // a newcomer: into the crowd
					x, z = 130, 90
				}
				x = min(max(x+rng.Float64()*16-8, 5), float64(g.mp.World.Size)-5)
				z = min(max(z+rng.Float64()*16-8, 5), float64(g.mp.World.Size)-5)
				place(g, e.id, x, z)
			}
			if rng.Intn(50) == 0 {
				if e.actor.Statuses == nil {
					e.actor.Statuses = map[string]*combat.StatusInst{}
				}
				e.actor.Statuses["stealth"] = &combat.StatusInst{ID: "stealth", UntilMs: g.nowMs + 2000}
			}
		}
		cp.dgrams = map[uint32][][]byte{}
		g.step()
		want := ref.run(g)
		if len(want) > 0 {
			cmpTicks++
		}
		for _, e := range g.order {
			got := cp.dgrams[e.id]
			if len(want[e.id]) != len(got) {
				t.Fatalf("tick %d client %d: %d datagrams, want %d", g.tick, e.id, len(got), len(want[e.id]))
			}
			for k := range got {
				if !bytes.Equal(got[k], want[e.id][k]) {
					t.Fatalf("tick %d client %d datagram %d differs", g.tick, e.id, k)
				}
			}
			if len(got) > 1 {
				multi++
			}
		}
	}
	deferred, refDeferred := g.snapW.deferred.Load()-deferred0, ref.w.deferred.Load()
	if deferred != refDeferred {
		t.Fatalf("%d entities deferred, reference %d", deferred, refDeferred)
	}
	if cmpTicks < 100 || multi == 0 || deferred == 0 {
		t.Fatalf("compared %d ticks, %d multi-datagram snapshots, %d deferred: the scene does not exercise the crowd path", cmpTicks, multi, deferred)
	}
	if g.slots >= joined || g.slots != len(g.order) {
		t.Fatalf("%d slots for %d entities: freed slots are not reused", g.slots, len(g.order))
	}
	t.Logf("compared %d ticks; %d multi-datagram snapshots; %d deferred; %d slots for %d entities", cmpTicks, multi, deferred, g.slots, len(g.order))
}

// refBuildings is sendBuildings + observeBuildings before perf-server
// (per player list, fmt signatures; a new seenBuilding per observation)
// with its own per-player and per-team state.
type refBuildings struct {
	seen  [2]map[uint32]*seenBuilding
	state map[*entity]*refBldState
}

type refBldState struct {
	sig, val string
	atMs     int64
	ok       bool
}

func (r *refBuildings) observe(g *Game) {
	blds := g.site.Buildings()
	for team := uint8(0); team < 2; team++ {
		if r.seen[team] == nil {
			r.seen[team] = map[uint32]*seenBuilding{}
		}
		mem := r.seen[team]
		cs := g.radarCircles(team)
		live := make(map[uint32]bool, len(blds))
		for _, b := range blds {
			if b.Team == int(team) || b.Team == int(combat.TeamNeutral) {
				continue
			}
			live[b.ID] = true
			if g.observed(team, cs, b.X, b.Z) {
				s := &seenBuilding{B: buildingJSONOf(b)}
				s.B.SeenAtMs = g.nowMs
				mem[b.ID] = s
			} else if s := mem[b.ID]; s != nil && !s.B.Done && b.Done {
				delete(mem, b.ID)
			}
		}
		for id, s := range mem {
			if live[id] {
				continue
			}
			if s.B.Done || g.observed(team, cs, s.B.X, s.B.Z) {
				delete(mem, id)
			}
		}
	}
}

func (r *refBuildings) msg(g *Game, v *entity) buildingsMsg {
	m := buildingsMsg{T: "buildings", List: []buildingJSON{}}
	team := v.actor.Team
	mem := r.seen[team]
	listed := map[uint32]bool{}
	for _, b := range g.site.Buildings() {
		switch {
		case b.Team == int(team) || b.Team == int(combat.TeamNeutral):
			m.List = append(m.List, buildingJSONOf(b))
		case b.Done:
			j := buildingJSONOf(b)
			j.HP, j.SeenAtMs = b.MaxHP, 0
			if s := mem[b.ID]; s != nil && s.B.Done {
				j.HP, j.SeenAtMs = s.B.HP, s.B.SeenAtMs
			}
			m.List = append(m.List, j)
		default:
			continue
		}
		listed[b.ID] = true
	}
	for id, s := range mem {
		if !s.B.Done && !listed[id] {
			m.List = append(m.List, s.B)
		}
	}
	slices.SortFunc(m.List, func(a, b buildingJSON) int { return cmp.Compare(a.ID, b.ID) })
	return m
}

// send returns, per client, the building message the old code sent.
func (r *refBuildings) send(g *Game) map[uint32][]byte {
	out := map[uint32][]byte{}
	var sb, vb strings.Builder
	for _, e := range g.order {
		if !e.online() {
			continue
		}
		st := r.state[e]
		if st == nil {
			st = &refBldState{}
			r.state[e] = st
		}
		m := r.msg(g, e)
		sb.Reset()
		vb.Reset()
		for _, b := range m.List {
			fmt.Fprintf(&sb, "%d:%t,", b.ID, b.Done)
			fmt.Fprintf(&vb, "%d:%d:%d,", b.ID, b.HP, b.SeenAtMs/buildingsValueEveryMs)
		}
		sig, val := sb.String(), vb.String()
		structural := !st.ok || sig != st.sig
		if structural || (val != st.val && g.nowMs-st.atMs >= buildingsValueEveryMs) {
			st.sig, st.val, st.atMs, st.ok = sig, val, g.nowMs, true
			out[e.id] = mustJSON(m)
		}
	}
	return out
}

// TestBuildingsSameMessages: a 5v5 dev-bot war in lockstep (towers are
// built, fought over and lost; enemy buildings are observed and
// remembered); every tick each player gets exactly the buildings message
// the reference code sends, and both teams' memories equal the
// reference's.
func TestBuildingsSameMessages(t *testing.T) {
	if testing.Short() {
		t.Skip("a whole war")
	}
	g, cp, s := newWarServer(t)
	var got map[uint32][]byte
	binSent := 0
	g.sendJSON = func(c *Client, p []byte) {
		ft := frameType(p)
		isBld := bytes.HasPrefix(p, []byte(`{"t":"buildings"`))
		if ft == netframe.FrBinary && (p[0] == devbot.BinBldFull || p[0] == devbot.BinBldPatch) {
			c.SendFrame(ft, p)
			p = cp.binJSON(t, c, p) // the list it stands for, after the session's last one
			isBld = true
			binSent++
		} else {
			c.SendFrame(ft, p)
		}
		if isBld {
			if got[c.ID] != nil {
				t.Fatalf("client %d: two buildings messages in one tick", c.ID)
			}
			got[c.ID] = p
		}
	}
	g.sendDgram = func(c *Client, b []byte) { c.conn.SendDatagram(b) }
	bd := botFixture(t)
	var bots []*lockBot
	for i := 0; i < 10; i++ {
		lb := joinLockBot(t, s, i, bd)
		if i%2 == 1 {
			lb.c.Bin = false // half the sessions on JSON frames
		}
		bots = append(bots, lb)
	}
	ref := &refBuildings{state: map[*entity]*refBldState{}}
	w := g.lobby.war
	maxTicks := 30 * (g.m.Config.PreparationSec + g.rules.Mode.MaxDurationSec + 30)
	sent, maxBlds, maxMem := 0, 0, 0
	for tick := 0; tick < maxTicks && w.Phase != war.Resolution; tick++ {
		got = map[uint32][]byte{}
		g.step()
		if g.site != nil {
			ref.observe(g)
			if !reflect.DeepEqual(ref.seen, g.seen) && !(len(ref.seen[0])+len(ref.seen[1]) == 0 && len(g.seen[0])+len(g.seen[1]) == 0) {
				t.Fatalf("tick %d: team memories differ:\n got %v\nwant %v", g.tick, g.seen, ref.seen)
			}
			want := ref.send(g)
			for id, p := range want {
				if g.ents[id].c.Bin { // the decoded binary list: the same JSON value
					var a, b any
					if json.Unmarshal(got[id], &a) != nil || json.Unmarshal(p, &b) != nil || !reflect.DeepEqual(a, b) {
						t.Fatalf("tick %d client %d (binary):\n got %s\nwant %s", g.tick, id, got[id], p)
					}
					continue
				}
				if !bytes.Equal(got[id], p) {
					t.Fatalf("tick %d client %d:\n got %s\nwant %s", g.tick, id, got[id], p)
				}
			}
			for id := range got {
				if want[id] == nil {
					t.Fatalf("tick %d client %d: unexpected %s", g.tick, id, got[id])
				}
			}
			sent += len(want)
			maxBlds = max(maxBlds, len(g.site.Buildings()))
			maxMem = max(maxMem, len(g.seen[0])+len(g.seen[1]))
		}
		for _, lb := range bots {
			lb.exchange(t, s)
		}
	}
	if maxBlds < 3 || maxMem == 0 || binSent == 0 {
		t.Fatalf("buildings %d, remembered %d: the war does not exercise the lists", maxBlds, maxMem)
	}
	t.Logf("%d buildings messages compared (%d binary); up to %d buildings, %d remembered", sent, binSent, maxBlds, maxMem)
}
