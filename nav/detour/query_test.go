package detour

import (
	"math"
	"testing"
)

// grid builds a tiled navmesh of n×n single-quad tiles, each 5×5 units.
func grid(t *testing.T, n int) (*NavMesh, *NavMeshQuery) {
	t.Helper()
	const cs, w = 0.5, 10
	nav, err := NewNavMesh(&NavMeshParams{TileWidth: cs * w, TileHeight: cs * w, MaxTiles: 64, MaxPolys: 16})
	if err != nil {
		t.Fatal(err)
	}
	for ty := 0; ty < n; ty++ {
		for tx := 0; tx < n; tx++ {
			d, err := CreateNavMeshData(quad(tx, ty, cs, w, true))
			if err != nil {
				t.Fatal(err)
			}
			if _, err := nav.AddTile(d, 0, 0); err != nil {
				t.Fatal(err)
			}
		}
	}
	q, err := NewNavMeshQuery(nav, 512)
	if err != nil {
		t.Fatal(err)
	}
	return nav, q
}

func near(a, b [3]float32) bool {
	for i := range a {
		if math.Abs(float64(a[i]-b[i])) > 1e-4 {
			return false
		}
	}
	return true
}

func TestQueryOnGrid(t *testing.T) {
	nav, q := grid(t, 3)
	f := NewDefaultQueryFilter()
	ext := [3]float32{1, 2, 1}

	start := [3]float32{1, 0, 1}
	end := [3]float32{14, 0, 14}
	sref, spos, over, st := q.FindNearestPoly(start, ext, f)
	if st.Failed() || sref == 0 || !over || !near(spos, start) {
		t.Fatalf("nearest start: %v %v %v %v", sref, spos, over, st)
	}
	eref, epos, _, _ := q.FindNearestPoly(end, ext, f)
	if tile, _, _ := nav.TileAndPolyByRef(eref); tile.Header.X != 2 || tile.Header.Y != 2 {
		t.Fatalf("end poly in tile %d,%d", tile.Header.X, tile.Header.Y)
	}

	// A point off the mesh snaps to the boundary.
	ref, pos, over, _ := q.FindNearestPoly([3]float32{-0.5, 0, 2}, ext, f)
	if ref == 0 || over || !near(pos, [3]float32{0, 0, 2}) {
		t.Fatalf("nearest off mesh: %v %v %v", ref, pos, over)
	}

	path, st := q.FindPath(sref, eref, spos, epos, f, 64)
	if st != Success || path[0] != sref || path[len(path)-1] != eref || len(path) != 5 {
		t.Fatalf("path %v %v", path, st)
	}
	// Open ground: the straight path is the segment itself.
	sp, st := q.FindStraightPath(spos, epos, path, 16, 0)
	if st != Success || len(sp) != 2 || sp[0].Flags != StraightPathStart || sp[1].Flags != StraightPathEnd ||
		!near(sp[1].Pos, epos) {
		t.Fatalf("straight %v %v", sp, st)
	}
	// All crossings adds vertices where the segment crosses portals (here
	// it passes through the tile corners, so some coincide and merge).
	sp, _ = q.FindStraightPath(spos, epos, path, 16, StraightPathAllCrossings)
	if len(sp) <= 2 || sp[1].Flags != 0 {
		t.Fatalf("straight with crossings has %d points", len(sp))
	}
	// Too small a buffer.
	if sp, st = q.FindStraightPath(spos, epos, path, 1, 0); st != Success|BufferTooSmall || len(sp) != 1 {
		t.Fatalf("small buffer: %v %v", sp, st)
	}

	// Sliced search gives the same corridor.
	if st := q.InitSlicedFindPath(sref, eref, spos, epos, f, 0); !st.InProgress() {
		t.Fatal(st)
	}
	for {
		_, st = q.UpdateSlicedFindPath(1)
		if !st.InProgress() {
			break
		}
	}
	sliced, st := q.FinalizeSlicedFindPath(64)
	if st != Success || len(sliced) != len(path) || sliced[0] != path[0] || sliced[len(sliced)-1] != path[len(path)-1] {
		t.Fatalf("sliced %v %v, want %v", sliced, st, path)
	}

	// Raycast to the far corner: no wall. Raycast out of the mesh: wall at x=15.
	hit, st := q.Raycast(sref, spos, epos, f, 16)
	if st != Success || hit.T != math.MaxFloat32 || hit.Path[len(hit.Path)-1] != eref {
		t.Fatalf("raycast %+v %v", hit, st)
	}
	hit, _ = q.Raycast(sref, spos, [3]float32{29, 0, 1}, f, 16)
	if math.Abs(float64(hit.T)-0.5) > 1e-5 || !near(hit.HitNormal, [3]float32{-1, 0, 0}) || len(hit.Path) != 3 {
		t.Fatalf("raycast wall %+v", hit)
	}

	// Move along surface stops at the wall.
	mpos, visited, st := q.MoveAlongSurface(sref, spos, [3]float32{20, 0, 1}, f, 16)
	if st != Success || !near(mpos, [3]float32{15, 0, 1}) || len(visited) != 3 {
		t.Fatalf("move %v %v %v", mpos, visited, st)
	}

	if h, st := q.GetPolyHeight(sref, [3]float32{2, 5, 2}); st != Success || h != 0 {
		t.Fatalf("height %v %v", h, st)
	}
	if _, st := q.GetPolyHeight(sref, [3]float32{7, 0, 2}); !st.Failed() {
		t.Fatal("height outside the poly should fail")
	}

	d, hp, hn, _ := q.FindDistanceToWall(sref, [3]float32{1, 0, 2}, 5, f)
	if d != 1 || !near(hp, [3]float32{0, 0, 2}) || !near(hn, [3]float32{1, 0, 0}) {
		t.Fatalf("wall %v %v %v", d, hp, hn)
	}

	refs, parents, _, _ := q.FindPolysAroundCircle(sref, spos, 6, f, 16)
	if len(refs) != 4 || parents[0] != 0 || parents[1] != sref || refs[0] != sref { // 3 neighbour tiles touch the circle
		t.Fatalf("circle %v %v", refs, parents)
	}

	// Excluding the middle row makes the far corner unreachable: partial path.
	for tx := 0; tx < 3; tx++ {
		nav.SetPolyFlags(nav.PolyRefBase(nav.TileAt(tx, 1, 0)), 2)
	}
	f.ExcludeFlags = 2
	path, st = q.FindPath(sref, eref, spos, epos, f, 64)
	if !st.Detail(PartialResult) || path[len(path)-1] == eref {
		t.Fatalf("expected partial path, got %v %v", path, st)
	}
}

