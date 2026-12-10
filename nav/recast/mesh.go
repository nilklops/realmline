// Ported from recastnavigation Recast/Source/RecastMesh.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port.

package recast

import (
	"errors"
	"fmt"
)

type meshEdge struct {
	vert     [2]uint16
	polyEdge [2]uint16
	poly     [2]uint16
}

func buildMeshAdjacency(polys []uint16, npolys, nverts, vertsPerPoly int) {
	maxEdgeCount := npolys * vertsPerPoly
	firstEdge := make([]uint16, nverts)
	nextEdge := make([]uint16, maxEdgeCount)
	edgeCount := 0
	edges := make([]meshEdge, maxEdgeCount)

	for i := range firstEdge {
		firstEdge[i] = MeshNullIdx
	}

	for i := 0; i < npolys; i++ {
		t := polys[i*vertsPerPoly*2:]
		for j := 0; j < vertsPerPoly; j++ {
			if t[j] == MeshNullIdx {
				break
			}
			v0 := t[j]
			var v1 uint16
			if j+1 >= vertsPerPoly || t[j+1] == MeshNullIdx {
				v1 = t[0]
			} else {
				v1 = t[j+1]
			}
			if v0 < v1 {
				e := &edges[edgeCount]
				e.vert[0] = v0
				e.vert[1] = v1
				e.poly[0] = uint16(i)
				e.polyEdge[0] = uint16(j)
				e.poly[1] = uint16(i)
				e.polyEdge[1] = 0
				nextEdge[edgeCount] = firstEdge[v0]
				firstEdge[v0] = uint16(edgeCount)
				edgeCount++
			}
		}
	}

	for i := 0; i < npolys; i++ {
		t := polys[i*vertsPerPoly*2:]
		for j := 0; j < vertsPerPoly; j++ {
			if t[j] == MeshNullIdx {
				break
			}
			v0 := t[j]
			var v1 uint16
			if j+1 >= vertsPerPoly || t[j+1] == MeshNullIdx {
				v1 = t[0]
			} else {
				v1 = t[j+1]
			}
			if v0 > v1 {
				for e := firstEdge[v1]; e != MeshNullIdx; e = nextEdge[e] {
					edge := &edges[e]
					if edge.vert[1] == v0 && edge.poly[0] == edge.poly[1] {
						edge.poly[1] = uint16(i)
						edge.polyEdge[1] = uint16(j)
						break
					}
				}
			}
		}
	}

	for i := 0; i < edgeCount; i++ {
		e := &edges[i]
		if e.poly[0] != e.poly[1] {
			p0 := polys[int(e.poly[0])*vertsPerPoly*2:]
			p1 := polys[int(e.poly[1])*vertsPerPoly*2:]
			p0[vertsPerPoly+int(e.polyEdge[0])] = e.poly[1]
			p1[vertsPerPoly+int(e.polyEdge[1])] = e.poly[0]
		}
	}
}

const vertexBucketCount = 1 << 12

func computeVertexHash(x, y, z int) int {
	const h1 uint32 = 0x8da6b343
	const h2 uint32 = 0xd8163841
	const h3 uint32 = 0xcb1ab31f
	n := h1*uint32(x) + h2*uint32(y) + h3*uint32(z)
	return int(n & (vertexBucketCount - 1))
}

func addVertex(x, y, z uint16, verts []uint16, firstVert, nextVert []int, nv *int) uint16 {
	bucket := computeVertexHash(int(x), 0, int(z))
	i := firstVert[bucket]
	for i != -1 {
		v := verts[i*3:]
		if v[0] == x && iabs(int(v[1])-int(y)) <= 2 && v[2] == z {
			return uint16(i)
		}
		i = nextVert[i]
	}
	i = *nv
	*nv++
	v := verts[i*3:]
	v[0] = x
	v[1] = y
	v[2] = z
	nextVert[i] = firstVert[bucket]
	firstVert[bucket] = i
	return uint16(i)
}

const idxMask = 0x0fffffff
const idxFlag = 0x80000000

func tv(verts []int32, idx uint32) []int32 { return verts[int(idx&idxMask)*4:] }

