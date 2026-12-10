// Ported from recastnavigation Detour/Include/DetourCommon.h, Detour/Source/DetourCommon.cpp,
// Detour/Include/DetourMath.h and Detour/Include/DetourStatus.h.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port.

// Package detour is a Go port of the Detour part of recastnavigation: a tiled
// navigation mesh (NavMesh), tile data creation from Recast output
// (CreateNavMeshData) and path queries (NavMeshQuery). Algorithms, constants
// and float32 arithmetic follow upstream so results can be compared with the
// C++ library.
package detour

import (
	"fmt"
	"math"
	"strings"
)

// Status mirrors dtStatus: high bits say failure/success/in progress, low
// bits carry details (for example PartialResult on a successful findPath).
// A failed Status is also an error; use Err to get a nil error on success.
type Status uint32

const (
	Failure    Status = 1 << 31 // DT_FAILURE
	Success    Status = 1 << 30 // DT_SUCCESS
	InProgress Status = 1 << 29 // DT_IN_PROGRESS

	StatusDetailMask Status = 0x0ffffff // DT_STATUS_DETAIL_MASK

	WrongMagic      Status = 1 << 0 // DT_WRONG_MAGIC
	WrongVersion    Status = 1 << 1 // DT_WRONG_VERSION
	OutOfMemory     Status = 1 << 2 // DT_OUT_OF_MEMORY
	InvalidParam    Status = 1 << 3 // DT_INVALID_PARAM
	BufferTooSmall  Status = 1 << 4 // DT_BUFFER_TOO_SMALL
	OutOfNodes      Status = 1 << 5 // DT_OUT_OF_NODES
	PartialResult   Status = 1 << 6 // DT_PARTIAL_RESULT
	AlreadyOccupied Status = 1 << 7 // DT_ALREADY_OCCUPIED
)

// Succeeded reports whether the success bit is set (dtStatusSucceed).
func (s Status) Succeeded() bool { return s&Success != 0 }

// Failed reports whether the failure bit is set (dtStatusFailed).
func (s Status) Failed() bool { return s&Failure != 0 }

// InProgress reports whether the in-progress bit is set (dtStatusInProgress).
func (s Status) InProgress() bool { return s&InProgress != 0 }

// Detail reports whether any of the detail bits in d are set (dtStatusDetail).
func (s Status) Detail(d Status) bool { return s&d != 0 }

// Err returns s as an error if it failed, nil otherwise.
func (s Status) Err() error {
	if s.Failed() {
		return s
	}
	return nil
}

func (s Status) Error() string { return "detour: " + s.String() }

func (s Status) String() string {
	var parts []string
	if s&Failure != 0 {
		parts = append(parts, "failure")
	}
	if s&Success != 0 {
		parts = append(parts, "success")
	}
	if s&InProgress != 0 {
		parts = append(parts, "in progress")
	}
	names := []string{"wrong magic", "wrong version", "out of memory", "invalid param",
		"buffer too small", "out of nodes", "partial result", "already occupied"}
	for i, n := range names {
		if s&(1<<i) != 0 {
			parts = append(parts, n)
		}
	}
	if len(parts) == 0 {
		return fmt.Sprintf("status(%#x)", uint32(s))
	}
	return strings.Join(parts, ", ")
}

// --- math (DetourMath.h) ---

func sqrtf(x float32) float32  { return float32(math.Sqrt(float64(x))) }
func floorf(x float32) float32 { return float32(math.Floor(float64(x))) }
func ceilf(x float32) float32  { return float32(math.Ceil(float64(x))) }

// roundf rounds half away from zero, like C roundf.
func roundf(x float32) float32 { return float32(math.Round(float64(x))) }

func isfinite(x float32) bool { return !math.IsInf(float64(x), 0) && !math.IsNaN(float64(x)) }

const fltMax float32 = math.MaxFloat32

func fabsf(a float32) float32 {
	if a < 0 {
		return -a
	}
	return a
}

func fminf(a, b float32) float32 {
	if a < b {
		return a
	}
	return b
}

func fmaxf(a, b float32) float32 {
	if a > b {
		return a
	}
	return b
}

