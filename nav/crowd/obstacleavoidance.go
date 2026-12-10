// Ported from recastnavigation DetourCrowd/Include/DetourObstacleAvoidance.h and
// DetourCrowd/Source/DetourObstacleAvoidance.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port.

package crowd

// ObstacleCircle is a moving circular obstacle (dtObstacleCircle).
type ObstacleCircle struct {
	P    [3]float32 // Position of the obstacle
	Vel  [3]float32 // Velocity of the obstacle
	DVel [3]float32 // Desired velocity of the obstacle
	Rad  float32    // Radius of the obstacle
	Dp   [3]float32 // Use for side selection during sampling.
	Np   [3]float32 // Use for side selection during sampling.
}

// ObstacleSegment is a wall segment obstacle (dtObstacleSegment).
type ObstacleSegment struct {
	P, Q  [3]float32 // End points of the obstacle segment
	Touch bool
}

const piF32 float32 = 3.14159265 // DT_PI

// The hot functions below take array pointers and spell out the vector
// helpers (same operations in the same order) to avoid bounds checks.

func sweepCircleCircle(c0 *[3]float32, r0 float32, v *[3]float32, c1 *[3]float32, r1 float32) (tmin, tmax float32, ok bool) {
	const eps = 0.0001
	s0, s2 := c1[0]-c0[0], c1[2]-c0[2] // dtVsub(s,c1,c0)
	r := r0 + r1
	c := (s0*s0 + s2*s2) - r*r
	a := v[0]*v[0] + v[2]*v[2]
	if a < eps {
		return 0, 0, false // not moving
	}

	// Overlap, calc time to exit.
	b := v[0]*s0 + v[2]*s2
	d := b*b - a*c
	if d < 0.0 {
		return 0, 0, false // no intersection.
	}
	a = 1.0 / a
	rd := sqrtf(d)
	tmin = (b - rd) * a
	tmax = (b + rd) * a
	return tmin, tmax, true
}

func isectRaySeg(ap, u, bp, bq *[3]float32) (t float32, ok bool) {
	v0, v2 := bq[0]-bp[0], bq[2]-bp[2] // dtVsub(v,bq,bp)
	w0, w2 := ap[0]-bp[0], ap[2]-bp[2] // dtVsub(w,ap,bp)
	d := u[2]*v0 - u[0]*v2             // dtVperp2D(u,v)
	if fabsf(d) < 1e-6 {
		return 0, false
	}
	d = 1.0 / d
	t = (v2*w0 - v0*w2) * d // dtVperp2D(v,w)
	if t < 0 || t > 1 {
		return t, false
	}
	s := (u[2]*w0 - u[0]*w2) * d // dtVperp2D(u,w)
	if s < 0 || s > 1 {
		return t, false
	}
	return t, true
}

// ObstacleAvoidanceDebugData records the sampled velocities and their
// penalties (dtObstacleAvoidanceDebugData).
type ObstacleAvoidanceDebugData struct {
	nsamples   int
	maxSamples int
	vel        []float32
	ssize      []float32
	pen        []float32
	vpen       []float32
	vcpen      []float32
	spen       []float32
	tpen       []float32
}

// NewObstacleAvoidanceDebugData allocates room for maxSamples samples.
func NewObstacleAvoidanceDebugData(maxSamples int) *ObstacleAvoidanceDebugData {
	return &ObstacleAvoidanceDebugData{
		maxSamples: maxSamples,
		vel:        make([]float32, 3*maxSamples),
		pen:        make([]float32, maxSamples),
		ssize:      make([]float32, maxSamples),
		vpen:       make([]float32, maxSamples),
		vcpen:      make([]float32, maxSamples),
		spen:       make([]float32, maxSamples),
		tpen:       make([]float32, maxSamples),
	}
}

// Reset clears the samples.
func (d *ObstacleAvoidanceDebugData) Reset() { d.nsamples = 0 }

// AddSample records a sample (ignored when full).
func (d *ObstacleAvoidanceDebugData) AddSample(vel []float32, ssize, pen, vpen, vcpen, spen, tpen float32) {
	if d.nsamples >= d.maxSamples {
		return
	}
	vcopy(d.vel[d.nsamples*3:], vel)
	d.ssize[d.nsamples] = ssize
	d.pen[d.nsamples] = pen
	d.vpen[d.nsamples] = vpen
	d.vcpen[d.nsamples] = vcpen
	d.spen[d.nsamples] = spen
	d.tpen[d.nsamples] = tpen
	d.nsamples++
}