func diagonalie(i, j, n int, verts []int32, indices []uint32) bool {
	d0 := tv(verts, indices[i])
	d1 := tv(verts, indices[j])
	for k := 0; k < n; k++ {
		k1 := nextIdx(k, n)
		if !(k == i || k1 == i || k == j || k1 == j) {
			p0 := tv(verts, indices[k])
			p1 := tv(verts, indices[k1])
			if vequalC(d0, p0) || vequalC(d1, p0) || vequalC(d0, p1) || vequalC(d1, p1) {
				continue
			}
			if intersectC(d0, d1, p0, p1) {
				return false
			}
		}
	}
	return true
}

func inConeTri(i, j, n int, verts []int32, indices []uint32) bool {
	pi := tv(verts, indices[i])
	pj := tv(verts, indices[j])
	pi1 := tv(verts, indices[nextIdx(i, n)])
	pin1 := tv(verts, indices[prevIdx(i, n)])
	if leftOnC(pin1, pi, pi1) {
		return leftC(pi, pj, pin1) && leftC(pj, pi, pi1)
	}
	return !(leftOnC(pi, pj, pi1) && leftOnC(pj, pi, pin1))
}

func diagonal(i, j, n int, verts []int32, indices []uint32) bool {
	return inConeTri(i, j, n, verts, indices) && diagonalie(i, j, n, verts, indices)
}

func diagonalieLoose(i, j, n int, verts []int32, indices []uint32) bool {
	d0 := tv(verts, indices[i])
	d1 := tv(verts, indices[j])
	for k := 0; k < n; k++ {
		k1 := nextIdx(k, n)
		if !(k == i || k1 == i || k == j || k1 == j) {
			p0 := tv(verts, indices[k])
			p1 := tv(verts, indices[k1])
			if vequalC(d0, p0) || vequalC(d1, p0) || vequalC(d0, p1) || vequalC(d1, p1) {
				continue
			}
			if intersectPropC(d0, d1, p0, p1) {
				return false
			}
		}
	}
	return true
}

func inConeLoose(i, j, n int, verts []int32, indices []uint32) bool {
	pi := tv(verts, indices[i])
	pj := tv(verts, indices[j])
	pi1 := tv(verts, indices[nextIdx(i, n)])
	pin1 := tv(verts, indices[prevIdx(i, n)])
	if leftOnC(pin1, pi, pi1) {
		return leftOnC(pi, pj, pin1) && leftOnC(pj, pi, pi1)
	}
	return !(leftOnC(pi, pj, pi1) && leftOnC(pj, pi, pin1))
}

func diagonalLoose(i, j, n int, verts []int32, indices []uint32) bool {
	return inConeLoose(i, j, n, verts, indices) && diagonalieLoose(i, j, n, verts, indices)
}

// triangulate ear-clips the polygon (verts stride 4). It returns the number
// of triangles, negative if the polygon could not be fully triangulated.
func triangulate(n int, verts []int32, indices []uint32, tris []int32) int {
	ntris := 0
	dst := 0

	for i := 0; i < n; i++ {
		i1 := nextIdx(i, n)
		i2 := nextIdx(i1, n)
		if diagonal(i, i2, n, verts, indices) {
			indices[i1] |= idxFlag
		}
	}

	for n > 3 {
		minLen := -1
		mini := -1
		for i := 0; i < n; i++ {
			i1 := nextIdx(i, n)
			if indices[i1]&idxFlag != 0 {
				p0 := tv(verts, indices[i])
				p2 := tv(verts, indices[nextIdx(i1, n)])
				dx := int(p2[0]) - int(p0[0])
				dy := int(p2[2]) - int(p0[2])
				l := dx*dx + dy*dy
				if minLen < 0 || l < minLen {
					minLen = l
					mini = i
				}
			}
		}

		if mini == -1 {
			minLen = -1
			mini = -1
			for i := 0; i < n; i++ {
				i1 := nextIdx(i, n)
				i2 := nextIdx(i1, n)
				if diagonalLoose(i, i2, n, verts, indices) {
					p0 := tv(verts, indices[i])
					p2 := tv(verts, indices[nextIdx(i2, n)])
					dx := int(p2[0]) - int(p0[0])
					dy := int(p2[2]) - int(p0[2])
					l := dx*dx + dy*dy
					if minLen < 0 || l < minLen {
						minLen = l
						mini = i
					}
				}
			}
			if mini == -1 {
				return -ntris
			}
		}

		i := mini
		i1 := nextIdx(i, n)
		i2 := nextIdx(i1, n)

		tris[dst+0] = int32(indices[i] & idxMask)
		tris[dst+1] = int32(indices[i1] & idxMask)
		tris[dst+2] = int32(indices[i2] & idxMask)
		dst += 3
		ntris++

		n--
		for k := i1; k < n; k++ {
			indices[k] = indices[k+1]
		}

		if i1 >= n {
			i1 = 0
		}
		i = prevIdx(i1, n)
		if diagonal(prevIdx(i, n), i1, n, verts, indices) {
			indices[i] |= idxFlag
		} else {
			indices[i] &= idxMask
		}
		if diagonal(i, nextIdx(i1, n), n, verts, indices) {
			indices[i1] |= idxFlag
		} else {
			indices[i1] &= idxMask
		}
	}

	tris[dst+0] = int32(indices[0] & idxMask)
	tris[dst+1] = int32(indices[1] & idxMask)
	tris[dst+2] = int32(indices[2] & idxMask)
	ntris++
	return ntris
}

