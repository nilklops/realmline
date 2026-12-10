// Ported from recastnavigation Recast/Source/RecastContour.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port.

package recast

import "sort"

func getCornerHeight(x, y, i, dir int, chf *CompactHeightfield) (int, bool) {
	s := &chf.Spans[i]
	ch := int(s.Y)
	dirp := (dir + 1) & 3

	var regs [4]uint32
	regs[0] = uint32(chf.Spans[i].Reg) | uint32(chf.Areas[i])<<16

	if GetCon(s, dir) != NotConnected {
		ax := x + GetDirOffsetX(dir)
		ay := y + GetDirOffsetY(dir)
		ai := int(chf.Cells[ax+ay*chf.Width].Index) + GetCon(s, dir)
		as := &chf.Spans[ai]
		ch = imax(ch, int(as.Y))
		regs[1] = uint32(chf.Spans[ai].Reg) | uint32(chf.Areas[ai])<<16
		if GetCon(as, dirp) != NotConnected {
			ax2 := ax + GetDirOffsetX(dirp)
			ay2 := ay + GetDirOffsetY(dirp)
			ai2 := int(chf.Cells[ax2+ay2*chf.Width].Index) + GetCon(as, dirp)
			as2 := &chf.Spans[ai2]
			ch = imax(ch, int(as2.Y))
			regs[2] = uint32(chf.Spans[ai2].Reg) | uint32(chf.Areas[ai2])<<16
		}
	}
	if GetCon(s, dirp) != NotConnected {
		ax := x + GetDirOffsetX(dirp)
		ay := y + GetDirOffsetY(dirp)
		ai := int(chf.Cells[ax+ay*chf.Width].Index) + GetCon(s, dirp)
		as := &chf.Spans[ai]
		ch = imax(ch, int(as.Y))
		regs[3] = uint32(chf.Spans[ai].Reg) | uint32(chf.Areas[ai])<<16
		if GetCon(as, dir) != NotConnected {
			ax2 := ax + GetDirOffsetX(dir)
			ay2 := ay + GetDirOffsetY(dir)
			ai2 := int(chf.Cells[ax2+ay2*chf.Width].Index) + GetCon(as, dir)
			as2 := &chf.Spans[ai2]
			ch = imax(ch, int(as2.Y))
			regs[2] = uint32(chf.Spans[ai2].Reg) | uint32(chf.Areas[ai2])<<16
		}
	}

	isBorderVertex := false
	for j := 0; j < 4; j++ {
		a := j
		b := (j + 1) & 3
		c := (j + 2) & 3
		d := (j + 3) & 3
		twoSameExts := (regs[a]&regs[b]&uint32(BorderReg)) != 0 && regs[a] == regs[b]
		twoInts := ((regs[c] | regs[d]) & uint32(BorderReg)) == 0
		intsSameArea := (regs[c] >> 16) == (regs[d] >> 16)
		noZeros := regs[a] != 0 && regs[b] != 0 && regs[c] != 0 && regs[d] != 0
		if twoSameExts && twoInts && intsSameArea && noZeros {
			isBorderVertex = true
			break
		}
	}
	return ch, isBorderVertex
}

