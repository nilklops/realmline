// Ported from recastnavigation Recast/Source/RecastMeshDetail.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port.

package recast

import "math"

const unsetHeight = 0xffff

const fltMax float32 = math.MaxFloat32

type heightPatch struct {
	data                      []uint16
	xmin, ymin, width, height int
}

func vdot2(a, b []float32) float32 { return a[0]*b[0] + a[2]*b[2] }

func vdistSq2(p, q []float32) float32 {
	dx := q[0] - p[0]
	dy := q[2] - p[2]
	return dx*dx + dy*dy
}

func vdist2(p, q []float32) float32 { return sqrtf(vdistSq2(p, q)) }

func vcross2(p1, p2, p3 []float32) float32 {
	u1 := p2[0] - p1[0]
	v1 := p2[2] - p1[2]
	u2 := p3[0] - p1[0]
	v2 := p3[2] - p1[2]
	return u1*v2 - v1*u2
}

func circumCircle(p1, p2, p3 []float32, c []float32) (r float32, ok bool) {
	const eps float32 = 1e-6
	v1 := [3]float32{0, 0, 0}
	var v2, v3 [3]float32
	vsub(v2[:], p2, p1)
	vsub(v3[:], p3, p1)

	cp := vcross2(v1[:], v2[:], v3[:])
	if fabs(cp) > eps {
		v1Sq := vdot2(v1[:], v1[:])
		v2Sq := vdot2(v2[:], v2[:])
		v3Sq := vdot2(v3[:], v3[:])
		c[0] = (v1Sq*(v2[2]-v3[2]) + v2Sq*(v3[2]-v1[2]) + v3Sq*(v1[2]-v2[2])) / (2 * cp)
		c[1] = 0
		c[2] = (v1Sq*(v3[0]-v2[0]) + v2Sq*(v1[0]-v3[0]) + v3Sq*(v2[0]-v1[0])) / (2 * cp)
		r = vdist2(c, v1[:])
		vadd(c, c, p1)
		return r, true
	}
	vcopy(c, p1)
	return 0, false
}

func distPtTri(p, a, b, c []float32) float32 {
	var v0, v1, v2 [3]float32
	vsub(v0[:], c, a)
	vsub(v1[:], b, a)
	vsub(v2[:], p, a)

	dot00 := vdot2(v0[:], v0[:])
	dot01 := vdot2(v0[:], v1[:])
	dot02 := vdot2(v0[:], v2[:])
	dot11 := vdot2(v1[:], v1[:])
	dot12 := vdot2(v1[:], v2[:])

	invDenom := 1.0 / (dot00*dot11 - dot01*dot01)
	u := (dot11*dot02 - dot01*dot12) * invDenom
	v := (dot00*dot12 - dot01*dot02) * invDenom

	const eps float32 = 1e-4
	if u >= -eps && v >= -eps && (u+v) <= 1+eps {
		y := a[1] + v0[1]*u + v1[1]*v
		return fabs(y - p[1])
	}
	return fltMax
}

func distancePtSeg(pt, p, q []float32) float32 {
	pqx := q[0] - p[0]
	pqy := q[1] - p[1]
	pqz := q[2] - p[2]
	dx := pt[0] - p[0]
	dy := pt[1] - p[1]
	dz := pt[2] - p[2]
	d := pqx*pqx + pqy*pqy + pqz*pqz
	t := pqx*dx + pqy*dy + pqz*dz
	if d > 0 {
		t /= d
	}
	if t < 0 {
		t = 0
	} else if t > 1 {
		t = 1
	}
	dx = p[0] + t*pqx - pt[0]
	dy = p[1] + t*pqy - pt[1]
	dz = p[2] + t*pqz - pt[2]
	return dx*dx + dy*dy + dz*dz
}

func distancePtSeg2d(pt, p, q []float32) float32 {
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
	return dx*dx + dz*dz
}

func distToTriMesh(p, verts []float32, tris []int, ntris int) float32 {
	dmin := fltMax
	for i := 0; i < ntris; i++ {
		va := verts[tris[i*4+0]*3:]
		vb := verts[tris[i*4+1]*3:]
		vc := verts[tris[i*4+2]*3:]
		d := distPtTri(p, va, vb, vc)
		if d < dmin {
			dmin = d
		}
	}
	if dmin == fltMax {
		return -1
	}
	return dmin
}

