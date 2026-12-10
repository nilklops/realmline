// Ported from recastnavigation Detour/Include/DetourNavMeshBuilder.h and
// Detour/Source/DetourNavMeshBuilder.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port. The output is a TileData struct instead of a byte blob.

package detour

import (
	"errors"
	"sort"
)

const meshNullIdx uint16 = 0xffff

// NavMeshCreateParams is the input of CreateNavMeshData
// (dtNavMeshCreateParams). It is usually filled from a Recast PolyMesh and
// PolyMeshDetail.
type NavMeshCreateParams struct {
	// Polygon mesh (rcPolyMesh).
	Verts     []uint16 // 3 per vertex, in voxels
	VertCount int
	Polys     []uint16 // PolyCount * 2 * Nvp
	PolyFlags []uint16
	PolyAreas []uint8
	PolyCount int
	Nvp       int

	// Height detail (rcPolyMeshDetail), optional.
	DetailMeshes     []uint32 // 4 per poly
	DetailVerts      []float32
	DetailVertsCount int
	DetailTris       []uint8 // 4 per triangle
	DetailTriCount   int

	// Off-mesh connections, optional.
	OffMeshConVerts  []float32 // 6 per connection (start, end)
	OffMeshConRad    []float32
	OffMeshConFlags  []uint16
	OffMeshConAreas  []uint8
	OffMeshConDir    []uint8 // 1 = bidirectional
	OffMeshConUserID []uint32
	OffMeshConCount  int

	UserID                  uint32
	TileX, TileY, TileLayer int
	Bmin, Bmax              [3]float32
	WalkableHeight          float32
	WalkableRadius          float32
	WalkableClimb           float32
	Cs, Ch                  float32
	BuildBvTree             bool
}

type bvItem struct {
	bmin, bmax [3]uint16
	i          int
}

func calcExtends(items []bvItem, imin, imax int, bmin, bmax *[3]uint16) {
	*bmin = items[imin].bmin
	*bmax = items[imin].bmax
	for i := imin + 1; i < imax; i++ {
		it := &items[i]
		if it.bmin[0] < bmin[0] {
			bmin[0] = it.bmin[0]
		}
		if it.bmin[1] < bmin[1] {
			bmin[1] = it.bmin[1]
		}
		if it.bmin[2] < bmin[2] {
			bmin[2] = it.bmin[2]
		}
		if it.bmax[0] > bmax[0] {
			bmax[0] = it.bmax[0]
		}
		if it.bmax[1] > bmax[1] {
			bmax[1] = it.bmax[1]
		}
		if it.bmax[2] > bmax[2] {
			bmax[2] = it.bmax[2]
		}
	}
}

func longestAxis(x, y, z uint16) int {
	axis := 0
	maxVal := x
	if y > maxVal {
		axis = 1
		maxVal = y
	}
	if z > maxVal {
		axis = 2
	}
	return axis
}

func subdivide(items []bvItem, imin, imax int, curNode *int, nodes []BVNode) {
	inum := imax - imin
	icur := *curNode
	node := &nodes[*curNode]
	*curNode++
	if inum == 1 {
		node.Bmin = items[imin].bmin
		node.Bmax = items[imin].bmax
		node.I = int32(items[imin].i)
		return
	}
	calcExtends(items, imin, imax, &node.Bmin, &node.Bmax)
	axis := longestAxis(node.Bmax[0]-node.Bmin[0], node.Bmax[1]-node.Bmin[1], node.Bmax[2]-node.Bmin[2])
	// Upstream uses qsort; glibc's qsort is a stable merge sort.
	sub := items[imin:imax]
	sort.SliceStable(sub, func(a, b int) bool { return sub[a].bmin[axis] < sub[b].bmin[axis] })
	isplit := imin + inum/2
	subdivide(items, imin, isplit, curNode, nodes)
	subdivide(items, isplit, imax, curNode, nodes)
	iescape := *curNode - icur
	node.I = int32(-iescape)
}

