// Ported from recastnavigation Recast/Source/RecastArea.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port.

package recast

func insertSort(data []uint8) {
	for i := 1; i < len(data); i++ {
		v := data[i]
		j := i - 1
		for ; j >= 0 && data[j] > v; j-- {
			data[j+1] = data[j]
		}
		data[j+1] = v
	}
}

func pointInPolyArea(verts []float32, p []float32) bool {
	nv := len(verts) / 3
	c := false
	for i, j := 0, nv-1; i < nv; j, i = i, i+1 {
		vi := verts[i*3:]
		vj := verts[j*3:]
		if (vi[2] > p[2]) == (vj[2] > p[2]) {
			continue
		}
		if p[0] >= (vj[0]-vi[0])*(p[2]-vi[2])/(vj[2]-vi[2])+vi[0] {
			continue
		}
		c = !c
	}
	return c
}

// ErodeWalkableArea erodes the walkable area by radius (in cells)
// (rcErodeWalkableArea).
func ErodeWalkableArea(radius int, chf *CompactHeightfield) {
	w, h := chf.Width, chf.Height
	dist := make([]uint8, chf.SpanCount)
	for i := range dist {
		dist[i] = 0xff
	}

	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := chf.Cells[x+y*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				if chf.Areas[i] == NullArea {
					dist[i] = 0
					continue
				}
				s := &chf.Spans[i]
				nc := 0
				for dir := 0; dir < 4; dir++ {
					con := GetCon(s, dir)
					if con == NotConnected {
						break
					}
					nx := x + GetDirOffsetX(dir)
					ny := y + GetDirOffsetY(dir)
					ni := int(chf.Cells[nx+ny*w].Index) + con
					if chf.Areas[ni] == NullArea {
						break
					}
					nc++
				}
				if nc != 4 {
					dist[i] = 0
				}
			}
		}
	}

	upd := func(i, ai, add int) {
		nd := uint8(imin(int(dist[ai])+add, 255))
		if nd < dist[i] {
			dist[i] = nd
		}
	}

	// Pass 1
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := chf.Cells[x+y*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				s := &chf.Spans[i]
				if GetCon(s, 0) != NotConnected {
					ax := x + GetDirOffsetX(0)
					ay := y + GetDirOffsetY(0)
					ai := int(chf.Cells[ax+ay*w].Index) + GetCon(s, 0)
					as := &chf.Spans[ai]
					upd(i, ai, 2)
					if GetCon(as, 3) != NotConnected {
						bx := ax + GetDirOffsetX(3)
						by := ay + GetDirOffsetY(3)
						bi := int(chf.Cells[bx+by*w].Index) + GetCon(as, 3)
						upd(i, bi, 3)
					}
				}
				if GetCon(s, 3) != NotConnected {
					ax := x + GetDirOffsetX(3)
					ay := y + GetDirOffsetY(3)
					ai := int(chf.Cells[ax+ay*w].Index) + GetCon(s, 3)
					as := &chf.Spans[ai]
					upd(i, ai, 2)
					if GetCon(as, 2) != NotConnected {
						bx := ax + GetDirOffsetX(2)
						by := ay + GetDirOffsetY(2)
						bi := int(chf.Cells[bx+by*w].Index) + GetCon(as, 2)
						upd(i, bi, 3)
					}
				}
			}
		}
	}

	// Pass 2
	for y := h - 1; y >= 0; y-- {
		for x := w - 1; x >= 0; x-- {
			c := chf.Cells[x+y*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				s := &chf.Spans[i]
				if GetCon(s, 2) != NotConnected {
					ax := x + GetDirOffsetX(2)
					ay := y + GetDirOffsetY(2)
					ai := int(chf.Cells[ax+ay*w].Index) + GetCon(s, 2)
					as := &chf.Spans[ai]
					upd(i, ai, 2)
					if GetCon(as, 1) != NotConnected {
						bx := ax + GetDirOffsetX(1)
						by := ay + GetDirOffsetY(1)
						bi := int(chf.Cells[bx+by*w].Index) + GetCon(as, 1)
						upd(i, bi, 3)
					}
				}
				if GetCon(s, 1) != NotConnected {
					ax := x + GetDirOffsetX(1)
					ay := y + GetDirOffsetY(1)
					ai := int(chf.Cells[ax+ay*w].Index) + GetCon(s, 1)
					as := &chf.Spans[ai]
					upd(i, ai, 2)
					if GetCon(as, 0) != NotConnected {
						bx := ax + GetDirOffsetX(0)
						by := ay + GetDirOffsetY(0)
						bi := int(chf.Cells[bx+by*w].Index) + GetCon(as, 0)
						upd(i, bi, 3)
					}
				}
			}
		}
	}

	thr := uint8(radius * 2)
	for i := 0; i < chf.SpanCount; i++ {
		if dist[i] < thr {
			chf.Areas[i] = NullArea
		}
	}
}