func distToPoly(nvert int, verts, p []float32) float32 {
	dmin := fltMax
	c := false
	for i, j := 0, nvert-1; i < nvert; j, i = i, i+1 {
		vi := verts[i*3:]
		vj := verts[j*3:]
		if ((vi[2] > p[2]) != (vj[2] > p[2])) &&
			(p[0] < (vj[0]-vi[0])*(p[2]-vi[2])/(vj[2]-vi[2])+vi[0]) {
			c = !c
		}
		dmin = fmin(dmin, distancePtSeg2d(p, vj, vi))
	}
	if c {
		return -dmin
	}
	return dmin
}

func getHeight(fx, fy, fz, ics, ch float32, radius int, hp *heightPatch) uint16 {
	ix := int(floorf(fx*ics + 0.01))
	iz := int(floorf(fz*ics + 0.01))
	ix = iclamp(ix-hp.xmin, 0, hp.width-1)
	iz = iclamp(iz-hp.ymin, 0, hp.height-1)
	h := hp.data[ix+iz*hp.width]
	if h == unsetHeight {
		x, z, dx, dz := 1, 0, 1, 0
		maxSize := radius*2 + 1
		maxIter := maxSize*maxSize - 1

		nextRingIterStart := 8
		nextRingIters := 16

		dmin := fltMax
		for i := 0; i < maxIter; i++ {
			nx := ix + x
			nz := iz + z
			if nx >= 0 && nz >= 0 && nx < hp.width && nz < hp.height {
				nh := hp.data[nx+nz*hp.width]
				if nh != unsetHeight {
					d := fabs(float32(nh)*ch - fy)
					if d < dmin {
						h = nh
						dmin = d
					}
				}
			}
			if i+1 == nextRingIterStart {
				if h != unsetHeight {
					break
				}
				nextRingIterStart += nextRingIters
				nextRingIters += 8
			}
			if (x == z) || ((x < 0) && (x == -z)) || ((x > 0) && (x == 1-z)) {
				dx, dz = -dz, dx
			}
			x += dx
			z += dz
		}
	}
	return h
}

const (
	evUndef = -1
	evHull  = -2
)

func findEdge(edges []int, nedges, s, t int) int {
	for i := 0; i < nedges; i++ {
		e := edges[i*4:]
		if (e[0] == s && e[1] == t) || (e[0] == t && e[1] == s) {
			return i
		}
	}
	return evUndef
}

func addEdge(edges []int, nedges *int, maxEdges, s, t, l, r int) int {
	if *nedges >= maxEdges {
		return evUndef
	}
	e := findEdge(edges, *nedges, s, t)
	if e == evUndef {
		edge := edges[*nedges*4:]
		edge[0] = s
		edge[1] = t
		edge[2] = l
		edge[3] = r
		n := *nedges
		*nedges++
		return n
	}
	return evUndef
}

func updateLeftFace(e []int, s, t, f int) {
	if e[0] == s && e[1] == t && e[2] == evUndef {
		e[2] = f
	} else if e[1] == s && e[0] == t && e[3] == evUndef {
		e[3] = f
	}
}

func overlapSegSeg2d(a, b, c, d []float32) bool {
	a1 := vcross2(a, b, d)
	a2 := vcross2(a, b, c)
	if a1*a2 < 0.0 {
		a3 := vcross2(c, d, a)
		a4 := a3 + a2 - a1
		if a3*a4 < 0.0 {
			return true
		}
	}
	return false
}

func overlapEdges(pts []float32, edges []int, nedges, s1, t1 int) bool {
	for i := 0; i < nedges; i++ {
		s0 := edges[i*4+0]
		t0 := edges[i*4+1]
		if s0 == s1 || s0 == t1 || t0 == s1 || t0 == t1 {
			continue
		}
		if overlapSegSeg2d(pts[s0*3:], pts[t0*3:], pts[s1*3:], pts[t1*3:]) {
			return true
		}
	}
	return false
}