func countPolyVerts(p []uint16, nvp int) int {
	for i := 0; i < nvp; i++ {
		if p[i] == MeshNullIdx {
			return i
		}
	}
	return nvp
}

func uleft(a, b, c []uint16) bool {
	return (int(b[0])-int(a[0]))*(int(c[2])-int(a[2]))-
		(int(c[0])-int(a[0]))*(int(b[2])-int(a[2])) < 0
}

func getPolyMergeValue(pa, pb []uint16, verts []uint16, nvp int) (val, ea, eb int) {
	na := countPolyVerts(pa, nvp)
	nb := countPolyVerts(pb, nvp)

	if na+nb-2 > nvp {
		return -1, 0, 0
	}

	ea = -1
	eb = -1
	for i := 0; i < na; i++ {
		va0 := pa[i]
		va1 := pa[(i+1)%na]
		if va0 > va1 {
			va0, va1 = va1, va0
		}
		for j := 0; j < nb; j++ {
			vb0 := pb[j]
			vb1 := pb[(j+1)%nb]
			if vb0 > vb1 {
				vb0, vb1 = vb1, vb0
			}
			if va0 == vb0 && va1 == vb1 {
				ea = i
				eb = j
				break
			}
		}
	}

	if ea == -1 || eb == -1 {
		return -1, ea, eb
	}

	va := pa[(ea+na-1)%na]
	vb := pa[ea]
	vc := pb[(eb+2)%nb]
	if !uleft(verts[int(va)*3:], verts[int(vb)*3:], verts[int(vc)*3:]) {
		return -1, ea, eb
	}

	va = pb[(eb+nb-1)%nb]
	vb = pb[eb]
	vc = pa[(ea+2)%na]
	if !uleft(verts[int(va)*3:], verts[int(vb)*3:], verts[int(vc)*3:]) {
		return -1, ea, eb
	}

	va = pa[ea]
	vb = pa[(ea+1)%na]

	dx := int(verts[int(va)*3+0]) - int(verts[int(vb)*3+0])
	dy := int(verts[int(va)*3+2]) - int(verts[int(vb)*3+2])
	return dx*dx + dy*dy, ea, eb
}

func mergePolyVerts(pa, pb []uint16, ea, eb int, tmp []uint16, nvp int) {
	na := countPolyVerts(pa, nvp)
	nb := countPolyVerts(pb, nvp)
	for i := 0; i < nvp; i++ {
		tmp[i] = 0xffff
	}
	n := 0
	for i := 0; i < na-1; i++ {
		tmp[n] = pa[(ea+1+i)%na]
		n++
	}
	for i := 0; i < nb-1; i++ {
		tmp[n] = pb[(eb+1+i)%nb]
		n++
	}
	copy(pa[:nvp], tmp[:nvp])
}