func walkContour(x, y, i int, chf *CompactHeightfield, flags []uint8, points []int32) []int32 {
	dir := 0
	for flags[i]&(1<<uint(dir)) == 0 {
		dir++
	}
	startDir := dir
	starti := i
	area := chf.Areas[i]

	iter := 0
	for {
		iter++
		if iter >= 40000 {
			break
		}
		if flags[i]&(1<<uint(dir)) != 0 {
			isAreaBorder := false
			px := x
			py, isBorderVertex := getCornerHeight(x, y, i, dir, chf)
			pz := y
			switch dir {
			case 0:
				pz++
			case 1:
				px++
				pz++
			case 2:
				px++
			}
			r := 0
			s := &chf.Spans[i]
			if GetCon(s, dir) != NotConnected {
				ax := x + GetDirOffsetX(dir)
				ay := y + GetDirOffsetY(dir)
				ai := int(chf.Cells[ax+ay*chf.Width].Index) + GetCon(s, dir)
				r = int(chf.Spans[ai].Reg)
				if area != chf.Areas[ai] {
					isAreaBorder = true
				}
			}
			if isBorderVertex {
				r |= BorderVertex
			}
			if isAreaBorder {
				r |= AreaBorder
			}
			points = append(points, int32(px), int32(py), int32(pz), int32(r))
			flags[i] &^= 1 << uint(dir)
			dir = (dir + 1) & 3
		} else {
			ni := -1
			nx := x + GetDirOffsetX(dir)
			ny := y + GetDirOffsetY(dir)
			s := &chf.Spans[i]
			if GetCon(s, dir) != NotConnected {
				nc := chf.Cells[nx+ny*chf.Width]
				ni = int(nc.Index) + GetCon(s, dir)
			}
			if ni == -1 {
				return points
			}
			x = nx
			y = ny
			i = ni
			dir = (dir + 3) & 3
		}
		if starti == i && startDir == dir {
			break
		}
	}
	return points
}

func distancePtSegInt(x, z, px, pz, qx, qz int) float32 {
	pqx := float32(qx - px)
	pqz := float32(qz - pz)
	dx := float32(x - px)
	dz := float32(z - pz)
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
	dx = float32(px) + t*pqx - float32(x)
	dz = float32(pz) + t*pqz - float32(z)
	return dx*dx + dz*dz
}

func insertSimplified(simplified []int32, i int, points []int32, maxi int) []int32 {
	simplified = append(simplified, 0, 0, 0, 0)
	n := len(simplified) / 4
	for j := n - 1; j > i; j-- {
		simplified[j*4+0] = simplified[(j-1)*4+0]
		simplified[j*4+1] = simplified[(j-1)*4+1]
		simplified[j*4+2] = simplified[(j-1)*4+2]
		simplified[j*4+3] = simplified[(j-1)*4+3]
	}
	simplified[(i+1)*4+0] = points[maxi*4+0]
	simplified[(i+1)*4+1] = points[maxi*4+1]
	simplified[(i+1)*4+2] = points[maxi*4+2]
	simplified[(i+1)*4+3] = int32(maxi)
	return simplified
}