func normalizeArray(arr []float32) {
	// Normalize penaly range.
	minPen := fltMax
	maxPen := -fltMax
	for _, v := range arr {
		minPen = fminf(minPen, v)
		maxPen = fmaxf(maxPen, v)
	}
	penRange := maxPen - minPen
	var s float32 = 1
	if penRange > 0.001 {
		s = 1.0 / penRange
	}
	for i := range arr {
		arr[i] = fclamp((arr[i]-minPen)*s, 0.0, 1.0)
	}
}

// NormalizeSamples scales each penalty kind to [0, 1].
func (d *ObstacleAvoidanceDebugData) NormalizeSamples() {
	normalizeArray(d.pen[:d.nsamples])
	normalizeArray(d.vpen[:d.nsamples])
	normalizeArray(d.vcpen[:d.nsamples])
	normalizeArray(d.spen[:d.nsamples])
	normalizeArray(d.tpen[:d.nsamples])
}

func (d *ObstacleAvoidanceDebugData) SampleCount() int { return d.nsamples }
func (d *ObstacleAvoidanceDebugData) SampleVelocity(i int) [3]float32 {
	return [3]float32{d.vel[i*3], d.vel[i*3+1], d.vel[i*3+2]}
}
func (d *ObstacleAvoidanceDebugData) SampleSize(i int) float32    { return d.ssize[i] }
func (d *ObstacleAvoidanceDebugData) SamplePenalty(i int) float32 { return d.pen[i] }
func (d *ObstacleAvoidanceDebugData) SampleDesiredVelocityPenalty(i int) float32 {
	return d.vpen[i]
}
func (d *ObstacleAvoidanceDebugData) SampleCurrentVelocityPenalty(i int) float32 {
	return d.vcpen[i]
}
func (d *ObstacleAvoidanceDebugData) SamplePreferredSidePenalty(i int) float32 { return d.spen[i] }
func (d *ObstacleAvoidanceDebugData) SampleCollisionTimePenalty(i int) float32 { return d.tpen[i] }

const (
	MaxPatternDivs  = 32 // Max numver of adaptive divs (DT_MAX_PATTERN_DIVS).
	MaxPatternRings = 4  // Max number of adaptive rings (DT_MAX_PATTERN_RINGS).
)

// ObstacleAvoidanceParams configures velocity sampling
// (dtObstacleAvoidanceParams).
type ObstacleAvoidanceParams struct {
	VelBias       float32
	WeightDesVel  float32
	WeightCurVel  float32
	WeightSide    float32
	WeightToi     float32
	HorizTime     float32
	GridSize      uint8 // grid
	AdaptiveDivs  uint8 // adaptive
	AdaptiveRings uint8 // adaptive
	AdaptiveDepth uint8 // adaptive
}

// ObstacleAvoidanceQuery picks a collision-free velocity among circles and
// segments by sampling (dtObstacleAvoidanceQuery).
type ObstacleAvoidanceQuery struct {
	params       ObstacleAvoidanceParams
	invHorizTime float32
	vmax         float32
	invVmax      float32

	circles  []ObstacleCircle
	ncircles int

	segments  []ObstacleSegment
	nsegments int
}

// NewObstacleAvoidanceQuery creates a query with room for maxCircles
// circles and maxSegments segments.
func NewObstacleAvoidanceQuery(maxCircles, maxSegments int) *ObstacleAvoidanceQuery {
	return &ObstacleAvoidanceQuery{
		circles:  make([]ObstacleCircle, maxCircles),
		segments: make([]ObstacleSegment, maxSegments),
	}
}

// Reset removes all obstacles.
func (q *ObstacleAvoidanceQuery) Reset() {
	q.ncircles = 0
	q.nsegments = 0
}