func completeFacet(pts []float32, npts int, edges []int, nedges *int, maxEdges int, nfaces *int, e int) {
	const eps float32 = 1e-5

	edge := edges[e*4:]

	var s, t int
	if edge[2] == evUndef {
		s = edge[0]
		t = edge[1]
	} else if edge[3] == evUndef {
		s = edge[1]
		t = edge[0]
	} else {
		return
	}

	pt := npts
	var c [3]float32
	var r float32 = -1
	for u := 0; u < npts; u++ {
		if u == s || u == t {
			continue
		}
		if vcross2(pts[s*3:], pts[t*3:], pts[u*3:]) > eps {
			if r < 0 {
				pt = u
				r, _ = circumCircle(pts[s*3:], pts[t*3:], pts[u*3:], c[:])
				continue
			}
			d := vdist2(c[:], pts[u*3:])
			const tol float32 = 0.001
			if d > r*(1+tol) {
				continue
			} else if d < r*(1-tol) {
				pt = u
				r, _ = circumCircle(pts[s*3:], pts[t*3:], pts[u*3:], c[:])
			} else {
				if overlapEdges(pts, edges, *nedges, s, u) {
					continue
				}
				if overlapEdges(pts, edges, *nedges, t, u) {
					continue
				}
				pt = u
				r, _ = circumCircle(pts[s*3:], pts[t*3:], pts[u*3:], c[:])
			}
		}
	}

	if pt < npts {
		updateLeftFace(edges[e*4:], s, t, *nfaces)

		e = findEdge(edges, *nedges, pt, s)
		if e == evUndef {
			addEdge(edges, nedges, maxEdges, pt, s, *nfaces, evUndef)
		} else {
			updateLeftFace(edges[e*4:], pt, s, *nfaces)
		}

		e = findEdge(edges, *nedges, t, pt)
		if e == evUndef {
			addEdge(edges, nedges, maxEdges, t, pt, *nfaces, evUndef)
		} else {
			updateLeftFace(edges[e*4:], t, pt, *nfaces)
		}
		*nfaces++
	} else {
		updateLeftFace(edges[e*4:], s, t, evHull)
	}
}

func delaunayHull(npts int, pts []float32, nhull int, hull []int, tris, edges []int) ([]int, []int) {
	nfaces := 0
	nedges := 0
	maxEdges := npts * 10
	if cap(edges) < maxEdges*4 {
		edges = make([]int, maxEdges*4)
	}
	edges = edges[:maxEdges*4]

	for i, j := 0, nhull-1; i < nhull; j, i = i, i+1 {
		addEdge(edges, &nedges, maxEdges, hull[j], hull[i], evHull, evUndef)
	}

	currentEdge := 0
	for currentEdge < nedges {
		if edges[currentEdge*4+2] == evUndef {
			completeFacet(pts, npts, edges, &nedges, maxEdges, &nfaces, currentEdge)
		}
		if edges[currentEdge*4+3] == evUndef {
			completeFacet(pts, npts, edges, &nedges, maxEdges, &nfaces, currentEdge)
		}
		currentEdge++
	}

	if cap(tris) < nfaces*4 {
		tris = make([]int, nfaces*4)
	}
	tris = tris[:nfaces*4]
	for i := range tris {
		tris[i] = -1
	}

	for i := 0; i < nedges; i++ {
		e := edges[i*4:]
		if e[3] >= 0 {
			t := tris[e[3]*4:]
			if t[0] == -1 {
				t[0] = e[0]
				t[1] = e[1]
			} else if t[0] == e[1] {
				t[2] = e[0]
			} else if t[1] == e[0] {
				t[2] = e[1]
			}
		}
		if e[2] >= 0 {
			t := tris[e[2]*4:]
			if t[0] == -1 {
				t[0] = e[1]
				t[1] = e[0]
			} else if t[0] == e[0] {
				t[2] = e[1]
			} else if t[1] == e[1] {
				t[2] = e[0]
			}
		}
	}

	for i := 0; i < len(tris)/4; i++ {
		t := tris[i*4:]
		if t[0] == -1 || t[1] == -1 || t[2] == -1 {
			n := len(tris)
			t[0] = tris[n-4]
			t[1] = tris[n-3]
			t[2] = tris[n-2]
			t[3] = tris[n-1]
			tris = tris[:n-4]
			i--
		}
	}
	return tris, edges
}