func simplifyContour(points, simplified []int32, maxError float32, maxEdgeLen, buildFlags int) []int32 {
	hasConnections := false
	for i := 0; i < len(points); i += 4 {
		if points[i+3]&ContourRegMask != 0 {
			hasConnections = true
			break
		}
	}

	if hasConnections {
		ni := len(points) / 4
		for i := 0; i < ni; i++ {
			ii := (i + 1) % ni
			differentRegs := (points[i*4+3] & ContourRegMask) != (points[ii*4+3] & ContourRegMask)
			areaBorders := (points[i*4+3] & AreaBorder) != (points[ii*4+3] & AreaBorder)
			if differentRegs || areaBorders {
				simplified = append(simplified, points[i*4+0], points[i*4+1], points[i*4+2], int32(i))
			}
		}
	}

	if len(simplified) == 0 {
		llx, lly, llz, lli := points[0], points[1], points[2], 0
		urx, ury, urz, uri := points[0], points[1], points[2], 0
		for i := 0; i < len(points); i += 4 {
			x := points[i+0]
			y := points[i+1]
			z := points[i+2]
			if x < llx || (x == llx && z < llz) {
				llx, lly, llz, lli = x, y, z, i/4
			}
			if x > urx || (x == urx && z > urz) {
				urx, ury, urz, uri = x, y, z, i/4
			}
		}
		simplified = append(simplified, llx, lly, llz, int32(lli), urx, ury, urz, int32(uri))
	}

	pn := len(points) / 4
	for i := 0; i < len(simplified)/4; {
		ii := (i + 1) % (len(simplified) / 4)

		ax := int(simplified[i*4+0])
		az := int(simplified[i*4+2])
		ai := int(simplified[i*4+3])

		bx := int(simplified[ii*4+0])
		bz := int(simplified[ii*4+2])
		bi := int(simplified[ii*4+3])

		var maxd float32
		maxi := -1
		var ci, cinc, endi int

		if bx > ax || (bx == ax && bz > az) {
			cinc = 1
			ci = (ai + cinc) % pn
			endi = bi
		} else {
			cinc = pn - 1
			ci = (bi + cinc) % pn
			endi = ai
			ax, bx = bx, ax
			az, bz = bz, az
		}

		if (points[ci*4+3]&ContourRegMask) == 0 || (points[ci*4+3]&AreaBorder) != 0 {
			for ci != endi {
				d := distancePtSegInt(int(points[ci*4+0]), int(points[ci*4+2]), ax, az, bx, bz)
				if d > maxd {
					maxd = d
					maxi = ci
				}
				ci = (ci + cinc) % pn
			}
		}

		if maxi != -1 && maxd > (maxError*maxError) {
			simplified = insertSimplified(simplified, i, points, maxi)
		} else {
			i++
		}
	}

	if maxEdgeLen > 0 && (buildFlags&(ContourTessWallEdges|ContourTessAreaEdges)) != 0 {
		for i := 0; i < len(simplified)/4; {
			ii := (i + 1) % (len(simplified) / 4)

			ax := int(simplified[i*4+0])
			az := int(simplified[i*4+2])
			ai := int(simplified[i*4+3])

			bx := int(simplified[ii*4+0])
			bz := int(simplified[ii*4+2])
			bi := int(simplified[ii*4+3])

			maxi := -1
			ci := (ai + 1) % pn

			tess := false
			if (buildFlags&ContourTessWallEdges) != 0 && (points[ci*4+3]&ContourRegMask) == 0 {
				tess = true
			}
			if (buildFlags&ContourTessAreaEdges) != 0 && (points[ci*4+3]&AreaBorder) != 0 {
				tess = true
			}

			if tess {
				dx := bx - ax
				dz := bz - az
				if dx*dx+dz*dz > maxEdgeLen*maxEdgeLen {
					var n int
					if bi < ai {
						n = bi + pn - ai
					} else {
						n = bi - ai
					}
					if n > 1 {
						if bx > ax || (bx == ax && bz > az) {
							maxi = (ai + n/2) % pn
						} else {
							maxi = (ai + (n+1)/2) % pn
						}
					}
				}
			}

			if maxi != -1 {
				simplified = insertSimplified(simplified, i, points, maxi)
			} else {
				i++
			}
		}
	}

	for i := 0; i < len(simplified)/4; i++ {
		ai := (int(simplified[i*4+3]) + 1) % pn
		bi := int(simplified[i*4+3])
		simplified[i*4+3] = (points[ai*4+3] & (ContourRegMask | AreaBorder)) | (points[bi*4+3] & BorderVertex)
	}
	return simplified
}

func calcAreaOfPolygon2D(verts []int32, nverts int) int {
	area := 0
	for i, j := 0, nverts-1; i < nverts; j, i = i, i+1 {
		vi := verts[i*4:]
		vj := verts[j*4:]
		area += int(vi[0])*int(vj[2]) - int(vj[0])*int(vi[2])
	}
	return (area + 1) / 2
}

func prevIdx(i, n int) int {
	if i-1 >= 0 {
		return i - 1
	}
	return n - 1
}

func nextIdx(i, n int) int {
	if i+1 < n {
		return i + 1
	}
	return 0
}

// The integer geometry helpers below take 4-int contour vertices (x,y,z,r)
// in contour.go and (x,y,z) ushort vertices in mesh.go; both use index 0
// and 2 only, so they share an int32 slice implementation.

func area2c(a, b, c []int32) int {
	return (int(b[0])-int(a[0]))*(int(c[2])-int(a[2])) - (int(c[0])-int(a[0]))*(int(b[2])-int(a[2]))
}

