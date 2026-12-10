// Ported from recastnavigation Detour/Include/DetourNavMesh.h and Detour/Source/DetourNavMesh.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port. Tile data is a Go struct (TileData) instead of a byte blob.

package detour

// PolyRef references a polygon: salt, tile index and poly index packed into
// 32 bits (dtPolyRef without DT_POLYREF64).
type PolyRef uint32

// TileRef references a tile (dtTileRef).
type TileRef uint32

const (
	// VertsPerPolygon is the maximum number of vertices per polygon (DT_VERTS_PER_POLYGON).
	VertsPerPolygon = 6

	// NavMeshMagic and NavMeshVersion identify tile data (DT_NAVMESH_MAGIC, DT_NAVMESH_VERSION).
	NavMeshMagic   = 'D'<<24 | 'N'<<16 | 'A'<<8 | 'V'
	NavMeshVersion = 7

	// ExtLink marks a poly edge as a tile border portal (DT_EXT_LINK).
	ExtLink uint16 = 0x8000
	// NullLink is the null link index (DT_NULL_LINK).
	NullLink uint32 = 0xffffffff
	// OffMeshConBidir marks a bidirectional off-mesh connection (DT_OFFMESH_CON_BIDIR).
	OffMeshConBidir = 1
	// MaxAreas is the number of area ids (DT_MAX_AREAS).
	MaxAreas = 64

	// TileFreeData is accepted for API parity with DT_TILE_FREE_DATA; Go has a GC.
	TileFreeData = 0x01

	// Straight path vertex flags (dtStraightPathFlags).
	StraightPathStart             = 0x01
	StraightPathEnd               = 0x02
	StraightPathOffMeshConnection = 0x04

	// Straight path options (dtStraightPathOptions).
	StraightPathAreaCrossings = 0x01
	StraightPathAllCrossings  = 0x02

	// FindPathAnyAngle is the sliced findPath option (DT_FINDPATH_ANY_ANGLE).
	FindPathAnyAngle = 0x02

	// RaycastUseCosts makes raycast compute path costs (DT_RAYCAST_USE_COSTS).
	RaycastUseCosts = 0x01

	// DetailEdgeBoundary is the detail triangle edge flag (DT_DETAIL_EDGE_BOUNDARY).
	DetailEdgeBoundary = 0x01

	// RayCastLimitProportions is DT_RAY_CAST_LIMIT_PROPORTIONS.
	RayCastLimitProportions float32 = 50.0

	// Poly types (dtPolyTypes).
	PolyTypeGround            = 0
	PolyTypeOffMeshConnection = 1
)

// Poly is a navmesh polygon (dtPoly).
type Poly struct {
	FirstLink   uint32                  // index of the first link, or NullLink
	Verts       [VertsPerPolygon]uint16 // vertex indices into the tile verts
	Neis        [VertsPerPolygon]uint16 // neighbour data per edge (see dtPoly::neis)
	Flags       uint16                  // user flags (used by QueryFilter)
	VertCount   uint8
	AreaAndType uint8 // area id in the low 6 bits, poly type in the high 2
}

func (p *Poly) SetArea(a uint8) { p.AreaAndType = (p.AreaAndType & 0xc0) | (a & 0x3f) }
func (p *Poly) SetType(t uint8) { p.AreaAndType = (p.AreaAndType & 0x3f) | (t << 6) }
func (p *Poly) Area() uint8     { return p.AreaAndType & 0x3f }
func (p *Poly) Type() uint8     { return p.AreaAndType >> 6 }

// PolyDetail locates a poly's detail sub-mesh (dtPolyDetail).
type PolyDetail struct {
	VertBase  uint32
	TriBase   uint32
	VertCount uint8
	TriCount  uint8
}

// Link is a connection between polygons (dtLink).
type Link struct {
	Ref  PolyRef // neighbour
	Next uint32  // next link index
	Edge uint8   // edge of the owning poly
	Side uint8   // boundary side, 0xff if internal
	Bmin uint8   // boundary link: min of the sub-edge (0..255)
	Bmax uint8
}

// BVNode is a bounding volume tree node (dtBVNode).
type BVNode struct {
	Bmin, Bmax [3]uint16
	I          int32 // poly index, negative for an escape sequence
}

// OffMeshConnection is a point to point link (dtOffMeshConnection).
type OffMeshConnection struct {
	Pos    [6]float32
	Rad    float32
	Poly   uint16
	Flags  uint8
	Side   uint8
	UserID uint32
}

// MeshHeader is the tile header (dtMeshHeader).
type MeshHeader struct {
	Magic, Version  int32
	X, Y, Layer     int32
	UserID          uint32
	PolyCount       int32
	VertCount       int32
	MaxLinkCount    int32
	DetailMeshCount int32
	DetailVertCount int32
	DetailTriCount  int32
	BvNodeCount     int32
	OffMeshConCount int32
	OffMeshBase     int32
	WalkableHeight  float32
	WalkableRadius  float32
	WalkableClimb   float32
	Bmin, Bmax      [3]float32
	BvQuantFactor   float32
}

// TileData is the tile payload produced by CreateNavMeshData. It plays the
// role of upstream's tile data blob: a tile added to a NavMesh uses (and
// modifies) these slices in place, as upstream does with the blob.
type TileData struct {
	Header       MeshHeader
	Verts        []float32
	Polys        []Poly
	Links        []Link // MaxLinkCount entries, built when the tile is added
	DetailMeshes []PolyDetail
	DetailVerts  []float32
	DetailTris   []uint8
	BVTree       []BVNode
	OffMeshCons  []OffMeshConnection
}

// Upstream struct sizes (32-bit poly refs), used for DataSize.
const (
	sizeofMeshHeader        = 100
	sizeofPoly              = 32
	sizeofLink              = 12
	sizeofPolyDetail        = 12
	sizeofBVNode            = 16
	sizeofOffMeshConnection = 36
)

