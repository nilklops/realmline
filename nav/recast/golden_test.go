package recast_test

import (
	"math"
	"testing"

	"ryoiki/nav/internal/golden"
	"ryoiki/nav/recast"
)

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
			for i := range s.Tiles {
				want := &s.Tiles[i]
				var bmin, bmax [3]float32
				if s.Config.TileSize > 0 {
					bmin, bmax = s.TileBounds(in, want.Tx, want.Ty)
				} else {
					bmin, bmax = in.Bmin, in.Bmax
				}
				got, err := golden.BuildTile(s, in, bmin, bmax, want.Tx, want.Ty)
				if err != nil {
					t.Fatalf("tile %d,%d: %v", want.Tx, want.Ty, err)
				}
				compareTile(t, want, got)
			}
		})
	}
}

func compareTile(t *testing.T, want *golden.Tile, got *golden.TileResult) {
	t.Helper()
	tag := func() string { return "tile " + itoa(want.Tx) + "," + itoa(want.Ty) }
	for k := 0; k < 3; k++ {
		if float32(want.Bmin[k]) != got.Bmin[k] || float32(want.Bmax[k]) != got.Bmax[k] {
			t.Errorf("%s: bounds %v %v, want %v %v", tag(), got.Bmin, got.Bmax, want.Bmin, want.Bmax)
			break
		}
	}
	type pair struct {
		name      string
		got, want int
	}
	for _, p := range []pair{
		{"width", got.Width, want.Width},
		{"height", got.Height, want.Height},
		{"rawSpans", got.RawSpans, want.RawSpans},
		{"filteredSpans", got.FilteredSpans, want.FilteredSpans},
		{"chfSpans", got.ChfSpans, want.ChfSpans},
		{"walkableAfterErode", got.WalkableAfterErode, want.WalkableAfterErode},
		{"maxDistance", got.MaxDistance, want.MaxDistance},
		{"maxRegions", got.MaxRegions, want.MaxRegions},
		{"regHash", int(got.RegHash), int(want.RegHash)},
		{"distHash", int(got.DistHash), int(want.DistHash)},
		{"nconts", got.NConts, want.NConts},
		{"contVerts", got.ContVerts, want.ContVerts},
		{"contRVerts", got.ContRVerts, want.ContRVerts},
		{"contHash", int(got.ContHash), int(want.ContHash)},
		{"pmesh.nverts", got.PMesh.NVerts, want.PMesh.NVerts},
		{"pmesh.npolys", got.PMesh.NPolys, want.PMesh.NPolys},
		{"dmesh.nmeshes", got.DMesh.NMeshes, want.DMesh.NMeshes},
		{"dmesh.nverts", got.DMesh.NVerts, want.DMesh.NVerts},
		{"dmesh.ntris", got.DMesh.NTris, want.DMesh.NTris},
	} {
		if p.got != p.want {
			t.Errorf("%s: %s = %d, want %d", tag(), p.name, p.got, p.want)
		}
	}
	pm := got.PMesh
	if !eqInts(u16s(pm.Verts[:pm.NVerts*3]), want.PMesh.Verts) {
		t.Errorf("%s: poly mesh verts differ", tag())
	}
	if !eqInts(u16s(pm.Polys[:pm.NPolys*pm.Nvp*2]), want.PMesh.Polys) {
		t.Errorf("%s: poly mesh polys differ", tag())
	}
	if !eqInts(u16s(pm.Regs[:pm.NPolys]), want.PMesh.Regs) {
		t.Errorf("%s: poly mesh regs differ", tag())
	}
	areas := make([]int, pm.NPolys)
	for i := range areas {
		areas[i] = int(pm.Areas[i])
	}
	if !eqInts(areas, want.PMesh.Areas) {
		t.Errorf("%s: poly mesh areas differ", tag())
	}
	dm := got.DMesh
	if len(dm.Meshes) != len(want.DMesh.Meshes) {
		t.Errorf("%s: detail meshes len %d want %d", tag(), len(dm.Meshes), len(want.DMesh.Meshes))
	} else {
		for i := range dm.Meshes {
			if dm.Meshes[i] != want.DMesh.Meshes[i] {
				t.Errorf("%s: detail meshes differ at %d", tag(), i)
				break
			}
		}
	}
	tris := make([]int, dm.NTris*4)
	for i := range tris {
		tris[i] = int(dm.Tris[i])
	}
	if !eqInts(tris, want.DMesh.Tris) {
		t.Errorf("%s: detail tris differ", tag())
	}
	if len(dm.Verts[:dm.NVerts*3]) != len(want.DMesh.Verts) {
		t.Errorf("%s: detail verts len differ", tag())
	} else {
		maxd := 0.0
		for i, v := range want.DMesh.Verts {
			d := math.Abs(float64(dm.Verts[i]) - float64(v))
			if d > maxd {
				maxd = d
			}
		}
		if maxd != 0 {
			t.Errorf("%s: detail verts max diff %g", tag(), maxd)
		}
	}
}

func u16s(a []uint16) []int {
	out := make([]int, len(a))
	for i, v := range a {
		out[i] = int(v)
	}
	return out
}

func eqInts(a, b []int) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func itoa(i int) string {
	if i < 0 {
		return "-" + itoa(-i)
	}
	if i < 10 {
		return string(rune('0' + i))
	}
	return itoa(i/10) + string(rune('0'+i%10))
}

var _ = recast.WalkableArea