func polyMinExtent(verts []float32, nverts int) float32 {
	minDist := fltMax
	for i := 0; i < nverts; i++ {
		ni := (i + 1) % nverts
		p1 := verts[i*3:]
		p2 := verts[ni*3:]
		var maxEdgeDist float32
		for j := 0; j < nverts; j++ {
			if j == i || j == ni {
				continue
			}
			d := distancePtSeg2d(verts[j*3:], p1, p2)
			maxEdgeDist = fmax(maxEdgeDist, d)
		}
		minDist = fmin(minDist, maxEdgeDist)
	}
	return sqrtf(minDist)
}

func triangulateHull(verts []float32, nhull int, hull []int, nin int, tris []int) []int {
	start, left, right := 0, 1, nhull-1

	dmin := fltMax
	for i := 0; i < nhull; i++ {
		if hull[i] >= nin {
			continue
		}
		pi := prevIdx(i, nhull)
		ni := nextIdx(i, nhull)
		pv := verts[hull[pi]*3:]
		cv := verts[hull[i]*3:]
		nv := verts[hull[ni]*3:]
		d := vdist2(pv, cv) + vdist2(cv, nv) + vdist2(nv, pv)
		if d < dmin {
			start = i
			left = ni
			right = pi
			dmin = d
		}
	}

	tris = append(tris, hull[start], hull[left], hull[right], 0)

	for nextIdx(left, nhull) != right {
		nleft := nextIdx(left, nhull)
		nright := prevIdx(right, nhull)

		cvleft := verts[hull[left]*3:]
		nvleft := verts[hull[nleft]*3:]
		cvright := verts[hull[right]*3:]
		nvright := verts[hull[nright]*3:]
		dleft := vdist2(cvleft, nvleft) + vdist2(nvleft, cvright)
		dright := vdist2(cvright, nvright) + vdist2(cvleft, nvright)

		if dleft < dright {
			tris = append(tris, hull[left], hull[nleft], hull[right], 0)
			left = nleft
		} else {
			tris = append(tris, hull[left], hull[nright], hull[right], 0)
			right = nright
		}
	}
	return tris
}

func getJitterX(i int) float32 {
	return (float32((uint32(i)*0x8da6b343)&0xffff)/65535.0*2.0 - 1.0)
}

func getJitterY(i int) float32 {
	return (float32((uint32(i)*0xd8163841)&0xffff)/65535.0*2.0 - 1.0)
}

func onHull(a, b, nhull int, hull []int) bool {
	if a >= nhull || b >= nhull {
		return false
	}
	for j, i := nhull-1, 0; i < nhull; j, i = i, i+1 {
		if a == hull[j] && b == hull[i] {
			return true
		}
	}
	return false
}

func setTriFlags(tris []int, nhull int, hull []int) {
	const detailEdgeBoundary = 0x1
	b := func(v bool) int {
		if v {
			return detailEdgeBoundary
		}
		return 0
	}
	for i := 0; i < len(tris); i += 4 {
		a := tris[i+0]
		bb := tris[i+1]
		c := tris[i+2]
		flags := 0
		flags |= b(onHull(a, bb, nhull, hull)) << 0
		flags |= b(onHull(bb, c, nhull, hull)) << 2
		flags |= b(onHull(c, a, nhull, hull)) << 4
		tris[i+3] = flags
	}
}

type detailScratch struct {
	tris, edges, samples []int
}

