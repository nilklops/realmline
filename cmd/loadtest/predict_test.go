package main

import (
	"testing"

	"ryoiki/data"
	"ryoiki/mapdata"
	"ryoiki/sim"
)

func testWorld(t *testing.T) (*sim.Params, *sim.World) {
	t.Helper()
	m, err := data.Load("../../data/master.json", "../../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	p, err := m.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	mp, err := mapdata.Load("../../maps/twin_river_5", m.Maps["twin_river_5"], p)
	if err != nil {
		t.Fatal(err)
	}
	return p, mp.World
}

func snapOf(tick, ack uint32, b *sim.Body, m sim.Mods, state uint8) *sim.Snapshot {
	s := &sim.Snapshot{Tick: tick, AckSeq: ack}
	s.Self.Body = sim.BodyState(b)
	s.Self.SpeedMul = m.SpeedMul
	if m.Rooted {
		s.Self.ModFlags |= sim.ModRooted
	}
	if m.NoStep {
		s.Self.ModFlags |= sim.ModNoStep
	}
	s.Self.State = state
	return s
}

// TestPredictionMatchesServer: a server that applies the same records with
// sim.Step and acknowledges them 3 ticks late gives zero corrections, also
// when snapshots are lost or arrive out of order (the old one is ignored).
func TestPredictionMatchesServer(t *testing.T) {
	p, w := testWorld(t)
	start := sim.Body{X: w.Size / 2, Z: w.Size / 2, Y: w.HeightAt(w.Size/2, w.Size/2), OnGround: true}
	srv := start
	q := newPredictor(p, w, 64)
	var recs []sim.InputRec
	var hist []sim.Body // server body after record k (index k-1)
	for k := uint32(1); k <= 300; k++ {
		r := sim.InputRec{Seq: k, Yaw: float32(k) * 0.01, Buttons: sim.BtnFwd}
		if k%50 == 0 {
			r.Buttons |= sim.BtnJump
		}
		if k%70 == 0 {
			r.Buttons |= sim.BtnStepL
		}
		recs = append(recs, r)
		q.push(r, false)
		sim.Step(&srv, r, w, sim.NormalMods, p)
		hist = append(hist, srv)
		if k < 4 {
			continue
		}
		ack := k - 3
		if k%7 == 0 { // lost snapshot
			continue
		}
		corr, first, ok := q.onSnapshot(snapOf(k, ack, &hist[ack-1], sim.NormalMods, stateIdle))
		if !ok {
			t.Fatalf("snapshot %d refused", k)
		}
		if !first && corr != 0 {
			t.Fatalf("record %d: correction %v", k, corr)
		}
		if k%11 == 0 { // a late duplicate of an older snapshot
			if _, _, ok := q.onSnapshot(snapOf(k-2, ack-2, &hist[ack-3], sim.NormalMods, stateIdle)); ok {
				t.Fatal("older snapshot applied")
			}
		}
	}
	if q.pos() != [3]float32{srv.X, srv.Y, srv.Z} {
		t.Fatalf("predicted %v, server %v", q.pos(), srv)
	}
}

// TestPredictionCorrects: when the server applied something the client
// did not predict (rooted), the next snapshot reports the difference.
func TestPredictionCorrects(t *testing.T) {
	p, w := testWorld(t)
	b := sim.Body{X: w.Size / 2, Z: w.Size / 2, Y: w.HeightAt(w.Size/2, w.Size/2), OnGround: true}
	q := newPredictor(p, w, 64)
	q.onSnapshot(snapOf(1, 0, &b, sim.NormalMods, stateIdle))
	srv := b
	rooted := sim.Mods{SpeedMul: 1, Rooted: true}
	for k := uint32(1); k <= 10; k++ {
		r := sim.InputRec{Seq: k, Buttons: sim.BtnFwd}
		q.push(r, false)
		sim.Step(&srv, r, w, rooted, p)
	}
	corr, _, ok := q.onSnapshot(snapOf(20, 10, &srv, rooted, stateIdle))
	want := float64(p.Speed) * 10 / 30
	if !ok || corr < want*0.99 || corr > want*1.01 {
		t.Fatalf("correction %v, want ≈ %v", corr, want)
	}
}
