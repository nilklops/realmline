package detour_test

import (
	"fmt"
	"math"
	"testing"

	"ryoiki/nav/detour"
	"ryoiki/nav/internal/golden"
)

// floatTol is the tolerance for float results (positions, t, distances).
// On amd64 the port is expected to match bit for bit; the tolerance only
// absorbs FMA contraction on other architectures.
const floatTol = 1e-3

type stats struct {
	floats, exactFloats int
	maxDiff             float64
	queries             int
}

func (s *stats) cmpF(t *testing.T, tag string, got []float32, want []golden.F32) {
	t.Helper()
	if len(got) != len(want) {
		t.Errorf("%s: %d floats, want %d", tag, len(got), len(want))
		return
	}
	for i := range got {
		g, w := float64(got[i]), float64(want[i])
		s.floats++
		if math.IsNaN(g) && math.IsNaN(w) || float32(g) == float32(w) {
			s.exactFloats++
			continue
		}
		d := math.Abs(g - w)
		if d > s.maxDiff || math.IsNaN(d) {
			s.maxDiff = d
		}
		if !(d <= floatTol) {
			t.Errorf("%s[%d] = %v, want %v", tag, i, g, w)
			return
		}
	}
}

func cmpRefs(t *testing.T, tag string, got []detour.PolyRef, want []uint32) {
	t.Helper()
	if len(got) != len(want) {
		t.Errorf("%s: %v, want %v", tag, got, want)
		return
	}
	for i := range got {
		if uint32(got[i]) != want[i] {
			t.Errorf("%s: %v, want %v", tag, got, want)
			return
		}
	}
}

func cmpStatus(t *testing.T, tag string, got detour.Status, want uint32) {
	t.Helper()
	if uint32(got) != want {
		t.Errorf("%s: status %#x (%v), want %#x (%v)", tag, uint32(got), got, want, detour.Status(want))
	}
}

func v3(a []golden.F32) [3]float32 { return [3]float32{float32(a[0]), float32(a[1]), float32(a[2])} }