// DataSize returns the size in bytes of the equivalent upstream tile blob
// (what dtCreateNavMeshData reports as outDataSize).
func (d *TileData) DataSize() int {
	h := &d.Header
	return align4(sizeofMeshHeader) +
		align4(4*3*int(h.VertCount)) +
		align4(sizeofPoly*int(h.PolyCount)) +
		align4(sizeofLink*int(h.MaxLinkCount)) +
		align4(sizeofPolyDetail*int(h.DetailMeshCount)) +
		align4(4*3*int(h.DetailVertCount)) +
		align4(4*int(h.DetailTriCount)) +
		align4(sizeofBVNode*int(h.BvNodeCount)) +
		align4(sizeofOffMeshConnection*int(h.OffMeshConCount))
}

// MeshTile is a tile slot in a NavMesh (dtMeshTile). Header is nil when the
// slot is free.
type MeshTile struct {
	Salt          uint32
	LinksFreeList uint32
	Header        *MeshHeader
	Polys         []Poly
	Verts         []float32
	Links         []Link
	DetailMeshes  []PolyDetail
	DetailVerts   []float32
	DetailTris    []uint8
	BVTree        []BVNode
	OffMeshCons   []OffMeshConnection
	Data          *TileData
	Flags         int

	index int
	next  *MeshTile
}

// DetailTriEdgeFlags returns the edge flags of a detail triangle edge (dtGetDetailTriEdgeFlags).
func DetailTriEdgeFlags(triFlags uint8, edgeIndex int) int {
	return int(triFlags>>(edgeIndex*2)) & 0x3
}

// NavMeshParams configures a tiled NavMesh (dtNavMeshParams).
type NavMeshParams struct {
	Orig       [3]float32
	TileWidth  float32
	TileHeight float32
	MaxTiles   int
	MaxPolys   int
}

// NavMesh is a tiled navigation mesh (dtNavMesh).
type NavMesh struct {
	params      NavMeshParams
	orig        [3]float32
	tileWidth   float32
	tileHeight  float32
	maxTiles    int
	tileLutSize int
	tileLutMask int
	posLookup   []*MeshTile
	nextFree    *MeshTile
	tiles       []MeshTile
	saltBits    uint32
	tileBits    uint32
	polyBits    uint32
}

// NewNavMesh creates a tiled navmesh (dtNavMesh::init(params)).
func NewNavMesh(params *NavMeshParams) (*NavMesh, error) {
	m := &NavMesh{}
	if err := m.init(params).Err(); err != nil {
		return nil, err
	}
	return m, nil
}

// NewSoloNavMesh creates a single tile navmesh from tile data
// (dtNavMesh::init(data, dataSize, flags)).
func NewSoloNavMesh(data *TileData) (*NavMesh, error) {
	h := &data.Header
	if h.Magic != NavMeshMagic {
		return nil, Failure | WrongMagic
	}
	if h.Version != NavMeshVersion {
		return nil, Failure | WrongVersion
	}
	var params NavMeshParams
	params.Orig = h.Bmin
	params.TileWidth = h.Bmax[0] - h.Bmin[0]
	params.TileHeight = h.Bmax[2] - h.Bmin[2]
	params.MaxTiles = 1
	params.MaxPolys = int(h.PolyCount)
	m := &NavMesh{}
	if err := m.init(&params).Err(); err != nil {
		return nil, err
	}
	if _, err := m.AddTile(data, TileFreeData, 0); err != nil {
		return nil, err
	}
	return m, nil
}

func (m *NavMesh) init(params *NavMeshParams) Status {
	m.params = *params
	m.orig = params.Orig
	m.tileWidth = params.TileWidth
	m.tileHeight = params.TileHeight
	m.maxTiles = params.MaxTiles
	m.tileLutSize = int(nextPow2(uint32(params.MaxTiles / 4)))
	if m.tileLutSize == 0 {
		m.tileLutSize = 1
	}
	m.tileLutMask = m.tileLutSize - 1
	m.tiles = make([]MeshTile, m.maxTiles)
	m.posLookup = make([]*MeshTile, m.tileLutSize)
	m.nextFree = nil
	for i := m.maxTiles - 1; i >= 0; i-- {
		m.tiles[i].index = i
		m.tiles[i].Salt = 1
		m.tiles[i].next = m.nextFree
		m.nextFree = &m.tiles[i]
	}
	m.tileBits = ilog2(nextPow2(uint32(params.MaxTiles)))
	m.polyBits = ilog2(nextPow2(uint32(params.MaxPolys)))
	if m.tileBits+m.polyBits > 31 {
		return Failure | InvalidParam
	}
	m.saltBits = 32 - m.tileBits - m.polyBits
	if m.saltBits > 31 {
		m.saltBits = 31
	}
	if m.saltBits < 10 {
		return Failure | InvalidParam
	}
	return Success
}

// Params returns the init parameters.
func (m *NavMesh) Params() *NavMeshParams { return &m.params }

// EncodePolyID packs salt, tile index and poly index into a ref.
func (m *NavMesh) EncodePolyID(salt, it, ip uint32) PolyRef {
	return PolyRef(salt<<(m.polyBits+m.tileBits) | it<<m.polyBits | ip)
}

// DecodePolyID unpacks a ref into salt, tile index and poly index.
func (m *NavMesh) DecodePolyID(ref PolyRef) (salt, it, ip uint32) {
	saltMask := uint32(1)<<m.saltBits - 1
	tileMask := uint32(1)<<m.tileBits - 1
	polyMask := uint32(1)<<m.polyBits - 1
	salt = (uint32(ref) >> (m.polyBits + m.tileBits)) & saltMask
	it = (uint32(ref) >> m.polyBits) & tileMask
	ip = uint32(ref) & polyMask
	return
}

// DecodePolyIDSalt returns the salt of a ref.
func (m *NavMesh) DecodePolyIDSalt(ref PolyRef) uint32 {
	return (uint32(ref) >> (m.polyBits + m.tileBits)) & (uint32(1)<<m.saltBits - 1)
}

// DecodePolyIDTile returns the tile index of a ref.
func (m *NavMesh) DecodePolyIDTile(ref PolyRef) uint32 {
	return (uint32(ref) >> m.polyBits) & (uint32(1)<<m.tileBits - 1)
}

