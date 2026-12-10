package detour

import (
	"testing"
)

func TestStatus(t *testing.T) {
	s := Success | PartialResult
	if !s.Succeeded() || s.Failed() || !s.Detail(PartialResult) || s.Err() != nil {
		t.Fatalf("bad success status %v", s)
	}
	f := Failure | InvalidParam
	if f.Succeeded() || !f.Failed() || f.Err() == nil {
		t.Fatalf("bad failure status %v", f)
	}
	if got := f.Error(); got != "detour: failure, invalid param" {
		t.Fatalf("Error() = %q", got)
	}
}

func TestBitHelpers(t *testing.T) {
	for _, c := range []struct{ v, pow2, log2 uint32 }{
		{1, 1, 0}, {2, 2, 1}, {3, 4, 1}, {64, 64, 6}, {4096, 4096, 12}, {5000, 8192, 12},
	} {
		if got := nextPow2(c.v); got != c.pow2 {
			t.Errorf("nextPow2(%d) = %d, want %d", c.v, got, c.pow2)
		}
		if got := ilog2(c.v); got != c.log2 {
			t.Errorf("ilog2(%d) = %d, want %d", c.v, got, c.log2)
		}
	}
	if align4(5) != 8 || align4(8) != 8 || oppositeTile(1) != 5 || oppositeTile(6) != 2 {
		t.Fatal("align4/oppositeTile")
	}
}

func TestNodePoolAndQueue(t *testing.T) {
	p := NewNodePool(8, 4)
	a := p.GetNode(100, 0)
	b := p.GetNode(100, 1)
	if a == b || p.GetNode(100, 0) != a || p.FindNode(100, 1) != b || p.FindNode(5, 0) != nil {
		t.Fatal("node lookup")
	}
	if len(p.FindNodes(100, 4)) != 2 {
		t.Fatal("FindNodes")
	}
	if p.NodeAtIdx(p.NodeIdx(b)) != b || p.NodeIdx(nil) != 0 || p.NodeAtIdx(0) != nil {
		t.Fatal("node index")
	}
	for i := 0; i < 6; i++ {
		p.GetNode(PolyRef(i), 0)
	}
	if p.GetNode(999, 0) != nil {
		t.Fatal("pool should be full")
	}
	p.Clear()
	if p.NodeCount() != 0 || p.FindNode(100, 0) != nil {
		t.Fatal("clear")
	}

	q := NewNodeQueue(16)
	totals := []float32{5, 3, 9, 1, 7, 2, 8}
	nodes := make([]Node, len(totals))
	for i, v := range totals {
		nodes[i].Total = v
		q.Push(&nodes[i])
	}
	nodes[2].Total = 0 // 9 -> 0
	q.Modify(&nodes[2])
	want := []float32{0, 1, 2, 3, 5, 7, 8}
	for _, w := range want {
		if q.Empty() || q.Pop().Total != w {
			t.Fatalf("queue order, want %v", w)
		}
	}
	if !q.Empty() {
		t.Fatal("queue not empty")
	}
}

// quad returns create params for a w×w square (in cells) at tile (tx, ty)
// with portals on the sides that have a neighbour tile.
func quad(tx, ty int, cs float32, w uint16, portals bool) *NavMeshCreateParams {
	ext := func(dir uint16) uint16 {
		if portals {
			return 0x8000 | dir
		}
		return 0x8000 | 0xf
	}
	ox := float32(tx) * float32(w) * cs
	oz := float32(ty) * float32(w) * cs
	// Winding as in Recast output: (0,0) (0,w) (w,w) (w,0).
	// Edge k goes from vert k to vert k+1: x- side, z+ side, x+ side, z- side.
	return &NavMeshCreateParams{
		Verts:     []uint16{0, 0, 0, 0, 0, w, w, 0, w, w, 0, 0},
		VertCount: 4,
		Polys:     []uint16{0, 1, 2, 3, 0xffff, 0xffff, ext(0), ext(1), ext(2), ext(3), 0xffff, 0xffff},
		PolyFlags: []uint16{1},
		PolyAreas: []uint8{63},
		PolyCount: 1,
		Nvp:       6,
		TileX:     tx, TileY: ty,
		Bmin:           [3]float32{ox, 0, oz},
		Bmax:           [3]float32{ox + float32(w)*cs, 1, oz + float32(w)*cs},
		WalkableHeight: 2, WalkableRadius: 0.5, WalkableClimb: 0.5,
		Cs: cs, Ch: 0.2,
		BuildBvTree: true,
	}
}

