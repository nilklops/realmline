package botnav

import (
	"math"
	"testing"

	"ryoiki/mapdata"
	"ryoiki/sim"
)

// switchbackMap (M12) is a 64 m synthetic map with a tight switchback like
// amatsu_50's home island: a plateau (+12 m) in the west, a 3 m leg
// down south to a landing (+6 m), and a 3 m leg back north down to the
// valley floor (0). Between the legs a 1.5 m slot runs down to the floor:
// too narrow for the navmesh, wide enough for a body, open to the valley
// at its north end.
func switchbackMap(t testing.TB) (*mapdata.Map, *sim.Params) {
	t.Helper()
	f := load(t, "twin_river_5") // for the sim params
	h := func(x, z float64) float64 {
		switch {
		case x < 18 || x < 22 && z < 8:
			return 12 // the plateau (the legs are cut along its east cliff)
		case x >= 18 && x <= 25.5 && z >= 40 && z <= 43:
			return 6 // the landing
		case x >= 18 && x <= 21 && z >= 8 && z < 40:
			return 12 - 6*(z-8)/32 // leg 1, down southward
		case x >= 22.5 && x <= 25.5 && z >= 12 && z < 40:
			return 6 * (z - 12) / 28 // leg 2, down northward
		}
		return 0
	}
	return mapdata.FromHeights(64, h, mapdata.Vec2{X: 8, Z: 4}, mapdata.Vec2{X: 50, Z: 50}, f.p), f.p
}

// walkSwitchback follows a route with a Walker from `from` to `to` (as
// follow) and reports the largest drop of the body in one tick and whether
// it arrived.
func walkSwitchback(t *testing.T, mp *mapdata.Map, p *sim.Params, v *Version, from, to [3]float64) (maxDrop float64, arrived bool, at sim.Body) {
	t.Helper()
	w := NewWalker(v.NewQuery())
	if !w.Plan(from, to) {
		t.Fatalf("no route %v -> %v", from, to)
	}
	b := sim.Body{X: float32(from[0]), Y: float32(from[1]), Z: float32(from[2]), OnGround: true}
	far := 0
	for tick := 0; tick < 30*60; tick++ {
		pos := [3]float64{float64(b.X), float64(b.Y), float64(b.Z)}
		s := w.Steer(pos)
		if s.Far {
			far++
		} else {
			far = 0
		}
		if s.Off || far > 20 {
			far = 0
			w.Plan(pos, to)
			continue
		}
		if s.Done {
			return maxDrop, true, b
		}
		y := b.Y
		dx, dz := float64(s.Next[0])-pos[0], float64(s.Next[2])-pos[2]
		sim.Step(&b, sim.Input{Buttons: sim.BtnFwd, Yaw: float32(math.Atan2(-dx, -dz))}, mp.World, sim.NormalMods, p)
		maxDrop = math.Max(maxDrop, float64(y-b.Y))
	}
	return maxDrop, false, b
}

// TestSwitchbackWalk: a body follows the route down the switchback (round
// the tight turn between the legs) and back up without touching the slot.
func TestSwitchbackWalk(t *testing.T) {
	mp, p := switchbackMap(t)
	v, err := For(mp, 0).Version(nil)
	if err != nil {
		t.Fatal(err)
	}
	top, bottom := gp(mp, 10, 4), gp(mp, 40, 6)
	for _, c := range []struct {
		name     string
		from, to [3]float64
	}{{"down", top, bottom}, {"up", bottom, top}} {
		drop, ok, b := walkSwitchback(t, mp, p, v, c.from, c.to)
		if !ok || drop > 0.5 {
			t.Errorf("%s: arrived %v, largest drop in a tick %.2f m (ends at %.1f,%.1f,%.1f)", c.name, ok, drop, b.X, b.Y, b.Z)
		}
	}
}

// TestSlotStart: a body that fell into the slot between the legs (off the
// navmesh, the legs beside and above it) is routed out along the slot's
// floor (the start is not above its feet) and gets back up to the plateau.
// Before M12 the route started on the leg above and the body walked into
// the slot's wall for good.
func TestSlotStart(t *testing.T) {
	mp, p := switchbackMap(t)
	v, err := For(mp, 0).Version(nil)
	if err != nil {
		t.Fatal(err)
	}
	q := v.NewQuery()
	for _, z := range []float64{20, 30, 38} {
		b := sim.Body{X: 21.75, Y: 0, Z: float32(z), OnGround: true}
		from := [3]float64{21.75, 0, z}
		_, pt, ok := q.start(from)
		if !ok || float64(pt[1]) > float64(p.StepUp)+climbSlackM {
			t.Fatalf("slot z=%g: start %v ok %v: above the feet", z, pt, ok)
		}
		_, arrived, end := walkSwitchback(t, mp, p, v, [3]float64{float64(b.X), float64(b.Y), float64(b.Z)}, gp(mp, 10, 4))
		if !arrived {
			t.Errorf("slot z=%g: did not get out (at %.1f,%.1f,%.1f)", z, end.X, end.Y, end.Z)
		}
	}
}

// TestRayCrossesPolys: Ahead and Clear follow a ray across many polys and
// tiles (the plateau is cut into 16 m tiles), and stop at the cliff. Before
// M12 the raycast had no room for the polys it visits and stopped at the
// first poly edge: Clear was false past the first poly, and Ahead saw a
// wall at every poly edge.
func TestRayCrossesPolys(t *testing.T) {
	mp, _ := switchbackMap(t)
	v, err := For(mp, 0).Version(nil)
	if err != nil {
		t.Fatal(err)
	}
	q := v.NewQuery()
	from := [3]float64{6, 12, 2}
	if !q.Clear(from, [3]float64{6, 12, 60}, 0) {
		t.Errorf("a 58 m walk down the plateau is not clear")
	}
	if free, _, _ := q.Ahead(from, 0, 1, 50); free < 50 {
		t.Errorf("Ahead along the plateau: %.2f m of 50", free)
	}
	free, nx, _ := q.Ahead([3]float64{10, 12, 30}, 1, 0, 20)
	if free < 6 || free > 8 || nx > -0.9 {
		t.Errorf("Ahead east to the cliff (x 18, eroded): %.2f m, normal x %.2f", free, nx)
	}
	if q.Clear([3]float64{10, 12, 30}, [3]float64{30, 0, 30}, 1) {
		t.Errorf("a walk off the cliff is clear")
	}
}