func pushFront(v int, arr []int, an *int) {
	*an++
	for i := *an - 1; i > 0; i-- {
		arr[i] = arr[i-1]
	}
	arr[0] = v
}

func pushBack(v int, arr []int, an *int) {
	arr[*an] = v
	*an++
}

func canRemoveVertex(mesh *PolyMesh, rem uint16) bool {
	nvp := mesh.Nvp

	numTouchedVerts := 0
	numRemainingEdges := 0
	for i := 0; i < mesh.NPolys; i++ {
		p := mesh.Polys[i*nvp*2:]
		nv := countPolyVerts(p, nvp)
		numRemoved := 0
		numVerts := 0
		for j := 0; j < nv; j++ {
			if p[j] == rem {
				numTouchedVerts++
				numRemoved++
			}
			numVerts++
		}
		if numRemoved != 0 {
			numRemainingEdges += numVerts - (numRemoved + 1)
		}
	}

	if numRemainingEdges <= 2 {
		return false
	}

	maxEdges := numTouchedVerts * 2
	nedges := 0
	edges := make([]int, maxEdges*3)

	for i := 0; i < mesh.NPolys; i++ {
		p := mesh.Polys[i*nvp*2:]
		nv := countPolyVerts(p, nvp)
		for j, k := 0, nv-1; j < nv; k, j = j, j+1 {
			if p[j] == rem || p[k] == rem {
				a, b := int(p[j]), int(p[k])
				if b == int(rem) {
					a, b = b, a
				}
				exists := false
				for m := 0; m < nedges; m++ {
					e := edges[m*3:]
					if e[1] == b {
						e[2]++
						exists = true
					}
				}
				if !exists {
					e := edges[nedges*3:]
					e[0] = a
					e[1] = b
					e[2] = 1
					nedges++
				}
			}
		}
	}

	numOpenEdges := 0
	for i := 0; i < nedges; i++ {
		if edges[i*3+2] < 2 {
			numOpenEdges++
		}
	}
	return numOpenEdges <= 2
}

