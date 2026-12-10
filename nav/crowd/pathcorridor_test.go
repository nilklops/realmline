package crowd_test

import (
	"slices"
	"testing"

	"ryoiki/nav/crowd"
	"ryoiki/nav/detour"
)

func refs(a ...int) []detour.PolyRef {
	r := make([]detour.PolyRef, len(a))
	for i, v := range a {
		r[i] = detour.PolyRef(v)
	}
	return r
}

func TestMergeCorridor(t *testing.T) {
	buf := func(maxPath int, a ...int) []detour.PolyRef {
		b := make([]detour.PolyRef, maxPath)
		copy(b, refs(a...))
		return b
	}
	tests := []struct {
		name    string
		merge   func([]detour.PolyRef, int, []detour.PolyRef) int
		path    []int
		maxPath int
		visited []int
		want    []int
	}{
		// Moved from 1 over 2 into 3: the corridor now starts at 3.
		{"start moved forward", crowd.MergeCorridorStartMoved, []int{1, 2, 3, 4}, 8, []int{1, 2, 3}, []int{3, 4}},
		// Moved backwards out of the corridor into 9.
		{"start moved off", crowd.MergeCorridorStartMoved, []int{1, 2, 3}, 8, []int{1, 9}, []int{9, 1, 2, 3}},
		{"start moved, no common", crowd.MergeCorridorStartMoved, []int{1, 2}, 8, []int{7, 8}, []int{1, 2}},
		{"start moved, full", crowd.MergeCorridorStartMoved, []int{1, 2, 3, 4}, 4, []int{1, 9}, []int{9, 1, 2, 3}},
		// Target moved from 4 into 5 and 6.
		{"end moved", crowd.MergeCorridorEndMoved, []int{1, 2, 3, 4}, 8, []int{4, 5, 6}, []int{1, 2, 3, 4, 5, 6}},
		{"end moved back", crowd.MergeCorridorEndMoved, []int{1, 2, 3, 4}, 8, []int{4, 3}, []int{1, 2, 3}},
		{"end moved, full", crowd.MergeCorridorEndMoved, []int{1, 2, 3, 4}, 5, []int{4, 5, 6}, []int{1, 2, 3, 4, 5}},
		{"end moved, no common", crowd.MergeCorridorEndMoved, []int{1, 2}, 8, []int{7}, []int{1, 2}},
		// Raycast 1 -> 7 -> 3 replaces 1, 2.
		{"shortcut", crowd.MergeCorridorStartShortcut, []int{1, 2, 3, 4}, 8, []int{1, 7, 3}, []int{1, 7, 3, 4}},
		{"shortcut longer", crowd.MergeCorridorStartShortcut, []int{1, 2, 3, 4}, 8, []int{1, 7, 8, 4}, []int{1, 7, 8, 4}},
		{"shortcut at start", crowd.MergeCorridorStartShortcut, []int{1, 2, 3}, 8, []int{1}, []int{1, 2, 3}},
		{"shortcut, no common", crowd.MergeCorridorStartShortcut, []int{1, 2, 3}, 8, []int{5, 6}, []int{1, 2, 3}},
	}
	for _, tc := range tests {
		b := buf(tc.maxPath, tc.path...)
		n := tc.merge(b, len(tc.path), refs(tc.visited...))
		if !slices.Equal(b[:n], refs(tc.want...)) {
			t.Errorf("%s: %v, want %v", tc.name, b[:n], tc.want)
		}
	}
}

func newCorridor(t *testing.T, e *navEnv, from, to [3]float32) (*crowd.PathCorridor, []detour.PolyRef, [3]float32, [3]float32) {
	sref, spos := e.nearest(t, from)
	eref, epos := e.nearest(t, to)
	path, st := e.q.FindPath(sref, eref, spos, epos, e.filter, 256)
	if st.Failed() || st.Detail(detour.PartialResult) {
		t.Fatalf("findPath: %v", st)
	}
	c := crowd.NewPathCorridor(256)
	c.Reset(sref, spos)
	c.SetCorridor(epos, path)
	return c, path, spos, epos
}