func buildPolyDetail(in []float32, nin int, sampleDist, sampleMaxError float32, heightSearchRadius int,
	chf *CompactHeightfield, hp *heightPatch, verts []float32, sc *detailScratch) int {
	const maxVerts = 127
	const maxTris = 255
	const maxVertsPerEdge = 32
	var edge [(maxVertsPerEdge + 1) * 3]float32
	var hull [maxVerts]int
	nhull := 0

	nverts := nin
	for i := 0; i < nin; i++ {
		vcopy(verts[i*3:], in[i*3:])
	}

	sc.edges = sc.edges[:0]
	sc.tris = sc.tris[:0]

	cs := chf.Cs
	ics := 1.0 / cs

	minExtent := polyMinExtent(verts, nverts)

	if sampleDist > 0 {
		for i, j := 0, nin-1; i < nin; j, i = i, i+1 {
			vj := in[j*3:]
			vi := in[i*3:]
			swapped := false
			if fabs(vj[0]-vi[0]) < 1e-6 {
				if vj[2] > vi[2] {
					vj, vi = vi, vj
					swapped = true
				}
			} else {
				if vj[0] > vi[0] {
					vj, vi = vi, vj
					swapped = true
				}
			}
			dx := vi[0] - vj[0]
			dy := vi[1] - vj[1]
			dz := vi[2] - vj[2]
			d := sqrtf(dx*dx + dz*dz)
			nn := 1 + int(floorf(d/sampleDist))
			if nn >= maxVertsPerEdge {
				nn = maxVertsPerEdge - 1
			}
			if nverts+nn >= maxVerts {
				nn = maxVerts - 1 - nverts
			}

			for k := 0; k <= nn; k++ {
				u := float32(k) / float32(nn)
				pos := edge[k*3:]
				pos[0] = vj[0] + dx*u
				pos[1] = vj[1] + dy*u
				pos[2] = vj[2] + dz*u
				pos[1] = float32(getHeight(pos[0], pos[1], pos[2], ics, chf.Ch, heightSearchRadius, hp)) * chf.Ch
			}

			var idx [maxVertsPerEdge]int
			idx[0] = 0
			idx[1] = nn
			nidx := 2
			for k := 0; k < nidx-1; {
				a := idx[k]
				b := idx[k+1]
				va := edge[a*3:]
				vb := edge[b*3:]
				var maxd float32
				maxi := -1
				for m := a + 1; m < b; m++ {
					dev := distancePtSeg(edge[m*3:], va, vb)
					if dev > maxd {
						maxd = dev
						maxi = m
					}
				}
				if maxi != -1 && maxd > sampleMaxError*sampleMaxError {
					for m := nidx; m > k; m-- {
						idx[m] = idx[m-1]
					}
					idx[k+1] = maxi
					nidx++
				} else {
					k++
				}
			}

			hull[nhull] = j
			nhull++
			if swapped {
				for k := nidx - 2; k > 0; k-- {
					vcopy(verts[nverts*3:], edge[idx[k]*3:])
					hull[nhull] = nverts
					nhull++
					nverts++
				}
			} else {
				for k := 1; k < nidx-1; k++ {
					vcopy(verts[nverts*3:], edge[idx[k]*3:])
					hull[nhull] = nverts
					nhull++
					nverts++
				}
			}
		}
	}

	if minExtent < sampleDist*2 {
		sc.tris = triangulateHull(verts, nhull, hull[:], nin, sc.tris)
		setTriFlags(sc.tris, nhull, hull[:])
		return nverts
	}

	sc.tris = triangulateHull(verts, nhull, hull[:], nin, sc.tris)

	if len(sc.tris) == 0 {
		return nverts
	}

	if sampleDist > 0 {
		var bmin, bmax [3]float32
		vcopy(bmin[:], in)
		vcopy(bmax[:], in)
		for i := 1; i < nin; i++ {
			vmin(bmin[:], in[i*3:])
			vmax(bmax[:], in[i*3:])
		}
		x0 := int(floorf(bmin[0] / sampleDist))
		x1 := int(ceilf(bmax[0] / sampleDist))
		z0 := int(floorf(bmin[2] / sampleDist))
		z1 := int(ceilf(bmax[2] / sampleDist))
		sc.samples = sc.samples[:0]
		for z := z0; z < z1; z++ {
			for x := x0; x < x1; x++ {
				var pt [3]float32
				pt[0] = float32(x) * sampleDist
				pt[1] = (bmax[1] + bmin[1]) * 0.5
				pt[2] = float32(z) * sampleDist
				if distToPoly(nin, in, pt[:]) > -sampleDist/2 {
					continue
				}
				sc.samples = append(sc.samples, x, int(getHeight(pt[0], pt[1], pt[2], ics, chf.Ch, heightSearchRadius, hp)), z, 0)
			}
		}

		nsamples := len(sc.samples) / 4
		for iter := 0; iter < nsamples; iter++ {
			if nverts >= maxVerts {
				break
			}
			var bestpt [3]float32
			var bestd float32
			besti := -1
			for i := 0; i < nsamples; i++ {
				s := sc.samples[i*4:]
				if s[3] != 0 {
					continue
				}
				var pt [3]float32
				pt[0] = float32(s[0])*sampleDist + getJitterX(i)*cs*0.1
				pt[1] = float32(s[1]) * chf.Ch
				pt[2] = float32(s[2])*sampleDist + getJitterY(i)*cs*0.1
				if len(sc.tris) == 0 {
					continue
				}
				d := distToTriMesh(pt[:], verts, sc.tris, len(sc.tris)/4)
				if d < 0 {
					continue
				}
				if d > bestd {
					bestd = d
					besti = i
					bestpt = pt
				}
			}
			if bestd <= sampleMaxError || besti == -1 {
				break
			}
			sc.samples[besti*4+3] = 1
			vcopy(verts[nverts*3:], bestpt[:])
			nverts++

			sc.edges = sc.edges[:0]
			sc.tris = sc.tris[:0]
			sc.tris, sc.edges = delaunayHull(nverts, verts, nhull, hull[:], sc.tris, sc.edges)
		}
	}

	ntris := len(sc.tris) / 4
	if ntris > maxTris {
		sc.tris = sc.tris[:maxTris*4]
	}
	setTriFlags(sc.tris, nhull, hull[:])
	return nverts
}

