package botnav

import (
	"math"
	"ryoiki/data"
	"testing"
)

// M13: the walk from base to base and from a base to the centre node (c3) along the navmesh path, per war map.
// The 30v30 and 50v50 maps were shrunk so that their base-to-base walk is close to the 15v15 map's; the limits
// below keep them there: a broken shortcut (a stair the navmesh cannot walk) shows as a longer walk.
func TestWarMapsWalkTimes(t *testing.T) {
	limit := map[string]float64{"war_30": 75, "war_50": 95, "war_100": 110} // seconds base to base (the longer of the two teams' ways)
	for _, id := range []string{"twin_river_5", "akatsuchi_5", "shoro_15", "takane_30", "yatsuhashi_30", "chihiro_30", "homura_50", "shiramo_50", "amatsu_50", "sakaino_100"} {
		f := load(t, id)
		mode := modeOf(t, id)
		v := base(t, f)
		m := f.m
		q := v.NewQuery()
		length := func(a, b [3]float64) float64 {
			pts, partial, ok := q.Path(a, b)
			if !ok || partial {
				t.Fatalf("%s: no full path %v -> %v", id, a, b)
			}
			l := 0.0
			for i := 1; i < len(pts); i++ {
				l += math.Hypot(float64(pts[i][0]-pts[i-1][0]), float64(pts[i][2]-pts[i-1][2]))
			}
			return l
		}
		var bb, bc float64
		for team := 0; team < 2; team++ {
			a := gp(m, m.Bases[team].X, m.Bases[team].Z)
			bb = math.Max(bb, length(a, gp(m, m.Bases[1-team].X, m.Bases[1-team].Z)))
			for _, c := range m.Crystals {
				if c.ID == "c3" {
					bc = math.Max(bc, length(a, gp(m, c.X, c.Z)))
				}
			}
		}
		// moving around: the mean walk between every two objectives (the bases and the crystal nodes)
		objs := [][3]float64{gp(m, m.Bases[0].X, m.Bases[0].Z), gp(m, m.Bases[1].X, m.Bases[1].Z)}
		for _, c := range m.Crystals {
			objs = append(objs, gp(m, c.X, c.Z))
		}
		pairs, sum := 0, 0.0
		for i := range objs {
			for j := i + 1; j < len(objs); j++ {
				sum += length(objs[i], objs[j])
				pairs++
			}
		}
		mean := sum / float64(pairs)
		sp := float64(f.p.Speed)
		t.Logf("%-14s %-6s %4.0f m: base->base %4.0f m %4.0f s | base->c3 %4.0f m %4.0f s | objective pairs %4.0f m %4.0f s",
			id, mode, m.Size, bb, bb/sp, bc, bc/sp, mean, mean/sp)
		if lim, ok := limit[mode]; ok && bb/sp > lim {
			t.Errorf("%s: base to base takes %.0f s (limit %.0f s)", id, bb/sp, lim)
		}
	}
}

func modeOf(t *testing.T, id string) string {
	ms, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	return ms.Maps[id].ModeID
}