func TestPathCorridorCorners(t *testing.T) {
	e := newNavEnv(t)
	c, path, spos, epos := newCorridor(t, e, [3]float32{4, 0.25, 12}, [3]float32{12, 0.25, 12})
	if c.Pos() != spos || c.Target() != epos || !slices.Equal(c.Path(), path) || c.PathCount() != len(path) {
		t.Fatal("corridor not set")
	}
	if c.FirstPoly() != path[0] || c.LastPoly() != path[len(path)-1] {
		t.Error("first/last poly")
	}

	corners := make([]detour.StraightPathPoint, 4)
	n := c.FindCorners(corners, e.q, e.filter)
	want, _ := e.q.FindStraightPath(spos, epos, path, 4, 0)
	// The start point is pruned (it is at the position).
	if n != len(want)-1 || n == 0 {
		t.Fatalf("%d corners, want %d", n, len(want)-1)
	}
	for i := 0; i < n; i++ {
		if corners[i] != want[i+1] {
			t.Errorf("corner %d: %v, want %v", i, corners[i], want[i+1])
		}
	}
	// The path goes around the wall through the gap at z < 2.
	if corners[0].Pos[2] > 2.5 {
		t.Errorf("first corner %v should be at the gap", corners[0].Pos)
	}

	// Walk to the first corner in small steps.
	for i := 0; i < 200; i++ {
		n = c.FindCorners(corners, e.q, e.filter)
		if n == 0 {
			t.Fatal("no corners")
		}
		p := c.Pos()
		d := [3]float32{corners[0].Pos[0] - p[0], 0, corners[0].Pos[2] - p[2]}
		if d[0]*d[0]+d[2]*d[2] < 0.01 {
			break
		}
		step := float32(0.2)
		l := sqrt32(d[0]*d[0] + d[2]*d[2])
		if l < step {
			step = l
		}
		np := [3]float32{p[0] + d[0]/l*step, p[1], p[2] + d[2]/l*step}
		if !c.MovePosition(np, e.q, e.filter) {
			t.Fatal("move failed")
		}
	}
	if c.PathCount() >= len(path) {
		t.Errorf("corridor did not shrink: %d polys", c.PathCount())
	}
	if c.LastPoly() != path[len(path)-1] {
		t.Error("target poly changed")
	}
	if !c.IsValid(10, e.q, e.filter) {
		t.Error("corridor not valid")
	}

	// Moving into the wall keeps the position on the navmesh.
	before := c.Pos()
	c.MovePosition([3]float32{before[0] + 5, before[1], before[2] + 20}, e.q, e.filter)
	if p := c.Pos(); p[0] > 8 && p[2] > 2 {
		t.Errorf("moved through the wall to %v", p)
	}
}

func sqrt32(x float32) float32 {
	z := x
	for i := 0; i < 30; i++ {
		z = (z + x/z) / 2
	}
	return z
}

func TestPathCorridorOptimize(t *testing.T) {
	e := newNavEnv(t)
	// A path around the wall, through the gap.
	c, _, _, _ := newCorridor(t, e, [3]float32{2, 0.25, 12}, [3]float32{14, 0.25, 1})

	// Visibility: a corner far away that is directly visible shortcuts
	// the start of the corridor.
	c2, path, spos, _ := newCorridor(t, e, [3]float32{1, 0.25, 15}, [3]float32{6, 0.25, 1})
	n0 := c2.PathCount()
	c2.OptimizePathVisibility([3]float32{6, 0.25, 1}, 30, e.q, e.filter)
	if c2.PathCount() > n0 || c2.FirstPoly() != path[0] || c2.Pos() != spos {
		t.Errorf("visibility: %d -> %d polys", n0, c2.PathCount())
	}

	// Topology: replace the corridor by a long winding one and let the
	// local search fix its start.
	if c.PathCount() < 3 {
		t.Skip("path too short")
	}
	before := c.PathCount()
	if ok := c.OptimizePathTopology(e.q, e.filter); !ok {
		t.Error("topology optimization did not run")
	}
	if c.PathCount() > before {
		t.Errorf("topology: %d -> %d polys", before, c.PathCount())
	}
	short := crowd.NewPathCorridor(8)
	r, p := e.nearest(t, [3]float32{2, 0.25, 12})
	short.Reset(r, p)
	if short.OptimizePathTopology(e.q, e.filter) {
		t.Error("optimizing a 1-poly corridor")
	}
}