var seedOffset = [9 * 2]int{0, 0, -1, -1, 0, -1, 1, -1, 1, 0, 1, 1, 0, 1, -1, 1, -1, 0}

func seedArrayWithPolyCenter(chf *CompactHeightfield, poly []uint16, npoly int, verts []uint16, bs int,
	hp *heightPatch, array []int) []int {
	startCellX, startCellY, startSpanIndex := 0, 0, -1
	dmin := unsetHeight
	for j := 0; j < npoly && dmin > 0; j++ {
		for k := 0; k < 9 && dmin > 0; k++ {
			ax := int(verts[int(poly[j])*3+0]) + seedOffset[k*2+0]
			ay := int(verts[int(poly[j])*3+1])
			az := int(verts[int(poly[j])*3+2]) + seedOffset[k*2+1]
			if ax < hp.xmin || ax >= hp.xmin+hp.width || az < hp.ymin || az >= hp.ymin+hp.height {
				continue
			}
			c := chf.Cells[(ax+bs)+(az+bs)*chf.Width]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni && dmin > 0; i++ {
				s := &chf.Spans[i]
				d := iabs(ay - int(s.Y))
				if d < dmin {
					startCellX = ax
					startCellY = az
					startSpanIndex = i
					dmin = d
				}
			}
		}
	}

	pcx, pcy := 0, 0
	for j := 0; j < npoly; j++ {
		pcx += int(verts[int(poly[j])*3+0])
		pcy += int(verts[int(poly[j])*3+2])
	}
	pcx /= npoly
	pcy /= npoly

	array = array[:0]
	array = append(array, startCellX, startCellY, startSpanIndex)

	dirs := [4]int{0, 1, 2, 3}
	n := hp.width * hp.height
	for i := 0; i < n; i++ {
		hp.data[i] = 0
	}
	cx, cy, ci := -1, -1, -1
	for {
		if len(array) < 3 {
			break
		}
		ci = array[len(array)-1]
		cy = array[len(array)-2]
		cx = array[len(array)-3]
		array = array[:len(array)-3]

		if cx == pcx && cy == pcy {
			break
		}

		var directDir int
		if cx == pcx {
			if pcy > cy {
				directDir = GetDirForOffset(0, 1)
			} else {
				directDir = GetDirForOffset(0, -1)
			}
		} else {
			if pcx > cx {
				directDir = GetDirForOffset(1, 0)
			} else {
				directDir = GetDirForOffset(-1, 0)
			}
		}

		dirs[directDir], dirs[3] = dirs[3], dirs[directDir]

		cs := &chf.Spans[ci]
		for i := 0; i < 4; i++ {
			dir := dirs[i]
			if GetCon(cs, dir) == NotConnected {
				continue
			}
			newX := cx + GetDirOffsetX(dir)
			newY := cy + GetDirOffsetY(dir)
			hpx := newX - hp.xmin
			hpy := newY - hp.ymin
			if hpx < 0 || hpx >= hp.width || hpy < 0 || hpy >= hp.height {
				continue
			}
			if hp.data[hpx+hpy*hp.width] != 0 {
				continue
			}
			hp.data[hpx+hpy*hp.width] = 1
			array = append(array, newX, newY, int(chf.Cells[(newX+bs)+(newY+bs)*chf.Width].Index)+GetCon(cs, dir))
		}

		dirs[directDir], dirs[3] = dirs[3], dirs[directDir]
	}

	array = array[:0]
	array = append(array, cx+bs, cy+bs, ci)

	for i := 0; i < n; i++ {
		hp.data[i] = 0xffff
	}
	cs := &chf.Spans[ci]
	hp.data[cx-hp.xmin+(cy-hp.ymin)*hp.width] = cs.Y
	return array
}