// AddCircle adds a circle obstacle (ignored when full).
func (q *ObstacleAvoidanceQuery) AddCircle(pos [3]float32, rad float32, vel, dvel [3]float32) {
	if q.ncircles >= len(q.circles) {
		return
	}
	cir := &q.circles[q.ncircles]
	q.ncircles++
	cir.P = pos
	cir.Rad = rad
	cir.Vel = vel
	cir.DVel = dvel
}

// AddSegment adds a segment obstacle (ignored when full).
func (q *ObstacleAvoidanceQuery) AddSegment(p, qq [3]float32) {
	if q.nsegments >= len(q.segments) {
		return
	}
	seg := &q.segments[q.nsegments]
	q.nsegments++
	seg.P = p
	seg.Q = qq
}

// ObstacleCircleCount returns the number of circles.
func (q *ObstacleAvoidanceQuery) ObstacleCircleCount() int { return q.ncircles }

// ObstacleCircle returns circle i.
func (q *ObstacleAvoidanceQuery) ObstacleCircle(i int) *ObstacleCircle { return &q.circles[i] }

// ObstacleSegmentCount returns the number of segments.
func (q *ObstacleAvoidanceQuery) ObstacleSegmentCount() int { return q.nsegments }

// ObstacleSegment returns segment i.
func (q *ObstacleAvoidanceQuery) ObstacleSegment(i int) *ObstacleSegment { return &q.segments[i] }

func (q *ObstacleAvoidanceQuery) prepare(pos, dvel []float32) {
	// Prepare obstacles
	for i := 0; i < q.ncircles; i++ {
		cir := &q.circles[i]

		// Side
		pa := pos
		pb := cir.P[:]

		orig := [3]float32{0, 0, 0}
		var dv [3]float32
		vsub(cir.Dp[:], pb, pa)
		vnormalize(cir.Dp[:])
		vsub(dv[:], cir.DVel[:], dvel)

		a := triArea2D(orig[:], cir.Dp[:], dv[:])
		if a < 0.01 {
			cir.Np[0] = -cir.Dp[2]
			cir.Np[2] = cir.Dp[0]
		} else {
			cir.Np[0] = cir.Dp[2]
			cir.Np[2] = -cir.Dp[0]
		}
	}

	for i := 0; i < q.nsegments; i++ {
		seg := &q.segments[i]

		// Precalc if the agent is really close to the segment.
		const r = 0.01
		d, _ := distancePtSegSqr2D(pos, seg.P[:], seg.Q[:])
		seg.Touch = d < sqr(r)
	}
}

