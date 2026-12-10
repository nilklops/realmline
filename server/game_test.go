package main

import (
	"bytes"
	"encoding/json"
	"math"
	"net/http/httptest"
	"slices"
	"sort"
	"sync"
	"testing"
	"time"

	"ryoiki/combat"
	"ryoiki/data"
	"ryoiki/devbot"
	"ryoiki/mapdata"
	"ryoiki/netframe"
	"ryoiki/sim"
)

var (
	fixtureOnce sync.Once
	fixMaster   *data.Master
	fixRules    *data.Rules
	fixMap      *mapdata.Map
	fixErr      error
)

// loadFixture loads the real master data and the twin_river_5 map once.
func loadFixture(t testing.TB) (*data.Master, *data.Rules, *mapdata.Map) {
	t.Helper()
	fixtureOnce.Do(func() {
		fixMaster, fixErr = data.Load("../data/master.json", "../data/tuning.json")
		if fixErr != nil {
			return
		}
		if fixRules, fixErr = fixMaster.Rules("war_5"); fixErr != nil {
			return
		}
		var p *sim.Params
		if p, fixErr = fixMaster.SimParams(); fixErr != nil {
			return
		}
		fixMap, fixErr = mapdata.Load("../maps/twin_river_5", fixMaster.Maps["twin_river_5"], p)
	})
	if fixErr != nil {
		t.Fatal(fixErr)
	}
	return fixMaster, fixRules, fixMap
}

// capture records what the game sends, synchronously (no sender goroutines).
type capture struct {
	dgrams map[uint32][][]byte
	json   map[uint32][]map[string]any
	keep   bool                        // decode JSON (off for the perf test)
	bld    map[uint32]*devbot.BldState // binary sessions' building lists
	terr   map[uint32][]any            // binary sessions' territory rows
	tpatch int                         // territory patches seen
	size   float32                     // map size the snapshot positions are quantized over
}

func newTestGame(t testing.TB) (*Game, *capture) {
	m, r, mp := loadFixture(t)
	g := NewGame(m, r, mp)
	cp := &capture{dgrams: map[uint32][][]byte{}, json: map[uint32][]map[string]any{}, keep: true, size: mp.World.Size}
	g.sendDgram = func(c *Client, b []byte) { cp.dgrams[c.ID] = append(cp.dgrams[c.ID], b) }
	g.sendJSON = func(c *Client, p []byte) {
		if !cp.keep {
			return
		}
		if frameType(p) == netframe.FrBinary { // kept as the JSON it stands for
			p = cp.binJSON(t, c, p)
		}
		var v map[string]any
		if err := json.Unmarshal(p, &v); err != nil {
			t.Fatalf("bad json %s: %v", p, err)
		}
		if v["t"] == "territory" && c.Bin { // kept as the whole message, as the worker does
			cp.territory(t, c, v)
		}
		cp.json[c.ID] = append(cp.json[c.ID], v)
	}
	return g, cp
}

func (cp *capture) count(id uint32, typ string) int {
	n := 0
	for _, v := range cp.json[id] {
		if v["t"] == typ {
			n++
		}
	}
	return n
}

// territory puts a binary session's territory patch back together (in v).
func (cp *capture) territory(t testing.TB, c *Client, v map[string]any) {
	t.Helper()
	if cp.terr == nil {
		cp.terr = map[uint32][]any{}
	}
	if rows, ok := v["rows"].([]any); ok {
		cp.terr[c.ID] = rows
		return
	}
	old := cp.terr[c.ID]
	idx, _ := v["rowIdx"].([]any)
	data, _ := v["rowData"].([]any)
	if old == nil || len(idx) != len(data) || int(v["grid"].(float64)) != len(old) {
		t.Fatalf("territory patch without rows: %v", v)
	}
	rows := slices.Clone(old)
	for k, j := range idx {
		rows[int(j.(float64))] = data[k]
	}
	cp.terr[c.ID] = rows
	delete(v, "rowIdx")
	delete(v, "rowData")
	v["rows"] = rows
	cp.tpatch++
}

