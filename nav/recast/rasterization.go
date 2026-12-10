// Ported from recastnavigation Recast/Source/RecastRasterization.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port.

package recast

func overlapBounds(amin, amax, bmin, bmax []float32) bool {
	return amin[0] <= bmax[0] && amax[0] >= bmin[0] &&
		amin[1] <= bmax[1] && amax[1] >= bmin[1] &&
		amin[2] <= bmax[2] && amax[2] >= bmin[2]
}

func (hf *Heightfield) allocSpan() *Span {
	if hf.freelist == nil || hf.freelist.Next == nil {
		pool := make([]Span, SpansPerPool)
		hf.pools = append(hf.pools, pool)
		free := hf.freelist
		for i := SpansPerPool - 1; i >= 0; i-- {
			pool[i].Next = free
			free = &pool[i]
		}
		hf.freelist = free
	}
	s := hf.freelist
	hf.freelist = s.Next
	return s
}

func (hf *Heightfield) freeSpan(s *Span) {
	if s == nil {
		return
	}
	s.Next = hf.freelist
	hf.freelist = s
}

func (hf *Heightfield) addSpan(x, z int, smin, smax uint16, area uint8, flagMergeThreshold int) {
	s := hf.allocSpan()
	s.Smin = smin & SpanMaxHeight
	s.Smax = smax & SpanMaxHeight
	s.Area = area & 0x3f
	s.Next = nil

	idx := x + z*hf.Width
	var prev *Span
	cur := hf.Spans[idx]
	for cur != nil {
		if cur.Smin > s.Smax {
			break
		}
		if cur.Smax < s.Smin {
			prev = cur
			cur = cur.Next
		} else {
			if cur.Smin < s.Smin {
				s.Smin = cur.Smin
			}
			if cur.Smax > s.Smax {
				s.Smax = cur.Smax
			}
			if iabs(int(s.Smax)-int(cur.Smax)) <= flagMergeThreshold {
				if cur.Area > s.Area {
					s.Area = cur.Area
				}
			}
			next := cur.Next
			hf.freeSpan(cur)
			if prev != nil {
				prev.Next = next
			} else {
				hf.Spans[idx] = next
			}
			cur = next
		}
	}
	if prev != nil {
		s.Next = prev.Next
		prev.Next = s
	} else {
		s.Next = hf.Spans[idx]
		hf.Spans[idx] = s
	}
}

// AddSpan adds a span to column (x, z), merging with overlapping spans
// (rcAddSpan). Empty or inverted spans are ignored.
func (hf *Heightfield) AddSpan(x, z int, smin, smax uint16, area uint8, flagMergeThreshold int) {
	if smin >= smax {
		return
	}
	hf.addSpan(x, z, smin, smax, area, flagMergeThreshold)
}

const (
	axisX = 0
	axisY = 1
	axisZ = 2
)

// dividePoly splits a convex polygon along an axis-aligned line.
func dividePoly(in []float32, nin int, out1 []float32, out2 []float32, axisOffset float32, axis int) (n1, n2 int) {
	var d [12]float32
	for i := 0; i < nin; i++ {
		d[i] = axisOffset - in[i*3+axis]
	}
	m, n := 0, 0
	for a, b := 0, nin-1; a < nin; b, a = a, a+1 {
		sameSide := (d[a] >= 0) == (d[b] >= 0)
		if !sameSide {
			s := d[b] / (d[b] - d[a])
			out1[m*3+0] = in[b*3+0] + (in[a*3+0]-in[b*3+0])*s
			out1[m*3+1] = in[b*3+1] + (in[a*3+1]-in[b*3+1])*s
			out1[m*3+2] = in[b*3+2] + (in[a*3+2]-in[b*3+2])*s
			vcopy(out2[n*3:], out1[m*3:])
			m++
			n++
			if d[a] > 0 {
				vcopy(out1[m*3:], in[a*3:])
				m++
			} else if d[a] < 0 {
				vcopy(out2[n*3:], in[a*3:])
				n++
			}
		} else {
			if d[a] >= 0 {
				vcopy(out1[m*3:], in[a*3:])
				m++
				if d[a] != 0 {
					continue
				}
			}
			vcopy(out2[n*3:], in[a*3:])
			n++
		}
	}
	return m, n
}

