package sim

import "math"

// Paged heightfield (open world P1, spec §6.3 / §16.1).
//
// Page (i, j) covers x ∈ [PageM·i, PageM·i + PageM], z ∈ [PageM·j, PageM·j + PageM] in world metres with
// PageN×PageN samples at 1 m, row-major by z (h[jj*PageN+ii] is x = PageM·i + ii, z = PageM·j + jj);
// neighbouring pages share their border samples. HeightAt clamps the point to the bounds, picks the page,
// and runs the same bilinear code as the unpaged World: the local coordinate is the global one minus the
// page offset (exact in float32), so a paged world equals one big grid with the same samples bit for bit.
// A page that is not set reads height 0.

const (
	PageM = 256       // metres per page side
	PageN = PageM + 1 // samples per page side
)

type pages struct {
	bnd    [4]float32 // x0, z0, x1, z1
	i0, j0 int        // the first page index on each axis
	ni, nj int        // pages per axis covering the bounds
	h      [][]float32
}

// NewPagedWorld returns an empty paged World over the rectangle bounds = [x0, z0, x1, z1] (world
// metres, x0 < x1, z0 < z1, x0 and z0 ≥ 0). Bodies are clamped to it and its edges are the map edge of
// the slide rule. Size, Cell, H and N are unused (Cell is 1).
func NewPagedWorld(bounds [4]float32) *World {
	pg := &pages{bnd: bounds}
	pg.i0 = int(math.Floor(float64(bounds[0] / PageM)))
	pg.j0 = int(math.Floor(float64(bounds[1] / PageM)))
	pg.ni = max(1, int(math.Ceil(float64(bounds[2]/PageM)))-pg.i0)
	pg.nj = max(1, int(math.Ceil(float64(bounds[3]/PageM)))-pg.j0)
	pg.h = make([][]float32, pg.ni*pg.nj)
	return &World{Cell: 1, pg: pg}
}

// Paged reports whether w is a paged World.
func (w *World) Paged() bool { return w.pg != nil }

// Bounds is the rectangle [x0, z0, x1, z1] bodies are clamped to: [0, 0, Size, Size] unpaged.
func (w *World) Bounds() [4]float32 {
	if w.pg != nil {
		return w.pg.bnd
	}
	return [4]float32{0, 0, w.Size, w.Size}
}

// SetPage sets (h of length PageN², kept, not copied) or clears (h == nil) page (i, j). It reports false
// (and changes nothing) for a page that does not overlap the bounds or a wrong length.
func (w *World) SetPage(i, j int, h []float32) bool {
	pg := w.pg
	if pg == nil || h != nil && len(h) != PageN*PageN {
		return false
	}
	k, ok := pg.index(i, j)
	if !ok {
		return false
	}
	pg.h[k] = h
	return true
}

// HasPage reports whether page (i, j) is set.
func (w *World) HasPage(i, j int) bool {
	if w.pg == nil {
		return false
	}
	k, ok := w.pg.index(i, j)
	return ok && w.pg.h[k] != nil
}

// HasPagesAround reports whether every page HeightAt may read for points within r of (x, z) (the
// square, clamped to the bounds) is set. Always true unpaged. The client predicts only while it is true.
func (w *World) HasPagesAround(x, z, r float32) bool {
	pg := w.pg
	if pg == nil {
		return true
	}
	if !(x == x && z == z && r >= 0) {
		return false
	}
	ia := pg.pageX(clamp(x-r, pg.bnd[0], pg.bnd[2]))
	ib := pg.pageX(clamp(x+r, pg.bnd[0], pg.bnd[2]))
	ja := pg.pageZ(clamp(z-r, pg.bnd[1], pg.bnd[3]))
	jb := pg.pageZ(clamp(z+r, pg.bnd[1], pg.bnd[3]))
	for j := ja; j <= jb; j++ {
		for i := ia; i <= ib; i++ {
			if pg.h[j*pg.ni+i] == nil {
				return false
			}
		}
	}
	return true
}

func (pg *pages) index(i, j int) (int, bool) {
	i, j = i-pg.i0, j-pg.j0
	if i < 0 || j < 0 || i >= pg.ni || j >= pg.nj {
		return 0, false
	}
	return j*pg.ni + i, true
}

// pageX is the slot (0..ni-1) of the page holding a clamped coordinate: floor(f/PageM), except that the
// far edge of the last page stays in it.
func (pg *pages) pageX(f float32) int {
	return max(0, min(pg.ni-1, int(math.Floor(float64(f/PageM)))-pg.i0))
}

func (pg *pages) pageZ(f float32) int {
	return max(0, min(pg.nj-1, int(math.Floor(float64(f/PageM)))-pg.j0))
}

func (pg *pages) heightAt(x, z float32) float32 {
	if !(x == x && z == z) { // NaN
		return 0
	}
	fx := clamp(x, pg.bnd[0], pg.bnd[2]) // Cell 1: x/Cell == x
	fz := clamp(z, pg.bnd[1], pg.bnd[3])
	si, sj := pg.pageX(fx), pg.pageZ(fz)
	h := pg.h[sj*pg.ni+si]
	if h == nil {
		return 0
	}
	// fx - PageM·i is exact: PageM·i is an integer ≤ fx < 2^24, so a multiple of fx's ulp, and the
	// difference (< 2·PageM) needs no more bits than fx has.
	lx := fx - float32((si+pg.i0)*PageM)
	lz := fz - float32((sj+pg.j0)*PageM)
	ix := min(int(lx), PageN-2) // lx >= 0, so int() == floor
	iz := min(int(lz), PageN-2)
	return bilinear(h, PageN, ix, iz, lx-float32(ix), lz-float32(iz))
}