// MedianFilterWalkableArea applies a 3x3 median filter to area ids
// (rcMedianFilterWalkableArea).
func MedianFilterWalkableArea(chf *CompactHeightfield) {
	w, h := chf.Width, chf.Height
	areas := make([]uint8, chf.SpanCount)
	for i := range areas {
		areas[i] = 0xff
	}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := chf.Cells[x+y*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				s := &chf.Spans[i]
				if chf.Areas[i] == NullArea {
					areas[i] = chf.Areas[i]
					continue
				}
				var nei [9]uint8
				for j := range nei {
					nei[j] = chf.Areas[i]
				}
				for dir := 0; dir < 4; dir++ {
					if GetCon(s, dir) == NotConnected {
						continue
					}
					ax := x + GetDirOffsetX(dir)
					ay := y + GetDirOffsetY(dir)
					ai := int(chf.Cells[ax+ay*w].Index) + GetCon(s, dir)
					if chf.Areas[ai] != NullArea {
						nei[dir*2+0] = chf.Areas[ai]
					}
					as := &chf.Spans[ai]
					dir2 := (dir + 1) & 3
					if c2 := GetCon(as, dir2); c2 != NotConnected {
						bx := ax + GetDirOffsetX(dir2)
						by := ay + GetDirOffsetY(dir2)
						bi := int(chf.Cells[bx+by*w].Index) + c2
						if chf.Areas[bi] != NullArea {
							nei[dir*2+1] = chf.Areas[bi]
						}
					}
				}
				insertSort(nei[:])
				areas[i] = nei[4]
			}
		}
	}
	copy(chf.Areas, areas)
}

// MarkBoxArea sets the area id of spans inside an AABB (rcMarkBoxArea).
func MarkBoxArea(bmin, bmax [3]float32, areaID uint8, chf *CompactHeightfield) {
	w, h := chf.Width, chf.Height
	minx := int((bmin[0] - chf.Bmin[0]) / chf.Cs)
	miny := int((bmin[1] - chf.Bmin[1]) / chf.Ch)
	minz := int((bmin[2] - chf.Bmin[2]) / chf.Cs)
	maxx := int((bmax[0] - chf.Bmin[0]) / chf.Cs)
	maxy := int((bmax[1] - chf.Bmin[1]) / chf.Ch)
	maxz := int((bmax[2] - chf.Bmin[2]) / chf.Cs)
	if maxx < 0 || minx >= w || maxz < 0 || minz >= h {
		return
	}
	minx = imax(minx, 0)
	maxx = imin(maxx, w-1)
	minz = imax(minz, 0)
	maxz = imin(maxz, h-1)
	for z := minz; z <= maxz; z++ {
		for x := minx; x <= maxx; x++ {
			c := chf.Cells[x+z*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				s := &chf.Spans[i]
				if int(s.Y) < miny || int(s.Y) > maxy {
					continue
				}
				if chf.Areas[i] == NullArea {
					continue
				}
				chf.Areas[i] = areaID
			}
		}
	}
}

// MarkConvexPolyArea sets the area id of spans inside a convex polygon
// extruded between minY and maxY (rcMarkConvexPolyArea).
func MarkConvexPolyArea(verts []float32, minY, maxY float32, areaID uint8, chf *CompactHeightfield) {
	w, h := chf.Width, chf.Height
	var bmin, bmax [3]float32
	vcopy(bmin[:], verts)
	vcopy(bmax[:], verts)
	nv := len(verts) / 3
	for i := 1; i < nv; i++ {
		vmin(bmin[:], verts[i*3:])
		vmax(bmax[:], verts[i*3:])
	}
	bmin[1] = minY
	bmax[1] = maxY

	minx := int((bmin[0] - chf.Bmin[0]) / chf.Cs)
	miny := int((bmin[1] - chf.Bmin[1]) / chf.Ch)
	minz := int((bmin[2] - chf.Bmin[2]) / chf.Cs)
	maxx := int((bmax[0] - chf.Bmin[0]) / chf.Cs)
	maxy := int((bmax[1] - chf.Bmin[1]) / chf.Ch)
	maxz := int((bmax[2] - chf.Bmin[2]) / chf.Cs)
	if maxx < 0 || minx >= w || maxz < 0 || minz >= h {
		return
	}
	minx = imax(minx, 0)
	maxx = imin(maxx, w-1)
	minz = imax(minz, 0)
	maxz = imin(maxz, h-1)

	for z := minz; z <= maxz; z++ {
		for x := minx; x <= maxx; x++ {
			c := chf.Cells[x+z*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				s := &chf.Spans[i]
				if chf.Areas[i] == NullArea {
					continue
				}
				if int(s.Y) < miny || int(s.Y) > maxy {
					continue
				}
				p := [3]float32{
					chf.Bmin[0] + (float32(x)+0.5)*chf.Cs,
					0,
					chf.Bmin[2] + (float32(z)+0.5)*chf.Cs,
				}
				if pointInPolyArea(verts, p[:]) {
					chf.Areas[i] = areaID
				}
			}
		}
	}
}