func removeVertex(mesh *PolyMesh, rem uint16, maxTris int) error {
	nvp := mesh.Nvp

	numRemovedVerts := 0
	for i := 0; i < mesh.NPolys; i++ {
		p := mesh.Polys[i*nvp*2:]
		nv := countPolyVerts(p, nvp)
		for j := 0; j < nv; j++ {
			if p[j] == rem {
				numRemovedVerts++
			}
		}
	}

	nedges := 0
	edges := make([]int, numRemovedVerts*nvp*4)
	nhole := 0
	hole := make([]int, numRemovedVerts*nvp)
	nhreg := 0
	hreg := make([]int, numRemovedVerts*nvp)
	nharea := 0
	harea := make([]int, numRemovedVerts*nvp)

	for i := 0; i < mesh.NPolys; i++ {
		p := mesh.Polys[i*nvp*2:]
		nv := countPolyVerts(p, nvp)
		hasRem := false
		for j := 0; j < nv; j++ {
			if p[j] == rem {
				hasRem = true
			}
		}
		if hasRem {
			for j, k := 0, nv-1; j < nv; k, j = j, j+1 {
				if p[j] != rem && p[k] != rem {
					e := edges[nedges*4:]
					e[0] = int(p[k])
					e[1] = int(p[j])
					e[2] = int(mesh.Regs[i])
					e[3] = int(mesh.Areas[i])
					nedges++
				}
			}
			last := (mesh.NPolys - 1) * nvp * 2
			if i*nvp*2 != last {
				copy(p[:nvp], mesh.Polys[last:last+nvp])
			}
			for k := nvp; k < nvp*2; k++ {
				p[k] = 0xffff
			}
			mesh.Regs[i] = mesh.Regs[mesh.NPolys-1]
			mesh.Areas[i] = mesh.Areas[mesh.NPolys-1]
			mesh.NPolys--
			i--
		}
	}

	for i := int(rem); i < mesh.NVerts-1; i++ {
		mesh.Verts[i*3+0] = mesh.Verts[(i+1)*3+0]
		mesh.Verts[i*3+1] = mesh.Verts[(i+1)*3+1]
		mesh.Verts[i*3+2] = mesh.Verts[(i+1)*3+2]
	}
	mesh.NVerts--

	for i := 0; i < mesh.NPolys; i++ {
		p := mesh.Polys[i*nvp*2:]
		nv := countPolyVerts(p, nvp)
		for j := 0; j < nv; j++ {
			if p[j] > rem {
				p[j]--
			}
		}
	}
	for i := 0; i < nedges; i++ {
		if edges[i*4+0] > int(rem) {
			edges[i*4+0]--
		}
		if edges[i*4+1] > int(rem) {
			edges[i*4+1]--
		}
	}

	if nedges == 0 {
		return nil
	}

	pushBack(edges[0], hole, &nhole)
	pushBack(edges[2], hreg, &nhreg)
	pushBack(edges[3], harea, &nharea)

	for nedges != 0 {
		match := false
		for i := 0; i < nedges; i++ {
			ea := edges[i*4+0]
			eb := edges[i*4+1]
			r := edges[i*4+2]
			a := edges[i*4+3]
			add := false
			if hole[0] == eb {
				pushFront(ea, hole, &nhole)
				pushFront(r, hreg, &nhreg)
				pushFront(a, harea, &nharea)
				add = true
			} else if hole[nhole-1] == ea {
				pushBack(eb, hole, &nhole)
				pushBack(r, hreg, &nhreg)
				pushBack(a, harea, &nharea)
				add = true
			}
			if add {
				edges[i*4+0] = edges[(nedges-1)*4+0]
				edges[i*4+1] = edges[(nedges-1)*4+1]
				edges[i*4+2] = edges[(nedges-1)*4+2]
				edges[i*4+3] = edges[(nedges-1)*4+3]
				nedges--
				match = true
				i--
			}
		}
		if !match {
			break
		}
	}

	tris := make([]int32, nhole*3)
	tverts := make([]int32, nhole*4)
	thole := make([]uint32, nhole)

	for i := 0; i < nhole; i++ {
		pi := hole[i]
		tverts[i*4+0] = int32(mesh.Verts[pi*3+0])
		tverts[i*4+1] = int32(mesh.Verts[pi*3+1])
		tverts[i*4+2] = int32(mesh.Verts[pi*3+2])
		tverts[i*4+3] = 0
		thole[i] = uint32(i)
	}

	ntris := triangulate(nhole, tverts, thole, tris)
	if ntris < 0 {
		ntris = -ntris
	}

	polys := make([]uint16, (ntris+1)*nvp)
	pregs := make([]uint16, ntris)
	pareas := make([]uint8, ntris)

	tmpPoly := polys[ntris*nvp:]

	npolys := 0
	for i := 0; i < ntris*nvp; i++ {
		polys[i] = 0xffff
	}
	for j := 0; j < ntris; j++ {
		t := tris[j*3:]
		if t[0] != t[1] && t[0] != t[2] && t[1] != t[2] {
			polys[npolys*nvp+0] = uint16(hole[t[0]])
			polys[npolys*nvp+1] = uint16(hole[t[1]])
			polys[npolys*nvp+2] = uint16(hole[t[2]])
			if hreg[t[0]] != hreg[t[1]] || hreg[t[1]] != hreg[t[2]] {
				pregs[npolys] = MultipleRegs
			} else {
				pregs[npolys] = uint16(hreg[t[0]])
			}
			pareas[npolys] = uint8(harea[t[0]])
			npolys++
		}
	}
	if npolys == 0 {
		return nil
	}

	if nvp > 3 {
		for {
			bestMergeVal := 0
			bestPa, bestPb, bestEa, bestEb := 0, 0, 0, 0
			for j := 0; j < npolys-1; j++ {
				pj := polys[j*nvp:]
				for k := j + 1; k < npolys; k++ {
					pk := polys[k*nvp:]
					v, ea, eb := getPolyMergeValue(pj, pk, mesh.Verts, nvp)
					if v > bestMergeVal {
						bestMergeVal = v
						bestPa = j
						bestPb = k
						bestEa = ea
						bestEb = eb
					}
				}
			}
			if bestMergeVal > 0 {
				pa := polys[bestPa*nvp:]
				pb := polys[bestPb*nvp:]
				mergePolyVerts(pa, pb, bestEa, bestEb, tmpPoly, nvp)
				if pregs[bestPa] != pregs[bestPb] {
					pregs[bestPa] = MultipleRegs
				}
				if bestPb != npolys-1 {
					copy(pb[:nvp], polys[(npolys-1)*nvp:npolys*nvp])
				}
				pregs[bestPb] = pregs[npolys-1]
				pareas[bestPb] = pareas[npolys-1]
				npolys--
			} else {
				break
			}
		}
	}

	for i := 0; i < npolys; i++ {
		if mesh.NPolys >= maxTris {
			break
		}
		p := mesh.Polys[mesh.NPolys*nvp*2:]
		for k := 0; k < nvp*2; k++ {
			p[k] = 0xffff
		}
		for j := 0; j < nvp; j++ {
			p[j] = polys[i*nvp+j]
		}
		mesh.Regs[mesh.NPolys] = pregs[i]
		mesh.Areas[mesh.NPolys] = pareas[i]
		mesh.NPolys++
		if mesh.NPolys > maxTris {
			return fmt.Errorf("recast: removeVertex: too many polygons %d (max:%d)", mesh.NPolys, maxTris)
		}
	}
	return nil
}

