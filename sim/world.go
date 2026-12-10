package sim

import (
	"math"
	"slices"
)

// World is the static collision geometry: a heightmap plus axis-aligned boxes
// (buildings, bridges, walls).
//
// The heightmap has N×N samples, sample (i, j) at x = i*Cell, z = j*Cell,
// stored row-major by z: H[j*N+i]. Size is the playable square [0, Size] on
// X and Z; bodies are clamped to it.
//
// A paged World (NewPagedWorld, open world P1) has no H: its heights live in 256 m pages of
// PageN×PageN samples at 1 m (SetPage), and Bounds replaces [0, Size] for clamping. The unpaged
// path is unchanged bit for bit.
type World struct {
	Size  float32
	Cell  float32
	H     []float32
	N     int
	Boxes []Box
	pg    *pages // nil: unpaged
	// near is a broad phase over Boxes, built by SetBoxes (M11: the war maps' dressing adds hundreds of
	// boxes). It only skips boxes that cannot overlap a query circle, and visits the rest in index order,
	// so every result is the same as scanning all of Boxes. A World whose Boxes were assigned directly
	// (not through SetBoxes) scans them all.
	near boxGrid
}

// boxGrid buckets box indices by the cells of a square grid that their XZ rectangle, grown by
// boxGridMargin, touches. A query circle (radius <= boxGridMargin) centred in a cell can only overlap
// the boxes of that cell.
type boxGrid struct {
	n      int     // len(Boxes) at build
	first  *Box    // &Boxes[0] at build
	ox, oz float32 // the grid's origin (0, 0 unpaged; the bounds' corner paged)
	nx, nz int
	start  []int32 // bucket k is idx[start[k]:start[k+1]]
	idx    []int32
}

const (
	boxGridCell   = float32(8)
	boxGridMargin = float32(1.5)
	boxGridMin    = 24 // fewer boxes: scanning them all is as fast
)

func (w *World) buildNear() {
	g := &w.near
	g.n, g.first = 0, nil
	bd := w.Bounds()
	ox, oz := bd[0], bd[1]
	ex, ez := bd[2]-ox, bd[3]-oz
	if len(w.Boxes) < boxGridMin || !(ex > 0 && ez > 0) {
		return
	}
	nx := int(math.Ceil(float64(ex/boxGridCell))) + 1
	nz := int(math.Ceil(float64(ez/boxGridCell))) + 1
	cellOf := func(v, o float32, n int) int {
		k := int(math.Floor(float64((v - o) / boxGridCell)))
		return max(0, min(n-1, k))
	}
	count := make([]int32, nx*nz+1)
	span := func(b *Box) (i0, i1, j0, j1 int) {
		return cellOf(b.Min[0]-boxGridMargin, ox, nx), cellOf(b.Max[0]+boxGridMargin, ox, nx),
			cellOf(b.Min[2]-boxGridMargin, oz, nz), cellOf(b.Max[2]+boxGridMargin, oz, nz)
	}
	for k := range w.Boxes {
		i0, i1, j0, j1 := span(&w.Boxes[k])
		for j := j0; j <= j1; j++ {
			for i := i0; i <= i1; i++ {
				count[j*nx+i+1]++
			}
		}
	}
	for k := 1; k < len(count); k++ {
		count[k] += count[k-1]
	}
	idx := make([]int32, count[len(count)-1])
	fill := append([]int32(nil), count[:nx*nz]...)
	for k := range w.Boxes { // ascending k: every bucket lists its boxes in index order
		i0, i1, j0, j1 := span(&w.Boxes[k])
		for j := j0; j <= j1; j++ {
			for i := i0; i <= i1; i++ {
				c := j*nx + i
				idx[fill[c]] = int32(k)
				fill[c]++
			}
		}
	}
	g.ox, g.oz, g.nx, g.nz, g.start, g.idx = ox, oz, nx, nz, count, idx
	g.n, g.first = len(w.Boxes), &w.Boxes[0]
}

// boxesNear returns the indices of the boxes that may overlap the circle (x, z, r), in ascending order,
// or all=true when every box must be scanned (no broad phase, or r too large).
func (w *World) boxesNear(x, z, r float32) (cand []int32, all bool) {
	g := &w.near
	if g.n == 0 || g.n != len(w.Boxes) || g.first != &w.Boxes[0] || r > boxGridMargin {
		return nil, true
	}
	fi, fj := (x-g.ox)/boxGridCell, (z-g.oz)/boxGridCell // x - 0 == x: the unpaged grid is unchanged
	if !(fi >= 0 && fj >= 0) {                           // also NaN
		return nil, true
	}
	i, j := int(fi), int(fj)
	if i >= g.nx || j >= g.nz {
		return nil, true
	}
	c := j*g.nx + i
	return g.idx[g.start[c]:g.start[c+1]], false
}