func fclamp(v, mn, mx float32) float32 {
	if v < mn {
		return mn
	}
	if v > mx {
		return mx
	}
	return v
}

func iclamp(v, mn, mx int) int {
	if v < mn {
		return mn
	}
	if v > mx {
		return mx
	}
	return v
}

func sqr(a float32) float32 { return a * a }

// --- vectors (3 floats in a slice) ---

func vcross(dest, v1, v2 []float32) {
	dest[0] = v1[1]*v2[2] - v1[2]*v2[1]
	dest[1] = v1[2]*v2[0] - v1[0]*v2[2]
	dest[2] = v1[0]*v2[1] - v1[1]*v2[0]
}

func vdot(v1, v2 []float32) float32 { return v1[0]*v2[0] + v1[1]*v2[1] + v1[2]*v2[2] }

func vmad(dest, v1, v2 []float32, s float32) {
	dest[0] = v1[0] + v2[0]*s
	dest[1] = v1[1] + v2[1]*s
	dest[2] = v1[2] + v2[2]*s
}

func vlerp(dest, v1, v2 []float32, t float32) {
	dest[0] = v1[0] + (v2[0]-v1[0])*t
	dest[1] = v1[1] + (v2[1]-v1[1])*t
	dest[2] = v1[2] + (v2[2]-v1[2])*t
}

func vadd(dest, v1, v2 []float32) {
	dest[0] = v1[0] + v2[0]
	dest[1] = v1[1] + v2[1]
	dest[2] = v1[2] + v2[2]
}

func vsub(dest, v1, v2 []float32) {
	dest[0] = v1[0] - v2[0]
	dest[1] = v1[1] - v2[1]
	dest[2] = v1[2] - v2[2]
}

func vscale(dest, v []float32, t float32) {
	dest[0] = v[0] * t
	dest[1] = v[1] * t
	dest[2] = v[2] * t
}

func vmin(mn, v []float32) {
	mn[0] = fminf(mn[0], v[0])
	mn[1] = fminf(mn[1], v[1])
	mn[2] = fminf(mn[2], v[2])
}

func vmax(mx, v []float32) {
	mx[0] = fmaxf(mx[0], v[0])
	mx[1] = fmaxf(mx[1], v[1])
	mx[2] = fmaxf(mx[2], v[2])
}

func vset(dest []float32, x, y, z float32) { dest[0], dest[1], dest[2] = x, y, z }

func vcopy(dest, a []float32) { dest[0], dest[1], dest[2] = a[0], a[1], a[2] }

func vlen(v []float32) float32 { return sqrtf(v[0]*v[0] + v[1]*v[1] + v[2]*v[2]) }

func vlenSqr(v []float32) float32 { return v[0]*v[0] + v[1]*v[1] + v[2]*v[2] }

func vdist(v1, v2 []float32) float32 {
	dx := v2[0] - v1[0]
	dy := v2[1] - v1[1]
	dz := v2[2] - v1[2]
	return sqrtf(dx*dx + dy*dy + dz*dz)
}

func vdistSqr(v1, v2 []float32) float32 {
	dx := v2[0] - v1[0]
	dy := v2[1] - v1[1]
	dz := v2[2] - v1[2]
	return dx*dx + dy*dy + dz*dz
}

func vdist2D(v1, v2 []float32) float32 {
	dx := v2[0] - v1[0]
	dz := v2[2] - v1[2]
	return sqrtf(dx*dx + dz*dz)
}

func vdist2DSqr(v1, v2 []float32) float32 {
	dx := v2[0] - v1[0]
	dz := v2[2] - v1[2]
	return dx*dx + dz*dz
}

func vnormalize(v []float32) {
	d := 1.0 / sqrtf(sqr(v[0])+sqr(v[1])+sqr(v[2]))
	v[0] *= d
	v[1] *= d
	v[2] *= d
}

// vequalThr is dtSqr(1.0f/16384.0f).
var vequalThr = sqr(1.0 / 16384.0)

func vequal(p0, p1 []float32) bool { return vdistSqr(p0, p1) < vequalThr }