func createBVTree(params *NavMeshCreateParams, nodes []BVNode) int {
	quantFactor := 1 / params.Cs
	items := make([]bvItem, params.PolyCount)
	for i := 0; i < params.PolyCount; i++ {
		it := &items[i]
		it.i = i
		if params.DetailMeshes != nil {
			vb := int(params.DetailMeshes[i*4+0])
			ndv := int(params.DetailMeshes[i*4+1])
			var bmin, bmax [3]float32
			dv := params.DetailVerts[vb*3:]
			vcopy(bmin[:], dv)
			vcopy(bmax[:], dv)
			for j := 1; j < ndv; j++ {
				vmin(bmin[:], dv[j*3:])
				vmax(bmax[:], dv[j*3:])
			}
			// BV-tree uses cs for all dimensions
			for k := 0; k < 3; k++ {
				it.bmin[k] = uint16(iclamp(int(int32((bmin[k]-params.Bmin[k])*quantFactor)), 0, 0xffff))
				it.bmax[k] = uint16(iclamp(int(int32((bmax[k]-params.Bmin[k])*quantFactor)), 0, 0xffff))
			}
		} else {
			p := params.Polys[i*params.Nvp*2:]
			it.bmin[0] = params.Verts[int(p[0])*3+0]
			it.bmin[1] = params.Verts[int(p[0])*3+1]
			it.bmin[2] = params.Verts[int(p[0])*3+2]
			it.bmax = it.bmin
			for j := 1; j < params.Nvp; j++ {
				if p[j] == meshNullIdx {
					break
				}
				x := params.Verts[int(p[j])*3+0]
				y := params.Verts[int(p[j])*3+1]
				z := params.Verts[int(p[j])*3+2]
				if x < it.bmin[0] {
					it.bmin[0] = x
				}
				if y < it.bmin[1] {
					it.bmin[1] = y
				}
				if z < it.bmin[2] {
					it.bmin[2] = z
				}
				if x > it.bmax[0] {
					it.bmax[0] = x
				}
				if y > it.bmax[1] {
					it.bmax[1] = y
				}
				if z > it.bmax[2] {
					it.bmax[2] = z
				}
			}
			// Remap y
			it.bmin[1] = uint16(int32(floorf(float32(it.bmin[1]) * params.Ch / params.Cs)))
			it.bmax[1] = uint16(int32(ceilf(float32(it.bmax[1]) * params.Ch / params.Cs)))
		}
	}
	curNode := 0
	subdivide(items, 0, params.PolyCount, &curNode, nodes)
	return curNode
}

func classifyOffMeshPoint(pt, bmin, bmax []float32) uint8 {
	const (
		xp = 1 << 0
		zp = 1 << 1
		xm = 1 << 2
		zm = 1 << 3
	)
	outcode := 0
	if pt[0] >= bmax[0] {
		outcode |= xp
	}
	if pt[2] >= bmax[2] {
		outcode |= zp
	}
	if pt[0] < bmin[0] {
		outcode |= xm
	}
	if pt[2] < bmin[2] {
		outcode |= zm
	}
	switch outcode {
	case xp:
		return 0
	case xp | zp:
		return 1
	case zp:
		return 2
	case xm | zp:
		return 3
	case xm:
		return 4
	case xm | zm:
		return 5
	case zm:
		return 6
	case xp | zm:
		return 7
	}
	return 0xff
}

// ErrInvalidCreateParams is returned by CreateNavMeshData for unusable input.
var ErrInvalidCreateParams = errors.New("detour: invalid navmesh create params")