// BuildPolyMesh builds a polygon mesh from contours (rcBuildPolyMesh).
// nvp is the maximum number of vertices per polygon.
func BuildPolyMesh(cset *ContourSet, nvp int) (*PolyMesh, error) {
	mesh := &PolyMesh{
		Bmin:         cset.Bmin,
		Bmax:         cset.Bmax,
		Cs:           cset.Cs,
		Ch:           cset.Ch,
		BorderSize:   cset.BorderSize,
		MaxEdgeError: cset.MaxError,
	}

	maxVertices := 0
	maxTris := 0
	maxVertsPerCont := 0
	for i := range cset.Conts {
		if cset.Conts[i].NVerts < 3 {
			continue
		}
		maxVertices += cset.Conts[i].NVerts
		maxTris += cset.Conts[i].NVerts - 2
		maxVertsPerCont = imax(maxVertsPerCont, cset.Conts[i].NVerts)
	}

	if maxVertices >= 0xfffe {
		return nil, fmt.Errorf("recast: BuildPolyMesh: too many vertices %d", maxVertices)
	}

	vflags := make([]uint8, maxVertices+1)

	mesh.Verts = make([]uint16, maxVertices*3)
	mesh.Polys = make([]uint16, maxTris*nvp*2)
	mesh.Regs = make([]uint16, maxTris)
	mesh.Areas = make([]uint8, maxTris)

	mesh.NVerts = 0
	mesh.NPolys = 0
	mesh.Nvp = nvp
	mesh.MaxPolys = maxTris

	for i := range mesh.Polys {
		mesh.Polys[i] = 0xffff
	}

	nextVert := make([]int, maxVertices)
	firstVert := make([]int, vertexBucketCount)
	for i := range firstVert {
		firstVert[i] = -1
	}

	indices := make([]uint32, maxVertsPerCont)
	tris := make([]int32, maxVertsPerCont*3)
	polys := make([]uint16, (maxVertsPerCont+1)*nvp)
	tmpPoly := polys[maxVertsPerCont*nvp:]

	for i := range cset.Conts {
		cont := &cset.Conts[i]
		if cont.NVerts < 3 {
			continue
		}

		for j := 0; j < cont.NVerts; j++ {
			indices[j] = uint32(j)
		}

		ntris := triangulate(cont.NVerts, cont.Verts, indices, tris)
		if ntris <= 0 {
			// Bad triangulation; upstream warns and continues.
			ntris = -ntris
		}

		for j := 0; j < cont.NVerts; j++ {
			v := cont.Verts[j*4:]
			indices[j] = uint32(addVertex(uint16(v[0]), uint16(v[1]), uint16(v[2]), mesh.Verts, firstVert, nextVert, &mesh.NVerts))
			if v[3]&BorderVertex != 0 {
				vflags[indices[j]] = 1
			}
		}

		npolys := 0
		for k := 0; k < maxVertsPerCont*nvp; k++ {
			polys[k] = 0xffff
		}
		for j := 0; j < ntris; j++ {
			t := tris[j*3:]
			if t[0] != t[1] && t[0] != t[2] && t[1] != t[2] {
				polys[npolys*nvp+0] = uint16(indices[t[0]])
				polys[npolys*nvp+1] = uint16(indices[t[1]])
				polys[npolys*nvp+2] = uint16(indices[t[2]])
				npolys++
			}
		}
		if npolys == 0 {
			continue
		}

		if nvp > 3 {
			for {
				bestMergeVal := 0
				bestPa, bestPb, bestEa, bestEb := 0, 0, 0, 0
				for j := 0; j < npolys-1; j++ {
					pj := polys[j*nvp:]
					for k := j + 1; k < npolys; k++ {
						pk := polys[k*nvp:]
						v, ea, eb := getPolyMergeValue(pj, pk, mesh.Verts, nvp)
						if v > bestMergeVal {
							bestMergeVal = v
							bestPa = j
							bestPb = k
							bestEa = ea
							bestEb = eb
						}
					}
				}
				if bestMergeVal > 0 {
					pa := polys[bestPa*nvp:]
					pb := polys[bestPb*nvp:]
					mergePolyVerts(pa, pb, bestEa, bestEb, tmpPoly, nvp)
					if bestPb != npolys-1 {
						copy(pb[:nvp], polys[(npolys-1)*nvp:npolys*nvp])
					}
					npolys--
				} else {
					break
				}
			}
		}

		for j := 0; j < npolys; j++ {
			p := mesh.Polys[mesh.NPolys*nvp*2:]
			q := polys[j*nvp:]
			for k := 0; k < nvp; k++ {
				p[k] = q[k]
			}
			mesh.Regs[mesh.NPolys] = cont.Reg
			mesh.Areas[mesh.NPolys] = cont.Area
			mesh.NPolys++
			if mesh.NPolys > maxTris {
				return nil, fmt.Errorf("recast: BuildPolyMesh: too many polygons %d (max:%d)", mesh.NPolys, maxTris)
			}
		}
	}

	for i := 0; i < mesh.NVerts; i++ {
		if vflags[i] != 0 {
			if !canRemoveVertex(mesh, uint16(i)) {
				continue
			}
			if err := removeVertex(mesh, uint16(i), maxTris); err != nil {
				return nil, fmt.Errorf("recast: BuildPolyMesh: failed to remove edge vertex %d: %w", i, err)
			}
			for j := i; j < mesh.NVerts; j++ {
				vflags[j] = vflags[j+1]
			}
			i--
		}
	}

	buildMeshAdjacency(mesh.Polys, mesh.NPolys, mesh.NVerts, nvp)

	if mesh.BorderSize > 0 {
		w := cset.Width
		h := cset.Height
		for i := 0; i < mesh.NPolys; i++ {
			p := mesh.Polys[i*2*nvp:]
			for j := 0; j < nvp; j++ {
				if p[j] == MeshNullIdx {
					break
				}
				if p[nvp+j] != MeshNullIdx {
					continue
				}
				nj := j + 1
				if nj >= nvp || p[nj] == MeshNullIdx {
					nj = 0
				}
				va := mesh.Verts[int(p[j])*3:]
				vb := mesh.Verts[int(p[nj])*3:]
				if int(va[0]) == 0 && int(vb[0]) == 0 {
					p[nvp+j] = 0x8000 | 0
				} else if int(va[2]) == h && int(vb[2]) == h {
					p[nvp+j] = 0x8000 | 1
				} else if int(va[0]) == w && int(vb[0]) == w {
					p[nvp+j] = 0x8000 | 2
				} else if int(va[2]) == 0 && int(vb[2]) == 0 {
					p[nvp+j] = 0x8000 | 3
				}
			}
		}
	}

	mesh.Flags = make([]uint16, mesh.NPolys)

	if mesh.NVerts > 0xffff {
		return mesh, fmt.Errorf("recast: BuildPolyMesh: too many vertices %d (max %d)", mesh.NVerts, 0xffff)
	}
	if mesh.NPolys > 0xffff {
		return mesh, fmt.Errorf("recast: BuildPolyMesh: too many polygons %d (max %d)", mesh.NPolys, 0xffff)
	}
	return mesh, nil
}

