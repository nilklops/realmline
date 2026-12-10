package combat

import (
	"math"
	"testing"

	"ryoiki/sim"
)

// wallActor is a building actor hit as one box (also a collision box of the
// world when the test puts it there).
func wallActor(id uint32, team uint8, bx sim.Box) *Actor {
	return &Actor{ID: id, Team: team, Kind: KindBuilding, MaxHP: 5000,
		X: float64(bx.Min[0]+bx.Max[0]) / 2, Z: float64(bx.Min[2]+bx.Max[2]) / 2, Boxes: []sim.Box{bx}}
}

func projEnd(evs []Event) *Event {
	for i := range evs {
		if evs[i].Kind == EvProjEnd {
			return &evs[i]
		}
	}
	return nil
}

func TestBuildingBoxHits(t *testing.T) {
	east := -math.Pi / 2
	wall := sim.Box{Min: [3]float32{20, 0, 40}, Max: [3]float32{21, 4, 50}, ID: 500}

	// Projectile stopped by an enemy building's collision box strikes it.
	m, e := newEngine(t, flatWorld(wall))
	a := fighter(m, 1, 0, "frostbinder", 10, 45)
	behind := fighter(m, 2, 1, "vanguard", 30, 45)
	w := wallActor(900, 1, wall)
	e.Add(a)
	e.Add(behind)
	e.Add(w)
	if e.BoxOwner(500) != 900 {
		t.Fatalf("BoxOwner(500) = %d", e.BoxOwner(500))
	}
	if err := e.Cast(0, a, "ice_bolt", Aim{Yaw: east}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 3000)
	end := projEnd(evs)
	if end == nil || end.Dst != 900 || end.Pos[0] > 20 {
		t.Fatalf("projectile end %+v, want Dst 900 at the wall face", end)
	}
	h := hitsOn(evs, 900, "ice_bolt")
	if len(h) != 1 || h[0].Amount <= 0 || w.HP != w.MaxHP-h[0].Amount {
		t.Fatalf("wall hits %+v, HP %d", h, w.HP)
	}
	if len(hitsOn(evs, 2, "ice_bolt")) != 0 {
		t.Fatal("shot passed through the wall")
	}
	if len(w.Statuses) != 0 {
		t.Fatal("building took a status")
	}

	// A friendly building just stops the shot.
	m2, e2 := newEngine(t, flatWorld(wall))
	a2 := fighter(m2, 1, 0, "frostbinder", 10, 45)
	own := wallActor(900, 0, wall)
	e2.Add(a2)
	e2.Add(own)
	if err := e2.Cast(0, a2, "ice_bolt", Aim{Yaw: east}); err != nil {
		t.Fatal(err)
	}
	evs, _ = runTo(e2, 0, 3000)
	if end := projEnd(evs); end == nil || end.Dst != 0 || math.Abs(end.Pos[0]-20) > 0.05 {
		t.Fatalf("friendly wall: projectile end %+v", end)
	}
	if own.HP != own.MaxHP {
		t.Fatal("friendly building damaged")
	}

	// Line: cut at the enemy wall, which it damages; the infantry behind is safe.
	m3, e3 := newEngine(t, flatWorld(wall))
	r := fighter(m3, 1, 0, "ranger", 10, 45)
	b3 := fighter(m3, 2, 1, "vanguard", 30, 45)
	w3 := wallActor(900, 1, wall)
	e3.Add(r)
	e3.Add(b3)
	e3.Add(w3)
	if err := e3.Cast(0, r, "piercing_arrow", Aim{Yaw: east}); err != nil {
		t.Fatal(err)
	}
	evs, _ = runTo(e3, 0, 2000)
	if len(hitsOn(evs, 900, "piercing_arrow")) != 1 || len(hitsOn(evs, 2, "piercing_arrow")) != 0 {
		t.Fatalf("line: wall %d hits, behind %d hits", len(hitsOn(evs, 900, "piercing_arrow")), len(hitsOn(evs, 2, "piercing_arrow")))
	}

	// Cone at the end of a long wall: the box is within 3 m though its
	// centre is 4.1 m away.
	m4, e4 := newEngine(t, flatWorld(wall))
	v := fighter(m4, 1, 0, "vanguard", 19.5, 49)
	w4 := wallActor(900, 1, wall)
	e4.Add(v)
	e4.Add(w4)
	if err := e4.Cast(0, v, "basic_melee", Aim{Yaw: east}); err != nil {
		t.Fatal(err)
	}
	evs, _ = runTo(e4, 0, 1500)
	if len(hitsOn(evs, 900, "basic_melee")) != 1 {
		t.Fatal("cone did not reach the wall end")
	}
	// Facing away: no hit.
	v2 := fighter(m4, 3, 0, "vanguard", 19.5, 45)
	e4.Add(v2)
	if err := e4.Cast(1500, v2, "basic_melee", Aim{Yaw: math.Pi / 2}); err != nil {
		t.Fatal(err)
	}
	evs, _ = runTo(e4, 46, 3000)
	if len(hitsOn(evs, 900, "basic_melee")) != 0 {
		t.Fatal("cone facing away hit the wall")
	}

	// Ground area next to the wall: hits it (the wall's own box does not
	// block the line of sight to it).
	m5, e5 := newEngine(t, flatWorld(wall))
	rr := fighter(m5, 1, 0, "ranger", 10, 45)
	w5 := wallActor(900, 1, wall)
	e5.Add(rr)
	e5.Add(w5)
	if err := e5.Cast(0, rr, "arrow_rain", Aim{GX: 18, GZ: 45}); err != nil {
		t.Fatal(err)
	}
	evs, _ = runTo(e5, 0, 4000)
	if len(hitsOn(evs, 900, "arrow_rain")) == 0 {
		t.Fatal("ground skill next to the wall missed it")
	}
	// Removing the building drops the box owner.
	e5.Remove(900)
	if e5.BoxOwner(500) != 0 {
		t.Fatal("box owner kept after Remove")
	}
}