func runQueries(t *testing.T, s *stats, phase string, q *detour.NavMeshQuery, queries []golden.Query) {
	t.Helper()
	filter := detour.NewDefaultQueryFilter()
	ext := [3]float32{2, 4, 2}
	const max = 256
	for k := range queries {
		w := &queries[k]
		tag := fmt.Sprintf("%s q%d", phase, k)
		s.queries++
		a, b := v3(w.A), v3(w.B)
		sref, spos, _, s1 := q.FindNearestPoly(a, ext, filter)
		eref, epos, _, s2 := q.FindNearestPoly(b, ext, filter)
		cmpStatus(t, tag+" nearest a", s1, w.NearestStatus[0])
		cmpStatus(t, tag+" nearest b", s2, w.NearestStatus[1])
		if uint32(sref) != w.StartRef || uint32(eref) != w.EndRef {
			t.Errorf("%s: refs %d %d, want %d %d", tag, sref, eref, w.StartRef, w.EndRef)
		}
		s.cmpF(t, tag+" startPos", spos[:], w.StartPos)
		s.cmpF(t, tag+" endPos", epos[:], w.EndPos)

		path, ps := q.FindPath(sref, eref, spos, epos, filter, max)
		cmpStatus(t, tag+" findPath", ps, w.PathStatus)
		cmpRefs(t, tag+" path", path, w.Path)

		flat := func(pts []detour.StraightPathPoint) ([]float32, []uint8, []detour.PolyRef) {
			var f []float32
			var fl []uint8
			var r []detour.PolyRef
			for _, p := range pts {
				f = append(f, p.Pos[:]...)
				fl = append(fl, p.Flags)
				r = append(r, p.Ref)
			}
			return f, fl, r
		}
		ss := detour.Failure
		var straight []detour.StraightPathPoint
		if len(path) > 0 {
			straight, ss = q.FindStraightPath(spos, epos, path, max, 0)
		}
		cmpStatus(t, tag+" straight", ss, w.StraightStatus)
		sp, sfl, srefs := flat(straight)
		s.cmpF(t, tag+" straight", sp, w.Straight)
		if len(sfl) == len(w.StraightFlags) {
			for i := range sfl {
				if int(sfl[i]) != w.StraightFlags[i] {
					t.Errorf("%s straight flags %v, want %v", tag, sfl, w.StraightFlags)
					break
				}
			}
		}
		cmpRefs(t, tag+" straight refs", srefs, w.StraightRefs)

		ss = detour.Failure
		straight = nil
		if len(path) > 0 {
			straight, ss = q.FindStraightPath(spos, epos, path, max, detour.StraightPathAllCrossings)
		}
		cmpStatus(t, tag+" straightAll", ss, w.StraightAllStatus)
		sp, _, _ = flat(straight)
		s.cmpF(t, tag+" straightAll", sp, w.StraightAll)

		var hit detour.RaycastHit
		rs := detour.Failure
		if sref != 0 {
			hit, rs = q.Raycast(sref, spos, epos, filter, max)
		}
		cmpStatus(t, tag+" raycast", rs, w.RayStatus)
		s.cmpF(t, tag+" rayT", []float32{hit.T}, []golden.F32{w.RayT})
		s.cmpF(t, tag+" rayNormal", hit.HitNormal[:], w.RayNormal)
		cmpRefs(t, tag+" rayPath", hit.Path, w.RayPath)

		var mpos [3]float32
		var visited []detour.PolyRef
		ms := detour.Failure
		if sref != 0 {
			mpos, visited, ms = q.MoveAlongSurface(sref, spos, epos, filter, 16)
		}
		cmpStatus(t, tag+" move", ms, w.MoveStatus)
		s.cmpF(t, tag+" movePos", mpos[:], w.MovePos)
		cmpRefs(t, tag+" moveVisited", visited, w.MoveVisited)

		var h float32
		hs := detour.Failure
		if sref != 0 {
			h, hs = q.GetPolyHeight(sref, a)
		}
		cmpStatus(t, tag+" height", hs, w.HeightStatus)
		s.cmpF(t, tag+" height", []float32{h}, []golden.F32{w.Height})

		var wd float32
		var wp, wn [3]float32
		ws := detour.Failure
		if sref != 0 {
			wd, wp, wn, ws = q.FindDistanceToWall(sref, spos, 5, filter)
		}
		cmpStatus(t, tag+" wall", ws, w.WallStatus)
		s.cmpF(t, tag+" wallDist", []float32{wd}, []golden.F32{w.WallDist})
		s.cmpF(t, tag+" wallPos", wp[:], w.WallPos)
		s.cmpF(t, tag+" wallNormal", wn[:], w.WallNormal)

		extraQueries(t, s, tag, q, filter, ext, w, sref, eref, spos, epos)
	}
}