func rasterizeTri(v0, v1, v2 []float32, area uint8, hf *Heightfield, hfBBMin, hfBBMax []float32,
	cs, ics, ich float32, flagMergeThreshold int) {
	var tmin, tmax [3]float32
	vcopy(tmin[:], v0)
	vmin(tmin[:], v1)
	vmin(tmin[:], v2)
	vcopy(tmax[:], v0)
	vmax(tmax[:], v1)
	vmax(tmax[:], v2)

	if !overlapBounds(tmin[:], tmax[:], hfBBMin, hfBBMax) {
		return
	}

	w := hf.Width
	h := hf.Height
	by := hfBBMax[1] - hfBBMin[1]

	z0 := int((tmin[2] - hfBBMin[2]) * ics)
	z1 := int((tmax[2] - hfBBMin[2]) * ics)
	z0 = iclamp(z0, -1, h-1)
	z1 = iclamp(z1, 0, h-1)

	var buf [7 * 3 * 4]float32
	in := buf[0 : 7*3]
	inRow := buf[7*3 : 14*3]
	p1 := buf[14*3 : 21*3]
	p2 := buf[21*3 : 28*3]

	vcopy(in[0:], v0)
	vcopy(in[3:], v1)
	vcopy(in[6:], v2)
	var nvRow int
	nvIn := 3

	for z := z0; z <= z1; z++ {
		cellZ := hfBBMin[2] + float32(z)*cs
		nvRow, nvIn = dividePoly(in, nvIn, inRow, p1, cellZ+cs, axisZ)
		in, p1 = p1, in
		if nvRow < 3 {
			continue
		}
		if z < 0 {
			continue
		}
		minX := inRow[0]
		maxX := inRow[0]
		for i := 1; i < nvRow; i++ {
			if minX > inRow[i*3] {
				minX = inRow[i*3]
			}
			if maxX < inRow[i*3] {
				maxX = inRow[i*3]
			}
		}
		x0 := int((minX - hfBBMin[0]) * ics)
		x1 := int((maxX - hfBBMin[0]) * ics)
		if x1 < 0 || x0 >= w {
			continue
		}
		x0 = iclamp(x0, -1, w-1)
		x1 = iclamp(x1, 0, w-1)

		var nv int
		nv2 := nvRow
		for x := x0; x <= x1; x++ {
			cx := hfBBMin[0] + float32(x)*cs
			nv, nv2 = dividePoly(inRow, nv2, p1, p2, cx+cs, axisX)
			inRow, p2 = p2, inRow
			if nv < 3 {
				continue
			}
			if x < 0 {
				continue
			}
			smin := p1[1]
			smax := p1[1]
			for i := 1; i < nv; i++ {
				smin = fmin(smin, p1[i*3+1])
				smax = fmax(smax, p1[i*3+1])
			}
			smin -= hfBBMin[1]
			smax -= hfBBMin[1]
			if smax < 0.0 {
				continue
			}
			if smin > by {
				continue
			}
			if smin < 0.0 {
				smin = 0
			}
			if smax > by {
				smax = by
			}
			ismin := uint16(iclamp(int(floorf(smin*ich)), 0, SpanMaxHeight))
			ismax := uint16(iclamp(int(ceilf(smax*ich)), int(ismin)+1, SpanMaxHeight))
			hf.addSpan(x, z, ismin, ismax, area, flagMergeThreshold)
		}
	}
}

// RasterizeTriangle rasterizes one triangle into the heightfield (rcRasterizeTriangle).
func RasterizeTriangle(v0, v1, v2 []float32, area uint8, hf *Heightfield, flagMergeThreshold int) {
	ics := 1.0 / hf.Cs
	ich := 1.0 / hf.Ch
	rasterizeTri(v0, v1, v2, area, hf, hf.Bmin[:], hf.Bmax[:], hf.Cs, ics, ich, flagMergeThreshold)
}

// RasterizeTriangles rasterizes indexed triangles (rcRasterizeTriangles).
// areas holds one area id per triangle.
func RasterizeTriangles(verts []float32, tris []int32, areas []uint8, hf *Heightfield, flagMergeThreshold int) {
	ics := 1.0 / hf.Cs
	ich := 1.0 / hf.Ch
	nt := len(tris) / 3
	for i := 0; i < nt; i++ {
		v0 := verts[tris[i*3+0]*3:]
		v1 := verts[tris[i*3+1]*3:]
		v2 := verts[tris[i*3+2]*3:]
		rasterizeTri(v0, v1, v2, areas[i], hf, hf.Bmin[:], hf.Bmax[:], hf.Cs, ics, ich, flagMergeThreshold)
	}
}

// RasterizeTriangleSoup rasterizes non-indexed triangles (9 floats each)
// (rcRasterizeTriangles, flat variant).
func RasterizeTriangleSoup(verts []float32, areas []uint8, hf *Heightfield, flagMergeThreshold int) {
	ics := 1.0 / hf.Cs
	ich := 1.0 / hf.Ch
	nt := len(verts) / 9
	for i := 0; i < nt; i++ {
		rasterizeTri(verts[i*9:], verts[i*9+3:], verts[i*9+6:], areas[i], hf, hf.Bmin[:], hf.Bmax[:], hf.Cs, ics, ich, flagMergeThreshold)
	}
}
