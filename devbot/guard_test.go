package devbot

import (
	"fmt"
	"math"
	"testing"

	"ryoiki/mapdata"
	"ryoiki/netframe"
	"ryoiki/sim"
)

// switchback is the synthetic switchback of botnav's tests (M12): a plateau
// (+12 m) in the west, a 3 m leg down south along its cliff to a landing
// (+6 m), a 3 m leg back north down to the valley floor (0), and a 1.5 m
// slot between the legs.
func switchback(t *testing.T) *mapdata.Map {
	t.Helper()
	m, _ := fixture(t)
	p, err := m.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	h := func(x, z float64) float64 {
		switch {
		case x < 18 || x < 22 && z < 8:
			return 12
		case x >= 18 && x <= 25.5 && z >= 40 && z <= 43:
			return 6
		case x >= 18 && x <= 21 && z >= 8 && z < 40:
			return 12 - 6*(z-8)/32
		case x >= 22.5 && x <= 25.5 && z >= 12 && z < 40:
			return 6 * (z - 12) / 28
		}
		return 0
	}
	return mapdata.FromHeights(64, h, mapdata.Vec2{X: 8, Z: 4}, mapdata.Vec2{X: 50, Z: 50}, p)
}

// newDriverOn is newDriver on map mp.
func newDriverOn(t *testing.T, mp *mapdata.Map, x, z float64) *driver {
	t.Helper()
	m, _ := fixture(t)
	p, _ := m.SimParams()
	b := New(Config{Index: 0, Master: m, Map: mp})
	b.HandleFrame(netframe.FrJSON, []byte(fmt.Sprintf(`{"t":"welcome","id":100,"team":0,"loadout":["basic_melee"],"mapInfo":{"size":%g,"bases":[[%g,%g],[%g,%g]]}}`,
		mp.Size, mp.Bases[0].X, mp.Bases[0].Z, mp.Bases[1].X, mp.Bases[1].Z)))
	b.HandleFrame(netframe.FrJSON, []byte(`{"t":"war","phase":"active","phaseUntilMs":0,"nowMs":0}`))
	d := &driver{t: t, b: b, p: p}
	d.body = sim.Body{X: float32(x), Y: mp.World.HeightAt(float32(x), float32(z)), Z: float32(z), OnGround: true}
	b.haveSelf, b.state = true, StateIdle
	b.hp, b.maxHP, b.pw = 1500, 1500, 100
	d.sync()
	return d
}

// TestMoveGuard: on the narrow leg the guard drops a side-step that would
// carry the body off it, keeps a walk along the leg, and turns a walk
// toward the edge aside or stops it (never off the navmesh).
func TestMoveGuard(t *testing.T) {
	mp := switchback(t)
	d := newDriverOn(t, mp, 24, 30) // leg 2, facing north (yaw 0: -Z)
	br := d.b.br
	br.ticks = 100
	q := func() {
		if br.meshVersion() == nil {
			t.Fatal("no navmesh")
		}
	}
	q()
	for _, btn := range []uint16{sim.BtnStepL, sim.BtnStepR} {
		in := sim.InputRec{Yaw: 0, Buttons: btn}
		br.moveGuard(&in)
		if in.Buttons&(sim.BtnStepL|sim.BtnStepR) != 0 {
			t.Errorf("a 3.5 m side-step off a 3 m leg was kept (%b)", in.Buttons)
		}
	}
	in := sim.InputRec{Yaw: 0, Buttons: sim.BtnFwd}
	br.moveGuard(&in)
	if in.Buttons != sim.BtnFwd {
		t.Errorf("a walk along the leg was changed to %b", in.Buttons)
	}
	for _, btn := range []uint16{sim.BtnLeft, sim.BtnRight, sim.BtnBack | sim.BtnLeft} {
		in := sim.InputRec{Yaw: 0, Buttons: btn}
		d.body.X = 23.2 // near the west edge
		d.sync()
		br.moveGuard(&in)
		mx, mz := moveDir(0, in.Buttons)
		if mx != 0 || mz != 0 {
			if free, _, _ := br.nav.w.Query().Ahead(d.b.pos, mx, mz, guardWalkM); free < guardWalkM {
				t.Errorf("walk %b became %b, which leaves the navmesh", btn, in.Buttons)
			}
		}
	}
}

// TestAimWalkSwitchback: a bot walking its path down the switchback while
// it aims across it (faceWalking) and side-steps now and then passes the
// tight turn without falling off a leg, and arrives. Before M12 the walk
// re-expressed for the aim drifted up to 22.5° off the path and the steps
// were taken blind: the body fell off the legs.
func TestAimWalkSwitchback(t *testing.T) {
	mp := switchback(t)
	for _, aim := range []float32{math.Pi / 2, -math.Pi / 2, 2.4} {
		d := newDriverOn(t, mp, 10, 4)
		br := d.b.br
		goal := [2]float64{40, 6}
		arrived := false
		maxDrop := 0.0
		for k := 0; k < 30*90 && !arrived; k++ {
			br.ticks++
			in := sim.InputRec{Yaw: br.yaw}
			if br.walkTo(goal, 1.5, &in) {
				arrived = true
				break
			}
			br.faceWalking(&in, aim)
			if k%60 == 0 {
				in.Buttons |= []uint16{sim.BtnStepL, sim.BtnStepR}[k/60%2]
			}
			br.moveGuard(&in)
			br.yaw = in.Yaw
			y := d.body.Y
			sim.Step(&d.body, sim.Input{Buttons: in.Buttons, Yaw: in.Yaw}, mp.World, sim.NormalMods, d.p)
			d.sync()
			br.noteFall()
			maxDrop = math.Max(maxDrop, float64(y-d.body.Y))
		}
		st := d.b.stats.Nav
		if !arrived || st.Falls > 0 || maxDrop > 0.5 {
			t.Errorf("aim %.1f: arrived %v, falls %d, largest drop in a tick %.2f m, at (%.1f,%.1f,%.1f); guard turns %d stops %d steps %d",
				aim, arrived, st.Falls, maxDrop, d.body.X, d.body.Y, d.body.Z, st.GuardTurns, st.GuardStops, st.GuardSteps)
		}
	}
}