// processSample calculates the collision penalty for a given velocity
// vector vcand (dvel is the desired velocity, minPenalty the threshold
// penalty for early out).
func (q *ObstacleAvoidanceQuery) processSample(vcand *[3]float32, cs float32,
	pos *[3]float32, rad float32, vel, dvel *[3]float32, minPenalty float32,
	debug *ObstacleAvoidanceDebugData) float32 {
	// penalty for straying away from the desired and current velocities
	dx, dz := dvel[0]-vcand[0], dvel[2]-vcand[2]
	vpen := q.params.WeightDesVel * (sqrtf(dx*dx+dz*dz) * q.invVmax)
	dx, dz = vel[0]-vcand[0], vel[2]-vcand[2]
	vcpen := q.params.WeightCurVel * (sqrtf(dx*dx+dz*dz) * q.invVmax)

	// find the threshold hit time to bail out based on the early out penalty
	// (see how the penalty is calculated below to understand)
	minPen := minPenalty - vpen - vcpen
	tThresold := (q.params.WeightToi/minPen - 0.1) * q.params.HorizTime
	if tThresold-q.params.HorizTime > -fltEpsilon {
		return minPenalty // already too much
	}

	// Find min time of impact and exit amongst all obstacles.
	tmin := q.params.HorizTime
	var side float32
	nside := 0

	for i := range q.circles[:q.ncircles] {
		cir := &q.circles[i]

		// RVO
		var vab [3]float32
		vab[0] = vcand[0]*2 - vel[0] - cir.Vel[0]
		vab[1] = vcand[1]*2 - vel[1] - cir.Vel[1]
		vab[2] = vcand[2]*2 - vel[2] - cir.Vel[2]

		// Side
		side += fclamp(fminf((cir.Dp[0]*vab[0]+cir.Dp[2]*vab[2])*0.5+0.5, (cir.Np[0]*vab[0]+cir.Np[2]*vab[2])*2), 0.0, 1.0)
		nside++

		htmin, htmax, ok := sweepCircleCircle(pos, rad, &vab, &cir.P, cir.Rad)
		if !ok {
			continue
		}

		// Handle overlapping obstacles.
		if htmin < 0.0 && htmax > 0.0 {
			// Avoid more when overlapped.
			htmin = -htmin * 0.5
		}

		if htmin >= 0.0 {
			// The closest obstacle is somewhere ahead of us, keep track of nearest obstacle.
			if htmin < tmin {
				tmin = htmin
				if tmin < tThresold {
					return minPenalty
				}
			}
		}
	}

	for i := range q.segments[:q.nsegments] {
		seg := &q.segments[i]
		var htmin float32

		if seg.Touch {
			// Special case when the agent is very close to the segment.
			sdir0, sdir2 := seg.Q[0]-seg.P[0], seg.Q[2]-seg.P[2]
			snorm0, snorm2 := -sdir2, sdir0
			// If the velocity is pointing towards the segment, no collision.
			if snorm0*vcand[0]+snorm2*vcand[2] < 0.0 {
				continue
			}
			// Else immediate collision.
			htmin = 0.0
		} else {
			t, ok := isectRaySeg(pos, vcand, &seg.P, &seg.Q)
			if !ok {
				continue
			}
			htmin = t
		}

		// Avoid less when facing walls.
		htmin *= 2.0

		// The closest obstacle is somewhere ahead of us, keep track of nearest obstacle.
		if htmin < tmin {
			tmin = htmin
			if tmin < tThresold {
				return minPenalty
			}
		}
	}

	// Normalize side bias, to prevent it dominating too much.
	if nside != 0 {
		side /= float32(nside)
	}

	spen := q.params.WeightSide * side
	tpen := q.params.WeightToi * (1.0 / (0.1 + tmin*q.invHorizTime))

	penalty := vpen + vcpen + spen + tpen

	// Store different penalties for debug viewing
	if debug != nil {
		debug.AddSample(vcand[:], cs, penalty, vpen, vcpen, spen, tpen)
	}

	return penalty
}

func (q *ObstacleAvoidanceQuery) setup(vmax float32, params *ObstacleAvoidanceParams) {
	q.params = *params
	q.invHorizTime = 1.0 / q.params.HorizTime
	q.vmax = vmax
	if vmax > 0 {
		q.invVmax = 1.0 / vmax
	} else {
		q.invVmax = fltMax
	}
}

// SampleVelocityGrid samples velocities on a regular grid around the
// desired velocity and returns the best one and the number of samples.
func (q *ObstacleAvoidanceQuery) SampleVelocityGrid(pos [3]float32, rad, vmax float32,
	vel, dvel [3]float32, params *ObstacleAvoidanceParams, debug *ObstacleAvoidanceDebugData) (nvel [3]float32, ns int) {
	q.prepare(pos[:], dvel[:])
	q.setup(vmax, params)

	if debug != nil {
		debug.Reset()
	}

	cvx := dvel[0] * q.params.VelBias
	cvz := dvel[2] * q.params.VelBias
	cs := vmax * 2 * (1 - q.params.VelBias) / float32(int(q.params.GridSize)-1)
	half := float32(int(q.params.GridSize)-1) * cs * 0.5

	minPenalty := fltMax

	for y := 0; y < int(q.params.GridSize); y++ {
		for x := 0; x < int(q.params.GridSize); x++ {
			var vcand [3]float32
			vcand[0] = cvx + float32(x)*cs - half
			vcand[1] = 0
			vcand[2] = cvz + float32(y)*cs - half

			if sqr(vcand[0])+sqr(vcand[2]) > sqr(vmax+cs/2) {
				continue
			}

			penalty := q.processSample(&vcand, cs, &pos, rad, &vel, &dvel, minPenalty, debug)
			ns++
			if penalty < minPenalty {
				minPenalty = penalty
				nvel = vcand
			}
		}
	}

	return nvel, ns
}

// normalize2D normalizes v ignoring the y-component (dtNormalize2D).
func normalize2D(v []float32) {
	d := sqrtf(v[0]*v[0] + v[2]*v[2])
	if d == 0 {
		return
	}
	d = 1.0 / d
	v[0] *= d
	v[2] *= d
}