// CreateNavMeshData builds tile data from a polygon mesh (dtCreateNavMeshData).
func CreateNavMeshData(params *NavMeshCreateParams) (*TileData, error) {
	if params.Nvp > VertsPerPolygon {
		return nil, ErrInvalidCreateParams
	}
	if params.VertCount >= 0xffff {
		return nil, ErrInvalidCreateParams
	}
	if params.VertCount == 0 || params.Verts == nil {
		return nil, ErrInvalidCreateParams
	}
	if params.PolyCount == 0 || params.Polys == nil {
		return nil, ErrInvalidCreateParams
	}
	nvp := params.Nvp

	// Classify off-mesh connection points. We store only the connections
	// whose start point is inside the tile.
	var offMeshConClass []uint8
	storedOffMeshConCount := 0
	offMeshConLinkCount := 0
	if params.OffMeshConCount > 0 {
		offMeshConClass = make([]uint8, params.OffMeshConCount*2)
		// Find tight height bounds, used for culling out off-mesh start locations.
		hmin := fltMax
		hmax := -fltMax
		if params.DetailVerts != nil && params.DetailVertsCount != 0 {
			for i := 0; i < params.DetailVertsCount; i++ {
				h := params.DetailVerts[i*3+1]
				hmin = fminf(hmin, h)
				hmax = fmaxf(hmax, h)
			}
		} else {
			for i := 0; i < params.VertCount; i++ {
				h := params.Bmin[1] + float32(params.Verts[i*3+1])*params.Ch
				hmin = fminf(hmin, h)
				hmax = fmaxf(hmax, h)
			}
		}
		hmin -= params.WalkableClimb
		hmax += params.WalkableClimb
		bmin := params.Bmin
		bmax := params.Bmax
		bmin[1] = hmin
		bmax[1] = hmax
		for i := 0; i < params.OffMeshConCount; i++ {
			p0 := params.OffMeshConVerts[(i*2+0)*3:]
			p1 := params.OffMeshConVerts[(i*2+1)*3:]
			offMeshConClass[i*2+0] = classifyOffMeshPoint(p0, bmin[:], bmax[:])
			offMeshConClass[i*2+1] = classifyOffMeshPoint(p1, bmin[:], bmax[:])
			// Zero out off-mesh start positions which are not even potentially touching the mesh.
			if offMeshConClass[i*2+0] == 0xff {
				if p0[1] < bmin[1] || p0[1] > bmax[1] {
					offMeshConClass[i*2+0] = 0
				}
			}
			if offMeshConClass[i*2+0] == 0xff {
				offMeshConLinkCount++
			}
			if offMeshConClass[i*2+1] == 0xff {
				offMeshConLinkCount++
			}
			if offMeshConClass[i*2+0] == 0xff {
				storedOffMeshConCount++
			}
		}
	}

	totPolyCount := params.PolyCount + storedOffMeshConCount
	totVertCount := params.VertCount + storedOffMeshConCount*2

	// Find portal edges which are at tile borders.
	edgeCount := 0
	portalCount := 0
	for i := 0; i < params.PolyCount; i++ {
		p := params.Polys[i*2*nvp:]
		for j := 0; j < nvp; j++ {
			if p[j] == meshNullIdx {
				break
			}
			edgeCount++
			if p[nvp+j]&0x8000 != 0 {
				dir := p[nvp+j] & 0xf
				if dir != 0xf {
					portalCount++
				}
			}
		}
	}
	maxLinkCount := edgeCount + portalCount*2 + offMeshConLinkCount*2

	// Find unique detail vertices.
	uniqueDetailVertCount := 0
	detailTriCount := 0
	if params.DetailMeshes != nil {
		detailTriCount = params.DetailTriCount
		for i := 0; i < params.PolyCount; i++ {
			p := params.Polys[i*nvp*2:]
			ndv := int(params.DetailMeshes[i*4+1])
			nv := 0
			for j := 0; j < nvp; j++ {
				if p[j] == meshNullIdx {
					break
				}
				nv++
			}
			ndv -= nv
			uniqueDetailVertCount += ndv
		}
	} else {
		for i := 0; i < params.PolyCount; i++ {
			p := params.Polys[i*nvp*2:]
			nv := 0
			for j := 0; j < nvp; j++ {
				if p[j] == meshNullIdx {
					break
				}
				nv++
			}
			detailTriCount += nv - 2
		}
	}

	bvNodeCount := 0
	if params.BuildBvTree {
		bvNodeCount = params.PolyCount * 2
	}

	d := &TileData{
		Verts:        make([]float32, 3*totVertCount),
		Polys:        make([]Poly, totPolyCount),
		Links:        make([]Link, maxLinkCount),
		DetailMeshes: make([]PolyDetail, params.PolyCount),
		DetailVerts:  make([]float32, 3*uniqueDetailVertCount),
		DetailTris:   make([]uint8, 4*detailTriCount),
		BVTree:       make([]BVNode, bvNodeCount),
		OffMeshCons:  make([]OffMeshConnection, storedOffMeshConCount),
	}

	header := &d.Header
	header.Magic = NavMeshMagic
	header.Version = NavMeshVersion
	header.X = int32(params.TileX)
	header.Y = int32(params.TileY)
	header.Layer = int32(params.TileLayer)
	header.UserID = params.UserID
	header.PolyCount = int32(totPolyCount)
	header.VertCount = int32(totVertCount)
	header.MaxLinkCount = int32(maxLinkCount)
	header.Bmin = params.Bmin
	header.Bmax = params.Bmax
	header.DetailMeshCount = int32(params.PolyCount)
	header.DetailVertCount = int32(uniqueDetailVertCount)
	header.DetailTriCount = int32(detailTriCount)
	header.BvQuantFactor = 1.0 / params.Cs
	header.OffMeshBase = int32(params.PolyCount)
	header.WalkableHeight = params.WalkableHeight
	header.WalkableRadius = params.WalkableRadius
	header.WalkableClimb = params.WalkableClimb
	header.OffMeshConCount = int32(storedOffMeshConCount)
	header.BvNodeCount = int32(bvNodeCount)

	offMeshVertsBase := params.VertCount
	offMeshPolyBase := params.PolyCount

	// Mesh vertices
	for i := 0; i < params.VertCount; i++ {
		iv := params.Verts[i*3:]
		v := d.Verts[i*3:]
		v[0] = params.Bmin[0] + float32(iv[0])*params.Cs
		v[1] = params.Bmin[1] + float32(iv[1])*params.Ch
		v[2] = params.Bmin[2] + float32(iv[2])*params.Cs
	}
	// Off-mesh link vertices.
	n := 0
	for i := 0; i < params.OffMeshConCount; i++ {
		if offMeshConClass[i*2+0] == 0xff {
			linkv := params.OffMeshConVerts[i*2*3:]
			v := d.Verts[(offMeshVertsBase+n*2)*3:]
			vcopy(v[0:], linkv[0:])
			vcopy(v[3:], linkv[3:])
			n++
		}
	}

	// Mesh polys
	src := params.Polys
	for i := 0; i < params.PolyCount; i++ {
		p := &d.Polys[i]
		p.VertCount = 0
		p.Flags = params.PolyFlags[i]
		p.SetArea(params.PolyAreas[i])
		p.SetType(PolyTypeGround)
		for j := 0; j < nvp; j++ {
			if src[j] == meshNullIdx {
				break
			}
			p.Verts[j] = src[j]
			if src[nvp+j]&0x8000 != 0 {
				// Border or portal edge.
				switch src[nvp+j] & 0xf {
				case 0xf: // Border
					p.Neis[j] = 0
				case 0: // Portal x-
					p.Neis[j] = ExtLink | 4
				case 1: // Portal z+
					p.Neis[j] = ExtLink | 2
				case 2: // Portal x+
					p.Neis[j] = ExtLink | 0
				case 3: // Portal z-
					p.Neis[j] = ExtLink | 6
				}
			} else {
				// Normal connection
				p.Neis[j] = src[nvp+j] + 1
			}
			p.VertCount++
		}
		src = src[nvp*2:]
	}
	// Off-mesh connection polys.
	n = 0
	for i := 0; i < params.OffMeshConCount; i++ {
		if offMeshConClass[i*2+0] == 0xff {
			p := &d.Polys[offMeshPolyBase+n]
			p.VertCount = 2
			p.Verts[0] = uint16(offMeshVertsBase + n*2 + 0)
			p.Verts[1] = uint16(offMeshVertsBase + n*2 + 1)
			p.Flags = params.OffMeshConFlags[i]
			p.SetArea(params.OffMeshConAreas[i])
			p.SetType(PolyTypeOffMeshConnection)
			n++
		}
	}

	// Store detail meshes and vertices.
	// The nav polygon vertices are stored as the first vertices on each mesh.
	// We compress the mesh data by skipping them and using the navmesh coordinates.
	if params.DetailMeshes != nil {
		var vbase uint16
		for i := 0; i < params.PolyCount; i++ {
			dtl := &d.DetailMeshes[i]
			vb := int(params.DetailMeshes[i*4+0])
			ndv := int(params.DetailMeshes[i*4+1])
			nv := int(d.Polys[i].VertCount)
			dtl.VertBase = uint32(vbase)
			dtl.VertCount = uint8(ndv - nv)
			dtl.TriBase = params.DetailMeshes[i*4+2]
			dtl.TriCount = uint8(params.DetailMeshes[i*4+3])
			if ndv-nv != 0 {
				copy(d.DetailVerts[int(vbase)*3:], params.DetailVerts[(vb+nv)*3:(vb+ndv)*3])
				vbase += uint16(ndv - nv)
			}
		}
		copy(d.DetailTris, params.DetailTris[:4*params.DetailTriCount])
	} else {
		// Create dummy detail mesh by triangulating polys.
		tbase := 0
		for i := 0; i < params.PolyCount; i++ {
			dtl := &d.DetailMeshes[i]
			nv := int(d.Polys[i].VertCount)
			dtl.VertBase = 0
			dtl.VertCount = 0
			dtl.TriBase = uint32(tbase)
			dtl.TriCount = uint8(nv - 2)
			for j := 2; j < nv; j++ {
				t := d.DetailTris[tbase*4:]
				t[0] = 0
				t[1] = uint8(j - 1)
				t[2] = uint8(j)
				// Bit for each edge that belongs to poly boundary.
				t[3] = 1 << 2
				if j == 2 {
					t[3] |= 1 << 0
				}
				if j == nv-1 {
					t[3] |= 1 << 4
				}
				tbase++
			}
		}
	}

	if params.BuildBvTree {
		createBVTree(params, d.BVTree)
	}

	// Store off-mesh connections.
	n = 0
	for i := 0; i < params.OffMeshConCount; i++ {
		if offMeshConClass[i*2+0] == 0xff {
			con := &d.OffMeshCons[n]
			con.Poly = uint16(offMeshPolyBase + n)
			endPts := params.OffMeshConVerts[i*2*3:]
			copy(con.Pos[:], endPts[:6])
			con.Rad = params.OffMeshConRad[i]
			if params.OffMeshConDir[i] != 0 {
				con.Flags = OffMeshConBidir
			}
			con.Side = offMeshConClass[i*2+1]
			if params.OffMeshConUserID != nil {
				con.UserID = params.OffMeshConUserID[i]
			}
			n++
		}
	}
	return d, nil
}