// DecodePolyIDPoly returns the poly index of a ref.
func (m *NavMesh) DecodePolyIDPoly(ref PolyRef) uint32 {
	return uint32(ref) & (uint32(1)<<m.polyBits - 1)
}

func overlapSlabs(amin, amax, bmin, bmax []float32, px, py float32) bool {
	minx := fmaxf(amin[0]+px, bmin[0]+px)
	maxx := fminf(amax[0]-px, bmax[0]-px)
	if minx > maxx {
		return false
	}
	ad := (amax[1] - amin[1]) / (amax[0] - amin[0])
	ak := amin[1] - ad*amin[0]
	bd := (bmax[1] - bmin[1]) / (bmax[0] - bmin[0])
	bk := bmin[1] - bd*bmin[0]
	aminy := ad*minx + ak
	amaxy := ad*maxx + ak
	bminy := bd*minx + bk
	bmaxy := bd*maxx + bk
	dmin := bminy - aminy
	dmax := bmaxy - amaxy
	if dmin*dmax < 0 {
		return true
	}
	thr := sqr(py * 2)
	if dmin*dmin <= thr || dmax*dmax <= thr {
		return true
	}
	return false
}

func getSlabCoord(va []float32, side int) float32 {
	if side == 0 || side == 4 {
		return va[0]
	} else if side == 2 || side == 6 {
		return va[2]
	}
	return 0
}

func calcSlabEndPoints(va, vb, bmin, bmax []float32, side int) {
	if side == 0 || side == 4 {
		if va[2] < vb[2] {
			bmin[0], bmin[1] = va[2], va[1]
			bmax[0], bmax[1] = vb[2], vb[1]
		} else {
			bmin[0], bmin[1] = vb[2], vb[1]
			bmax[0], bmax[1] = va[2], va[1]
		}
	} else if side == 2 || side == 6 {
		if va[0] < vb[0] {
			bmin[0], bmin[1] = va[0], va[1]
			bmax[0], bmax[1] = vb[0], vb[1]
		} else {
			bmin[0], bmin[1] = vb[0], vb[1]
			bmax[0], bmax[1] = va[0], va[1]
		}
	}
}

func computeTileHash(x, y int, mask int) int {
	const h1 uint32 = 0x8da6b343
	const h2 uint32 = 0xd8163841
	n := h1*uint32(int32(x)) + h2*uint32(int32(y))
	return int(n & uint32(mask))
}

func allocLink(tile *MeshTile) uint32 {
	if tile.LinksFreeList == NullLink {
		return NullLink
	}
	link := tile.LinksFreeList
	tile.LinksFreeList = tile.Links[link].Next
	return link
}

func freeLink(tile *MeshTile, link uint32) {
	tile.Links[link].Next = tile.LinksFreeList
	tile.LinksFreeList = link
}

func (m *NavMesh) findConnectingPolys(va, vb []float32, tile *MeshTile, side int, con []PolyRef, conarea []float32) int {
	if tile == nil {
		return 0
	}
	maxcon := len(con)
	var amin, amax [2]float32
	calcSlabEndPoints(va, vb, amin[:], amax[:], side)
	apos := getSlabCoord(va, side)

	var bmin, bmax [2]float32
	mk := ExtLink | uint16(side)
	n := 0
	base := m.PolyRefBase(tile)
	for i := 0; i < int(tile.Header.PolyCount); i++ {
		poly := &tile.Polys[i]
		nv := int(poly.VertCount)
		for j := 0; j < nv; j++ {
			if poly.Neis[j] != mk {
				continue
			}
			vc := tile.Verts[int(poly.Verts[j])*3:]
			vd := tile.Verts[int(poly.Verts[(j+1)%nv])*3:]
			bpos := getSlabCoord(vc, side)
			if fabsf(apos-bpos) > 0.01 {
				continue
			}
			calcSlabEndPoints(vc, vd, bmin[:], bmax[:], side)
			if !overlapSlabs(amin[:], amax[:], bmin[:], bmax[:], 0.01, tile.Header.WalkableClimb) {
				continue
			}
			if n < maxcon {
				conarea[n*2+0] = fmaxf(amin[0], bmin[0])
				conarea[n*2+1] = fminf(amax[0], bmax[0])
				con[n] = base | PolyRef(i)
				n++
			}
			break
		}
	}
	return n
}

func (m *NavMesh) unconnectLinks(tile, target *MeshTile) {
	if tile == nil || target == nil {
		return
	}
	targetNum := m.DecodePolyIDTile(PolyRef(m.TileRef(target)))
	for i := 0; i < int(tile.Header.PolyCount); i++ {
		poly := &tile.Polys[i]
		j := poly.FirstLink
		pj := NullLink
		for j != NullLink {
			if m.DecodePolyIDTile(tile.Links[j].Ref) == targetNum {
				nj := tile.Links[j].Next
				if pj == NullLink {
					poly.FirstLink = nj
				} else {
					tile.Links[pj].Next = nj
				}
				freeLink(tile, j)
				j = nj
			} else {
				pj = j
				j = tile.Links[j].Next
			}
		}
	}
}