func visfinite(v []float32) bool { return isfinite(v[0]) && isfinite(v[1]) && isfinite(v[2]) }

func visfinite2D(v []float32) bool { return isfinite(v[0]) && isfinite(v[2]) }

func vdot2D(u, v []float32) float32 { return u[0]*v[0] + u[2]*v[2] }

func vperp2D(u, v []float32) float32 { return u[2]*v[0] - u[0]*v[2] }

func triArea2D(a, b, c []float32) float32 {
	abx := b[0] - a[0]
	abz := b[2] - a[2]
	acx := c[0] - a[0]
	acz := c[2] - a[2]
	return acx*abz - abx*acz
}

func overlapQuantBounds(amin, amax, bmin, bmax *[3]uint16) bool {
	overlap := true
	if amin[0] > bmax[0] || amax[0] < bmin[0] {
		overlap = false
	}
	if amin[1] > bmax[1] || amax[1] < bmin[1] {
		overlap = false
	}
	if amin[2] > bmax[2] || amax[2] < bmin[2] {
		overlap = false
	}
	return overlap
}

func overlapBounds(amin, amax, bmin, bmax []float32) bool {
	overlap := true
	if amin[0] > bmax[0] || amax[0] < bmin[0] {
		overlap = false
	}
	if amin[1] > bmax[1] || amax[1] < bmin[1] {
		overlap = false
	}
	if amin[2] > bmax[2] || amax[2] < bmin[2] {
		overlap = false
	}
	return overlap
}

func closestPtPointTriangle(closest, p, a, b, c []float32) {
	var ab, ac, ap [3]float32
	vsub(ab[:], b, a)
	vsub(ac[:], c, a)
	vsub(ap[:], p, a)
	d1 := vdot(ab[:], ap[:])
	d2 := vdot(ac[:], ap[:])
	if d1 <= 0 && d2 <= 0 {
		vcopy(closest, a)
		return
	}
	var bp [3]float32
	vsub(bp[:], p, b)
	d3 := vdot(ab[:], bp[:])
	d4 := vdot(ac[:], bp[:])
	if d3 >= 0 && d4 <= d3 {
		vcopy(closest, b)
		return
	}
	vc := d1*d4 - d3*d2
	if vc <= 0 && d1 >= 0 && d3 <= 0 {
		v := d1 / (d1 - d3)
		closest[0] = a[0] + v*ab[0]
		closest[1] = a[1] + v*ab[1]
		closest[2] = a[2] + v*ab[2]
		return
	}
	var cp [3]float32
	vsub(cp[:], p, c)
	d5 := vdot(ab[:], cp[:])
	d6 := vdot(ac[:], cp[:])
	if d6 >= 0 && d5 <= d6 {
		vcopy(closest, c)
		return
	}
	vb := d5*d2 - d1*d6
	if vb <= 0 && d2 >= 0 && d6 <= 0 {
		w := d2 / (d2 - d6)
		closest[0] = a[0] + w*ac[0]
		closest[1] = a[1] + w*ac[1]
		closest[2] = a[2] + w*ac[2]
		return
	}
	va := d3*d6 - d5*d4
	if va <= 0 && (d4-d3) >= 0 && (d5-d6) >= 0 {
		w := (d4 - d3) / ((d4 - d3) + (d5 - d6))
		closest[0] = b[0] + w*(c[0]-b[0])
		closest[1] = b[1] + w*(c[1]-b[1])
		closest[2] = b[2] + w*(c[2]-b[2])
		return
	}
	denom := 1.0 / (va + vb + vc)
	v := vb * denom
	w := vc * denom
	closest[0] = a[0] + ab[0]*v + ac[0]*w
	closest[1] = a[1] + ab[1]*v + ac[1]*w
	closest[2] = a[2] + ab[2]*v + ac[2]*w
}