func TestOffMeshConnection(t *testing.T) {
	// Two separate quads joined only by a one-way off-mesh link.
	p := &NavMeshCreateParams{
		Verts: []uint16{
			0, 0, 0, 0, 0, 10, 10, 0, 10, 10, 0, 0,
			20, 0, 0, 20, 0, 10, 30, 0, 10, 30, 0, 0,
		},
		VertCount: 8,
		Polys: []uint16{
			0, 1, 2, 3, 0xffff, 0xffff, 0x800f, 0x800f, 0x800f, 0x800f, 0xffff, 0xffff,
			4, 5, 6, 7, 0xffff, 0xffff, 0x800f, 0x800f, 0x800f, 0x800f, 0xffff, 0xffff,
		},
		PolyFlags: []uint16{1, 1}, PolyAreas: []uint8{63, 63}, PolyCount: 2, Nvp: 6,
		OffMeshConVerts: []float32{4, 0, 2.5, 11, 0, 2.5},
		OffMeshConRad:   []float32{0.5}, OffMeshConFlags: []uint16{1}, OffMeshConAreas: []uint8{5},
		OffMeshConDir: []uint8{0}, OffMeshConUserID: []uint32{42}, OffMeshConCount: 1,
		Bmax: [3]float32{15, 1, 5}, WalkableHeight: 2, WalkableRadius: 0.5, WalkableClimb: 0.5,
		Cs: 0.5, Ch: 0.2, BuildBvTree: true,
	}
	d, err := CreateNavMeshData(p)
	if err != nil {
		t.Fatal(err)
	}
	if d.Header.OffMeshConCount != 1 || d.Header.PolyCount != 3 || d.OffMeshCons[0].Side != 0xff {
		t.Fatalf("off-mesh data %+v", d.Header)
	}
	nav, err := NewSoloNavMesh(d)
	if err != nil {
		t.Fatal(err)
	}
	q, _ := NewNavMeshQuery(nav, 128)
	f := NewDefaultQueryFilter()
	a := [3]float32{1, 0, 2.5}
	b := [3]float32{13, 0, 2.5}
	ra, pa, _, _ := q.FindNearestPoly(a, [3]float32{1, 1, 1}, f)
	rb, pb, _, _ := q.FindNearestPoly(b, [3]float32{1, 1, 1}, f)
	path, st := q.FindPath(ra, rb, pa, pb, f, 16)
	if st != Success || len(path) != 3 {
		t.Fatalf("path over link: %v %v", path, st)
	}
	con := nav.OffMeshConnectionByRef(path[1])
	if con == nil || con.UserID != 42 {
		t.Fatal("off-mesh connection lookup")
	}
	sp, _ := q.FindStraightPath(pa, pb, path, 16, 0)
	if len(sp) != 4 || sp[1].Flags != StraightPathOffMeshConnection || sp[1].Ref != path[1] {
		t.Fatalf("straight over link: %+v", sp)
	}
	var s0, s1 [3]float32
	if err := nav.OffMeshConnectionPolyEndPoints(path[0], path[1], s0[:], s1[:]); err != nil || s0[0] != 4 || s1[0] != 11 {
		t.Fatalf("endpoints %v %v %v", s0, s1, err)
	}
	// One-way: no path back.
	if path, st = q.FindPath(rb, ra, pb, pa, f, 16); !st.Detail(PartialResult) {
		t.Fatalf("one-way link walked backwards: %v", path)
	}
	// Excluding the link's area cost makes it expensive but still usable.
	f.AreaCost[5] = 100
	if path, _ = q.FindPath(ra, rb, pa, pb, f, 16); len(path) != 3 {
		t.Fatal("costly link should still be used when it is the only way")
	}
}

func TestQueryInvalidInput(t *testing.T) {
	_, q := grid(t, 1)
	f := NewDefaultQueryFilter()
	nan := float32(math.NaN())
	if _, st := q.FindPath(0, 0, [3]float32{}, [3]float32{}, f, 8); st != Failure|InvalidParam {
		t.Fatal(st)
	}
	if _, _, _, st := q.FindNearestPoly([3]float32{nan, 0, 0}, [3]float32{1, 1, 1}, f); st != Failure|InvalidParam {
		t.Fatal(st)
	}
	if _, st := q.FindStraightPath([3]float32{}, [3]float32{}, nil, 8, 0); st != Failure|InvalidParam {
		t.Fatal(st)
	}
	if _, err := NewNavMeshQuery(nil, 1<<20); err == nil {
		t.Fatal("too many nodes should fail")
	}
}
