// sinf and cosf as computed by glibc on x86-64 (the FMA variant that glibc
// selects on CPUs with FMA). The algorithm and coefficients are from Arm's
// optimized-routines (math/sinf.c, math/cosf.c, math/sincosf.h,
// math/sincosf_data.c), Copyright (c) 2018 Arm Limited, MIT license (see
// nav/LICENSE); glibc uses the same code. The multiply-adds that GCC contracts in the FMA build
// are written as math.FMA.
//
// Upstream obstacle avoidance calls cosf/sinf. float32(math.Sin(x)) is
// nearly always the correctly rounded result, which glibc is not: they
// differ by one ulp for some inputs (e.g. sinf(2π/31)). With these the Go port matches the C++ goldens bit for
// bit. They were checked against glibc 2.39 for every float with |x| < 120;
// larger inputs (never used by the crowd) fall back to package math.

package crowd

import "math"

type sincosT struct {
	sign                                        [4]float64
	hpiInv, hpi, c0, c1, s1, c2, s2, c3, s3, c4 float64
}

var sincosfTable = [2]sincosT{
	{[4]float64{1, -1, -1, 1}, 0x1.45f306dc9c883p+23, 0x1.921fb54442d18p+0,
		0x1p0, -0x1.ffffffd0c621cp-2, -0x1.555545995a603p-3, 0x1.55553e1068f19p-5,
		0x1.1107605230bc4p-7, -0x1.6c087e89a359dp-10, -0x1.994eb3774cf24p-13, 0x1.99343027bf8c3p-16},
	{[4]float64{1, -1, -1, 1}, 0x1.45f306dc9c883p+23, 0x1.921fb54442d18p+0,
		-0x1p0, 0x1.ffffffd0c621cp-2, -0x1.555545995a603p-3, -0x1.55553e1068f19p-5,
		0x1.1107605230bc4p-7, 0x1.6c087e89a359dp-10, -0x1.994eb3774cf24p-13, -0x1.99343027bf8c3p-16},
}

// abstop12 is the top 12 bits of the float with the sign bit cleared.
func abstop12(x float32) uint32 { return (math.Float32bits(x) >> 20) & 0x7ff }

const (
	absTopPio4 = 0x3f4 // abstop12(0x1.921FB6p-1f)
	absTop2m12 = 0x398 // abstop12(0x1p-12f)
	absTop120  = 0x42f // abstop12(120.0f)
)

// sinfPoly evaluates the sine (n even) or cosine (n odd) polynomial.
func sinfPoly(x, x2 float64, p *sincosT, n int) float32 {
	if n&1 == 0 {
		x3 := x * x2
		s1 := math.FMA(x2, p.s3, p.s2)
		x7 := x3 * x2
		s := math.FMA(x3, p.s1, x)
		return float32(math.FMA(x7, s1, s))
	}
	x4 := x2 * x2
	c2 := math.FMA(x2, p.c4, p.c3)
	c1 := math.FMA(x2, p.c1, p.c0)
	x6 := x4 * x2
	c := math.FMA(x4, p.c2, c1)
	return float32(math.FMA(x6, c2, c))
}

// reduceFast reduces x to [-pi/4, pi/4] and returns the quadrant.
func reduceFast(x float64, p *sincosT) (float64, int) {
	r := x * p.hpiInv
	n := (int32(r) + 0x800000) >> 24
	return math.FMA(-float64(n), p.hpi, x), int(n)
}

func sinf(y float32) float32 {
	x := float64(y)
	p := &sincosfTable[0]
	t := abstop12(y)
	if t < absTopPio4 {
		if t < absTop2m12 {
			return y
		}
		return sinfPoly(x, x*x, p, 0)
	} else if t < absTop120 {
		x, n := reduceFast(x, p)
		s := p.sign[n&3]
		if n&2 != 0 {
			p = &sincosfTable[1]
		}
		return sinfPoly(x*s, x*x, p, n)
	}
	return float32(math.Sin(x))
}

func cosf(y float32) float32 {
	x := float64(y)
	p := &sincosfTable[0]
	t := abstop12(y)
	if t < absTopPio4 {
		if t < absTop2m12 {
			return 1
		}
		return sinfPoly(x, x*x, p, 1)
	} else if t < absTop120 {
		x, n := reduceFast(x, p)
		s := p.sign[n&3]
		if n&2 != 0 {
			p = &sincosfTable[1]
		}
		return sinfPoly(x*s, x*x, p, n^1)
	}
	return float32(math.Cos(x))
}