// intersectSegmentPoly2D returns ok, tmin, tmax, segMin, segMax.
func intersectSegmentPoly2D(p0, p1, verts []float32, nverts int) (bool, float32, float32, int, int) {
	const eps = 0.000001
	var tmin, tmax float32 = 0, 1
	segMin, segMax := -1, -1
	var dir [3]float32
	vsub(dir[:], p1, p0)
	for i, j := 0, nverts-1; i < nverts; j, i = i, i+1 {
		var edge, diff [3]float32
		vsub(edge[:], verts[i*3:], verts[j*3:])
		vsub(diff[:], p0, verts[j*3:])
		n := vperp2D(edge[:], diff[:])
		d := vperp2D(dir[:], edge[:])
		if fabsf(d) < eps {
			if n < 0 {
				return false, tmin, tmax, segMin, segMax
			}
			continue
		}
		t := n / d
		if d < 0 {
			if t > tmin {
				tmin = t
				segMin = j
				if tmin > tmax {
					return false, tmin, tmax, segMin, segMax
				}
			}
		} else {
			if t < tmax {
				tmax = t
				segMax = j
				if tmax < tmin {
					return false, tmin, tmax, segMin, segMax
				}
			}
		}
	}
	return true, tmin, tmax, segMin, segMax
}

// distancePtSegSqr2D returns the squared xz distance and the segment parameter t.
func distancePtSegSqr2D(pt, p, q []float32) (float32, float32) {
	pqx := q[0] - p[0]
	pqz := q[2] - p[2]
	dx := pt[0] - p[0]
	dz := pt[2] - p[2]
	d := pqx*pqx + pqz*pqz
	t := pqx*dx + pqz*dz
	if d > 0 {
		t /= d
	}
	if t < 0 {
		t = 0
	} else if t > 1 {
		t = 1
	}
	dx = p[0] + t*pqx - pt[0]
	dz = p[2] + t*pqz - pt[2]
	return dx*dx + dz*dz, t
}

func calcPolyCenter(tc []float32, idx []uint16, nidx int, verts []float32) {
	tc[0], tc[1], tc[2] = 0, 0, 0
	for j := 0; j < nidx; j++ {
		v := verts[int(idx[j])*3:]
		tc[0] += v[0]
		tc[1] += v[1]
		tc[2] += v[2]
	}
	s := 1.0 / float32(nidx)
	tc[0] *= s
	tc[1] *= s
	tc[2] *= s
}

func closestHeightPointTriangle(p, a, b, c []float32) (float32, bool) {
	const eps = 1e-6
	var v0, v1, v2 [3]float32
	vsub(v0[:], c, a)
	vsub(v1[:], b, a)
	vsub(v2[:], p, a)
	denom := v0[0]*v1[2] - v0[2]*v1[0]
	if fabsf(denom) < eps {
		return 0, false
	}
	u := v1[2]*v2[0] - v1[0]*v2[2]
	v := v0[0]*v2[2] - v0[2]*v2[0]
	if denom < 0 {
		denom = -denom
		u = -u
		v = -v
	}
	if u >= 0 && v >= 0 && (u+v) <= denom {
		return a[1] + (v0[1]*u+v1[1]*v)/denom, true
	}
	return 0, false
}

func pointInPolygon(pt, verts []float32, nverts int) bool {
	c := false
	for i, j := 0, nverts-1; i < nverts; j, i = i, i+1 {
		vi := verts[i*3:]
		vj := verts[j*3:]
		if ((vi[2] > pt[2]) != (vj[2] > pt[2])) &&
			(pt[0] < (vj[0]-vi[0])*(pt[2]-vi[2])/(vj[2]-vi[2])+vi[0]) {
			c = !c
		}
	}
	return c
}

func distancePtPolyEdgesSqr(pt, verts []float32, nverts int, ed, et []float32) bool {
	c := false
	for i, j := 0, nverts-1; i < nverts; j, i = i, i+1 {
		vi := verts[i*3:]
		vj := verts[j*3:]
		if ((vi[2] > pt[2]) != (vj[2] > pt[2])) &&
			(pt[0] < (vj[0]-vi[0])*(pt[2]-vi[2])/(vj[2]-vi[2])+vi[0]) {
			c = !c
		}
		ed[j], et[j] = distancePtSegSqr2D(pt, vj, vi)
	}
	return c
}