func (m *NavMesh) connectExtLinks(tile, target *MeshTile, side int) {
	if tile == nil {
		return
	}
	for i := 0; i < int(tile.Header.PolyCount); i++ {
		poly := &tile.Polys[i]
		nv := int(poly.VertCount)
		for j := 0; j < nv; j++ {
			if poly.Neis[j]&ExtLink == 0 {
				continue
			}
			dir := int(poly.Neis[j] & 0xff)
			if side != -1 && dir != side {
				continue
			}
			va := tile.Verts[int(poly.Verts[j])*3:]
			vb := tile.Verts[int(poly.Verts[(j+1)%nv])*3:]
			var nei [4]PolyRef
			var neia [4 * 2]float32
			nnei := m.findConnectingPolys(va, vb, target, oppositeTile(dir), nei[:], neia[:])
			for k := 0; k < nnei; k++ {
				idx := allocLink(tile)
				if idx == NullLink {
					continue
				}
				link := &tile.Links[idx]
				link.Ref = nei[k]
				link.Edge = uint8(j)
				link.Side = uint8(dir)
				link.Next = poly.FirstLink
				poly.FirstLink = idx
				if dir == 0 || dir == 4 {
					tmin := (neia[k*2+0] - va[2]) / (vb[2] - va[2])
					tmax := (neia[k*2+1] - va[2]) / (vb[2] - va[2])
					if tmin > tmax {
						tmin, tmax = tmax, tmin
					}
					link.Bmin = uint8(roundf(fclamp(tmin, 0, 1) * 255))
					link.Bmax = uint8(roundf(fclamp(tmax, 0, 1) * 255))
				} else if dir == 2 || dir == 6 {
					tmin := (neia[k*2+0] - va[0]) / (vb[0] - va[0])
					tmax := (neia[k*2+1] - va[0]) / (vb[0] - va[0])
					if tmin > tmax {
						tmin, tmax = tmax, tmin
					}
					link.Bmin = uint8(roundf(fclamp(tmin, 0, 1) * 255))
					link.Bmax = uint8(roundf(fclamp(tmax, 0, 1) * 255))
				}
			}
		}
	}
}

func (m *NavMesh) connectExtOffMeshLinks(tile, target *MeshTile, side int) {
	if tile == nil {
		return
	}
	var oppositeSide uint8 = 0xff
	if side != -1 {
		oppositeSide = uint8(oppositeTile(side))
	}
	for i := 0; i < int(target.Header.OffMeshConCount); i++ {
		targetCon := &target.OffMeshCons[i]
		if targetCon.Side != oppositeSide {
			continue
		}
		targetPoly := &target.Polys[targetCon.Poly]
		if targetPoly.FirstLink == NullLink {
			continue
		}
		halfExtents := [3]float32{targetCon.Rad, target.Header.WalkableClimb, targetCon.Rad}
		p := targetCon.Pos[3:]
		var nearestPt [3]float32
		ref := m.findNearestPolyInTile(tile, p, halfExtents[:], nearestPt[:])
		if ref == 0 {
			continue
		}
		if sqr(nearestPt[0]-p[0])+sqr(nearestPt[2]-p[2]) > sqr(targetCon.Rad) {
			continue
		}
		v := target.Verts[int(targetPoly.Verts[1])*3:]
		vcopy(v, nearestPt[:])

		idx := allocLink(target)
		if idx != NullLink {
			link := &target.Links[idx]
			link.Ref = ref
			link.Edge = 1
			link.Side = oppositeSide
			link.Bmin, link.Bmax = 0, 0
			link.Next = targetPoly.FirstLink
			targetPoly.FirstLink = idx
		}
		if targetCon.Flags&OffMeshConBidir != 0 {
			tidx := allocLink(tile)
			if tidx != NullLink {
				landPolyIdx := uint16(m.DecodePolyIDPoly(ref))
				landPoly := &tile.Polys[landPolyIdx]
				link := &tile.Links[tidx]
				link.Ref = m.PolyRefBase(target) | PolyRef(targetCon.Poly)
				link.Edge = 0xff
				if side == -1 {
					link.Side = 0xff
				} else {
					link.Side = uint8(side)
				}
				link.Bmin, link.Bmax = 0, 0
				link.Next = landPoly.FirstLink
				landPoly.FirstLink = tidx
			}
		}
	}
}

func (m *NavMesh) connectIntLinks(tile *MeshTile) {
	if tile == nil {
		return
	}
	base := m.PolyRefBase(tile)
	for i := 0; i < int(tile.Header.PolyCount); i++ {
		poly := &tile.Polys[i]
		poly.FirstLink = NullLink
		if poly.Type() == PolyTypeOffMeshConnection {
			continue
		}
		// Build edge links backwards so that the links will be
		// in the linked list from lowest index to highest.
		for j := int(poly.VertCount) - 1; j >= 0; j-- {
			if poly.Neis[j] == 0 || poly.Neis[j]&ExtLink != 0 {
				continue
			}
			idx := allocLink(tile)
			if idx != NullLink {
				link := &tile.Links[idx]
				link.Ref = base | PolyRef(poly.Neis[j]-1)
				link.Edge = uint8(j)
				link.Side = 0xff
				link.Bmin, link.Bmax = 0, 0
				link.Next = poly.FirstLink
				poly.FirstLink = idx
			}
		}
	}
}

func (m *NavMesh) baseOffMeshLinks(tile *MeshTile) {
	if tile == nil {
		return
	}
	base := m.PolyRefBase(tile)
	for i := 0; i < int(tile.Header.OffMeshConCount); i++ {
		con := &tile.OffMeshCons[i]
		poly := &tile.Polys[con.Poly]
		halfExtents := [3]float32{con.Rad, tile.Header.WalkableClimb, con.Rad}
		p := con.Pos[0:3]
		var nearestPt [3]float32
		ref := m.findNearestPolyInTile(tile, p, halfExtents[:], nearestPt[:])
		if ref == 0 {
			continue
		}
		if sqr(nearestPt[0]-p[0])+sqr(nearestPt[2]-p[2]) > sqr(con.Rad) {
			continue
		}
		v := tile.Verts[int(poly.Verts[0])*3:]
		vcopy(v, nearestPt[:])

		idx := allocLink(tile)
		if idx != NullLink {
			link := &tile.Links[idx]
			link.Ref = ref
			link.Edge = 0
			link.Side = 0xff
			link.Bmin, link.Bmax = 0, 0
			link.Next = poly.FirstLink
			poly.FirstLink = idx
		}
		tidx := allocLink(tile)
		if tidx != NullLink {
			landPolyIdx := uint16(m.DecodePolyIDPoly(ref))
			landPoly := &tile.Polys[landPolyIdx]
			link := &tile.Links[tidx]
			link.Ref = base | PolyRef(con.Poly)
			link.Edge = 0xff
			link.Side = 0xff
			link.Bmin, link.Bmax = 0, 0
			link.Next = landPoly.FirstLink
			landPoly.FirstLink = tidx
		}
	}
}

