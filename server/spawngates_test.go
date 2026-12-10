package main

import (
	"math"
	"testing"

	"ryoiki/data"
	"ryoiki/mapdata"
)

// The 100v100 map's spawn gates: a hundred spawns of a side spread over the
// base and its three gates, every point on spawn ground, few bodies on top of
// each other, and the two sides' points twins under the map's rotation.
func TestSpawnGatesSpread(t *testing.T) {
	m, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.Rules("war_100")
	if err != nil {
		t.Fatal(err)
	}
	p, err := m.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	mp, err := mapdata.Load("../maps/sakaino_100", m.Maps["sakaino_100"], p)
	if err != nil {
		t.Fatal(err)
	}
	if !mp.HasWarehouse(0) || !mp.HasWarehouse(1) {
		t.Fatal("no warehouse at a base")
	}
	if len(mp.Spawns[0]) != 3 || len(mp.Spawns[1]) != 3 {
		t.Fatalf("spawn gates %v", mp.Spawns)
	}
	g := NewGame(m, r, mp)
	var pts [2][][2]float64
	for i := 0; i < 200; i++ {
		team := i % 2
		x, z := g.spawnPoint(team, uint32(i+1))
		if !mp.Masks.Spawn.Has(mp.GridOf(x, z)) {
			t.Fatalf("team %d spawn %d at (%.1f, %.1f): not spawn ground", team, i, x, z)
		}
		if g.spawnBlocked(x, z) {
			t.Fatalf("team %d spawn %d at (%.1f, %.1f): on a prop (the warehouse?)", team, i, x, z)
		}
		if d := math.Hypot(x-mp.Bases[team].X, z-mp.Bases[team].Z); d > r.Mode.BaseRadiusM {
			t.Fatalf("team %d spawn %d %.0f m from the base", team, i, d)
		}
		pts[team] = append(pts[team], [2]float64{x, z})
	}
	for team := 0; team < 2; team++ {
		spots := make([]int, 4)
		near := 0
		for i, a := range pts[team] {
			best, k := math.Inf(1), 0
			for s, c := range append([]mapdata.Vec2{mp.Bases[team]}, mp.Spawns[team]...) {
				if d := math.Hypot(a[0]-c.X, a[1]-c.Z); d < best {
					best, k = d, s
				}
			}
			spots[k]++
			for _, b := range pts[team][:i] {
				if math.Hypot(a[0]-b[0], a[1]-b[1]) < 1.0 {
					near++
				}
			}
		}
		for s, n := range spots {
			if n != 25 {
				t.Errorf("team %d: spot %d took %d of 100 spawns (%v)", team, s, n, spots)
			}
		}
		if near > 10 {
			t.Errorf("team %d: %d pairs of spawns within 1 m", team, near)
		}
	}
	for i := range pts[0] {
		a, b := pts[0][i], pts[1][i]
		if math.Abs(a[0]+b[0]-mp.Size) > 1e-6 || math.Abs(a[1]+b[1]-mp.Size) > 1e-6 {
			t.Fatalf("spawn %d: A %v and B %v are not rotation twins", i, a, b)
		}
	}
}
