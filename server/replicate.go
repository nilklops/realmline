package main

import (
	"math"
	"slices"

	"ryoiki/combat"
	"ryoiki/sim"
)

// Replication (GDD §5.5, layout in sim/snapd.go):
//   - A tick is "near due" when floor(tick*near_hz/tick_hz) changes, "mid
//     due" and "far due" likewise with mid_replication_hz and
//     far_replication_hz, so any 30 consecutive ticks hold exactly 20 near,
//     10 mid and 5 far ticks (30/20/10/5 Hz); mid and far ticks are near
//     ticks too.
//   - On a near tick every client gets a snapshot: its own full state
//     (always), then the other entities that are due for it:
//     horizontal distance <= config replication_close_m, or within tuning
//     near_m and in an action (combat state other than idle and dead): on
//     near ticks; the rest within near_m: on mid ticks;
//     farther allies (any distance): on far ticks;
//     enemies farther than tuning enemy_visible_m: never;
//     stealthed enemies farther than tuning stealth_reveal_m: never.
//   - Crowds (Task 36): the due entities are taken by staleness priority.
//     Per client, every entity remembers the tick it was last sent to that
//     client (entity.sent, by entity slot); priority = ticks since then (never sent:
//     neverSent) x the distance tier weight (tierWeight), ties nearest
//     first, then by id. They fill up to the session's datagrams of a tick
//     (sim SnapEncoder.MaxDatagrams, each within sim.MaxDatagram) by their
//     encoded size (snapenc.go); the rest wait for a later due tick, where
//     their staleness puts them first. A compact record is 2-12 bytes, so a
//     crowd of 200 fits in one tick.
//   - Cost (perf-server): near- and mid-only ticks look up the viewer's
//     neighbours in a uniform grid, the quantized state of an entity is
//     computed once per tick for all viewers, and a tick's datagrams are
//     carved from one buffer.

// Distance tiers of the staleness priority (horizontal metres; weights).
const (
	tierCloseM      = 20 // within: weight 4 (the fight around you)
	tierCloseWeight = 4
	tierNearWeight  = 2 // within tuning near_m
	tierFarWeight   = 1 // farther allies
	neverSent       = 1 << 20
)

type candidate struct {
	d2  float64
	pri int64
	e   *entity
	q   sim.EntQ // filled by snapenc.go
	n   int      // its record's length (upper bound)
	i   int32    // index in g.order
}

// sentRec is a viewer's record of one entity slot (entity.slot): the
// entity (by id: a slot reused by another entity counts as never sent)
// and the tick it was last put into the viewer's snapshot.
type sentRec struct {
	id   uint32
	set  bool
	tick int64
}

// replState is replicate's per-tick working set, reused across ticks.
type replState struct {
	tick    int64
	q       []sim.EntQ // quantized entityState by order index (qOK)
	qOK     []bool
	stealth []bool // order index: stealthed now
	// uniform grid over the order indices (near-only ticks)
	cell      float64
	nx, nz    int
	cellStart []int32 // nx*nz+1
	cellItems []int32
	cellOf    []int32 // order index -> cell
	idx       []int32 // a viewer's candidate order indices
	arena     []byte  // datagram backing store of this tick
	arenaUsed int
	head      []byte                                   // scratch: a viewer's first datagram head (snapenc.go)
	buckets   [sim.SnapDMaxDatagramsDelta][]*candidate // snapenc.go, reused
}

// due reports whether floor(t*rate/hz) changed at tick t.
func due(t, rate, hz int64) bool { return t*rate/hz != (t-1)*rate/hz }

// candCmp is the staleness order (see the top of this file): priority
// high first, then nearest, then lowest id. A total order.
func candCmp(a, b candidate) int {
	if a.pri != b.pri {
		if a.pri > b.pri {
			return -1
		}
		return 1
	}
	if a.d2 != b.d2 {
		if a.d2 < b.d2 {
			return -1
		}
		return 1
	}
	switch {
	case a.e.id < b.e.id:
		return -1
	case a.e.id > b.e.id:
		return 1
	}
	return 0
}

