package detour_test

import (
	"fmt"

	"ryoiki/nav/detour"
	"ryoiki/nav/recast"
)

// Builds a navmesh from voxel columns (a 16×16 m floor with a wall that has
// a gap) and finds a path around the wall.
func Example() {
	const (
		cs, ch    = 0.25, 0.25 // voxel size
		w, h, ny  = 64, 64, 8  // grid size in voxels
		agentH    = 1.8
		agentR    = 0.3
		agentClmb = 0.5
	)
	solid := func(x, y, z int) bool {
		if y == 0 {
			return true // floor
		}
		return x == 32 && z >= 8 && y < 6 // wall at x=8m, gap for z < 2m
	}
	hf := recast.NewHeightfield(w, h, [3]float32{0, 0, 0}, [3]float32{w * cs, ny * ch, h * cs}, cs, ch)
	walkableHeight := 8 // ceil(agentH / ch)
	walkableClimb := 2  // floor(agentClmb / ch)
	walkableRadius := 2 // ceil(agentR / cs)
	recast.AddVoxelColumns(hf, ny, solid, nil, walkableClimb)
	recast.FilterLowHangingWalkableObstacles(walkableClimb, hf)
	recast.FilterLedgeSpans(walkableHeight, walkableClimb, hf)
	recast.FilterWalkableLowHeightSpans(walkableHeight, hf)
	chf, _ := recast.BuildCompactHeightfield(walkableHeight, walkableClimb, hf)
	recast.ErodeWalkableArea(walkableRadius, chf)
	recast.BuildDistanceField(chf)
	recast.BuildRegions(chf, 0, 8, 20)
	cset, _ := recast.BuildContours(chf, 1.3, 12, recast.ContourTessWallEdges)
	pmesh, _ := recast.BuildPolyMesh(cset, 6)
	dmesh, _ := recast.BuildPolyMeshDetail(pmesh, chf, 6*cs, 1*ch)

	flags := make([]uint16, pmesh.NPolys)
	for i := range flags {
		flags[i] = 1
	}
	data, err := detour.CreateNavMeshData(&detour.NavMeshCreateParams{
		Verts: pmesh.Verts, VertCount: pmesh.NVerts,
		Polys: pmesh.Polys, PolyFlags: flags, PolyAreas: pmesh.Areas, PolyCount: pmesh.NPolys, Nvp: pmesh.Nvp,
		DetailMeshes: dmesh.Meshes, DetailVerts: dmesh.Verts, DetailVertsCount: dmesh.NVerts,
		DetailTris: dmesh.Tris, DetailTriCount: dmesh.NTris,
		WalkableHeight: agentH, WalkableRadius: agentR, WalkableClimb: agentClmb,
		Bmin: pmesh.Bmin, Bmax: pmesh.Bmax, Cs: cs, Ch: ch, BuildBvTree: true,
	})
	if err != nil {
		panic(err)
	}
	nav, _ := detour.NewSoloNavMesh(data)
	q, _ := detour.NewNavMeshQuery(nav, 2048)
	filter := detour.NewDefaultQueryFilter()

	ext := [3]float32{1, 2, 1}
	startRef, start, _, _ := q.FindNearestPoly([3]float32{4, 0.25, 12}, ext, filter)
	endRef, end, _, _ := q.FindNearestPoly([3]float32{12, 0.25, 12}, ext, filter)
	path, st := q.FindPath(startRef, endRef, start, end, filter, 256)
	if st.Failed() {
		panic(st)
	}
	pts, _ := q.FindStraightPath(start, end, path, 32, 0)
	for _, p := range pts {
		fmt.Printf("(%.1f, %.1f)\n", p.Pos[0], p.Pos[2])
	}
	hit, _ := q.Raycast(startRef, start, end, filter, 32)
	fmt.Printf("direct line blocked at t=%.2f\n", hit.T)
	// Output:
	// (4.0, 12.0)
	// (7.5, 1.8)
	// (8.0, 1.5)
	// (8.8, 1.8)
	// (12.0, 12.0)
	// direct line blocked at t=0.44
}