// BoxesInRect appends to dst the indices of the boxes whose XZ rectangle may overlap the rectangle
// [x0, x1] × [z0, z1]: a superset of those that do, ascending, each once (every box when there is no
// broad phase). Callers filter exactly; the order keeps results equal to a scan of Boxes.
func (w *World) BoxesInRect(dst []int32, x0, z0, x1, z1 float32) []int32 {
	g := &w.near
	if g.n == 0 || g.n != len(w.Boxes) || g.first != &w.Boxes[0] || !(x0 <= x1 && z0 <= z1) {
		for k := range w.Boxes {
			dst = append(dst, int32(k))
		}
		return dst
	}
	cell := func(v, o float32, n int) int {
		k := int(math.Floor(float64((v - o) / boxGridCell)))
		return max(0, min(n-1, k))
	}
	i0, i1 := cell(x0, g.ox, g.nx), cell(x1, g.ox, g.nx)
	j0, j1 := cell(z0, g.oz, g.nz), cell(z1, g.oz, g.nz)
	n0 := len(dst)
	for j := j0; j <= j1; j++ {
		for i := i0; i <= i1; i++ {
			c := j*g.nx + i
			dst = append(dst, g.idx[g.start[c]:g.start[c+1]]...)
		}
	}
	out := dst[n0:]
	slices.Sort(out)
	return append(dst[:n0], slices.Compact(out)...)
}

// Box is a solid axis-aligned box. Min/Max are [x, y, z] in metres.
type Box struct {
	Min, Max [3]float32
	ID       uint32
}

// SetBoxes replaces the box set (buildings added or removed). The slice is
// copied so the caller may reuse it.
func (w *World) SetBoxes(b []Box) {
	w.Boxes = append(w.Boxes[:0], b...)
	w.buildNear()
}

// HeightAt returns the bilinearly interpolated terrain height at (x, z).
// Positions outside the heightmap use the nearest edge.
func (w *World) HeightAt(x, z float32) float32 {
	if w.pg != nil {
		return w.pg.heightAt(x, z)
	}
	n := w.N
	if n < 1 || len(w.H) < n*n || w.Cell <= 0 {
		return 0
	}
	if n == 1 {
		return w.H[0]
	}
	last := float32(n - 1)
	fx := clamp(x/w.Cell, 0, last)
	fz := clamp(z/w.Cell, 0, last)
	ix := min(int(fx), n-2) // fx >= 0, so int() == floor
	iz := min(int(fz), n-2)
	return bilinear(w.H, n, ix, iz, fx-float32(ix), fz-float32(iz))
}

// bilinear interpolates the cell (ix, iz) of the n-wide sample grid h at (tx, tz) ∈ [0, 1]².
func bilinear(h []float32, n, ix, iz int, tx, tz float32) float32 {
	h00, h10 := h[iz*n+ix], h[iz*n+ix+1]
	h01, h11 := h[(iz+1)*n+ix], h[(iz+1)*n+ix+1]
	a := lerp(h00, h10, tx)
	b := lerp(h01, h11, tx)
	return lerp(a, b, tz)
}

// lerp rounds the product before the add so no platform fuses it into an FMA
// (an explicit float32 conversion forbids fusion per the Go spec).
func lerp(a, b, t float32) float32 { return a + float32((b-a)*t) }

func clamp(v, lo, hi float32) float32 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// overlapXZ reports whether a vertical cylinder of radius r at (x, z)
// intersects the box's XZ rectangle (touching does not count).
func (bx *Box) overlapXZ(x, z, r float32) bool {
	dx := x - clamp(x, bx.Min[0], bx.Max[0])
	dz := z - clamp(z, bx.Min[2], bx.Max[2])
	return float32(dx*dx)+float32(dz*dz) < float32(r*r)
}

func sincos(a float32) (float32, float32) {
	s, c := math.Sincos(float64(a))
	return float32(s), float32(c)
}

func sqrt32(v float32) float32 { return float32(math.Sqrt(float64(v))) }

func atan2(y, x float32) float32 { return float32(math.Atan2(float64(y), float64(x))) }

const (
	pi32    = float32(math.Pi)
	twoPi32 = float32(2 * math.Pi)
)

// wrapPi maps an angle into (-π, π] (finite input).
func wrapPi(a float32) float32 {
	if !finite(a) {
		return 0
	}
	if a > 4*pi32 || a < -4*pi32 {
		a = float32(math.Remainder(float64(a), 2*math.Pi))
	}
	for a > pi32 {
		a -= twoPi32
	}
	for a <= -pi32 {
		a += twoPi32
	}
	return a
}

// orOne reads a 0 multiplier as 1.
func orOne(v float32) float32 {
	if v == 0 {
		return 1
	}
	return v
}