func extraQueries(t *testing.T, s *stats, tag string, q *detour.NavMeshQuery, filter detour.QueryFilter, ext [3]float32,
	w *golden.Query, sref, eref detour.PolyRef, spos, epos [3]float32) {
	t.Helper()
	a, b := v3(w.A), v3(w.B)

	var refs, parents []detour.PolyRef
	var costs []float32
	st := detour.Failure
	if sref != 0 {
		refs, parents, costs, st = q.FindPolysAroundCircle(sref, spos, 3, filter, 64)
	}
	cmpStatus(t, tag+" circle", st, w.CircleStatus)
	cmpRefs(t, tag+" circleRefs", refs, w.CircleRefs)
	cmpRefs(t, tag+" circleParents", parents, w.CircleParents)
	s.cmpF(t, tag+" circleCosts", costs, w.CircleCosts)
	var dpath []detour.PolyRef
	st = detour.Failure
	if len(refs) > 0 {
		dpath, st = q.GetPathFromDijkstraSearch(refs[len(refs)-1], 256)
	}
	cmpStatus(t, tag+" dijkstra", st, w.DijkstraStatus)
	cmpRefs(t, tag+" dijkstraPath", dpath, w.DijkstraPath)

	refs, costs, st = nil, nil, detour.Failure
	if sref != 0 {
		shape := []float32{
			spos[0] - 1.5, spos[1], spos[2] - 1.5,
			spos[0] - 1.5, spos[1], spos[2] + 1.5,
			spos[0] + 1.5, spos[1], spos[2] + 1.5,
			spos[0] + 1.5, spos[1], spos[2] - 1.5,
		}
		refs, _, costs, st = q.FindPolysAroundShape(sref, shape, filter, 64)
	}
	cmpStatus(t, tag+" shape", st, w.ShapeStatus)
	cmpRefs(t, tag+" shapeRefs", refs, w.ShapeRefs)
	s.cmpF(t, tag+" shapeCosts", costs, w.ShapeCosts)

	refs, parents, st = nil, nil, detour.Failure
	if sref != 0 {
		refs, parents, st = q.FindLocalNeighbourhood(sref, spos, 2, filter, 32)
	}
	cmpStatus(t, tag+" local", st, w.LocalStatus)
	cmpRefs(t, tag+" localRefs", refs, w.LocalRefs)
	cmpRefs(t, tag+" localParents", parents, w.LocalParents)

	var segs []float32
	var segRefs []detour.PolyRef
	st = detour.Failure
	if sref != 0 {
		segs, segRefs, st = q.GetPolyWallSegments(sref, filter, 32, true)
	}
	cmpStatus(t, tag+" segs", st, w.SegStatus)
	s.cmpF(t, tag+" segVerts", segs, w.SegVerts)
	cmpRefs(t, tag+" segRefs", segRefs, w.SegRefs)

	qp, st := q.QueryPolygons(a, ext, filter, 64)
	cmpStatus(t, tag+" queryPolygons", st, w.QpStatus)
	cmpRefs(t, tag+" queryPolygons", qp, w.QpRefs)

	var cp, cpb [3]float32
	over := false
	cs1, cs2 := detour.Failure, detour.Failure
	if sref != 0 {
		cp, over, cs1 = q.ClosestPointOnPoly(sref, b)
		cpb, cs2 = q.ClosestPointOnPolyBoundary(sref, b)
	}
	cmpStatus(t, tag+" closestPointOnPoly", cs1, w.CppStatus)
	cmpStatus(t, tag+" closestPointOnPolyBoundary", cs2, w.CpbStatus)
	if over != (w.CppOver != 0) {
		t.Errorf("%s: posOverPoly %v, want %d", tag, over, w.CppOver)
	}
	s.cmpF(t, tag+" cppPos", cp[:], w.CppPos)
	s.cmpF(t, tag+" cpbPos", cpb[:], w.CpbPos)

	for pass := 0; pass < 2; pass++ {
		var opts uint32
		wantSt, wantIters, wantPath := w.SlicedStatus, w.SlicedIters, w.SlicedPath
		if pass == 1 {
			opts = detour.FindPathAnyAngle
			wantSt, wantIters, wantPath = w.SlicedAnyStatus, w.SlicedAnyIters, w.SlicedAnyPath
		}
		iters := 0
		st := q.InitSlicedFindPath(sref, eref, spos, epos, filter, opts)
		for st.InProgress() {
			var done int
			done, st = q.UpdateSlicedFindPath(16)
			iters += done
		}
		path, fs := q.FinalizeSlicedFindPath(256)
		ptag := fmt.Sprintf("%s sliced(%d)", tag, opts)
		cmpStatus(t, ptag, fs, wantSt)
		if iters != wantIters {
			t.Errorf("%s: %d iterations, want %d", ptag, iters, wantIters)
		}
		cmpRefs(t, ptag+" path", path, wantPath)
	}

	var hit detour.RaycastHit
	st = detour.Failure
	if sref != 0 {
		hit, st = q.RaycastWith(sref, spos, epos, filter, detour.RaycastUseCosts, 256, 0)
	}
	cmpStatus(t, tag+" raycast costs", st, w.RayCostStatus)
	s.cmpF(t, tag+" rayCostT", []float32{hit.T, hit.PathCost}, []golden.F32{w.RayCostT, w.RayCost})
	if st != detour.Failure && hit.HitEdgeIndex != w.RayCostEdge {
		t.Errorf("%s: hitEdgeIndex %d, want %d", tag, hit.HitEdgeIndex, w.RayCostEdge)
	}

	state := uint32(0)
	lcg := func() float32 {
		state = state*1664525 + 1013904223
		return float32(state>>8) * (1.0 / 16777216.0)
	}
	state = uint32(queryIndex(tag)) + 1
	rref, rpos, st := q.FindRandomPoint(filter, lcg)
	cmpStatus(t, tag+" random", st, w.RandStatus)
	if uint32(rref) != w.RandRef {
		t.Errorf("%s: random ref %d, want %d", tag, rref, w.RandRef)
	}
	s.cmpF(t, tag+" randPos", rpos[:], w.RandPos)
	rref, rpos, st = 0, [3]float32{}, detour.Failure
	if sref != 0 {
		rref, rpos, st = q.FindRandomPointAroundCircle(sref, spos, 3, filter, lcg)
	}
	cmpStatus(t, tag+" randomCircle", st, w.RandCStatus)
	if uint32(rref) != w.RandCRef {
		t.Errorf("%s: random circle ref %d, want %d", tag, rref, w.RandCRef)
	}
	s.cmpF(t, tag+" randCPos", rpos[:], w.RandCPos)
}