func getHeightData(chf *CompactHeightfield, poly []uint16, npoly int, verts []uint16, bs int,
	hp *heightPatch, queue []int, region int) []int {
	queue = queue[:0]
	n := hp.width * hp.height
	for i := 0; i < n; i++ {
		hp.data[i] = 0xffff
	}

	empty := true

	if region != int(MultipleRegs) {
		for hy := 0; hy < hp.height; hy++ {
			y := hp.ymin + hy + bs
			for hx := 0; hx < hp.width; hx++ {
				x := hp.xmin + hx + bs
				c := chf.Cells[x+y*chf.Width]
				for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
					s := &chf.Spans[i]
					if int(s.Reg) == region {
						hp.data[hx+hy*hp.width] = s.Y
						empty = false
						border := false
						for dir := 0; dir < 4; dir++ {
							if GetCon(s, dir) != NotConnected {
								ax := x + GetDirOffsetX(dir)
								ay := y + GetDirOffsetY(dir)
								ai := int(chf.Cells[ax+ay*chf.Width].Index) + GetCon(s, dir)
								as := &chf.Spans[ai]
								if int(as.Reg) != region {
									border = true
									break
								}
							}
						}
						if border {
							queue = append(queue, x, y, i)
						}
						break
					}
				}
			}
		}
	}

	if empty {
		queue = seedArrayWithPolyCenter(chf, poly, npoly, verts, bs, hp, queue)
	}

	const retractSize = 256
	head := 0

	for head*3 < len(queue) {
		cx := queue[head*3+0]
		cy := queue[head*3+1]
		ci := queue[head*3+2]
		head++
		if head >= retractSize {
			head = 0
			if len(queue) > retractSize*3 {
				copy(queue, queue[retractSize*3:])
			}
			queue = queue[:len(queue)-retractSize*3]
		}

		cs := &chf.Spans[ci]
		for dir := 0; dir < 4; dir++ {
			if GetCon(cs, dir) == NotConnected {
				continue
			}
			ax := cx + GetDirOffsetX(dir)
			ay := cy + GetDirOffsetY(dir)
			hx := ax - hp.xmin - bs
			hy := ay - hp.ymin - bs

			if uint(hx) >= uint(hp.width) || uint(hy) >= uint(hp.height) {
				continue
			}
			if hp.data[hx+hy*hp.width] != unsetHeight {
				continue
			}
			ai := int(chf.Cells[ax+ay*chf.Width].Index) + GetCon(cs, dir)
			as := &chf.Spans[ai]
			hp.data[hx+hy*hp.width] = as.Y
			queue = append(queue, ax, ay, ai)
		}
	}
	return queue
}

