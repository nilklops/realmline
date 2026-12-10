package crowd_test

import (
	"testing"

	"ryoiki/nav/detour"
	"ryoiki/nav/recast"
)

// wallNav builds a 16×16 m floor from voxels with a wall at x=8 m that
// has a gap for z < 2 m (the navmesh of detour's Example).
func wallNav(t testing.TB) *detour.NavMesh {
	const (
		cs, ch    = 0.25, 0.25
		w, h, ny  = 64, 64, 8
		agentH    = 1.8
		agentR    = 0.3
		agentClmb = 0.5
	)
	solid := func(x, y, z int) bool {
		if y == 0 {
			return true
		}
		return x == 32 && z >= 8 && y < 6
	}
	hf := recast.NewHeightfield(w, h, [3]float32{0, 0, 0}, [3]float32{w * cs, ny * ch, h * cs}, cs, ch)
	recast.AddVoxelColumns(hf, ny, solid, nil, 2)
	recast.FilterLowHangingWalkableObstacles(2, hf)
	recast.FilterLedgeSpans(8, 2, hf)
	recast.FilterWalkableLowHeightSpans(8, hf)
	chf, err := recast.BuildCompactHeightfield(8, 2, hf)
	if err != nil {
		t.Fatal(err)
	}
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
	data, err := detour.CreateNavMeshData(&detour.NavMeshCreateParams{
		Verts: pmesh.Verts, VertCount: pmesh.NVerts,
		Polys: pmesh.Polys, PolyFlags: flags, PolyAreas: pmesh.Areas, PolyCount: pmesh.NPolys, Nvp: pmesh.Nvp,
		DetailMeshes: dmesh.Meshes, DetailVerts: dmesh.Verts, DetailVertsCount: dmesh.NVerts,
		DetailTris: dmesh.Tris, DetailTriCount: dmesh.NTris,
		WalkableHeight: agentH, WalkableRadius: agentR, WalkableClimb: agentClmb,
		Bmin: pmesh.Bmin, Bmax: pmesh.Bmax, Cs: cs, Ch: ch, BuildBvTree: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	nav, err := detour.NewSoloNavMesh(data)
	if err != nil {
		t.Fatal(err)
	}
	return nav
}

type navEnv struct {
	nav    *detour.NavMesh
	q      *detour.NavMeshQuery
	filter *detour.DefaultQueryFilter
}

func newNavEnv(t testing.TB) *navEnv {
	nav := wallNav(t)
	q, err := detour.NewNavMeshQuery(nav, 2048)
	if err != nil {
		t.Fatal(err)
	}
	return &navEnv{nav: nav, q: q, filter: detour.NewDefaultQueryFilter()}
}

// nearest places p on the navmesh.
func (e *navEnv) nearest(t testing.TB, p [3]float32) (detour.PolyRef, [3]float32) {
	ref, pos, _, st := e.q.FindNearestPoly(p, [3]float32{1, 2, 1}, e.filter)
	if st.Failed() || ref == 0 {
		t.Fatalf("no poly near %v", p)
	}
	return ref, pos
}