func TestPathCorridorTarget(t *testing.T) {
	e := newNavEnv(t)
	c, path, _, epos := newCorridor(t, e, [3]float32{2, 0.25, 2}, [3]float32{6, 0.25, 6})
	// Move the target a little; it stays on the navmesh at the new spot.
	np := [3]float32{epos[0] + 1, epos[1], epos[2] + 1}
	if !c.MoveTargetPosition(np, e.q, e.filter) {
		t.Fatal("move target failed")
	}
	if tg := c.Target(); tg[0] != np[0] || tg[2] != np[2] {
		t.Errorf("target %v, want %v", tg, np)
	}
	if c.FirstPoly() != path[0] {
		t.Error("start changed")
	}
	ref, _, _, _ := e.q.FindNearestPoly(np, [3]float32{1, 2, 1}, e.filter)
	if c.LastPoly() != ref {
		t.Errorf("last poly %d, want %d", c.LastPoly(), ref)
	}
}

func TestPathCorridorFixAndTrim(t *testing.T) {
	e := newNavEnv(t)
	c, path, _, _ := newCorridor(t, e, [3]float32{4, 0.25, 12}, [3]float32{12, 0.25, 12})
	if len(path) < 4 {
		t.Fatalf("path too short: %v", path)
	}
	safeRef, safePos := e.nearest(t, [3]float32{3, 0.25, 12})

	// FixPathStart puts the safe poly first and a 0 after it.
	c.FixPathStart(safeRef, safePos)
	if c.Pos() != safePos || c.Path()[0] != safeRef || c.Path()[1] != 0 || c.PathCount() != len(path) {
		t.Errorf("fixPathStart: %v", c.Path())
	}
	// Short paths are padded to 3.
	s := crowd.NewPathCorridor(8)
	s.Reset(path[0], safePos)
	s.FixPathStart(safeRef, safePos)
	if !slices.Equal(s.Path(), []detour.PolyRef{safeRef, 0, path[0]}) {
		t.Errorf("fixPathStart short: %v", s.Path())
	}

	// TrimInvalidPath keeps the valid start of the path.
	c.SetCorridor(c.Target(), path)
	if !c.IsValid(len(path), e.q, e.filter) {
		t.Fatal("path invalid")
	}
	e.nav.SetPolyFlags(path[2], 0)
	if c.IsValid(len(path), e.q, e.filter) {
		t.Error("path with a disabled poly is valid")
	}
	if !c.IsValid(2, e.q, e.filter) {
		t.Error("look-ahead of 2 should not see the disabled poly")
	}
	c.TrimInvalidPath(safeRef, safePos, e.q, e.filter)
	if !slices.Equal(c.Path(), path[:2]) {
		t.Errorf("trimmed path %v, want %v", c.Path(), path[:2])
	}
	// The target is clamped to the last remaining poly.
	cp, _ := e.q.ClosestPointOnPolyBoundary(path[1], c.Target())
	if cp != c.Target() {
		t.Errorf("target %v not on poly %d", c.Target(), path[1])
	}
	// A bad first poly resets the corridor to the safe values.
	e.nav.SetPolyFlags(path[0], 0)
	c.TrimInvalidPath(safeRef, safePos, e.q, e.filter)
	if !slices.Equal(c.Path(), []detour.PolyRef{safeRef}) || c.Pos() != safePos {
		t.Errorf("reset path %v at %v", c.Path(), c.Pos())
	}
}