func leftC(a, b, c []int32) bool      { return area2c(a, b, c) < 0 }
func leftOnC(a, b, c []int32) bool    { return area2c(a, b, c) <= 0 }
func collinearC(a, b, c []int32) bool { return area2c(a, b, c) == 0 }

func intersectPropC(a, b, c, d []int32) bool {
	if collinearC(a, b, c) || collinearC(a, b, d) || collinearC(c, d, a) || collinearC(c, d, b) {
		return false
	}
	return (leftC(a, b, c) != leftC(a, b, d)) && (leftC(c, d, a) != leftC(c, d, b))
}

func betweenC(a, b, c []int32) bool {
	if !collinearC(a, b, c) {
		return false
	}
	if a[0] != b[0] {
		return (a[0] <= c[0] && c[0] <= b[0]) || (a[0] >= c[0] && c[0] >= b[0])
	}
	return (a[2] <= c[2] && c[2] <= b[2]) || (a[2] >= c[2] && c[2] >= b[2])
}

func intersectC(a, b, c, d []int32) bool {
	if intersectPropC(a, b, c, d) {
		return true
	}
	return betweenC(a, b, c) || betweenC(a, b, d) || betweenC(c, d, a) || betweenC(c, d, b)
}

func vequalC(a, b []int32) bool { return a[0] == b[0] && a[2] == b[2] }

func intersectSegContour(d0, d1 []int32, i, n int, verts []int32) bool {
	for k := 0; k < n; k++ {
		k1 := nextIdx(k, n)
		if i == k || i == k1 {
			continue
		}
		p0 := verts[k*4:]
		p1 := verts[k1*4:]
		if vequalC(d0, p0) || vequalC(d1, p0) || vequalC(d0, p1) || vequalC(d1, p1) {
			continue
		}
		if intersectC(d0, d1, p0, p1) {
			return true
		}
	}
	return false
}

func inConeC(i, n int, verts []int32, pj []int32) bool {
	pi := verts[i*4:]
	pi1 := verts[nextIdx(i, n)*4:]
	pin1 := verts[prevIdx(i, n)*4:]
	if leftOnC(pin1, pi, pi1) {
		return leftC(pi, pj, pin1) && leftC(pj, pi, pi1)
	}
	return !(leftOnC(pi, pj, pi1) && leftOnC(pj, pi, pin1))
}

func removeDegenerateSegments(simplified []int32) []int32 {
	npts := len(simplified) / 4
	for i := 0; i < npts; i++ {
		ni := nextIdx(i, npts)
		if vequalC(simplified[i*4:], simplified[ni*4:]) {
			for j := i; j < len(simplified)/4-1; j++ {
				simplified[j*4+0] = simplified[(j+1)*4+0]
				simplified[j*4+1] = simplified[(j+1)*4+1]
				simplified[j*4+2] = simplified[(j+1)*4+2]
				simplified[j*4+3] = simplified[(j+1)*4+3]
			}
			simplified = simplified[:len(simplified)-4]
			npts--
		}
	}
	return simplified
}

func mergeContours(ca, cb *Contour, ia, ib int) {
	verts := make([]int32, 0, (ca.NVerts+cb.NVerts+2)*4)
	for i := 0; i <= ca.NVerts; i++ {
		src := ca.Verts[((ia+i)%ca.NVerts)*4:]
		verts = append(verts, src[0], src[1], src[2], src[3])
	}
	for i := 0; i <= cb.NVerts; i++ {
		src := cb.Verts[((ib+i)%cb.NVerts)*4:]
		verts = append(verts, src[0], src[1], src[2], src[3])
	}
	ca.Verts = verts
	ca.NVerts = len(verts) / 4
	cb.Verts = nil
	cb.NVerts = 0
}

type contourHole struct {
	contour              *Contour
	minx, minz, leftmost int
}

type contourRegion struct {
	outline *Contour
	holes   []contourHole
	nholes  int
}

type potentialDiagonal struct {
	vert int
	dist int
}

