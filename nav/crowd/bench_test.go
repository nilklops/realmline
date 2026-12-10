package crowd_test

import (
	"fmt"
	"testing"

	"ryoiki/nav/crowd"
	"ryoiki/nav/detour"
)

// groundPolyCenters returns the centers of the ground polys in tile and
// poly order, like the harness.
func groundPolyCenters(nav *detour.NavMesh) [][3]float32 {
	var pts [][3]float32
	for i := 0; i < nav.MaxTiles(); i++ {
		tile := nav.Tile(i)
		if tile.Header == nil {
			continue
		}
		for j := 0; j < int(tile.Header.PolyCount); j++ {
			poly := &tile.Polys[j]
			if poly.Type() != detour.PolyTypeGround {
				continue
			}
			var c [3]float32
			for v := 0; v < int(poly.VertCount); v++ {
				p := tile.Verts[int(poly.Verts[v])*3:]
				c[0] += p[0]
				c[1] += p[1]
				c[2] += p[2]
			}
			s := 1.0 / float32(poly.VertCount)
			c[0] *= s
			c[1] *= s
			c[2] *= s
			pts = append(pts, c)
		}
	}
	return pts
}

// benchCrowd sets up n agents crossing the mesh exactly like the harness's
// crowd bench (agent k starts at center (k*7919+1)%m and goes to center
// (k*104729+7)%m).
func benchCrowd(b *testing.B, nav *detour.NavMesh, q *detour.NavMeshQuery, pts [][3]float32, n int) *crowd.Crowd {
	c, err := crowd.NewCrowd(n, 0.6, nav)
	if err != nil {
		b.Fatal(err)
	}
	m := uint32(len(pts))
	params := &crowd.AgentParams{
		Radius: 0.6, Height: 2, MaxAcceleration: 8, MaxSpeed: 3.5,
		CollisionQueryRange: 0.6 * 12, PathOptimizationRange: 0.6 * 30, SeparationWeight: 2,
		UpdateFlags: allFlags,
	}
	for k := 0; k < n; k++ {
		c.AddAgent(pts[(uint32(k)*7919+1)%m], params)
	}
	for k := 0; k < n; k++ {
		t := pts[(uint32(k)*104729+7)%m]
		ref, pos, _, _ := q.FindNearestPoly(t, c.QueryHalfExtents(), c.Filter(0))
		if ref == 0 {
			pos = t
		}
		c.RequestMoveTarget(k, ref, pos)
	}
	return c
}

// BenchmarkCrowdUpdate times one Crowd.Update (dt 0.05) on the dungeon
// navmesh, averaged over the first 200 ticks of fresh crowds.
func BenchmarkCrowdUpdate(b *testing.B) {
	nav := buildNav(b, "dungeon_solo_watershed")
	q, err := detour.NewNavMeshQuery(nav, 2048)
	if err != nil {
		b.Fatal(err)
	}
	pts := groundPolyCenters(nav)
	for _, n := range []int{25, 100, 250} {
		b.Run(fmt.Sprintf("agents=%d", n), func(b *testing.B) {
			b.ReportAllocs()
			var c *crowd.Crowd
			tick := 0
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				if c == nil || tick == 200 {
					b.StopTimer()
					c = benchCrowd(b, nav, q, pts, n)
					tick = 0
					b.StartTimer()
				}
				c.Update(0.05, nil)
				tick++
			}
		})
	}
}