// replBegin fills the per-tick working set: the quantized entity states
// are computed on first use, the stealth flags and (near-only ticks) the grid now.
func (g *Game) replBegin(grid bool, r float64) *replState {
	rs := &g.repl
	n := len(g.order)
	rs.tick = g.tick
	rs.q = slices.Grow(rs.q[:0], n)[:n]
	rs.qOK = slices.Grow(rs.qOK[:0], n)[:n]
	clear(rs.qOK)
	rs.stealth = slices.Grow(rs.stealth[:0], n)[:n]
	for i, o := range g.order {
		rs.stealth[i] = o.actor.Status("stealth", g.nowMs) != nil
	}
	rs.arenaUsed = 0
	rs.arena = nil // the last tick's datagrams may still be queued: a new one
	if !grid {
		return rs
	}
	size := float64(g.mp.World.Size)
	rs.cell = math.Max(r/2, 1)
	rs.nx = max(1, int(math.Ceil(size/rs.cell)))
	rs.nz = rs.nx
	nc := rs.nx * rs.nz
	rs.cellStart = slices.Grow(rs.cellStart[:0], nc+1)[:nc+1]
	clear(rs.cellStart)
	rs.cellOf = slices.Grow(rs.cellOf[:0], n)[:n]
	for i, o := range g.order {
		c := int32(rs.cellAt(o.actor.X, o.actor.Z))
		rs.cellOf[i] = c
		rs.cellStart[c+1]++
	}
	for c := 1; c <= nc; c++ {
		rs.cellStart[c] += rs.cellStart[c-1]
	}
	rs.cellItems = slices.Grow(rs.cellItems[:0], n)[:n]
	fill := rs.idx[:0]
	fill = slices.Grow(fill, nc)[:nc]
	copy(fill, rs.cellStart[:nc])
	for i := range g.order {
		c := rs.cellOf[i]
		rs.cellItems[fill[c]] = int32(i)
		fill[c]++
	}
	rs.idx = fill[:0]
	return rs
}

func (rs *replState) cellIJ(x, z float64) (int, int) {
	i, j := int(math.Floor(x/rs.cell)), int(math.Floor(z/rs.cell))
	return max(0, min(i, rs.nx-1)), max(0, min(j, rs.nz-1))
}

func (rs *replState) cellAt(x, z float64) int {
	i, j := rs.cellIJ(x, z)
	return j*rs.nx + i
}

// near appends to idx the order indices of the grid cells overlapping the
// square of half side r around (x, z), sorted (g.order order).
func (rs *replState) near(x, z, r float64, idx []int32) []int32 {
	i0, j0 := rs.cellIJ(x-r, z-r)
	i1, j1 := rs.cellIJ(x+r, z+r)
	for j := j0; j <= j1; j++ {
		for i := i0; i <= i1; i++ {
			c := j*rs.nx + i
			idx = append(idx, rs.cellItems[rs.cellStart[c]:rs.cellStart[c+1]]...)
		}
	}
	slices.Sort(idx)
	return idx
}

// replQuant is order index i's quantized entity state this tick (the same
// for every viewer: computed once).
func (g *Game) replQuant(rs *replState, i int32) sim.EntQ {
	if !rs.qOK[i] {
		ent := g.entityState(g.order[i])
		rs.q[i] = sim.QuantEntity(&ent, g.mp.World.Size)
		rs.qOK[i] = true
	}
	return rs.q[i]
}

// dgramBuf is a datagram buffer of capacity n carved from this tick's
// arena (an append past n moves to a buffer of its own).
func (rs *replState) dgramBuf(n int) []byte {
	if rs.arenaUsed+n > len(rs.arena) {
		rs.arena = make([]byte, max(64<<10, 2*n))
		rs.arenaUsed = 0
	}
	b := rs.arena[rs.arenaUsed : rs.arenaUsed : rs.arenaUsed+n]
	rs.arenaUsed += n
	return b
}

// inAction: a body whose motion a lower rate would blur (casting, hit,
// stepping, jumping).
func inAction(a *combat.Actor) bool {
	return a.State != combat.Idle && a.State != combat.Dead
}