func findLeftMostVertex(c *Contour) (minx, minz, leftmost int) {
	minx = int(c.Verts[0])
	minz = int(c.Verts[2])
	for i := 1; i < c.NVerts; i++ {
		x := int(c.Verts[i*4+0])
		z := int(c.Verts[i*4+2])
		if x < minx || (x == minx && z < minz) {
			minx = x
			minz = z
			leftmost = i
		}
	}
	return
}

func compareHoles(a, b *contourHole) int {
	if a.minx == b.minx {
		if a.minz < b.minz {
			return -1
		}
		if a.minz > b.minz {
			return 1
		}
	} else {
		if a.minx < b.minx {
			return -1
		}
		if a.minx > b.minx {
			return 1
		}
	}
	return 0
}

func mergeRegionHoles(region *contourRegion) {
	holes := region.holes[:region.nholes]
	for i := range holes {
		holes[i].minx, holes[i].minz, holes[i].leftmost = findLeftMostVertex(holes[i].contour)
	}
	// glibc qsort is a stable merge sort; use a stable sort to match.
	sort.SliceStable(holes, func(a, b int) bool { return compareHoles(&holes[a], &holes[b]) < 0 })

	maxVerts := region.outline.NVerts
	for i := range holes {
		maxVerts += holes[i].contour.NVerts
	}
	diags := make([]potentialDiagonal, maxVerts)

	outline := region.outline

	for i := 0; i < region.nholes; i++ {
		hole := holes[i].contour

		index := -1
		bestVertex := holes[i].leftmost
		for iter := 0; iter < hole.NVerts; iter++ {
			ndiags := 0
			corner := hole.Verts[bestVertex*4:]
			for j := 0; j < outline.NVerts; j++ {
				if inConeC(j, outline.NVerts, outline.Verts, corner) {
					dx := int(outline.Verts[j*4+0]) - int(corner[0])
					dz := int(outline.Verts[j*4+2]) - int(corner[2])
					diags[ndiags].vert = j
					diags[ndiags].dist = dx*dx + dz*dz
					ndiags++
				}
			}
			ds := diags[:ndiags]
			sort.SliceStable(ds, func(a, b int) bool { return ds[a].dist < ds[b].dist })

			index = -1
			for j := 0; j < ndiags; j++ {
				pt := outline.Verts[diags[j].vert*4:]
				// Upstream passes diags[i] (not diags[j]) here; kept as is.
				intersect := intersectSegContour(pt, corner, diags[i].vert, outline.NVerts, outline.Verts)
				for k := i; k < region.nholes && !intersect; k++ {
					intersect = intersect || intersectSegContour(pt, corner, -1, holes[k].contour.NVerts, holes[k].contour.Verts)
				}
				if !intersect {
					index = diags[j].vert
					break
				}
			}
			if index != -1 {
				break
			}
			bestVertex = (bestVertex + 1) % hole.NVerts
		}

		if index == -1 {
			continue
		}
		mergeContours(region.outline, hole, index, bestVertex)
	}
}