func closestPointOnDetailEdges(tile *MeshTile, poly *Poly, ip int, pos, closest []float32, onlyBoundary bool) {
	pd := &tile.DetailMeshes[ip]
	dmin := fltMax
	var tmin float32
	var pmin, pmax []float32
	const anyBoundaryEdge = (DetailEdgeBoundary << 0) | (DetailEdgeBoundary << 2) | (DetailEdgeBoundary << 4)
	for i := 0; i < int(pd.TriCount); i++ {
		tris := tile.DetailTris[(int(pd.TriBase)+i)*4:]
		if onlyBoundary && tris[3]&anyBoundaryEdge == 0 {
			continue
		}
		var v [3][]float32
		for j := 0; j < 3; j++ {
			if tris[j] < poly.VertCount {
				v[j] = tile.Verts[int(poly.Verts[tris[j]])*3:]
			} else {
				v[j] = tile.DetailVerts[(int(pd.VertBase)+int(tris[j]-poly.VertCount))*3:]
			}
		}
		for k, j := 0, 2; k < 3; j, k = k, k+1 {
			if DetailTriEdgeFlags(tris[3], j)&DetailEdgeBoundary == 0 && (onlyBoundary || tris[j] < tris[k]) {
				continue
			}
			d, t := distancePtSegSqr2D(pos, v[j], v[k])
			if d < dmin {
				dmin = d
				tmin = t
				pmin = v[j]
				pmax = v[k]
			}
		}
	}
	vlerp(closest, pmin, pmax, tmin)
}

// getPolyHeight returns the height of the detail surface at pos if pos is
// over poly (ip is the poly index in the tile).
func (m *NavMesh) getPolyHeight(tile *MeshTile, poly *Poly, ip int, pos []float32) (float32, bool) {
	if poly.Type() == PolyTypeOffMeshConnection {
		return 0, false
	}
	pd := &tile.DetailMeshes[ip]
	var verts [VertsPerPolygon * 3]float32
	nv := int(poly.VertCount)
	for i := 0; i < nv; i++ {
		vcopy(verts[i*3:], tile.Verts[int(poly.Verts[i])*3:])
	}
	if !pointInPolygon(pos, verts[:], nv) {
		return 0, false
	}
	for j := 0; j < int(pd.TriCount); j++ {
		t := tile.DetailTris[(int(pd.TriBase)+j)*4:]
		var v [3][]float32
		for k := 0; k < 3; k++ {
			if t[k] < poly.VertCount {
				v[k] = tile.Verts[int(poly.Verts[t[k]])*3:]
			} else {
				v[k] = tile.DetailVerts[(int(pd.VertBase)+int(t[k]-poly.VertCount))*3:]
			}
		}
		if h, ok := closestHeightPointTriangle(pos, v[0], v[1], v[2]); ok {
			return h, true
		}
	}
	// All triangle checks failed (degenerate triangles or large values):
	// the point is on an edge, so select the closest.
	var closest [3]float32
	closestPointOnDetailEdges(tile, poly, ip, pos, closest[:], false)
	return closest[1], true
}

// closestPointOnPoly writes the closest point on poly ref to pos into closest
// and reports whether pos is over the poly.
func (m *NavMesh) closestPointOnPoly(ref PolyRef, pos, closest []float32) bool {
	tile, poly, ip := m.tileAndPolyByRefUnsafe(ref)
	vcopy(closest, pos)
	if h, ok := m.getPolyHeight(tile, poly, ip, pos); ok {
		closest[1] = h
		return true
	}
	if poly.Type() == PolyTypeOffMeshConnection {
		v0 := tile.Verts[int(poly.Verts[0])*3:]
		v1 := tile.Verts[int(poly.Verts[1])*3:]
		_, t := distancePtSegSqr2D(pos, v0, v1)
		vlerp(closest, v0, v1, t)
		return false
	}
	closestPointOnDetailEdges(tile, poly, ip, pos, closest, true)
	return false
}

func (m *NavMesh) findNearestPolyInTile(tile *MeshTile, center, halfExtents, nearestPt []float32) PolyRef {
	var bmin, bmax [3]float32
	vsub(bmin[:], center, halfExtents)
	vadd(bmax[:], center, halfExtents)
	var polys [128]PolyRef
	polyCount := m.queryPolygonsInTile(tile, bmin[:], bmax[:], polys[:])
	var nearest PolyRef
	nearestDistanceSqr := fltMax
	for i := 0; i < polyCount; i++ {
		ref := polys[i]
		var closestPtPoly, diff [3]float32
		posOverPoly := m.closestPointOnPoly(ref, center, closestPtPoly[:])
		vsub(diff[:], center, closestPtPoly[:])
		var d float32
		if posOverPoly {
			d = fabsf(diff[1]) - tile.Header.WalkableClimb
			if d > 0 {
				d = d * d
			} else {
				d = 0
			}
		} else {
			d = vlenSqr(diff[:])
		}
		if d < nearestDistanceSqr {
			vcopy(nearestPt, closestPtPoly[:])
			nearestDistanceSqr = d
			nearest = ref
		}
	}
	return nearest
}