// MergePolyMeshes merges several poly meshes into one (rcMergePolyMeshes).
func MergePolyMeshes(meshes []*PolyMesh) (*PolyMesh, error) {
	if len(meshes) == 0 {
		return nil, errors.New("recast: MergePolyMeshes: no meshes")
	}
	mesh := &PolyMesh{
		Nvp:  meshes[0].Nvp,
		Cs:   meshes[0].Cs,
		Ch:   meshes[0].Ch,
		Bmin: meshes[0].Bmin,
		Bmax: meshes[0].Bmax,
	}
	maxVerts, maxPolys, maxVertsPerMesh := 0, 0, 0
	for _, m := range meshes {
		vmin(mesh.Bmin[:], m.Bmin[:])
		vmax(mesh.Bmax[:], m.Bmax[:])
		maxVertsPerMesh = imax(maxVertsPerMesh, m.NVerts)
		maxVerts += m.NVerts
		maxPolys += m.NPolys
	}
	nvp := mesh.Nvp
	mesh.Verts = make([]uint16, maxVerts*3)
	mesh.Polys = make([]uint16, maxPolys*2*nvp)
	for i := range mesh.Polys {
		mesh.Polys[i] = 0xffff
	}
	mesh.Regs = make([]uint16, maxPolys)
	mesh.Areas = make([]uint8, maxPolys)
	mesh.Flags = make([]uint16, maxPolys)
	mesh.MaxPolys = maxPolys

	nextVert := make([]int, maxVerts)
	firstVert := make([]int, vertexBucketCount)
	for i := range firstVert {
		firstVert[i] = -1
	}
	vremap := make([]uint16, maxVertsPerMesh)

	for _, pm := range meshes {
		ox := uint16(floorf((pm.Bmin[0]-mesh.Bmin[0])/mesh.Cs + 0.5))
		oz := uint16(floorf((pm.Bmin[2]-mesh.Bmin[2])/mesh.Cs + 0.5))
		isMinX := ox == 0
		isMinZ := oz == 0
		isMaxX := uint16(floorf((mesh.Bmax[0]-pm.Bmax[0])/mesh.Cs+0.5)) == 0
		isMaxZ := uint16(floorf((mesh.Bmax[2]-pm.Bmax[2])/mesh.Cs+0.5)) == 0
		isOnBorder := isMinX || isMinZ || isMaxX || isMaxZ

		for j := 0; j < pm.NVerts; j++ {
			v := pm.Verts[j*3:]
			vremap[j] = addVertex(v[0]+ox, v[1], v[2]+oz, mesh.Verts, firstVert, nextVert, &mesh.NVerts)
		}
		for j := 0; j < pm.NPolys; j++ {
			tgt := mesh.Polys[mesh.NPolys*2*nvp:]
			src := pm.Polys[j*2*nvp:]
			mesh.Regs[mesh.NPolys] = pm.Regs[j]
			mesh.Areas[mesh.NPolys] = pm.Areas[j]
			mesh.Flags[mesh.NPolys] = pm.Flags[j]
			mesh.NPolys++
			for k := 0; k < nvp; k++ {
				if src[k] == MeshNullIdx {
					break
				}
				tgt[k] = vremap[src[k]]
			}
			if isOnBorder {
				for k := nvp; k < nvp*2; k++ {
					if src[k]&0x8000 != 0 && src[k] != 0xffff {
						switch src[k] & 0xf {
						case 0:
							if isMinX {
								tgt[k] = src[k]
							}
						case 1:
							if isMaxZ {
								tgt[k] = src[k]
							}
						case 2:
							if isMaxX {
								tgt[k] = src[k]
							}
						case 3:
							if isMinZ {
								tgt[k] = src[k]
							}
						}
					}
				}
			}
		}
	}

	buildMeshAdjacency(mesh.Polys, mesh.NPolys, mesh.NVerts, nvp)
	return mesh, nil
}
