package mapdata

import (
	"math"
	"testing"

	"ryoiki/data"
)

// M7 battlefields are fair: heights, the playable mask, the bases, the
// crystal nodes (with their reserves) and the props turn into themselves
// under a 180° rotation about the centre.
func TestWarMapsRotate180(t *testing.T) {
	ms, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	p, err := ms.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"twin_river_5", "shoro_15", "kirinuma_5", "shirakaba_5", "hoshimi_5", "akatsuchi_5", "yakeishi_5", "takane_30", "yatsuhashi_30", "chihiro_30", "homura_50", "shiramo_50", "amatsu_50", "sakaino_100"} {
		m, err := Load("../maps/"+id, ms.Maps[id], p)
		if err != nil {
			t.Fatal(err)
		}
		n, w := m.World.N, m.World.H
		for j := 0; j < n; j++ {
			for i := 0; i < n; i++ {
				if w[j*n+i] != w[(n-1-j)*n+(n-1-i)] {
					t.Fatalf("%s: height (%d,%d) %v vs %v", id, i, j, w[j*n+i], w[(n-1-j)*n+(n-1-i)])
				}
			}
		}
		g := Grid
		for j := 0; j < g; j++ {
			for i := 0; i < g; i++ {
				if m.Masks.Playable.Has(i, j) != m.Masks.Playable.Has(g-1-i, g-1-j) {
					t.Fatalf("%s: playable (%d,%d)", id, i, j)
				}
			}
		}
		S := m.Size
		if math.Abs(m.Bases[0].X+m.Bases[1].X-S) > 1e-6 || math.Abs(m.Bases[0].Z+m.Bases[1].Z-S) > 1e-6 {
			t.Fatalf("%s: bases %v", id, m.Bases)
		}
		for _, c := range m.Crystals {
			ok := false
			for _, d := range m.Crystals {
				ok = ok || (math.Abs(c.X+d.X-S) < 1e-6 && math.Abs(c.Z+d.Z-S) < 1e-6 && c.Reserve == d.Reserve)
			}
			if !ok {
				t.Fatalf("%s: crystal %s has no rotated twin", id, c.ID)
			}
		}
		if len(m.Spawns[0]) != len(m.Spawns[1]) {
			t.Fatalf("%s: spawn gates %v", id, m.Spawns)
		}
		for k, a := range m.Spawns[0] {
			b := m.Spawns[1][k]
			if math.Abs(a.X+b.X-S) > 1e-6 || math.Abs(a.Z+b.Z-S) > 1e-6 || !m.Masks.Spawn.Has(m.GridOf(a.X, a.Z)) {
				t.Fatalf("%s: spawn gate %v / %v", id, a, b)
			}
		}
		for _, a := range m.Props {
			ok := false
			for _, b := range m.Props {
				ok = ok || (math.Abs(float64(a.Min[0]+b.Max[0])-S) < 0.02 && math.Abs(float64(a.Min[2]+b.Max[2])-S) < 0.02 &&
					math.Abs(float64(a.Min[1]-b.Min[1])) < 0.02 && math.Abs(float64(a.Max[1]-b.Max[1])) < 0.02)
			}
			if !ok {
				t.Fatalf("%s: prop %+v has no rotated twin", id, a)
			}
		}
		if m.Size < 200 || (ms.Maps[id].ModeID == "war_15" && m.Size < 400) {
			t.Fatalf("%s: size %v", id, m.Size)
		}
	}
}