// BuildPolyMeshDetail builds a detail mesh that approximates the height of
// each polygon (rcBuildPolyMeshDetail).
func BuildPolyMeshDetail(mesh *PolyMesh, chf *CompactHeightfield, sampleDist, sampleMaxError float32) (*PolyMeshDetail, error) {
	dmesh := &PolyMeshDetail{}
	if mesh.NVerts == 0 || mesh.NPolys == 0 {
		return dmesh, nil
	}

	nvp := mesh.Nvp
	cs := mesh.Cs
	ch := mesh.Ch
	orig := mesh.Bmin
	borderSize := mesh.BorderSize
	heightSearchRadius := imax(1, int(ceilf(mesh.MaxEdgeError)))

	sc := &detailScratch{
		tris:    make([]int, 0, 512),
		edges:   make([]int, 0, 64),
		samples: make([]int, 0, 512),
	}
	arr := make([]int, 0, 512)
	var verts [256 * 3]float32
	var hp heightPatch
	nPolyVerts := 0
	maxhw, maxhh := 0, 0

	bounds := make([]int, mesh.NPolys*4)
	poly := make([]float32, nvp*3)

	for i := 0; i < mesh.NPolys; i++ {
		p := mesh.Polys[i*nvp*2:]
		xmin := chf.Width
		xmax := 0
		ymin := chf.Height
		ymax := 0
		for j := 0; j < nvp; j++ {
			if p[j] == MeshNullIdx {
				break
			}
			v := mesh.Verts[int(p[j])*3:]
			xmin = imin(xmin, int(v[0]))
			xmax = imax(xmax, int(v[0]))
			ymin = imin(ymin, int(v[2]))
			ymax = imax(ymax, int(v[2]))
			nPolyVerts++
		}
		xmin = imax(0, xmin-1)
		xmax = imin(chf.Width, xmax+1)
		ymin = imax(0, ymin-1)
		ymax = imin(chf.Height, ymax+1)
		bounds[i*4+0] = xmin
		bounds[i*4+1] = xmax
		bounds[i*4+2] = ymin
		bounds[i*4+3] = ymax
		if xmin >= xmax || ymin >= ymax {
			continue
		}
		maxhw = imax(maxhw, xmax-xmin)
		maxhh = imax(maxhh, ymax-ymin)
	}

	hp.data = make([]uint16, maxhw*maxhh)

	dmesh.NMeshes = mesh.NPolys
	dmesh.Meshes = make([]uint32, dmesh.NMeshes*4)

	vcap := nPolyVerts + nPolyVerts/2
	tcap := vcap * 2
	dmesh.Verts = make([]float32, 0, vcap*3)
	dmesh.Tris = make([]uint8, 0, tcap*4)

	for i := 0; i < mesh.NPolys; i++ {
		p := mesh.Polys[i*nvp*2:]

		npoly := 0
		for j := 0; j < nvp; j++ {
			if p[j] == MeshNullIdx {
				break
			}
			v := mesh.Verts[int(p[j])*3:]
			poly[j*3+0] = float32(v[0]) * cs
			poly[j*3+1] = float32(v[1]) * ch
			poly[j*3+2] = float32(v[2]) * cs
			npoly++
		}

		hp.xmin = bounds[i*4+0]
		hp.ymin = bounds[i*4+2]
		hp.width = bounds[i*4+1] - bounds[i*4+0]
		hp.height = bounds[i*4+3] - bounds[i*4+2]
		arr = getHeightData(chf, p, npoly, mesh.Verts, borderSize, &hp, arr, int(mesh.Regs[i]))

		nverts := buildPolyDetail(poly, npoly, sampleDist, sampleMaxError, heightSearchRadius, chf, &hp, verts[:], sc)

		for j := 0; j < nverts; j++ {
			verts[j*3+0] += orig[0]
			verts[j*3+1] += orig[1] + chf.Ch
			verts[j*3+2] += orig[2]
		}
		for j := 0; j < npoly; j++ {
			poly[j*3+0] += orig[0]
			poly[j*3+1] += orig[1]
			poly[j*3+2] += orig[2]
		}

		ntris := len(sc.tris) / 4

		dmesh.Meshes[i*4+0] = uint32(dmesh.NVerts)
		dmesh.Meshes[i*4+1] = uint32(nverts)
		dmesh.Meshes[i*4+2] = uint32(dmesh.NTris)
		dmesh.Meshes[i*4+3] = uint32(ntris)

		dmesh.Verts = append(dmesh.Verts, verts[:nverts*3]...)
		dmesh.NVerts += nverts

		for j := 0; j < ntris; j++ {
			t := sc.tris[j*4:]
			dmesh.Tris = append(dmesh.Tris, uint8(t[0]), uint8(t[1]), uint8(t[2]), uint8(t[3]))
		}
		dmesh.NTris += ntris
	}
	return dmesh, nil
}

// MergePolyMeshDetails merges detail meshes (rcMergePolyMeshDetails).
func MergePolyMeshDetails(meshes []*PolyMeshDetail) *PolyMeshDetail {
	out := &PolyMeshDetail{}
	for _, dm := range meshes {
		if dm == nil {
			continue
		}
		for j := 0; j < dm.NMeshes; j++ {
			src := dm.Meshes[j*4:]
			out.Meshes = append(out.Meshes, uint32(out.NVerts)+src[0], src[1], uint32(out.NTris)+src[2], src[3])
			out.NMeshes++
		}
		out.Verts = append(out.Verts, dm.Verts[:dm.NVerts*3]...)
		out.NVerts += dm.NVerts
		out.Tris = append(out.Tris, dm.Tris[:dm.NTris*4]...)
		out.NTris += dm.NTris
	}
	return out
}
