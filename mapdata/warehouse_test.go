package mapdata

import (
	"math"
	"os"
	"sort"
	"testing"

	"ryoiki/data"
)

// warehouseMaps: every war map of master.json (enabled or not, the tutorial and the range excluded).
func warehouseMaps(t *testing.T, ms *data.Master) []string {
	var ids []string
	for id, d := range ms.Maps {
		if _, err := os.Stat("../maps/" + id + "/meta.json"); err == nil && wantsWarehouse(d) {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	if len(ids) < 13 {
		t.Fatalf("only %d war maps: %v", len(ids), ids)
	}
	return ids
}

// Every war map gets a warehouse per team by its base: close to it, on its
// level, reachable, and keeping every path from the base.
func TestWarehousePlaced(t *testing.T) {
	ms, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	p, err := ms.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range warehouseMaps(t, ms) {
		t.Run(id, func(t *testing.T) {
			m, err := Load("../maps/"+id, ms.Maps[id], p)
			if err != nil {
				t.Fatal(err)
			}
			bare := *ms.Maps[id]
			bare.ModeID = "none" // the same map without warehouses
			m0, err := Load("../maps/"+id, &bare, p)
			if err != nil {
				t.Fatal(err)
			}
			if m0.HasWarehouse(0) || len(m0.Props) != m.FileProps || len(m.Props) != m.FileProps+2*len(whLayout) {
				t.Fatalf("props %d (file %d, bare %d)", len(m.Props), m.FileProps, len(m0.Props))
			}
			for team := 0; team < 2; team++ {
				w := m.Warehouses[team]
				if !m.HasWarehouse(team) {
					t.Fatalf("team %d has no warehouse", team)
				}
				b := m.Bases[team]
				bg := float64(m.World.HeightAt(float32(b.X), float32(b.Z)))
				d := math.Hypot(w.X-b.X, w.Z-b.Z)
				if d < 9 || d > 16.5 || math.Abs(w.Y-bg) > WarehouseRiseM {
					t.Fatalf("team %d: warehouse %.1f m from the base, %.2f m above it", team, d, w.Y-bg)
				}
				// the front faces the base
				fx, fz := faceVec(w.Face)
				if (b.X-w.X)*fx+(b.Z-w.Z)*fz <= 0 {
					t.Fatalf("team %d: front %s turns away from the base", team, w.Face)
				}
				// its pieces: team look, solid boxes, nothing buildable under them
				for _, k := range w.Props {
					pr := m.Props[k]
					if pr.Look != []string{"team0", "team1"}[team] || pr.ID != PropIDBase|uint32(k) || m.World.Boxes[k].ID != pr.ID {
						t.Fatalf("team %d piece %d: %+v", team, k, pr)
					}
					i, j := m.GridOf(float64(pr.Min[0]+pr.Max[0])/2, float64(pr.Min[2]+pr.Max[2])/2)
					if m.Masks.Buildable.Has(i, j) {
						t.Fatalf("team %d: buildable under %s", team, pr.Kind)
					}
				}
				// every path from the base is still there and barely longer
				before, after := m0.basePaths(team), m.basePaths(team)
				for k := range before {
					if before[k] >= 0 && (after[k] < 0 || after[k] > before[k]+WarehouseDetourSec) {
						t.Fatalf("team %d path %d: %.2fs → %.2fs", team, k, before[k], after[k])
					}
				}
				// the front is reached from the spawn
				from := [3]float64{b.X, bg, b.Z}
				tx, tz := w.X+2.5*fx, w.Z+2.5*fz
				if _, s, ok := FindPath(m, from, [3]float64{tx, float64(m.World.HeightAt(float32(tx), float32(tz))), tz}); !ok || s > 6 {
					t.Fatalf("team %d: the front is %.1fs away (ok %v)", team, s, ok)
				}
				t.Logf("team %d: (%.2f, %.2f) face %s, %.1f m from the base", team, w.X, w.Z, w.Face, d)
			}
		})
	}
}

// A new map with no symmetry gets both warehouses on its own: here a rock
// takes team A's first choice, so it goes to the next spot that fits.
func TestWarehouseGeneric(t *testing.T) {
	ms, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	p, err := ms.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	flat := func(x, z float64) float64 { return 5 }
	a, b := Vec2{30, 100}, Vec2{170, 60}
	m := FromHeights(200, flat, a, b, p)
	m.placeWarehouses(false)
	first := m.Warehouses[0]
	if !m.HasWarehouse(0) || !m.HasWarehouse(1) {
		t.Fatal("no warehouse on open ground")
	}
	// a rock over team A's first spot
	m2 := FromHeights(200, flat, a, b, p)
	m2.Props = append(m2.Props, Prop{Kind: "rock", Min: [3]float32{float32(first.X - 1), 4, float32(first.Z - 1)}, Max: [3]float32{float32(first.X + 1), 7, float32(first.Z + 1)}})
	m2.indexProps()
	m2.placeWarehouses(false)
	w := m2.Warehouses[0]
	if !m2.HasWarehouse(0) || (w.X == first.X && w.Z == first.Z) {
		t.Fatalf("rock ignored: %+v vs %+v", w, first)
	}
	if d := math.Hypot(w.X-a.X, w.Z-a.Z); d > 16.5 {
		t.Fatalf("moved %.1f m away", d)
	}
	// a map with no room for one has none (and loads)
	m3 := FromHeights(200, flat, a, b, p)
	for k := range m3.Masks.Playable {
		m3.Masks.Playable[k] = 0
	}
	m3.placeWarehouses(false)
	if m3.HasWarehouse(0) || len(m3.Props) != 0 {
		t.Fatal("a warehouse off the playable ground")
	}
}