// rotate2D rotates v around y by ang (dtRorate2D).
func rotate2D(dest, v []float32, ang float32) {
	c := cosf(ang)
	s := sinf(ang)
	dest[0] = v[0]*c - v[2]*s
	dest[2] = v[0]*s + v[2]*c
	dest[1] = v[1]
}

// SampleVelocityAdaptive samples velocities on rings aligned to the desired
// velocity, refining around the best sample AdaptiveDepth times. Returns
// the best velocity and the number of samples.
//
// With an even AdaptiveDivs upstream counts one pattern entry it never
// writes (uninitialized stack memory in C++); here that entry is zero, a
// sample at the ring center.
func (q *ObstacleAvoidanceQuery) SampleVelocityAdaptive(pos [3]float32, rad, vmax float32,
	vel, dvel [3]float32, params *ObstacleAvoidanceParams, debug *ObstacleAvoidanceDebugData) (nvel [3]float32, ns int) {
	q.prepare(pos[:], dvel[:])
	q.setup(vmax, params)

	if debug != nil {
		debug.Reset()
	}

	// Build sampling pattern aligned to desired velocity.
	var pat [(MaxPatternDivs*MaxPatternRings + 1) * 2]float32
	npat := 0

	ndivs := int(q.params.AdaptiveDivs)
	nrings := int(q.params.AdaptiveRings)
	depth := int(q.params.AdaptiveDepth)

	nd := iclamp(ndivs, 1, MaxPatternDivs)
	nr := iclamp(nrings, 1, MaxPatternRings)
	da := (1.0 / float32(nd)) * piF32 * 2
	ca := cosf(da)
	sa := sinf(da)

	// desired direction
	var ddir [6]float32
	vcopy(ddir[:], dvel[:])
	normalize2D(ddir[:])
	rotate2D(ddir[3:], ddir[:], da*0.5) // rotated by da/2

	// Always add sample at zero
	pat[npat*2+0] = 0
	pat[npat*2+1] = 0
	npat++

	for j := 0; j < nr; j++ {
		r := float32(nr-j) / float32(nr)
		pat[npat*2+0] = ddir[(j%2)*3] * r
		pat[npat*2+1] = ddir[(j%2)*3+2] * r
		last1 := npat * 2
		last2 := last1
		npat++

		for i := 1; i < nd-1; i += 2 {
			// get next point on the "right" (rotate CW)
			pat[npat*2+0] = pat[last1]*ca + pat[last1+1]*sa
			pat[npat*2+1] = -pat[last1]*sa + pat[last1+1]*ca
			// get next point on the "left" (rotate CCW)
			pat[npat*2+2] = pat[last2]*ca - pat[last2+1]*sa
			pat[npat*2+3] = pat[last2]*sa + pat[last2+1]*ca

			last1 = npat * 2
			last2 = last1 + 2
			npat += 2
		}

		if nd&1 == 0 {
			pat[npat*2+2] = pat[last2]*ca - pat[last2+1]*sa
			pat[npat*2+3] = pat[last2]*sa + pat[last2+1]*ca
			npat++
		}
	}

	// Start sampling.
	cr := vmax * (1.0 - q.params.VelBias)
	var res [3]float32
	vset(res[:], dvel[0]*q.params.VelBias, 0, dvel[2]*q.params.VelBias)

	for k := 0; k < depth; k++ {
		minPenalty := fltMax
		var bvel [3]float32

		for i := 0; i < npat; i++ {
			var vcand [3]float32
			vcand[0] = res[0] + pat[i*2+0]*cr
			vcand[1] = 0
			vcand[2] = res[2] + pat[i*2+1]*cr

			if sqr(vcand[0])+sqr(vcand[2]) > sqr(vmax+0.001) {
				continue
			}

			penalty := q.processSample(&vcand, cr/10, &pos, rad, &vel, &dvel, minPenalty, debug)
			ns++
			if penalty < minPenalty {
				minPenalty = penalty
				bvel = vcand
			}
		}

		res = bvel

		cr *= 0.5
	}

	nvel = res
	return nvel, ns
}
