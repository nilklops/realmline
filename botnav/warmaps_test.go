package botnav

import (
	"fmt"
	"math/rand/v2"
	"testing"
)

// M7 battlefields: the navmesh carries a sim body from each base to the
// other base and to every crystal node, and between 80 seeded random
// standing points per map (plateaus, stairs, bridges, ravines).
func TestWarMapsFollow(t *testing.T) {
	for _, id := range []string{"twin_river_5", "shoro_15", "kirinuma_5", "shirakaba_5", "hoshimi_5", "akatsuchi_5", "yakeishi_5", "takane_30", "yatsuhashi_30", "chihiro_30", "homura_50", "shiramo_50", "amatsu_50", "sakaino_100"} {
		t.Run(id, func(t *testing.T) {
			f := load(t, id)
			v := base(t, f)
			m := f.m
			var fails []error
			for team := 0; team < 2; team++ {
				b := gp(m, m.Bases[team].X, m.Bases[team].Z)
				o := gp(m, m.Bases[1-team].X, m.Bases[1-team].Z)
				targets := [][3]float64{o}
				for _, c := range m.Crystals {
					targets = append(targets, gp(m, c.X, c.Z))
				}
				for _, to := range targets {
					if _, partial, err := follow(f, v, b, to); err != nil || partial {
						fails = append(fails, fmt.Errorf("base %d -> %v: %v partial %v", team, to, err, partial))
					}
				}
			}
			rng := rand.New(rand.NewPCG(7, 2026))
			hub := gp(m, m.Bases[0].X, m.Bases[0].Z)
			pts := randomPoints(t, f, v, rng, 200, hub)
			if len(pts) < 100 {
				t.Fatalf("only %d points", len(pts))
			}
			for k := 0; k < 80; k++ {
				a, b := pts[rng.IntN(len(pts))], pts[rng.IntN(len(pts))]
				if _, partial, err := follow(f, v, a, b); err != nil || partial {
					fails = append(fails, fmt.Errorf("pair %d: %v partial %v", k, err, partial))
				}
			}
			for i, e := range fails {
				if i < 8 {
					t.Error(e)
				}
			}
			if len(fails) > 0 {
				t.Fatalf("%d routes failed", len(fails))
			}
		})
	}
}