// queryIndex parses the query number from a "phase qN" tag.
func queryIndex(tag string) int {
	var phase string
	var k int
	fmt.Sscanf(tag, "%s q%d", &phase, &k)
	return k
}

func TestGoldens(t *testing.T) {
	for _, name := range golden.Names {
		t.Run(name, func(t *testing.T) {
			s, err := golden.Load(name)
			if err != nil {
				t.Fatal(err)
			}
			in, err := golden.LoadInput(s)
			if err != nil {
				t.Fatal(err)
			}
			nav, tiles, err := golden.BuildNavMesh(s, in)
			if err != nil {
				t.Fatal(err)
			}
			if len(tiles) != len(s.Tiles) {
				t.Fatalf("%d tiles, want %d", len(tiles), len(s.Tiles))
			}
			for i, nt := range tiles {
				size := 0
				if nt.Data != nil {
					size = nt.Data.DataSize()
				}
				if size != s.Tiles[i].NavDataSize {
					t.Errorf("tile %d,%d: navDataSize %d, want %d", s.Tiles[i].Tx, s.Tiles[i].Ty, size, s.Tiles[i].NavDataSize)
				}
			}
			q, err := detour.NewNavMeshQuery(nav, 2048)
			if err != nil {
				t.Fatal(err)
			}
			var st stats
			runQueries(t, &st, "base", q, s.Queries)
			if len(s.RemovedTile) == 2 {
				ref := nav.TileRefAt(s.RemovedTile[0], s.RemovedTile[1], 0)
				data, err := nav.RemoveTile(ref)
				if err != nil {
					t.Fatal(err)
				}
				runQueries(t, &st, "removed", q, s.QueriesRemoved)
				newRef, err := nav.AddTile(data, 0, 0)
				if err != nil {
					t.Fatal(err)
				}
				if uint32(newRef) != s.ReaddedTileRef {
					t.Errorf("re-added tile ref %d, want %d", newRef, s.ReaddedTileRef)
				}
				runQueries(t, &st, "readded", q, s.QueriesReadded)
			}
			t.Logf("%d queries, %d/%d floats bit-exact, max diff %g", st.queries, st.exactFloats, st.floats, st.maxDiff)
		})
	}
}