// binJSON is the JSON message a binary payload (wirebin.go) stands for.
func (cp *capture) binJSON(t testing.TB, c *Client, p []byte) []byte {
	t.Helper()
	if !c.Bin {
		t.Fatalf("binary frame to a JSON client: %x", p)
	}
	switch p[0] {
	case devbot.BinRadar:
		full, list, err := devbot.DecodeRadarBin(p)
		if err != nil {
			t.Fatal(err)
		}
		if list == nil {
			list = []devbot.RadarEntry{}
		}
		return mustJSON(map[string]any{"t": "radar", "full": full, "list": list})
	case devbot.BinBldFull, devbot.BinBldPatch:
		if cp.bld == nil {
			cp.bld = map[uint32]*devbot.BldState{}
		}
		st := cp.bld[c.ID]
		if st == nil || p[0] == devbot.BinBldFull {
			st = &devbot.BldState{}
			cp.bld[c.ID] = st
		}
		if err := st.Apply(p); err != nil {
			t.Fatal(err)
		}
		list := st.List
		if list == nil {
			list = []devbot.BldRecord{}
		}
		return mustJSON(map[string]any{"t": "buildings", "list": list})
	}
	t.Fatalf("unknown binary payload %x", p)
	return nil
}

func (cp *capture) reset() {
	cp.dgrams = map[uint32][][]byte{}
	cp.json = map[uint32][]map[string]any{}
}

var nextTestID uint32 = 1000

