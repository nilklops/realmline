package recast

import "testing"

// Ported from upstream Tests/Recast/Tests_Recast.cpp (rcRasterizeTriangles).
func TestRasterizeTriangles(t *testing.T) {
	verts := []float32{
		0, 0, 0,
		1, 0, 0,
		0, 0, -1,
		0, 0, 1,
	}
	tris := []int32{0, 1, 2, 0, 3, 1}
	areas := []uint8{1, 2}
	bmin, bmax := CalcBounds(verts)
	w, h := CalcGridSize(bmin, bmax, 0.5)
	check := func(t *testing.T, hf *Heightfield) {
		t.Helper()
		has := map[[2]int]uint8{{0, 0}: 1, {0, 1}: 1, {0, 2}: 2, {0, 3}: 2, {1, 1}: 1, {1, 2}: 2}
		for z := 0; z < h; z++ {
			for x := 0; x < w; x++ {
				s := hf.Spans[x+z*w]
				area, ok := has[[2]int{x, z}]
				if !ok {
					if s != nil {
						t.Errorf("(%d,%d): unexpected span", x, z)
					}
					continue
				}
				if s == nil || s.Smin != 0 || s.Smax != 1 || s.Area != area || s.Next != nil {
					t.Errorf("(%d,%d): got %+v, want [0,1) area %d", x, z, s, area)
				}
			}
		}
	}
	t.Run("indexed", func(t *testing.T) {
		hf := NewHeightfield(w, h, bmin, bmax, 0.5, 0.5)
		RasterizeTriangles(verts, tris, areas, hf, 1)
		check(t, hf)
	})
	t.Run("soup", func(t *testing.T) {
		soup := []float32{0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 0, 1, 1, 0, 0}
		hf := NewHeightfield(w, h, bmin, bmax, 0.5, 0.5)
		RasterizeTriangleSoup(soup, areas, hf, 1)
		check(t, hf)
	})
}

func TestMarkAndClearWalkableTriangles(t *testing.T) {
	verts := []float32{0, 0, 0, 1, 0, 0, 0, 0, -1}
	walkable := []int32{0, 1, 2}
	unwalkable := []int32{0, 2, 1}
	a := []uint8{0}
	MarkWalkableTriangles(45, verts, walkable, a)
	if a[0] != WalkableArea {
		t.Errorf("walkable tri: area %d", a[0])
	}
	a[0] = 0
	MarkWalkableTriangles(45, verts, unwalkable, a)
	if a[0] != NullArea {
		t.Errorf("unwalkable tri: area %d", a[0])
	}
	a[0] = 42
	ClearUnwalkableTriangles(45, verts, unwalkable, a)
	if a[0] != NullArea {
		t.Errorf("clear unwalkable: area %d", a[0])
	}
	a[0] = 42
	ClearUnwalkableTriangles(45, verts, walkable, a)
	if a[0] != 42 {
		t.Errorf("clear walkable changed area: %d", a[0])
	}
	a[0] = 42
	ClearUnwalkableTriangles(0, verts, walkable, a)
	if a[0] != NullArea {
		t.Errorf("slope == max must be unwalkable: %d", a[0])
	}
}

func spansOf(hf *Heightfield, x, z int) [][3]int {
	var out [][3]int
	for s := hf.Spans[x+z*hf.Width]; s != nil; s = s.Next {
		out = append(out, [3]int{int(s.Smin), int(s.Smax), int(s.Area)})
	}
	return out
}

func TestAddSpanMerge(t *testing.T) {
	hf := NewHeightfield(1, 1, [3]float32{}, [3]float32{1, 1, 1}, 1, 1)
	hf.AddSpan(0, 0, 10, 20, 5, 1)
	hf.AddSpan(0, 0, 30, 40, 7, 1)
	hf.AddSpan(0, 0, 0, 5, 1, 1)
	if got := spansOf(hf, 0, 0); len(got) != 3 || got[0] != [3]int{0, 5, 1} || got[2] != [3]int{30, 40, 7} {
		t.Fatalf("sorted insert: %v", got)
	}
	// Overlaps the first two; areas merge (max) only when the tops are within the threshold.
	hf.AddSpan(0, 0, 3, 12, 9, 1)
	if got := spansOf(hf, 0, 0); len(got) != 2 || got[0] != [3]int{0, 20, 9} {
		t.Fatalf("merge: %v", got)
	}
	hf.AddSpan(0, 0, 35, 40, 2, 1)
	if got := spansOf(hf, 0, 0); got[1] != [3]int{30, 40, 7} {
		t.Fatalf("merge same top keeps max area: %v", got)
	}
	hf.AddSpan(0, 0, 50, 50, 2, 1) // empty: ignored
	if got := spansOf(hf, 0, 0); len(got) != 2 {
		t.Fatalf("empty span added: %v", got)
	}
}