func (g *Game) replicate() {
	cfg := &g.m.Config
	nearDue := due(g.tick, int64(cfg.NearReplicationHz), g.hz)
	farDue := due(g.tick, int64(cfg.FarReplicationHz), g.hz)
	midHz := cfg.MidReplicationHz
	if midHz <= 0 {
		midHz = cfg.NearReplicationHz
	}
	midDue := due(g.tick, int64(midHz), g.hz)
	if !nearDue && !farDue {
		return
	}
	nearM := g.m.Tuning.NearM
	near2 := nearM * nearM
	ring2 := near2
	if r := cfg.ReplicationCloseM; r > 0 && r*r < near2 {
		ring2 = r * r
	}
	close2 := float64(tierCloseM * tierCloseM)
	vis2 := g.m.Tuning.EnemyVisibleM * g.m.Tuning.EnemyVisibleM
	reveal2 := g.m.Tuning.StealthRevealM * g.m.Tuning.StealthRevealM
	// near- and mid-only ticks take only entities within near_m: from the
	// grid; far ticks (allies at any distance) scan everyone
	grid := !farDue
	rs := g.replBegin(grid, nearM)
	g.snapW.begin(g)
	for vi, v := range g.order {
		if !v.online() {
			continue
		}
		idx := rs.idx[:0]
		if grid {
			idx = rs.near(v.actor.X, v.actor.Z, nearM, idx)
		} else {
			for i := range g.order {
				idx = append(idx, int32(i))
			}
		}
		rs.idx = idx
		cand := g.snap[:0]
		for _, i := range idx {
			if int(i) == vi {
				continue
			}
			o := g.order[i]
			dx, dz := o.actor.X-v.actor.X, o.actor.Z-v.actor.Z
			d2 := dx*dx + dz*dz
			// hiddenFrom: a stealthed enemy farther than stealth_reveal_m
			if o.actor.Team != v.actor.Team && (d2 > vis2 || rs.stealth[i] && d2 > reveal2) {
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
			if s := o.slot; s < len(v.sent) && v.sent[s].set && v.sent[s].id == o.id {
				stale = min(g.tick-v.sent[s].tick, neverSent)
			}
			cand = append(cand, candidate{d2: d2, pri: stale * w, e: o, i: i})
		}
		g.snap = cand
		if len(v.sent) < g.slots {
			v.sent = slices.Grow(v.sent, g.slots-len(v.sent))[:g.slots]
		}
		g.sendSnapshots(v, cand)
	}
}

func u16(v int) uint16 { return uint16(max(0, min(v, math.MaxUint16))) }

func (g *Game) statusBits(a *combat.Actor) uint32 {
	var bits uint32
	for id := range a.Statuses {
		if a.Status(id, g.nowMs) != nil {
			bits |= g.statusBit[id]
		}
	}
	return bits
}

func (g *Game) selfState(e *entity) sim.SnapSelf {
	a := e.actor
	m := g.mods(e, g.nowMs)
	s := sim.SnapSelf{
		ID: e.id, Body: sim.BodyState(&e.body),
		HP: u16(a.HP), MaxHP: u16(a.MaxHP), Pw: u16(a.Pw), MaxPw: u16(a.MaxPw),
		State: uint8(a.State), StatusBits: g.statusBits(a), SpeedMul: m.SpeedMul,
	}
	if m.Rooted {
		s.ModFlags |= sim.ModRooted
	}
	if m.NoStep {
		s.ModFlags |= sim.ModNoStep
	}
	if g.nowMs < a.InvulnUntilMs {
		s.ModFlags |= sim.ModInvuln
	}
	if a.Primed(g.nowMs) {
		s.ModFlags |= sim.ModPrimed
	}
	g.horseSelf(e, &s)
	return s
}

func (g *Game) entityState(e *entity) sim.SnapEntity {
	a := e.actor
	s := sim.SnapEntity{
		ID: e.id, KindTeam: a.Team&3 | uint8(a.Kind)&3<<2,
		X: e.body.X, Y: e.body.Y, Z: e.body.Z, Yaw: sim.QuantYaw8(e.body.Yaw),
		HP: sim.HPShare(a.HP, a.MaxHP), State: uint8(a.State), StatusBits: g.statusBits(a),
	}
	if e.body.Crouch {
		s.Flags |= sim.EntCrouch
	}
	if e.body.OnGround {
		s.Flags |= sim.EntOnGround
	}
	if e.body.Stepping() {
		s.Flags |= sim.EntStepping
	}
	if e.body.Mounted {
		s.Flags |= sim.EntMounted
		s.Yaw = sim.QuantYaw8(e.body.RideYaw) // the horse's heading
	}
	return s
}