func (m *NavMesh) queryPolygonsInTile(tile *MeshTile, qmin, qmax []float32, polys []PolyRef) int {
	maxPolys := len(polys)
	if tile.BVTree != nil {
		nodes := tile.BVTree[:tile.Header.BvNodeCount]
		tbmin := tile.Header.Bmin[:]
		tbmax := tile.Header.Bmax[:]
		qfac := tile.Header.BvQuantFactor
		minx := fclamp(qmin[0], tbmin[0], tbmax[0]) - tbmin[0]
		miny := fclamp(qmin[1], tbmin[1], tbmax[1]) - tbmin[1]
		minz := fclamp(qmin[2], tbmin[2], tbmax[2]) - tbmin[2]
		maxx := fclamp(qmax[0], tbmin[0], tbmax[0]) - tbmin[0]
		maxy := fclamp(qmax[1], tbmin[1], tbmax[1]) - tbmin[1]
		maxz := fclamp(qmax[2], tbmin[2], tbmax[2]) - tbmin[2]
		var bmin, bmax [3]uint16
		bmin[0] = f2u16(qfac*minx) & 0xfffe
		bmin[1] = f2u16(qfac*miny) & 0xfffe
		bmin[2] = f2u16(qfac*minz) & 0xfffe
		bmax[0] = f2u16(qfac*maxx+1) | 1
		bmax[1] = f2u16(qfac*maxy+1) | 1
		bmax[2] = f2u16(qfac*maxz+1) | 1

		base := m.PolyRefBase(tile)
		n := 0
		i := 0
		for i < len(nodes) {
			node := &nodes[i]
			overlap := overlapQuantBounds(&bmin, &bmax, &node.Bmin, &node.Bmax)
			isLeafNode := node.I >= 0
			if isLeafNode && overlap {
				if n < maxPolys {
					polys[n] = base | PolyRef(node.I)
					n++
				}
			}
			if overlap || isLeafNode {
				i++
			} else {
				i += int(-node.I)
			}
		}
		return n
	}
	var bmin, bmax [3]float32
	n := 0
	base := m.PolyRefBase(tile)
	for i := 0; i < int(tile.Header.PolyCount); i++ {
		p := &tile.Polys[i]
		if p.Type() == PolyTypeOffMeshConnection {
			continue
		}
		v := tile.Verts[int(p.Verts[0])*3:]
		vcopy(bmin[:], v)
		vcopy(bmax[:], v)
		for j := 1; j < int(p.VertCount); j++ {
			v = tile.Verts[int(p.Verts[j])*3:]
			vmin(bmin[:], v)
			vmax(bmax[:], v)
		}
		if overlapBounds(qmin, qmax, bmin[:], bmax[:]) {
			if n < maxPolys {
				polys[n] = base | PolyRef(i)
				n++
			}
		}
	}
	return n
}

// f2u16 converts like a C (unsigned short) cast of a float in [0, 65536).
func f2u16(f float32) uint16 { return uint16(int32(f)) }

// AddTile adds a tile to the navmesh (dtNavMesh::addTile). The tile uses
// data's slices in place. lastRef restores a previous tile ref (0 for any
// free slot). Returns the new tile ref.
func (m *NavMesh) AddTile(data *TileData, flags int, lastRef TileRef) (TileRef, error) {
	header := &data.Header
	if header.Magic != NavMeshMagic {
		return 0, Failure | WrongMagic
	}
	if header.Version != NavMeshVersion {
		return 0, Failure | WrongVersion
	}
	if m.polyBits < ilog2(nextPow2(uint32(header.PolyCount))) {
		return 0, Failure | InvalidParam
	}
	if m.TileAt(int(header.X), int(header.Y), int(header.Layer)) != nil {
		return 0, Failure | AlreadyOccupied
	}

	var tile *MeshTile
	if lastRef == 0 {
		if m.nextFree != nil {
			tile = m.nextFree
			m.nextFree = tile.next
			tile.next = nil
		}
	} else {
		tileIndex := int(m.DecodePolyIDTile(PolyRef(lastRef)))
		if tileIndex >= m.maxTiles {
			return 0, Failure | OutOfMemory
		}
		target := &m.tiles[tileIndex]
		var prev *MeshTile
		tile = m.nextFree
		for tile != nil && tile != target {
			prev = tile
			tile = tile.next
		}
		if tile != target {
			return 0, Failure | OutOfMemory
		}
		if prev == nil {
			m.nextFree = tile.next
		} else {
			prev.next = tile.next
		}
		tile.Salt = m.DecodePolyIDSalt(PolyRef(lastRef))
	}
	if tile == nil {
		return 0, Failure | OutOfMemory
	}

	h := computeTileHash(int(header.X), int(header.Y), m.tileLutMask)
	tile.next = m.posLookup[h]
	m.posLookup[h] = tile

	if len(data.Links) < int(header.MaxLinkCount) {
		data.Links = make([]Link, header.MaxLinkCount)
	}
	tile.Verts = data.Verts
	tile.Polys = data.Polys
	tile.Links = data.Links
	tile.DetailMeshes = data.DetailMeshes
	tile.DetailVerts = data.DetailVerts
	tile.DetailTris = data.DetailTris
	tile.BVTree = data.BVTree
	tile.OffMeshCons = data.OffMeshCons
	if header.BvNodeCount == 0 {
		tile.BVTree = nil
	}

	tile.LinksFreeList = 0
	tile.Links[header.MaxLinkCount-1].Next = NullLink
	for i := 0; i < int(header.MaxLinkCount)-1; i++ {
		tile.Links[i].Next = uint32(i + 1)
	}

	tile.Header = header
	tile.Data = data
	tile.Flags = flags

	m.connectIntLinks(tile)
	m.baseOffMeshLinks(tile)
	m.connectExtOffMeshLinks(tile, tile, -1)

	const maxNeis = 32
	var neis [maxNeis]*MeshTile

	nneis := m.tilesAt(int(header.X), int(header.Y), neis[:])
	for j := 0; j < nneis; j++ {
		if neis[j] == tile {
			continue
		}
		m.connectExtLinks(tile, neis[j], -1)
		m.connectExtLinks(neis[j], tile, -1)
		m.connectExtOffMeshLinks(tile, neis[j], -1)
		m.connectExtOffMeshLinks(neis[j], tile, -1)
	}
	for i := 0; i < 8; i++ {
		nneis = m.neighbourTilesAt(int(header.X), int(header.Y), i, neis[:])
		for j := 0; j < nneis; j++ {
			m.connectExtLinks(tile, neis[j], i)
			m.connectExtLinks(neis[j], tile, oppositeTile(i))
			m.connectExtOffMeshLinks(tile, neis[j], i)
			m.connectExtOffMeshLinks(neis[j], tile, oppositeTile(i))
		}
	}
	return m.TileRef(tile), nil
}