// Ported in spirit from upstream Tests/Recast/Tests_RecastFilter.cpp.
func TestFilters(t *testing.T) {
	t.Run("low hanging obstacle", func(t *testing.T) {
		hf := NewHeightfield(1, 1, [3]float32{}, [3]float32{1, 1, 1}, 1, 1)
		hf.AddSpan(0, 0, 0, 10, WalkableArea, 0)
		hf.AddSpan(0, 0, 20, 22, NullArea, 0) // step of 12: too high
		hf.AddSpan(0, 0, 30, 31, NullArea, 0)
		FilterLowHangingWalkableObstacles(12, hf)
		got := spansOf(hf, 0, 0)
		if got[1][2] != int(WalkableArea) {
			t.Errorf("climbable obstacle not marked walkable: %v", got)
		}
		if got[2][2] != int(NullArea) {
			t.Errorf("consecutive obstacles must not propagate: %v", got)
		}
	})
	t.Run("ledge", func(t *testing.T) {
		hf := NewHeightfield(3, 3, [3]float32{}, [3]float32{3, 1, 3}, 1, 1)
		for z := 0; z < 3; z++ {
			for x := 0; x < 3; x++ {
				hf.AddSpan(x, z, 0, 10, WalkableArea, 0)
			}
		}
		hf.Spans[1+1*3].Smax = 30 // centre is a pillar: drop of 20 to all sides
		FilterLedgeSpans(5, 2, hf)
		if hf.Spans[1+1*3].Area != NullArea {
			t.Error("pillar top should be a ledge")
		}
		// Border cells are always ledges (out of bounds neighbour).
		if hf.Spans[0].Area != NullArea {
			t.Error("border cell should be a ledge")
		}
	})
	t.Run("low height", func(t *testing.T) {
		hf := NewHeightfield(1, 1, [3]float32{}, [3]float32{1, 1, 1}, 1, 1)
		hf.AddSpan(0, 0, 0, 10, WalkableArea, 0)
		hf.AddSpan(0, 0, 14, 20, WalkableArea, 0)
		FilterWalkableLowHeightSpans(5, hf)
		got := spansOf(hf, 0, 0)
		if got[0][2] != int(NullArea) || got[1][2] != int(WalkableArea) {
			t.Errorf("got %v", got)
		}
	})
}

func TestAddVoxelColumns(t *testing.T) {
	// 4x4 ground at height 2 with a 1x1 roof at 6..7 over (1,1).
	solid := func(x, y, z int) bool {
		if y < 2 {
			return true
		}
		return x == 1 && z == 1 && y == 6
	}
	hf := NewHeightfield(4, 4, [3]float32{}, [3]float32{4, 8, 4}, 1, 1)
	AddVoxelColumns(hf, 8, solid, nil, 0)
	if got := spansOf(hf, 1, 1); len(got) != 2 || got[0] != [3]int{0, 2, int(WalkableArea)} || got[1] != [3]int{6, 7, int(WalkableArea)} {
		t.Fatalf("column (1,1): %v", got)
	}
	if got := spansOf(hf, 3, 3); len(got) != 1 || got[0] != [3]int{0, 2, int(WalkableArea)} {
		t.Fatalf("column (3,3): %v", got)
	}
	chf, err := BuildCompactHeightfield(2, 1, hf)
	if err != nil {
		t.Fatal(err)
	}
	if chf.SpanCount != 17 {
		t.Fatalf("compact spans %d", chf.SpanCount)
	}
}