func TestTiledNavMeshAddRemove(t *testing.T) {
	const cs, w = 0.5, 10
	nav, err := NewNavMesh(&NavMeshParams{TileWidth: cs * w, TileHeight: cs * w, MaxTiles: 16, MaxPolys: 16})
	if err != nil {
		t.Fatal(err)
	}
	var refs []TileRef
	for ty := 0; ty < 2; ty++ {
		for tx := 0; tx < 2; tx++ {
			d, err := CreateNavMeshData(quad(tx, ty, cs, w, true))
			if err != nil {
				t.Fatal(err)
			}
			if d.Header.PolyCount != 1 || d.Header.MaxLinkCount != 4+4*2 || d.Header.BvNodeCount != 2 {
				t.Fatalf("header %+v", d.Header)
			}
			ref, err := nav.AddTile(d, 0, 0)
			if err != nil {
				t.Fatal(err)
			}
			refs = append(refs, ref)
		}
	}
	// Adding to an occupied location fails.
	d, _ := CreateNavMeshData(quad(0, 0, cs, w, true))
	if _, err := nav.AddTile(d, 0, 0); err == nil || err.(Status)&AlreadyOccupied == 0 {
		t.Fatalf("AddTile on occupied location: %v", err)
	}

	countLinks := func(ref TileRef) int {
		tile := nav.TileByRef(ref)
		n := 0
		for l := tile.Polys[0].FirstLink; l != NullLink; l = tile.Links[l].Next {
			n++
		}
		return n
	}
	// Each quad touches two neighbours along full edges.
	for _, r := range refs {
		if n := countLinks(r); n != 2 {
			t.Fatalf("tile %d has %d links, want 2", r, n)
		}
	}

	// Remove tile (1,0): its neighbours lose a link and its ref goes stale.
	data, err := nav.RemoveTile(refs[1])
	if err != nil {
		t.Fatal(err)
	}
	if nav.TileByRef(refs[1]) != nil || nav.TileAt(1, 0, 0) != nil {
		t.Fatal("removed tile still reachable")
	}
	if countLinks(refs[0]) != 1 || countLinks(refs[3]) != 1 || countLinks(refs[2]) != 2 {
		t.Fatal("links not removed")
	}
	if _, err := nav.RemoveTile(refs[1]); err == nil {
		t.Fatal("removing a stale ref should fail")
	}

	// Re-add at the old ref: same index and salt.
	ref, err := nav.AddTile(data, 0, refs[1])
	if err != nil {
		t.Fatal(err)
	}
	if ref != refs[1] || countLinks(refs[0]) != 2 || countLinks(ref) != 2 {
		t.Fatalf("re-add: ref %d (want %d)", ref, refs[1])
	}

	// Re-add without lastRef after another removal: new salt.
	data, _ = nav.RemoveTile(ref)
	ref2, err := nav.AddTile(data, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if ref2 == ref || nav.DecodePolyIDTile(PolyRef(ref2)) != nav.DecodePolyIDTile(PolyRef(ref)) {
		t.Fatalf("salt not bumped: %d vs %d", ref2, ref)
	}

	// Poly flags and areas.
	pref := nav.PolyRefBase(nav.TileByRef(ref2))
	if err := nav.SetPolyFlags(pref, 7); err != nil {
		t.Fatal(err)
	}
	if f, _ := nav.PolyFlags(pref); f != 7 {
		t.Fatal("poly flags")
	}
	if err := nav.SetPolyArea(pref, 5); err != nil {
		t.Fatal(err)
	}
	if a, _ := nav.PolyArea(pref); a != 5 {
		t.Fatal("poly area")
	}
	st := nav.StoreTileState(nav.TileByRef(ref2))
	nav.SetPolyFlags(pref, 1)
	if err := nav.RestoreTileState(nav.TileByRef(ref2), st); err != nil {
		t.Fatal(err)
	}
	if f, _ := nav.PolyFlags(pref); f != 7 {
		t.Fatal("restore tile state")
	}
	if nav.IsValidPolyRef(PolyRef(refs[1])) || !nav.IsValidPolyRef(pref) {
		t.Fatal("IsValidPolyRef")
	}
}

func TestBVTree(t *testing.T) {
	// A strip of 8 quads along x: the BV tree must index every poly once.
	const n = 8
	p := &NavMeshCreateParams{Nvp: 6, Cs: 1, Ch: 1, BuildBvTree: true, Bmax: [3]float32{n, 1, 1}}
	for i := 0; i <= n; i++ {
		p.Verts = append(p.Verts, uint16(i), 0, 0, uint16(i), 0, 1)
	}
	p.VertCount = len(p.Verts) / 3
	for i := 0; i < n; i++ {
		a, b := uint16(2*i), uint16(2*i+2)
		p.Polys = append(p.Polys, a, a+1, b+1, b, 0xffff, 0xffff, 0x800f, 0x800f, 0x800f, 0x800f, 0xffff, 0xffff)
		p.PolyFlags = append(p.PolyFlags, 1)
		p.PolyAreas = append(p.PolyAreas, 63)
	}
	p.PolyCount = n
	d, err := CreateNavMeshData(p)
	if err != nil {
		t.Fatal(err)
	}
	seen := map[int32]bool{}
	for _, node := range d.BVTree[:2*n-1] {
		if node.I >= 0 {
			if seen[node.I] {
				t.Fatalf("poly %d twice", node.I)
			}
			seen[node.I] = true
		}
	}
	if len(seen) != n || d.BVTree[0].I != -(2*n-1) {
		t.Fatalf("bv tree: %d leaves, root escape %d", len(seen), d.BVTree[0].I)
	}
	// Without detail meshes CreateNavMeshData triangulates the polys.
	if d.Header.DetailTriCount != 2*n || d.DetailMeshes[3].TriCount != 2 {
		t.Fatalf("detail tris %d", d.Header.DetailTriCount)
	}
}