// TileAt returns the tile at grid location (x, y, layer), or nil.
func (m *NavMesh) TileAt(x, y, layer int) *MeshTile {
	h := computeTileHash(x, y, m.tileLutMask)
	for tile := m.posLookup[h]; tile != nil; tile = tile.next {
		if tile.Header != nil && int(tile.Header.X) == x && int(tile.Header.Y) == y && int(tile.Header.Layer) == layer {
			return tile
		}
	}
	return nil
}

func (m *NavMesh) neighbourTilesAt(x, y, side int, tiles []*MeshTile) int {
	nx, ny := x, y
	switch side {
	case 0:
		nx++
	case 1:
		nx++
		ny++
	case 2:
		ny++
	case 3:
		nx--
		ny++
	case 4:
		nx--
	case 5:
		nx--
		ny--
	case 6:
		ny--
	case 7:
		nx++
		ny--
	}
	return m.tilesAt(nx, ny, tiles)
}

func (m *NavMesh) tilesAt(x, y int, tiles []*MeshTile) int {
	n := 0
	h := computeTileHash(x, y, m.tileLutMask)
	for tile := m.posLookup[h]; tile != nil; tile = tile.next {
		if tile.Header != nil && int(tile.Header.X) == x && int(tile.Header.Y) == y {
			if n < len(tiles) {
				tiles[n] = tile
				n++
			}
		}
	}
	return n
}

// TilesAt returns all tiles (layers) at grid location (x, y).
func (m *NavMesh) TilesAt(x, y int) []*MeshTile {
	var out []*MeshTile
	h := computeTileHash(x, y, m.tileLutMask)
	for tile := m.posLookup[h]; tile != nil; tile = tile.next {
		if tile.Header != nil && int(tile.Header.X) == x && int(tile.Header.Y) == y {
			out = append(out, tile)
		}
	}
	return out
}

// TileRefAt returns the ref of the tile at (x, y, layer), or 0.
func (m *NavMesh) TileRefAt(x, y, layer int) TileRef {
	return m.TileRef(m.TileAt(x, y, layer))
}

// TileByRef returns the tile for ref, or nil if the ref is stale.
func (m *NavMesh) TileByRef(ref TileRef) *MeshTile {
	if ref == 0 {
		return nil
	}
	tileIndex := m.DecodePolyIDTile(PolyRef(ref))
	tileSalt := m.DecodePolyIDSalt(PolyRef(ref))
	if int(tileIndex) >= m.maxTiles {
		return nil
	}
	tile := &m.tiles[tileIndex]
	if tile.Salt != tileSalt {
		return nil
	}
	return tile
}

// MaxTiles returns the number of tile slots.
func (m *NavMesh) MaxTiles() int { return m.maxTiles }

// Tile returns tile slot i (its Header is nil if the slot is free).
func (m *NavMesh) Tile(i int) *MeshTile { return &m.tiles[i] }

// CalcTileLoc returns the tile grid location of pos.
func (m *NavMesh) CalcTileLoc(pos []float32) (tx, ty int) {
	tx = int(floorf((pos[0] - m.orig[0]) / m.tileWidth))
	ty = int(floorf((pos[2] - m.orig[2]) / m.tileHeight))
	return
}

// TileAndPolyByRef returns the tile and poly of a ref.
func (m *NavMesh) TileAndPolyByRef(ref PolyRef) (*MeshTile, *Poly, error) {
	if ref == 0 {
		return nil, nil, Failure
	}
	salt, it, ip := m.DecodePolyID(ref)
	if it >= uint32(m.maxTiles) {
		return nil, nil, Failure | InvalidParam
	}
	if m.tiles[it].Salt != salt || m.tiles[it].Header == nil {
		return nil, nil, Failure | InvalidParam
	}
	if ip >= uint32(m.tiles[it].Header.PolyCount) {
		return nil, nil, Failure | InvalidParam
	}
	return &m.tiles[it], &m.tiles[it].Polys[ip], nil
}

// tileAndPolyByRefUnsafe skips validation; ref must be valid.
func (m *NavMesh) tileAndPolyByRefUnsafe(ref PolyRef) (*MeshTile, *Poly, int) {
	_, it, ip := m.DecodePolyID(ref)
	return &m.tiles[it], &m.tiles[it].Polys[ip], int(ip)
}

// IsValidPolyRef reports whether ref points to a live poly.
func (m *NavMesh) IsValidPolyRef(ref PolyRef) bool {
	if ref == 0 {
		return false
	}
	salt, it, ip := m.DecodePolyID(ref)
	if it >= uint32(m.maxTiles) {
		return false
	}
	if m.tiles[it].Salt != salt || m.tiles[it].Header == nil {
		return false
	}
	if ip >= uint32(m.tiles[it].Header.PolyCount) {
		return false
	}
	return true
}

// RemoveTile removes a tile and returns its data, which can be added again
// with AddTile (dtNavMesh::removeTile).
func (m *NavMesh) RemoveTile(ref TileRef) (*TileData, error) {
	if ref == 0 {
		return nil, Failure | InvalidParam
	}
	tileIndex := m.DecodePolyIDTile(PolyRef(ref))
	tileSalt := m.DecodePolyIDSalt(PolyRef(ref))
	if int(tileIndex) >= m.maxTiles {
		return nil, Failure | InvalidParam
	}
	tile := &m.tiles[tileIndex]
	if tile.Salt != tileSalt || tile.Header == nil {
		return nil, Failure | InvalidParam
	}

	h := computeTileHash(int(tile.Header.X), int(tile.Header.Y), m.tileLutMask)
	var prev *MeshTile
	for cur := m.posLookup[h]; cur != nil; cur = cur.next {
		if cur == tile {
			if prev != nil {
				prev.next = cur.next
			} else {
				m.posLookup[h] = cur.next
			}
			break
		}
		prev = cur
	}

	const maxNeis = 32
	var neis [maxNeis]*MeshTile
	nneis := m.tilesAt(int(tile.Header.X), int(tile.Header.Y), neis[:])
	for j := 0; j < nneis; j++ {
		if neis[j] == tile {
			continue
		}
		m.unconnectLinks(neis[j], tile)
	}
	for i := 0; i < 8; i++ {
		nneis = m.neighbourTilesAt(int(tile.Header.X), int(tile.Header.Y), i, neis[:])
		for j := 0; j < nneis; j++ {
			m.unconnectLinks(neis[j], tile)
		}
	}

	data := tile.Data
	tile.Data = nil
	tile.Header = nil
	tile.Flags = 0
	tile.LinksFreeList = 0
	tile.Polys = nil
	tile.Verts = nil
	tile.Links = nil
	tile.DetailMeshes = nil
	tile.DetailVerts = nil
	tile.DetailTris = nil
	tile.BVTree = nil
	tile.OffMeshCons = nil

	// Update salt, salt should never be zero.
	tile.Salt = (tile.Salt + 1) & (uint32(1)<<m.saltBits - 1)
	if tile.Salt == 0 {
		tile.Salt++
	}
	tile.next = m.nextFree
	m.nextFree = tile
	return data, nil
}