const areaEpsilon float32 = 1e-6

func vsafeNormalize(v []float32) {
	sq := v[0]*v[0] + v[1]*v[1] + v[2]*v[2]
	if sq > areaEpsilon {
		inv := 1.0 / sqrtf(sq)
		v[0] *= inv
		v[1] *= inv
		v[2] *= inv
	}
}

// OffsetPoly expands a polygon by offset, beveling sharp corners
// (rcOffsetPoly). It returns nil if more than maxOutVerts would be needed.
func OffsetPoly(verts []float32, offset float32, maxOutVerts int) []float32 {
	const miterLimit float32 = 1.20
	nv := len(verts) / 3
	out := make([]float32, 0, maxOutVerts*3)
	n := 0
	for i := 0; i < nv; i++ {
		a := verts[((i+nv-1)%nv)*3:]
		b := verts[i*3:]
		c := verts[((i+1)%nv)*3:]
		var prev, cur [3]float32
		vsub(prev[:], b, a)
		prev[1] = 0
		vsafeNormalize(prev[:])
		vsub(cur[:], c, b)
		cur[1] = 0
		vsafeNormalize(cur[:])
		cross := cur[0]*prev[2] - prev[0]*cur[2]
		prevNX := -prev[2]
		prevNZ := prev[0]
		curNX := -cur[2]
		curNZ := cur[0]
		mx := (prevNX + curNX) * 0.5
		mz := (prevNZ + curNZ) * 0.5
		msq := mx*mx + mz*mz
		bevel := msq*miterLimit*miterLimit < 1.0
		if msq > areaEpsilon {
			scale := 1.0 / msq
			mx *= scale
			mz *= scale
		}
		if bevel && cross < 0.0 {
			if n+2 > maxOutVerts {
				return nil
			}
			d := (1.0 - (prev[0]*cur[0] + prev[2]*cur[2])) * 0.5
			out = append(out,
				b[0]+(-prevNX+prev[0]*d)*offset, b[1], b[2]+(-prevNZ+prev[2]*d)*offset,
				b[0]+(-curNX-cur[0]*d)*offset, b[1], b[2]+(-curNZ-cur[2]*d)*offset)
			n += 2
		} else {
			if n+1 > maxOutVerts {
				return nil
			}
			out = append(out, b[0]-mx*offset, b[1], b[2]-mz*offset)
			n++
		}
	}
	return out
}

// MarkCylinderArea sets the area id of spans inside a cylinder (rcMarkCylinderArea).
func MarkCylinderArea(pos [3]float32, radius, height float32, areaID uint8, chf *CompactHeightfield) {
	w, h := chf.Width, chf.Height
	bmin := [3]float32{pos[0] - radius, pos[1], pos[2] - radius}
	bmax := [3]float32{pos[0] + radius, pos[1] + height, pos[2] + radius}
	minx := int((bmin[0] - chf.Bmin[0]) / chf.Cs)
	miny := int((bmin[1] - chf.Bmin[1]) / chf.Ch)
	minz := int((bmin[2] - chf.Bmin[2]) / chf.Cs)
	maxx := int((bmax[0] - chf.Bmin[0]) / chf.Cs)
	maxy := int((bmax[1] - chf.Bmin[1]) / chf.Ch)
	maxz := int((bmax[2] - chf.Bmin[2]) / chf.Cs)
	if maxx < 0 || minx >= w || maxz < 0 || minz >= h {
		return
	}
	minx = imax(minx, 0)
	maxx = imin(maxx, w-1)
	minz = imax(minz, 0)
	maxz = imin(maxz, h-1)
	r2 := radius * radius
	for z := minz; z <= maxz; z++ {
		for x := minx; x <= maxx; x++ {
			c := chf.Cells[x+z*w]
			cx := chf.Bmin[0] + (float32(x)+0.5)*chf.Cs
			cz := chf.Bmin[2] + (float32(z)+0.5)*chf.Cs
			dx := cx - pos[0]
			dz := cz - pos[2]
			if dx*dx+dz*dz >= r2 {
				continue
			}
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				s := &chf.Spans[i]
				if chf.Areas[i] == NullArea {
					continue
				}
				if int(s.Y) >= miny && int(s.Y) <= maxy {
					chf.Areas[i] = areaID
				}
			}
		}
	}
}
