package main

import (
	"math"

	"ryoiki/sim"
)

// predictor is the browser's own-body prediction (client/src/reconcile.ts)
// in Go: every input record is stepped with sim.Step at once and kept until
// a snapshot acknowledges it; a snapshot restarts from the server's body
// right after ackSeq and replays the rest with the snapshot's Mods. While
// the server says the player is dead, a record is stepped with no buttons,
// the body's own yaw and Mods{Rooted, NoStep} (speed 0). A record made
// while a locally predicted cast is running is stepped with NoStep (the
// server refuses steps while casting).
//
// The correction of a snapshot is the distance between the predicted
// position just before it and just after reconciling, exactly what
// scene.ts records as `corrections`.
type predictor struct {
	p          *sim.Params
	w          *sim.World
	maxPending int

	body    sim.Body
	pending []pendRec
	ready   bool
	lastTk  uint32
	lastAck uint32
	mods    sim.Mods
	ride    sim.RideMods // the welcome's horse gear (M14)
	dead    bool
}

type pendRec struct {
	rec    sim.InputRec
	noStep bool
}

var deadMods = sim.Mods{SpeedMul: 0, Rooted: true, NoStep: true}

func newPredictor(p *sim.Params, w *sim.World, maxPending int) *predictor {
	return &predictor{p: p, w: w, maxPending: maxPending, mods: sim.NormalMods}
}

// push keeps a new record and predicts it (once a snapshot gave the body).
func (q *predictor) push(r sim.InputRec, noStep bool) {
	q.pending = append(q.pending, pendRec{r, noStep})
	if n := len(q.pending); n > q.maxPending {
		q.pending = append(q.pending[:0], q.pending[n-q.maxPending:]...)
	}
	if q.ready {
		q.apply(q.pending[len(q.pending)-1])
	}
}

func (q *predictor) apply(r pendRec) {
	if q.dead {
		sim.Step(&q.body, sim.InputRec{Seq: r.rec.Seq, Yaw: q.body.Yaw}, q.w, deadMods, q.p)
		return
	}
	m := q.mods
	if r.noStep {
		m.NoStep = true
	}
	sim.Step(&q.body, r.rec, q.w, m, q.p)
}

// pos is the predicted feet position.
func (q *predictor) pos() [3]float32 { return [3]float32{q.body.X, q.body.Y, q.body.Z} }

// onSnapshot reconciles with s. It returns false for a snapshot older than
// one already applied; corr is the correction (metres) and first is true
// for the snapshot that started the prediction (no correction then).
func (q *predictor) onSnapshot(s *sim.Snapshot) (corr float64, first, ok bool) {
	if s.Tick <= q.lastTk && q.ready || s.AckSeq < q.lastAck {
		return 0, false, false
	}
	before := q.pos()
	wasReady := q.ready
	q.lastTk, q.lastAck = s.Tick, s.AckSeq
	q.mods = sim.Mods{SpeedMul: s.Self.SpeedMul, Rooted: s.Self.ModFlags&sim.ModRooted != 0, NoStep: s.Self.ModFlags&sim.ModNoStep != 0, Ride: q.ride}
	q.dead = s.Self.State == stateDead
	k := 0
	for k < len(q.pending) && q.pending[k].rec.Seq <= s.AckSeq {
		k++
	}
	q.pending = append(q.pending[:0], q.pending[k:]...)
	q.body = bodyOf(s.Self.Body)
	q.ready = true
	for _, r := range q.pending {
		q.apply(r)
	}
	if !wasReady {
		return 0, true, true
	}
	a := q.pos()
	dx, dy, dz := float64(before[0]-a[0]), float64(before[1]-a[1]), float64(before[2]-a[2])
	return math.Sqrt(dx*dx + dy*dy + dz*dz), false, true
}

// bodyOf unpacks the snapshot's body state (sim.BodyState).
func bodyOf(v [sim.BodyStateLen]float32) sim.Body { return sim.BodyFromState(v) }

// combat.State numbers used here (sim/protocol.go; devbot has the same).
const (
	stateIdle = 0
	stateJump = 5
	stateDead = 9
)