func projectPoly(axis, poly []float32, npoly int) (rmin, rmax float32) {
	rmin = vdot2D(axis, poly)
	rmax = rmin
	for i := 1; i < npoly; i++ {
		d := vdot2D(axis, poly[i*3:])
		rmin = fminf(rmin, d)
		rmax = fmaxf(rmax, d)
	}
	return
}

func overlapRange(amin, amax, bmin, bmax, eps float32) bool {
	return !((amin+eps) > bmax || (amax-eps) < bmin)
}

func overlapPolyPoly2D(polya []float32, npolya int, polyb []float32, npolyb int) bool {
	const eps = 1e-4
	for i, j := 0, npolya-1; i < npolya; j, i = i, i+1 {
		va := polya[j*3:]
		vb := polya[i*3:]
		n := [3]float32{vb[2] - va[2], 0, -(vb[0] - va[0])}
		amin, amax := projectPoly(n[:], polya, npolya)
		bmin, bmax := projectPoly(n[:], polyb, npolyb)
		if !overlapRange(amin, amax, bmin, bmax, eps) {
			return false
		}
	}
	for i, j := 0, npolyb-1; i < npolyb; j, i = i, i+1 {
		va := polyb[j*3:]
		vb := polyb[i*3:]
		n := [3]float32{vb[2] - va[2], 0, -(vb[0] - va[0])}
		amin, amax := projectPoly(n[:], polya, npolya)
		bmin, bmax := projectPoly(n[:], polyb, npolyb)
		if !overlapRange(amin, amax, bmin, bmax, eps) {
			return false
		}
	}
	return true
}

func randomPointInConvexPoly(pts []float32, npts int, areas []float32, s, t float32, out []float32) {
	var areasum float32
	for i := 2; i < npts; i++ {
		areas[i] = triArea2D(pts, pts[(i-1)*3:], pts[i*3:])
		areasum += fmaxf(0.001, areas[i])
	}
	thr := s * areasum
	var acc float32
	var u float32 = 1
	tri := npts - 1
	for i := 2; i < npts; i++ {
		dacc := areas[i]
		if thr >= acc && thr < (acc+dacc) {
			u = (thr - acc) / dacc
			tri = i
			break
		}
		acc += dacc
	}
	v := sqrtf(t)
	a := 1 - v
	b := (1 - u) * v
	c := u * v
	pa := pts
	pb := pts[(tri-1)*3:]
	pc := pts[tri*3:]
	out[0] = a*pa[0] + b*pb[0] + c*pc[0]
	out[1] = a*pa[1] + b*pb[1] + c*pc[1]
	out[2] = a*pa[2] + b*pb[2] + c*pc[2]
}

func vperpXZ(a, b []float32) float32 { return a[0]*b[2] - a[2]*b[0] }

// intersectSegSeg2D returns s, t and ok.
func intersectSegSeg2D(ap, aq, bp, bq []float32) (float32, float32, bool) {
	var u, v, w [3]float32
	vsub(u[:], aq, ap)
	vsub(v[:], bq, bp)
	vsub(w[:], ap, bp)
	d := vperpXZ(u[:], v[:])
	if fabsf(d) < 1e-6 {
		return 0, 0, false
	}
	return vperpXZ(v[:], w[:]) / d, vperpXZ(u[:], w[:]) / d, true
}

func nextPow2(v uint32) uint32 {
	v--
	v |= v >> 1
	v |= v >> 2
	v |= v >> 4
	v |= v >> 8
	v |= v >> 16
	v++
	return v
}

func ilog2(v uint32) uint32 {
	b2u := func(b bool) uint32 {
		if b {
			return 1
		}
		return 0
	}
	r := b2u(v > 0xffff) << 4
	v >>= r
	shift := b2u(v > 0xff) << 3
	v >>= shift
	r |= shift
	shift = b2u(v > 0xf) << 2
	v >>= shift
	r |= shift
	shift = b2u(v > 0x3) << 1
	v >>= shift
	r |= shift
	r |= v >> 1
	return r
}

func align4(x int) int { return (x + 3) &^ 3 }

func oppositeTile(side int) int { return (side + 4) & 0x7 }