// TileRef returns the ref of a tile (0 for nil).
func (m *NavMesh) TileRef(tile *MeshTile) TileRef {
	if tile == nil {
		return 0
	}
	return TileRef(m.EncodePolyID(tile.Salt, uint32(tile.index), 0))
}

// PolyRefBase returns the ref of poly 0 of a tile; or it with a poly index.
func (m *NavMesh) PolyRefBase(tile *MeshTile) PolyRef {
	if tile == nil {
		return 0
	}
	return m.EncodePolyID(tile.Salt, uint32(tile.index), 0)
}

// OffMeshConnectionPolyEndPoints returns the start and end of an off-mesh
// connection poly when entered from prevRef.
func (m *NavMesh) OffMeshConnectionPolyEndPoints(prevRef, polyRef PolyRef, startPos, endPos []float32) error {
	if polyRef == 0 {
		return Failure
	}
	salt, it, ip := m.DecodePolyID(polyRef)
	if it >= uint32(m.maxTiles) {
		return Failure | InvalidParam
	}
	if m.tiles[it].Salt != salt || m.tiles[it].Header == nil {
		return Failure | InvalidParam
	}
	tile := &m.tiles[it]
	if ip >= uint32(tile.Header.PolyCount) {
		return Failure | InvalidParam
	}
	poly := &tile.Polys[ip]
	if poly.Type() != PolyTypeOffMeshConnection {
		return Failure
	}
	idx0, idx1 := 0, 1
	for i := poly.FirstLink; i != NullLink; i = tile.Links[i].Next {
		if tile.Links[i].Edge == 0 {
			if tile.Links[i].Ref != prevRef {
				idx0, idx1 = 1, 0
			}
			break
		}
	}
	vcopy(startPos, tile.Verts[int(poly.Verts[idx0])*3:])
	vcopy(endPos, tile.Verts[int(poly.Verts[idx1])*3:])
	return nil
}

// OffMeshConnectionByRef returns the off-mesh connection of a poly, or nil.
func (m *NavMesh) OffMeshConnectionByRef(ref PolyRef) *OffMeshConnection {
	if ref == 0 {
		return nil
	}
	salt, it, ip := m.DecodePolyID(ref)
	if it >= uint32(m.maxTiles) {
		return nil
	}
	if m.tiles[it].Salt != salt || m.tiles[it].Header == nil {
		return nil
	}
	tile := &m.tiles[it]
	if ip >= uint32(tile.Header.PolyCount) {
		return nil
	}
	poly := &tile.Polys[ip]
	if poly.Type() != PolyTypeOffMeshConnection {
		return nil
	}
	idx := ip - uint32(tile.Header.OffMeshBase)
	if idx >= uint32(tile.Header.OffMeshConCount) {
		return nil
	}
	return &tile.OffMeshCons[idx]
}

func (m *NavMesh) polyByRef(ref PolyRef) (*MeshTile, *Poly, error) {
	return m.TileAndPolyByRef(ref)
}

// SetPolyFlags sets the user flags of a poly.
func (m *NavMesh) SetPolyFlags(ref PolyRef, flags uint16) error {
	_, poly, err := m.polyByRef(ref)
	if err != nil {
		return err
	}
	poly.Flags = flags
	return nil
}

// PolyFlags returns the user flags of a poly.
func (m *NavMesh) PolyFlags(ref PolyRef) (uint16, error) {
	_, poly, err := m.polyByRef(ref)
	if err != nil {
		return 0, err
	}
	return poly.Flags, nil
}

// SetPolyArea sets the area id of a poly.
func (m *NavMesh) SetPolyArea(ref PolyRef, area uint8) error {
	_, poly, err := m.polyByRef(ref)
	if err != nil {
		return err
	}
	poly.SetArea(area)
	return nil
}

// PolyArea returns the area id of a poly.
func (m *NavMesh) PolyArea(ref PolyRef) (uint8, error) {
	_, poly, err := m.polyByRef(ref)
	if err != nil {
		return 0, err
	}
	return poly.Area(), nil
}

// TileState is the saved flags and areas of a tile's polys (dtTileState/dtPolyState).
type TileState struct {
	Ref   TileRef
	Flags []uint16
	Areas []uint8
}

// StoreTileState saves the poly flags and areas of a tile.
func (m *NavMesh) StoreTileState(tile *MeshTile) *TileState {
	s := &TileState{Ref: m.TileRef(tile)}
	for i := 0; i < int(tile.Header.PolyCount); i++ {
		s.Flags = append(s.Flags, tile.Polys[i].Flags)
		s.Areas = append(s.Areas, tile.Polys[i].Area())
	}
	return s
}

// RestoreTileState restores poly flags and areas saved by StoreTileState.
func (m *NavMesh) RestoreTileState(tile *MeshTile, s *TileState) error {
	if s.Ref != m.TileRef(tile) || len(s.Flags) != int(tile.Header.PolyCount) || len(s.Areas) != len(s.Flags) {
		return Failure | InvalidParam
	}
	for i := range s.Flags {
		tile.Polys[i].Flags = s.Flags[i]
		tile.Polys[i].SetArea(s.Areas[i])
	}
	return nil
}