// addTestClient joins a client with style's default loadout on team at (x, z).
func addTestClient(t testing.TB, g *Game, team int, style string, x, z float64) *Client {
	t.Helper()
	st, lo, err := g.ResolveLoadout(style, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	nextTestID++
	c := NewClient(&fakeConn{}, "p")
	t.Cleanup(c.Stop)
	c.ID, c.Team, c.Style, c.Loadout = nextTestID, team, st, lo
	g.AddClient(c)
	g.step()
	place(g, c.ID, x, z)
	return c
}

// place moves an entity's body (and actor) to (x, z) on the ground.
func place(g *Game, id uint32, x, z float64) {
	e := g.ents[id]
	e.body.X, e.body.Z = float32(x), float32(z)
	e.body.Y = g.mp.World.HeightAt(float32(x), float32(z))
	e.body.VY, e.body.OnGround = 0, true
	g.syncActor(e)
}

func slotOf(c *Client, skill string) uint8 {
	for i, s := range c.Loadout {
		if s == skill {
			return uint8(i)
		}
	}
	panic("skill not in loadout: " + skill)
}

func TestDuplicateCastOnce(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	b := addTestClient(t, g, 1, "vanguard", 140, 60)
	cp.reset()
	rec := sim.InputRec{Seq: 5, Buttons: sim.BtnCast, Slot: slotOf(a, "basic_melee")}
	// the same record arrives three times: twice in one tick, once later
	a.pushInputs([]sim.InputRec{rec, rec})
	g.step()
	a.pushInputs([]sim.InputRec{rec, {Seq: 6}}) // the button is released in 6
	g.step()
	for i := 0; i < 60; i++ { // back to Idle, so a repeated cast would succeed
		g.step()
	}
	a.pushInputs([]sim.InputRec{rec, {Seq: 6}, rec})
	g.step()
	g.step()
	if n := cp.count(b.ID, "cast"); n != 1 {
		t.Fatalf("cast events seen by the other client: %d, want 1", n)
	}
	if n := cp.count(a.ID, "cast"); n != 1 {
		t.Fatalf("cast events seen by the caster: %d, want 1", n)
	}
	if g.ents[a.ID].lastSeq != 6 {
		t.Fatalf("lastSeq %d", g.ents[a.ID].lastSeq)
	}
}

func TestCastRisingEdge(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	g.ents[a.ID].actor.Pw = 100
	cp.reset()
	// held for 3 s: one cast of a skill a hold does not repeat (a buff;
	// attacks repeat, holdcast_test.go)
	for i := 1; i <= 90; i++ {
		a.pushInputs([]sim.InputRec{{Seq: uint32(i), Buttons: sim.BtnCast, Slot: slotOf(a, "resolve")}})
		g.step()
	}
	if n := cp.count(a.ID, "cast"); n != 1 {
		t.Fatalf("held cast button: %d casts %v", n, cp.json[a.ID])
	}
}

func TestOldSeqIgnored(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	cp.reset()
	a.pushInputs([]sim.InputRec{{Seq: 10}})
	g.step()
	x0 := g.ents[a.ID].body.X
	// seq 9 arrives late: a cast press and a step to the right
	a.pushInputs([]sim.InputRec{{Seq: 9, Buttons: sim.BtnCast | sim.BtnRight, Slot: slotOf(a, "basic_melee")}})
	g.step()
	g.step()
	if n := cp.count(a.ID, "cast"); n != 0 {
		t.Fatalf("old seq cast: %d cast events", n)
	}
	if g.ents[a.ID].body.X != x0 || g.ents[a.ID].lastSeq != 10 {
		t.Fatalf("old seq moved the body or changed lastSeq: x %v -> %v, lastSeq %d", x0, g.ents[a.ID].body.X, g.ents[a.ID].lastSeq)
	}
	// out of order inside one batch: 12 and 11 both apply, in order
	a.pushInputs([]sim.InputRec{{Seq: 12, Buttons: sim.BtnRight}, {Seq: 11, Buttons: sim.BtnRight}})
	g.step()
	g.step()
	if g.ents[a.ID].lastSeq != 12 {
		t.Fatalf("lastSeq %d, want 12", g.ents[a.ID].lastSeq)
	}
	moved := float64(g.ents[a.ID].body.X - x0)
	want := 2 * float64(g.params.Speed) / 30
	if math.Abs(moved-want) > 1e-3 {
		t.Fatalf("moved %v, want two ticks %v", moved, want)
	}
}

// appearances counts how often id appears in viewer's snapshots.
func appearances(t *testing.T, cp *capture, viewer, id uint32) int {
	n := 0
	for _, b := range cp.dgrams[viewer] {
		s, err := sim.DecodeSnapshot(b, cp.size)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range s.Entities {
			if e.ID == id {
				n++
			}
		}
	}
	return n
}

func TestReplicationRates(t *testing.T) {
	g, cp := newTestGame(t)
	v := addTestClient(t, g, 0, "vanguard", 120, 60)
	near := addTestClient(t, g, 1, "vanguard", 130, 60) // enemy 10 m
	far := addTestClient(t, g, 0, "vanguard", 120, 160) // ally 100 m
	for start := 0; start < 3; start++ {                // any 30-tick window
		cp.reset()
		for i := 0; i < 30; i++ {
			g.step()
		}
		if n := appearances(t, cp, v.ID, near.ID); n < 19 || n > 21 {
			t.Fatalf("near (10 m) sent %d times in 30 ticks, want 20±1", n)
		}
		if n := appearances(t, cp, v.ID, far.ID); n < 4 || n > 6 {
			t.Fatalf("far (100 m) sent %d times in 30 ticks, want 5±1", n)
		}
		g.step() // shift the window
	}
	// every snapshot carries the viewer's own state and ack
	v.pushInputs([]sim.InputRec{{Seq: 77}})
	cp.reset()
	for i := 0; i < 3; i++ {
		g.step()
	}
	last := cp.dgrams[v.ID][len(cp.dgrams[v.ID])-1]
	s, _ := sim.DecodeSnapshot(last, cp.size)
	e := g.ents[v.ID]
	if s.AckSeq != 77 || s.Self.ID != v.ID || s.Self.Body != sim.BodyState(&e.body) || int(s.Self.HP) != e.actor.HP || int(s.Self.MaxPw) != e.actor.MaxPw {
		t.Fatalf("self block %+v", s)
	}
}

func TestRespawnFormula(t *testing.T) {
	g, _ := newTestGame(t)
	want := []int{14, 17, 20, 23, 26, 29, 29, 29}
	for i, w := range want {
		if got := g.respawnSec(i + 1); got != w {
			t.Fatalf("death %d: %d s, want %d", i+1, got, w)
		}
	}
}

func TestRespawnFlow(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	b := addTestClient(t, g, 1, "vanguard", 121.5, 60)
	cp.reset()
	ea, eb := g.ents[a.ID], g.ents[b.ID]
	eb.actor.HP = 1
	// face the victim (+X) and swing
	yaw := float32(math.Atan2(-1, 0))
	a.pushInputs([]sim.InputRec{{Seq: 1, Buttons: sim.BtnCast, Yaw: yaw, Slot: slotOf(a, "basic_melee")}})
	var killAt int64
	for i := 0; i < 60 && killAt == 0; i++ {
		g.step()
		if cp.count(b.ID, "kill") > 0 {
			killAt = g.nowMs
		}
	}
	if killAt == 0 || !eb.actor.Dead {
		t.Fatal("no kill")
	}
	var rs map[string]any
	for _, v := range cp.json[a.ID] {
		if v["t"] == "respawn" {
			rs = v
		}
	}
	if rs == nil || rs["id"] != float64(b.ID) || rs["inSec"] != float64(14) {
		t.Fatalf("respawn msg %v", rs)
	}
	_ = ea
	for g.nowMs < killAt+14000-40 {
		g.step()
	}
	if !eb.actor.Dead {
		t.Fatal("respawned early")
	}
	for g.nowMs < killAt+14000 {
		g.step()
	}
	if eb.actor.Dead || eb.actor.HP != eb.actor.MaxHP {
		t.Fatalf("not respawned at %d (kill %d)", g.nowMs, killAt)
	}
	base := g.mp.Bases[1]
	if d := math.Hypot(float64(eb.body.X)-base.X, float64(eb.body.Z)-base.Z); d > 8 {
		t.Fatalf("respawned %.1f m from own base", d)
	}
	if eb.actor.InvulnUntilMs != g.nowMs+2500 {
		t.Fatalf("invuln until %d, now %d", eb.actor.InvulnUntilMs, g.nowMs)
	}
}

func TestEnemyCulling(t *testing.T) {
	g, cp := newTestGame(t)
	v := addTestClient(t, g, 0, "vanguard", 120, 60)
	enemy := addTestClient(t, g, 1, "vanguard", 120, 150) // 90 m
	ally := addTestClient(t, g, 0, "vanguard", 210, 60)   // 90 m
	cp.reset()
	for i := 0; i < 30; i++ {
		g.step()
	}
	if n := appearances(t, cp, v.ID, enemy.ID); n != 0 {
		t.Fatalf("enemy at 90 m sent %d times", n)
	}
	if n := appearances(t, cp, v.ID, ally.ID); n == 0 {
		t.Fatal("ally at 90 m never sent")
	}
}

func TestDatagramSize(t *testing.T) {
	g, cp := newTestGame(t)
	var cs []*Client
	for i := 0; i < 10; i++ {
		cs = append(cs, addTestClient(t, g, i%2, "ranger", 100+float64(i), 60))
	}
	cp.reset()
	for i := 0; i < 6; i++ {
		g.step()
	}
	for _, c := range cs {
		if len(cp.dgrams[c.ID]) == 0 {
			t.Fatal("no snapshot")
		}
		for _, b := range cp.dgrams[c.ID] {
			if len(b) > sim.MaxDatagram {
				t.Fatalf("snapshot %d bytes", len(b))
			}
			s, err := sim.DecodeSnapshot(b, cp.size)
			if err != nil {
				t.Fatal(err)
			}
			if len(s.Entities) != 9 {
				t.Fatalf("%d entities, want 9", len(s.Entities))
			}
		}
	}
	// a crowd larger than one datagram goes in a second datagram of the same
	// tick (key mode: full records of 12 bytes, about 85 per datagram)
	for i := 0; i < 110; i++ {
		addTestClient(t, g, 0, "ranger", 100+float64(i%10), 62+float64(i/10))
	}
	cp.reset()
	g.step()
	g.step()
	ticks := tickDgrams(t, cp, cs[0].ID)
	if len(ticks) == 0 {
		t.Fatal("no snapshot")
	}
	for tick, ds := range ticks {
		if len(ds) != 2 || len(ds[0].Entities) < 80 || len(ds[0].Entities)+len(ds[1].Entities) != 119 {
			t.Fatalf("tick %d: %d datagrams", tick, len(ds))
		}
	}
}

// tickDgrams decodes viewer's datagrams grouped by tick, checking that the
// datagrams of a tick carry the same header and self block, at most
// sim.SnapMaxDatagrams of them, each within sim.MaxDatagram, with disjoint
// entities.
func tickDgrams(t *testing.T, cp *capture, viewer uint32) map[uint32][]*sim.Snapshot {
	t.Helper()
	out := map[uint32][]*sim.Snapshot{}
	for _, b := range cp.dgrams[viewer] {
		if len(b) > sim.MaxDatagram {
			t.Fatalf("snapshot %d bytes", len(b))
		}
		s, err := sim.DecodeSnapshot(b, cp.size)
		if err != nil {
			t.Fatal(err)
		}
		if prev := out[s.Tick]; len(prev) > 0 && (prev[0].Self != s.Self || prev[0].AckSeq != s.AckSeq) {
			t.Fatalf("tick %d: datagrams differ in the self block", s.Tick)
		}
		out[s.Tick] = append(out[s.Tick], s)
	}
	for tick, ds := range out {
		if len(ds) > sim.SnapDMaxDatagramsKey {
			t.Fatalf("tick %d: %d datagrams", tick, len(ds))
		}
		seen := map[uint32]bool{}
		for _, s := range ds {
			for _, e := range s.Entities {
				if seen[e.ID] {
					t.Fatalf("tick %d: entity %d twice", tick, e.ID)
				}
				seen[e.ID] = true
			}
		}
	}
	return out
}

// crowd adds n clients (team i%2) on rings within r m of (x, z).
func crowd(t *testing.T, g *Game, n int, x, z, r float64) []*Client {
	var cs []*Client
	for i := 0; i < n; i++ {
		a := float64(i) * 2.399963 // golden angle: an even disc
		d := r * math.Sqrt((float64(i)+0.5)/float64(n))
		cs = append(cs, addTestClient(t, g, i%2, "ranger", x+d*math.Cos(a), z+d*math.Sin(a)))
	}
	return cs
}

// TestCrowdReplication (Task 36): 100 actors within 20 m of one receiver
// all show up within 200 ms of ticks, and every one of them on every near
// tick (two datagrams hold 128); the traffic stays below 40 KB/s.
func TestCrowdReplication(t *testing.T) {
	g, cp := newTestGame(t)
	v := addTestClient(t, g, 0, "ranger", 120, 120)
	cs := crowd(t, g, 100, 120, 120, 19)
	cp.reset()
	for i := 0; i < 6; i++ { // 200 ms
		g.step()
	}
	seen := map[uint32]bool{}
	for _, ds := range tickDgrams(t, cp, v.ID) {
		n := 0
		for _, s := range ds {
			for _, e := range s.Entities {
				seen[e.ID] = true
				n++
			}
		}
		if n != 100 {
			t.Fatalf("a near tick carried %d of 100", n)
		}
	}
	for _, c := range cs {
		if !seen[c.ID] {
			t.Fatalf("actor %d not sent within 6 ticks", c.ID)
		}
	}
	cp.reset()
	for i := 0; i < 30; i++ {
		g.step()
	}
	nb := 0
	for _, b := range cp.dgrams[v.ID] {
		nb += len(b)
	}
	t.Logf("100 actors within 20 m: %d datagrams, %d B/s to the receiver", len(cp.dgrams[v.ID]), nb)
	if nb > 40000 {
		t.Fatalf("%d B/s to one receiver", nb)
	}
}

// TestCrowdStaleness: more due entities than two datagrams hold (key
// mode: about 170) are refreshed round robin by staleness: each of 260
// actors within 20 m shows up at least every second near tick, and far
// allies still every far tick.
func TestCrowdStaleness(t *testing.T) {
	g, cp := newTestGame(t)
	v := addTestClient(t, g, 0, "ranger", 120, 120)
	cs := crowd(t, g, 260, 120, 120, 19)
	far := addTestClient(t, g, 0, "ranger", 120, 200) // ally 80 m
	cp.reset()
	for i := 0; i < 60; i++ {
		g.step()
	}
	ticks := tickDgrams(t, cp, v.ID)
	var order []uint32
	for tick := range ticks {
		order = append(order, tick)
	}
	sort.Slice(order, func(i, j int) bool { return order[i] < order[j] })
	last := map[uint32]int{}
	farN := 0
	for k, tick := range order {
		n := 0
		for _, s := range ticks[tick] {
			for _, e := range s.Entities {
				if e.ID == far.ID {
					farN++
					n++
					continue
				}
				if p, ok := last[e.ID]; ok && k-p > 2 {
					t.Fatalf("entity %d: %d near ticks between sends", e.ID, k-p)
				}
				last[e.ID] = k
				n++
			}
		}
		if n < 160 {
			t.Fatalf("tick %d carried %d", tick, n)
		}
	}
	for _, c := range cs {
		if p, ok := last[c.ID]; !ok || len(order)-1-p > 2 {
			t.Fatalf("actor %d last sent at near tick %d of %d", c.ID, p, len(order))
		}
	}
	if farN < 9 {
		t.Fatalf("far ally sent %d times in 2 s, want ~10", farN)
	}
}

func TestPracticeDummies(t *testing.T) {
	g, cp := newTestGame(t)
	g.EnablePractice()
	// near base A, so the enemy-team dummies there are within enemy_visible_m
	// (their cast events are culled farther away); the ally dummies near
	// base B are seen from anywhere
	v := addTestClient(t, g, 0, "vanguard", g.mp.Bases[0].X+5, g.mp.Bases[0].Z+5)
	var dummies []*entity
	for _, e := range g.order {
		if e.c == nil {
			dummies = append(dummies, e)
		}
	}
	if len(dummies) != 4 {
		t.Fatalf("%d dummies, want 2 per base", len(dummies))
	}
	for _, d := range dummies {
		if d.actor.Kind != combat.KindDummy {
			t.Fatal("not a dummy")
		}
	}
	// the swinging dummy casts every swing_ms; the idle one never does
	cp.reset()
	for i := 0; i < 30*9; i++ {
		g.step()
	}
	casts := map[float64]int{}
	for _, m := range cp.json[v.ID] {
		if m["t"] == "cast" {
			casts[m["id"].(float64)]++
		}
	}
	if len(casts) != 2 {
		t.Fatalf("casting dummies %v, want one per base", casts)
	}
	for id, n := range casts {
		if n < 2 || n > 3 {
			t.Fatalf("dummy %v cast %d times in 9 s", id, n)
		}
	}
	// a killed dummy comes back
	d := dummies[0] // near base A: on team B, so team A practises on it
	if d.actor.Team != 1 {
		t.Fatalf("dummy near base A on team %d", d.actor.Team)
	}
	d.actor.HP = 1
	if ev, ok := g.eng.ApplyHit(g.nowMs, g.ents[v.ID].actor, d.actor, g.m.Skills["basic_melee"]); !ok || ev.Kind != combat.EvHit {
		t.Fatalf("hit on dummy: %+v", ev)
	}
	g.step()
	if !d.actor.Dead {
		t.Fatal("dummy not killed")
	}
	for i := 0; i < 30*30 && d.actor.Dead; i++ {
		g.step()
	}
	if d.actor.Dead || d.actor.HP != d.actor.MaxHP {
		t.Fatalf("dummy did not respawn (dead %v hp %d)", d.actor.Dead, d.actor.HP)
	}
}

func TestStepSyncsCombat(t *testing.T) {
	g, _ := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	e := g.ents[a.ID]
	a.pushInputs([]sim.InputRec{{Seq: 1, Buttons: sim.BtnStepR}})
	g.step()
	if !e.body.Stepping() || e.actor.State != combat.Step {
		t.Fatalf("stepping %v, combat state %v", e.body.Stepping(), e.actor.State)
	}
	for i := 2; i <= 40; i++ {
		a.pushInputs([]sim.InputRec{{Seq: uint32(i)}})
		g.step()
		if e.body.Stepping() != (e.actor.State == combat.Step) {
			t.Fatalf("tick %d: body stepping %v, combat %v", i, e.body.Stepping(), e.actor.State)
		}
	}
}

func TestPitchClamp(t *testing.T) {
	if got := clampPitch(2); math.Abs(got-89*math.Pi/180) > 1e-12 {
		t.Fatal(got)
	}
	if got := clampPitch(-2); math.Abs(got+89*math.Pi/180) > 1e-12 {
		t.Fatal(got)
	}
	if clampPitch(0.3) != float64(float32(0.3)) {
		t.Fatal("in-range pitch changed")
	}
}

func TestJoinWithGame(t *testing.T) {
	m, r, mp := loadFixture(t)
	g := NewGame(m, r, mp)
	s := NewServer(ServerConfig{Version: m.Version, Map: "twin_river_5", Mode: "war_5", Game: g})
	// bad style -> error{code:"loadout"}
	cn := &fakeConn{}
	var stream bytes.Buffer
	if s.Join(cn, &stream, []byte(`{"t":"join","name":"a","style":"no_such_style","loadout":[],"version":"`+m.Version+`"}`)) != nil {
		t.Fatal("bad style accepted")
	}
	if msg := readJSON(t, &stream); msg["code"] != "loadout" {
		t.Fatalf("got %v", msg)
	}
	cn.waitClosed(t)
	// a skill of another style
	stream.Reset()
	cn2 := &fakeConn{}
	if s.Join(cn2, &stream, []byte(`{"t":"join","name":"a","style":"infiltrator","loadout":["fire_bolt"],"version":"`+m.Version+`"}`)) != nil {
		t.Fatal("a pyromancer skill on an infiltrator accepted")
	}
	if msg := readJSON(t, &stream); msg["code"] != "loadout" {
		t.Fatalf("got %v", msg)
	}
	cn2.waitClosed(t)
	// empty loadout -> default
	stream.Reset()
	c := s.Join(&fakeConn{}, &stream, []byte(`{"t":"join","name":"a","style":"ranger","loadout":[],"version":"`+m.Version+`"}`))
	if c == nil {
		t.Fatal("rejected")
	}
	defer s.Leave(c)
	if err := combat.ValidateLoadout(m, "ranger", c.Loadout, nil); err != nil || len(c.Loadout) == 0 {
		t.Fatalf("default loadout %v: %v", c.Loadout, err)
	}
	if err := c.q.Drain(&stream); err != nil {
		t.Fatal(err)
	}
	w := readJSON(t, &stream)
	tj, cj, _ := m.SimJSON()
	if w["t"] != "welcome" || w["simTuning"] != string(tj) || w["simConfig"] != string(cj) || w["style"] != "ranger" {
		t.Fatalf("welcome %v", w)
	}
	mi, _ := w["mapInfo"].(map[string]any)
	if mi["id"] != "twin_river_5" || mi["url"] != "/maps/twin_river_5/" {
		t.Fatalf("mapInfo %v", mi)
	}
	if st, _ := w["statuses"].([]any); len(st) != len(m.Statuses) {
		t.Fatalf("statuses %v", w["statuses"])
	}
	g.step()
	if g.ents[c.ID] == nil {
		t.Fatal("client not in the game")
	}
	// a leaver's character stays for the reconnect reserve, then goes
	s.Leave(c)
	g.step()
	if e := g.ents[c.ID]; e == nil || !e.offline || g.eng.Actor(c.ID) == nil {
		t.Fatal("character removed on disconnect")
	}
	for i := 0; i < 30*m.Config.ReconnectReserveSec+1; i++ {
		g.step()
	}
	if g.ents[c.ID] != nil || g.eng.Actor(c.ID) != nil {
		t.Fatal("client not removed after the reserve")
	}
}

func TestMapFilesCORS(t *testing.T) {
	h := mapFilesHandler("../maps/twin_river_5", "twin_river_5")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/maps/twin_river_5/meta.json", nil))
	if rec.Code != 200 || rec.Header().Get("Access-Control-Allow-Origin") != "*" || !bytes.Contains(rec.Body.Bytes(), []byte("heightScale")) {
		t.Fatalf("code %d cors %q", rec.Code, rec.Header().Get("Access-Control-Allow-Origin"))
	}
}

// TestTickBudget: 10 players casting all the time on the real map.
func TestTickBudget(t *testing.T) {
	g, cp := newTestGame(t)
	cp.keep = false
	g.sendDgram = func(*Client, []byte) {}
	g.EnablePractice()
	styles := []string{"guardian", "vanguard", "frostbinder", "ranger", "vanguard"}
	var cs []*Client
	for i := 0; i < 10; i++ {
		team := i % 2
		cs = append(cs, addTestClient(t, g, team, styles[i/2], 115+float64(team)*8, 55+float64(i)))
	}
	durs := make([]time.Duration, 0, 3000)
	seq := uint32(0)
	for tick := 0; tick < 3000; tick++ {
		seq++
		for i, c := range cs {
			e := g.ents[c.ID]
			// aim at the nearest enemy; press cast every other tick, cycle slots
			var tgt *entity
			best := math.Inf(1)
			for _, o := range g.order {
				if o.actor.Team != e.actor.Team && !o.actor.Dead {
					if d := math.Hypot(float64(o.body.X-e.body.X), float64(o.body.Z-e.body.Z)); d < best {
						best, tgt = d, o
					}
				}
			}
			r := sim.InputRec{Seq: seq, Slot: uint8((tick/2 + i) % len(c.Loadout))}
			if tgt != nil {
				r.Yaw = float32(math.Atan2(-float64(tgt.body.X-e.body.X), -float64(tgt.body.Z-e.body.Z)))
				r.GX, r.GZ = tgt.body.X, tgt.body.Z
			}
			if tick%2 == 0 {
				r.Buttons = sim.BtnCast
			}
			if tick%90 == 45 {
				r.Buttons |= sim.BtnStepL
			}
			c.pushInputs([]sim.InputRec{r})
		}
		t0 := time.Now()
		g.step()
		durs = append(durs, time.Since(t0))
	}
	sort.Slice(durs, func(i, j int) bool { return durs[i] < durs[j] })
	p95, p50, mx := durs[len(durs)*95/100], durs[len(durs)/2], durs[len(durs)-1]
	t.Logf("tick p50 %v p95 %v max %v (race detector: %v); casts %d hits %d kills %d", p50, p95, mx, raceEnabled, g.stats.casts, g.stats.hits, g.stats.kills)
	if g.stats.casts < 100 || g.stats.hits < 50 {
		t.Fatalf("too little combat: %+v", g.stats)
	}
	limit := 5 * time.Millisecond
	if raceEnabled {
		limit *= 10 // the race detector slows everything 5-10x
	}
	if p95 >= limit {
		t.Fatalf("tick p95 %v >= %v", p95, limit)
	}
}

func TestInputBacklogDrains(t *testing.T) {
	g, _ := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	e := g.ents[a.ID]
	backlog, catchup := g.m.Tuning.InputBacklogMax, g.m.Tuning.InputCatchupMax
	seq := uint32(0)
	push := func(n int) {
		recs := make([]sim.InputRec, n)
		for i := range recs {
			seq++
			recs[i] = sim.InputRec{Seq: seq, Buttons: sim.BtnFwd}
		}
		a.pushInputs(recs)
	}
	for i := 0; i < 120; i++ { // a client sending 31 records per tick
		push(31)
		g.step()
		if len(e.pending) > backlog {
			t.Fatalf("tick %d: backlog %d > %d", i, len(e.pending), backlog)
		}
	}
	for i := 0; i < 5; i++ { // back to normal
		push(1)
		g.step()
	}
	if len(e.pending) > backlog {
		t.Fatalf("backlog %d after recovery", len(e.pending))
	}
	if seq-e.lastSeq > uint32(backlog) {
		t.Fatalf("latency: lastSeq %d, newest %d", e.lastSeq, seq)
	}
	// withheld for 2 s, then a burst of 40: at most input_catchup_max apply now
	for i := 0; i < 60; i++ {
		g.step()
	}
	before, applied0 := e.lastSeq, e.applied
	push(40)
	g.step()
	if n := e.applied - applied0; n > catchup || n < 1 {
		t.Fatalf("burst applied %d records in one tick, cap %d", n, catchup)
	}
	if len(e.pending) > backlog {
		t.Fatalf("burst backlog %d", len(e.pending))
	}
	if e.lastSeq != seq-uint32(backlog) || e.lastSeq <= before {
		t.Fatalf("after burst lastSeq %d (before %d, newest %d)", e.lastSeq, before, seq)
	}
}

func TestSlotOutOfRange(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	cp.reset()
	a.pushInputs([]sim.InputRec{{Seq: 1, Buttons: sim.BtnCast, Slot: uint8(len(a.Loadout))}})
	g.step()
	var fail map[string]any
	for _, m := range cp.json[a.ID] {
		if m["t"] == "castFail" {
			fail = m
		}
	}
	if fail == nil || fail["reason"] != "slot" || fail["seq"] != float64(1) || cp.count(a.ID, "cast") != 0 {
		t.Fatalf("castFail %v, casts %d", fail, cp.count(a.ID, "cast"))
	}
}

func TestDisabledPlayersDoNotMove(t *testing.T) {
	g, _ := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	b := addTestClient(t, g, 0, "vanguard", 130, 60)
	ea, eb := g.ents[a.ID], g.ents[b.ID]
	if !g.eng.ApplyStatus(g.nowMs, ea.actor, "stun", 0) {
		t.Fatal("stun not applied")
	}
	eb.actor.HP = 1 // a melee hit from an enemy kills b
	enemy := addTestClient(t, g, 1, "vanguard", 131, 60)
	if ev, ok := g.eng.ApplyHit(g.nowMs, g.ents[enemy.ID].actor, eb.actor, g.m.Skills["basic_melee"]); !ok || ev.Kind != combat.EvHit {
		t.Fatalf("hit %+v", ev)
	}
	ax, az, bx, bz := ea.body.X, ea.body.Z, eb.body.X, eb.body.Z
	for i := 1; i <= 30; i++ {
		in := sim.InputRec{Seq: uint32(i), Buttons: sim.BtnFwd | sim.BtnRight | sim.BtnStepL*uint16(i%2)}
		a.pushInputs([]sim.InputRec{in})
		b.pushInputs([]sim.InputRec{in})
		g.step()
	}
	if ea.body.X != ax || ea.body.Z != az || ea.body.Stepping() {
		t.Fatalf("stunned player moved: (%v,%v) -> (%v,%v)", ax, az, ea.body.X, ea.body.Z)
	}
	if !eb.actor.Dead {
		t.Fatal("b not dead")
	}
	if eb.body.X != bx || eb.body.Z != bz || eb.body.Stepping() {
		t.Fatalf("dead player moved: (%v,%v) -> (%v,%v)", bx, bz, eb.body.X, eb.body.Z)
	}
	if eb.lastSeq != 30 {
		t.Fatalf("dead player's inputs not consumed: lastSeq %d", eb.lastSeq)
	}
}

// TestConcurrentJoinLeave: sessions add and remove clients from their own
// goroutines while the game steps (run with -race).
func TestConcurrentJoinLeave(t *testing.T) {
	g, _ := newTestGame(t)
	done := make(chan struct{})
	var wg sync.WaitGroup
	for w := 0; w < 4; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for i := 0; i < 50; i++ {
				c := NewClient(&fakeConn{}, "p")
				c.ID, c.Team, c.Style = uint32(5000+w*100+i), i%2, "vanguard"
				_, c.Loadout, _ = g.ResolveLoadout("vanguard", nil, nil)
				g.AddClient(c)
				c.pushInputs([]sim.InputRec{{Seq: 1, Buttons: sim.BtnFwd}})
				time.Sleep(50 * time.Microsecond)
				g.RemoveClient(c)
				c.Stop()
			}
		}(w)
	}
	go func() { wg.Wait(); close(done) }()
	for running := true; running; {
		select {
		case <-done:
			running = false
		default:
			g.step()
		}
	}
	g.step()
	for _, e := range g.order {
		if e.online() {
			t.Fatalf("client %d left behind", e.id)
		}
	}
}
