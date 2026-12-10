// Ported from recastnavigation Detour/Include/DetourCommon.h and Detour/Include/DetourMath.h
// (the helpers DetourCrowd uses).
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port; private copies of the nav/detour helpers.

// Package crowd is a Go port of DetourCrowd from recastnavigation: a crowd
// manager (Crowd) that moves many agents along navmesh paths with local
// steering, obstacle avoidance and collision resolution, plus its building
// blocks (PathCorridor, LocalBoundary, ObstacleAvoidanceQuery, PathQueue,
// ProximityGrid). It follows upstream line by line, with the same float32
// arithmetic, so results can be compared with the C++ library.
package crowd

import "math"

const fltMax float32 = math.MaxFloat32

// fltEpsilon is FLT_EPSILON.
const fltEpsilon float32 = 1.1920928955078125e-07

func sqrtf(x float32) float32  { return float32(math.Sqrt(float64(x))) }
func floorf(x float32) float32 { return float32(math.Floor(float64(x))) }

// fabsf clears the sign bit, like C fabsf.
func fabsf(a float32) float32 { return math.Float32frombits(math.Float32bits(a) &^ (1 << 31)) }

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

func vset(dest []float32, x, y, z float32) { dest[0], dest[1], dest[2] = x, y, z }

func vcopy(dest, a []float32) { dest[0], dest[1], dest[2] = a[0], a[1], a[2] }

func vlen(v []float32) float32 { return sqrtf(v[0]*v[0] + v[1]*v[1] + v[2]*v[2]) }

func vlenSqr(v []float32) float32 { return v[0]*v[0] + v[1]*v[1] + v[2]*v[2] }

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

func vdot2D(u, v []float32) float32 { return u[0]*v[0] + u[2]*v[2] }

func vperp2D(u, v []float32) float32 { return u[2]*v[0] - u[0]*v[2] }

func triArea2D(a, b, c []float32) float32 {
	abx := b[0] - a[0]
	abz := b[2] - a[2]
	acx := c[0] - a[0]
	acz := c[2] - a[2]
	return acx*abz - abx*acz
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
