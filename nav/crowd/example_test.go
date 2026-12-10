package crowd_test

import (
	"fmt"

	"ryoiki/nav/crowd"
	"ryoiki/nav/detour"
	"ryoiki/nav/recast"
)

// Two agents swap places on a 16×16 m floor with a wall that has a gap
// near one end: both walk around the wall and avoid each other in the gap.
func Example() {
	// Navmesh from voxel columns (see detour's Example).
	const cs, ch = 0.25, 0.25
	solid := func(x, y, z int) bool {
		return y == 0 || x == 32 && z >= 8 && y < 6 // floor; wall at x=8m with a gap for z < 2m
	}
	hf := recast.NewHeightfield(64, 64, [3]float32{0, 0, 0}, [3]float32{16, 2, 16}, cs, ch)
	recast.AddVoxelColumns(hf, 8, solid, nil, 2)
	recast.FilterLowHangingWalkableObstacles(2, hf)
	recast.FilterLedgeSpans(8, 2, hf)
	recast.FilterWalkableLowHeightSpans(8, hf)
	chf, _ := recast.BuildCompactHeightfield(8, 2, hf)
	recast.ErodeWalkableArea(2, chf)
	recast.BuildDistanceField(chf)
	recast.BuildRegions(chf, 0, 8, 20)
	cset, _ := recast.BuildContours(chf, 1.3, 12, recast.ContourTessWallEdges)
	pmesh, _ := recast.BuildPolyMesh(cset, 6)
	dmesh, _ := recast.BuildPolyMeshDetail(pmesh, chf, 6*cs, 1*ch)
	flags := make([]uint16, pmesh.NPolys)
	for i := range flags {
		flags[i] = 1
	}
	data, _ := detour.CreateNavMeshData(&detour.NavMeshCreateParams{
		Verts: pmesh.Verts, VertCount: pmesh.NVerts,
		Polys: pmesh.Polys, PolyFlags: flags, PolyAreas: pmesh.Areas, PolyCount: pmesh.NPolys, Nvp: pmesh.Nvp,
		DetailMeshes: dmesh.Meshes, DetailVerts: dmesh.Verts, DetailVertsCount: dmesh.NVerts,
		DetailTris: dmesh.Tris, DetailTriCount: dmesh.NTris,
		WalkableHeight: 1.8, WalkableRadius: 0.3, WalkableClimb: 0.5,
		Bmin: pmesh.Bmin, Bmax: pmesh.Bmax, Cs: cs, Ch: ch, BuildBvTree: true,
	})
	nav, _ := detour.NewSoloNavMesh(data)

	// The crowd: up to 16 agents of radius <= 0.3.
	c, err := crowd.NewCrowd(16, 0.3, nav)
	if err != nil {
		panic(err)
	}
	params := &crowd.AgentParams{
		Radius:                0.3,
		Height:                1.8,
		MaxAcceleration:       8,
		MaxSpeed:              3,
		CollisionQueryRange:   0.3 * 12,
		PathOptimizationRange: 0.3 * 30,
		SeparationWeight:      2,
		UpdateFlags: crowd.AnticipateTurns | crowd.ObstacleAvoidance | crowd.Separation |
			crowd.OptimizeVis | crowd.OptimizeTopo,
		ObstacleAvoidanceType: 0, // index into the avoidance configurations (defaults: 7 divs, 2 rings, depth 5)
	}
	homeA := [3]float32{4, 0.25, 12}
	homeB := [3]float32{12, 0.25, 12}
	a := c.AddAgent(homeA, params) // placed on the nearest navmesh point
	b := c.AddAgent(homeB, params)

	// Targets must be on the navmesh: find their polys first.
	q := c.NavMeshQuery()
	refA, posA, _, _ := q.FindNearestPoly(homeA, c.QueryHalfExtents(), c.Filter(0))
	refB, posB, _, _ := q.FindNearestPoly(homeB, c.QueryHalfExtents(), c.Filter(0))
	c.RequestMoveTarget(a, refB, posB)
	c.RequestMoveTarget(b, refA, posA)

	// Step the simulation; the crowd owns the agent positions.
	var active []*crowd.Agent
	for tick := 0; tick < 300; tick++ {
		c.Update(0.05, nil)
		if tick%100 == 0 {
			active = c.ActiveAgents(active[:0])
			for _, ag := range active {
				fmt.Printf("t=%4.1fs agent %d at (%.1f, %.1f)\n", float32(tick)*0.05, ag.Index(), ag.NPos[0], ag.NPos[2])
			}
		}
	}
	for _, i := range []int{a, b} {
		ag := c.Agent(i)
		fmt.Printf("agent %d ends at (%.1f, %.1f), velocity (%.1f, %.1f)\n", i, ag.NPos[0], ag.NPos[2], ag.Vel[0], ag.Vel[2])
	}
	// Output:
	// t= 0.0s agent 0 at (4.0, 12.0)
	// t= 0.0s agent 1 at (12.0, 12.0)
	// t= 5.0s agent 0 at (7.7, 1.4)
	// t= 5.0s agent 1 at (8.8, 1.2)
	// t=10.0s agent 0 at (11.9, 11.6)
	// t=10.0s agent 1 at (4.3, 11.0)
	// agent 0 ends at (12.0, 12.0), velocity (0.0, 0.0)
	// agent 1 ends at (4.0, 12.0), velocity (0.0, 0.0)
}