// BuildContours builds simplified contours from the regions of chf
// (rcBuildContours). buildFlags is a combination of ContourTess* flags.
func BuildContours(chf *CompactHeightfield, maxError float32, maxEdgeLen int, buildFlags int) (*ContourSet, error) {
	w, h := chf.Width, chf.Height
	borderSize := chf.BorderSize

	cset := &ContourSet{
		Bmin: chf.Bmin,
		Bmax: chf.Bmax,
	}
	if borderSize > 0 {
		pad := float32(borderSize) * chf.Cs
		cset.Bmin[0] += pad
		cset.Bmin[2] += pad
		cset.Bmax[0] -= pad
		cset.Bmax[2] -= pad
	}
	cset.Cs = chf.Cs
	cset.Ch = chf.Ch
	cset.Width = chf.Width - chf.BorderSize*2
	cset.Height = chf.Height - chf.BorderSize*2
	cset.BorderSize = chf.BorderSize
	cset.MaxError = maxError

	maxContours := imax(int(chf.MaxRegions), 8)
	cset.Conts = make([]Contour, 0, maxContours)

	flags := make([]uint8, chf.SpanCount)

	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := chf.Cells[x+y*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				var res uint8
				s := &chf.Spans[i]
				if s.Reg == 0 || s.Reg&BorderReg != 0 {
					flags[i] = 0
					continue
				}
				for dir := 0; dir < 4; dir++ {
					var r uint16
					if GetCon(s, dir) != NotConnected {
						ax := x + GetDirOffsetX(dir)
						ay := y + GetDirOffsetY(dir)
						ai := int(chf.Cells[ax+ay*w].Index) + GetCon(s, dir)
						r = chf.Spans[ai].Reg
					}
					if r == s.Reg {
						res |= 1 << uint(dir)
					}
				}
				flags[i] = res ^ 0xf
			}
		}
	}

	verts := make([]int32, 0, 256)
	simplified := make([]int32, 0, 64)

	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := chf.Cells[x+y*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				if flags[i] == 0 || flags[i] == 0xf {
					flags[i] = 0
					continue
				}
				reg := chf.Spans[i].Reg
				if reg == 0 || reg&BorderReg != 0 {
					continue
				}
				area := chf.Areas[i]

				verts = verts[:0]
				simplified = simplified[:0]

				verts = walkContour(x, y, i, chf, flags, verts)
				simplified = simplifyContour(verts, simplified, maxError, maxEdgeLen, buildFlags)
				simplified = removeDegenerateSegments(simplified)

				if len(simplified)/4 >= 3 {
					var cont Contour
					cont.NVerts = len(simplified) / 4
					cont.Verts = append([]int32(nil), simplified...)
					if borderSize > 0 {
						for j := 0; j < cont.NVerts; j++ {
							cont.Verts[j*4+0] -= int32(borderSize)
							cont.Verts[j*4+2] -= int32(borderSize)
						}
					}
					cont.NRVerts = len(verts) / 4
					cont.RVerts = append([]int32(nil), verts...)
					if borderSize > 0 {
						for j := 0; j < cont.NRVerts; j++ {
							cont.RVerts[j*4+0] -= int32(borderSize)
							cont.RVerts[j*4+2] -= int32(borderSize)
						}
					}
					cont.Reg = reg
					cont.Area = area
					cset.Conts = append(cset.Conts, cont)
				}
			}
		}
	}

	if len(cset.Conts) > 0 {
		nconts := len(cset.Conts)
		winding := make([]int8, nconts)
		nholes := 0
		for i := range cset.Conts {
			cont := &cset.Conts[i]
			if calcAreaOfPolygon2D(cont.Verts, cont.NVerts) < 0 {
				winding[i] = -1
				nholes++
			} else {
				winding[i] = 1
			}
		}

		if nholes > 0 {
			nregions := int(chf.MaxRegions) + 1
			regions := make([]contourRegion, nregions)
			holes := make([]contourHole, nconts)

			for i := range cset.Conts {
				cont := &cset.Conts[i]
				if winding[i] > 0 {
					regions[cont.Reg].outline = cont
				} else {
					regions[cont.Reg].nholes++
				}
			}
			index := 0
			for i := 0; i < nregions; i++ {
				if regions[i].nholes > 0 {
					regions[i].holes = holes[index : index+regions[i].nholes]
					index += regions[i].nholes
					regions[i].nholes = 0
				}
			}
			for i := range cset.Conts {
				cont := &cset.Conts[i]
				reg := &regions[cont.Reg]
				if winding[i] < 0 {
					reg.holes[reg.nholes].contour = cont
					reg.nholes++
				}
			}
			for i := 0; i < nregions; i++ {
				reg := &regions[i]
				if reg.nholes == 0 {
					continue
				}
				if reg.outline != nil {
					mergeRegionHoles(reg)
				}
				// else: upstream logs "bad outline" and keeps going.
			}
		}
	}
	return cset, nil
}
