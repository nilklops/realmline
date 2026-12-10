package detour_test

import (
	"testing"

	"ryoiki/nav/detour"
	"ryoiki/nav/internal/golden"
)

type benchEnv struct {
	nav     *detour.NavMesh
	q       *detour.NavMeshQuery
	filter  *detour.DefaultQueryFilter
	queries []golden.Query
	tiles   []golden.NavTile
	s       *golden.Scenario
}

func newBenchEnv(b *testing.B, name string) *benchEnv {
	s, err := golden.Load(name)
	if err != nil {
		b.Fatal(err)
	}
	in, err := golden.LoadInput(s)
	if err != nil {
		b.Fatal(err)
	}
	nav, tiles, err := golden.BuildNavMesh(s, in)
	if err != nil {
		b.Fatal(err)
	}
	q, err := detour.NewNavMeshQuery(nav, 2048)
	if err != nil {
		b.Fatal(err)
	}
	return &benchEnv{nav: nav, q: q, filter: detour.NewDefaultQueryFilter(), queries: s.Queries, tiles: tiles, s: s}
}

// pairs returns the start/end refs and positions of the golden queries that
// have both ends on the mesh.
func (e *benchEnv) pairs() (refs [][2]detour.PolyRef, pos [][2][3]float32) {
	for _, w := range e.queries {
		if w.StartRef != 0 && w.EndRef != 0 {
			refs = append(refs, [2]detour.PolyRef{detour.PolyRef(w.StartRef), detour.PolyRef(w.EndRef)})
			pos = append(pos, [2][3]float32{v3(w.StartPos), v3(w.EndPos)})
		}
	}
	return
}

func benchFindPath(b *testing.B, name string) {
	e := newBenchEnv(b, name)
	refs, pos := e.pairs()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		k := i % len(refs)
		if _, st := e.q.FindPath(refs[k][0], refs[k][1], pos[k][0], pos[k][1], e.filter, 256); st.Failed() {
			b.Fatal(st)
		}
	}
}

// FindPath over the golden query pairs (average per call).
func BenchmarkFindPathDungeon(b *testing.B)      { benchFindPath(b, "dungeon_solo_watershed") }
func BenchmarkFindPathNavTestTiled(b *testing.B) { benchFindPath(b, "navtest_tiled_watershed") }
func BenchmarkFindPathVoxelTiled(b *testing.B)   { benchFindPath(b, "voxel_spans_tiled_watershed") }

func BenchmarkFindStraightPath(b *testing.B) {
	e := newBenchEnv(b, "dungeon_solo_watershed")
	refs, pos := e.pairs()
	paths := make([][]detour.PolyRef, len(refs))
	for k := range refs {
		paths[k], _ = e.q.FindPath(refs[k][0], refs[k][1], pos[k][0], pos[k][1], e.filter, 256)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		k := i % len(refs)
		e.q.FindStraightPath(pos[k][0], pos[k][1], paths[k], 256, 0)
	}
}

func BenchmarkFindNearestPoly(b *testing.B) {
	e := newBenchEnv(b, "dungeon_solo_watershed")
	ext := [3]float32{2, 4, 2}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		w := &e.queries[i%len(e.queries)]
		e.q.FindNearestPoly(v3(w.A), ext, e.filter)
	}
}

func BenchmarkRaycast(b *testing.B) {
	e := newBenchEnv(b, "dungeon_solo_watershed")
	refs, pos := e.pairs()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		k := i % len(refs)
		e.q.Raycast(refs[k][0], pos[k][0], pos[k][1], e.filter, 256)
	}
}

func BenchmarkMoveAlongSurface(b *testing.B) {
	e := newBenchEnv(b, "dungeon_solo_watershed")
	refs, pos := e.pairs()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		k := i % len(refs)
		e.q.MoveAlongSurface(refs[k][0], pos[k][0], pos[k][1], e.filter, 16)
	}
}

// CreateNavMeshData for the solo dungeon mesh.
func BenchmarkCreateNavMeshData(b *testing.B) {
	e := newBenchEnv(b, "dungeon_solo_watershed")
	p := golden.NavCreateParams(e.s, e.tiles[0].Result)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := detour.CreateNavMeshData(p); err != nil {
			b.Fatal(err)
		}
	}
}

// Remove and re-add the middle tile of a tiled navmesh (runtime tile swap).
func BenchmarkRemoveAddTile(b *testing.B) {
	e := newBenchEnv(b, "navtest_tiled_watershed")
	ref := e.nav.TileRefAt(e.s.RemovedTile[0], e.s.RemovedTile[1], 0)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		data, err := e.nav.RemoveTile(ref)
		if err != nil {
			b.Fatal(err)
		}
		if ref, err = e.nav.AddTile(data, 0, 0); err != nil {
			b.Fatal(err)
		}
	}
}
