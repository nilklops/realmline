// Ported from recastnavigation Detour/Include/DetourNavMeshQuery.h and
// Detour/Source/DetourNavMeshQuery.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port. Out-params became return values; query methods return a
// Status (dtStatus) because success can carry detail bits such as
// PartialResult.

package detour

// QueryFilter decides which polygons can be visited and what moving across
// them costs (dtQueryFilter with DT_VIRTUAL_QUERYFILTER).
type QueryFilter interface {
	PassFilter(ref PolyRef, tile *MeshTile, poly *Poly) bool
	Cost(pa, pb []float32,
		prevRef PolyRef, prevTile *MeshTile, prevPoly *Poly,
		curRef PolyRef, curTile *MeshTile, curPoly *Poly,
		nextRef PolyRef, nextTile *MeshTile, nextPoly *Poly) float32
}

// DefaultQueryFilter is upstream's default filter: polys pass when they
// have an include flag and no exclude flag; cost is distance times the area
// cost of the current poly.
type DefaultQueryFilter struct {
	AreaCost     [MaxAreas]float32
	IncludeFlags uint16
	ExcludeFlags uint16
}

// NewDefaultQueryFilter returns a filter that includes everything with
// area costs of 1.
func NewDefaultQueryFilter() *DefaultQueryFilter {
	f := &DefaultQueryFilter{IncludeFlags: 0xffff}
	for i := range f.AreaCost {
		f.AreaCost[i] = 1
	}
	return f
}

func (f *DefaultQueryFilter) PassFilter(ref PolyRef, tile *MeshTile, poly *Poly) bool {
	return poly.Flags&f.IncludeFlags != 0 && poly.Flags&f.ExcludeFlags == 0
}

func (f *DefaultQueryFilter) Cost(pa, pb []float32,
	prevRef PolyRef, prevTile *MeshTile, prevPoly *Poly,
	curRef PolyRef, curTile *MeshTile, curPoly *Poly,
	nextRef PolyRef, nextTile *MeshTile, nextPoly *Poly) float32 {
	return vdist(pa, pb) * f.AreaCost[curPoly.Area()]
}

// RaycastHit is the result of Raycast (dtRaycastHit).
type RaycastHit struct {
	// T is the hit parameter along the segment (math.MaxFloat32 if the
	// end was reached without hitting a wall).
	T            float32
	HitNormal    [3]float32
	HitEdgeIndex int
	Path         []PolyRef // visited polys
	PathCost     float32   // only with RaycastUseCosts
}

// StraightPathPoint is one vertex of a straight path.
type StraightPathPoint struct {
	Pos   [3]float32
	Flags uint8 // StraightPathStart, StraightPathEnd, StraightPathOffMeshConnection
	Ref   PolyRef
}

// PolyQuery receives batches of polygons from QueryPolygonsWith (dtPolyQuery).
type PolyQuery interface {
	Process(tile *MeshTile, polys []*Poly, refs []PolyRef)
}

// hScale is the search heuristic scale (H_SCALE).
const hScale float32 = 0.999

type queryData struct {
	status           Status
	lastBestNode     *Node
	lastBestNodeCost float32
	startRef, endRef PolyRef
	startPos, endPos [3]float32
	filter           QueryFilter
	options          uint32
	raycastLimitSqr  float32
}

// NavMeshQuery runs path queries on a NavMesh (dtNavMeshQuery). It keeps
// node pools between calls and is not safe for concurrent use; create one
// per goroutine.
type NavMeshQuery struct {
	nav          *NavMesh
	query        queryData
	tinyNodePool *NodePool
	nodePool     *NodePool
	openList     *NodeQueue
	scr          scratch
}

// scratch holds buffers that would escape to the heap as locals (they go
// to PolyQuery.Process and QueryFilter.Cost, interfaces), so FindNearestPoly,
// QueryPolygons and Raycast do not allocate. A query is not reentrant: no
// Process or Cost calls back into it.
type scratch struct {
	refs             [32]PolyRef
	polys            [32]*Poly
	fnq              findNearestPolyQuery
	center           [3]float32
	startPos, endPos [3]float32
	curPos, lastPos  [3]float32
}

// NewNavMeshQuery creates a query object (dtNavMeshQuery::init).
func NewNavMeshQuery(nav *NavMesh, maxNodes int) (*NavMeshQuery, error) {
	q := &NavMeshQuery{}
	if err := q.Init(nav, maxNodes).Err(); err != nil {
		return nil, err
	}
	return q, nil
}

// Init (re)initializes the query for nav.
func (q *NavMeshQuery) Init(nav *NavMesh, maxNodes int) Status {
	if maxNodes > int(nullIdx) || maxNodes > (1<<nodeParentBits)-1 || maxNodes <= 0 {
		return Failure | InvalidParam
	}
	q.nav = nav
	if q.nodePool == nil || q.nodePool.MaxNodes() < maxNodes {
		q.nodePool = NewNodePool(maxNodes, int(nextPow2(uint32(maxNodes/4))))
	} else {
		q.nodePool.Clear()
	}
	if q.tinyNodePool == nil {
		q.tinyNodePool = NewNodePool(64, 32)
	} else {
		q.tinyNodePool.Clear()
	}
	if q.openList == nil || q.openList.Capacity() < maxNodes {
		q.openList = NewNodeQueue(maxNodes)
	} else {
		q.openList.Clear()
	}
	return Success
}

// NavMesh returns the attached navmesh.
func (q *NavMeshQuery) NavMesh() *NavMesh { return q.nav }

// NodePool returns the node pool used by the last search.
func (q *NavMeshQuery) NodePool() *NodePool { return q.nodePool }

func polyVerts(tile *MeshTile, poly *Poly, verts []float32) int {
	nv := int(poly.VertCount)
	for i := 0; i < nv; i++ {
		vcopy(verts[i*3:], tile.Verts[int(poly.Verts[i])*3:])
	}
	return nv
}

func polyArea2D(tile *MeshTile, p *Poly) float32 {
	var polyArea float32
	for j := 2; j < int(p.VertCount); j++ {
		va := tile.Verts[int(p.Verts[0])*3:]
		vb := tile.Verts[int(p.Verts[j-1])*3:]
		vc := tile.Verts[int(p.Verts[j])*3:]
		polyArea += triArea2D(va, vb, vc)
	}
	return polyArea
}

// FindRandomPoint returns a random point on the navmesh. frand must return
// values in [0, 1).
func (q *NavMeshQuery) FindRandomPoint(filter QueryFilter, frand func() float32) (PolyRef, [3]float32, Status) {
	var pt [3]float32
	if filter == nil || frand == nil {
		return 0, pt, Failure | InvalidParam
	}
	var tile *MeshTile
	var tsum float32
	for i := 0; i < q.nav.MaxTiles(); i++ {
		t := q.nav.Tile(i)
		if t.Header == nil {
			continue
		}
		const area = 1.0 // Could be tile area too.
		tsum += area
		u := frand()
		if u*tsum <= area {
			tile = t
		}
	}
	if tile == nil {
		return 0, pt, Failure
	}
	var poly *Poly
	var polyRef PolyRef
	base := q.nav.PolyRefBase(tile)
	var areaSum float32
	for i := 0; i < int(tile.Header.PolyCount); i++ {
		p := &tile.Polys[i]
		if p.Type() != PolyTypeGround {
			continue
		}
		ref := base | PolyRef(i)
		if !filter.PassFilter(ref, tile, p) {
			continue
		}
		polyArea := polyArea2D(tile, p)
		areaSum += polyArea
		u := frand()
		if u*areaSum <= polyArea {
			poly = p
			polyRef = ref
		}
	}
	if poly == nil {
		return 0, pt, Failure
	}
	var verts [3 * VertsPerPolygon]float32
	var areas [VertsPerPolygon]float32
	polyVerts(tile, poly, verts[:])
	s := frand()
	t := frand()
	randomPointInConvexPoly(verts[:], int(poly.VertCount), areas[:], s, t, pt[:])
	var closest [3]float32
	q.nav.closestPointOnPoly(polyRef, pt[:], closest[:])
	return polyRef, closest, Success
}

// FindRandomPointAroundCircle returns a random point reachable from
// startRef within maxRadius of centerPos (roughly; see upstream docs).
func (q *NavMeshQuery) FindRandomPointAroundCircle(startRef PolyRef, centerPos [3]float32, maxRadius float32,
	filter QueryFilter, frand func() float32) (PolyRef, [3]float32, Status) {
	var pt [3]float32
	if !q.nav.IsValidPolyRef(startRef) || !visfinite(centerPos[:]) ||
		maxRadius < 0 || !isfinite(maxRadius) || filter == nil || frand == nil {
		return 0, pt, Failure | InvalidParam
	}
	startTile, startPoly, _ := q.nav.tileAndPolyByRefUnsafe(startRef)
	if !filter.PassFilter(startRef, startTile, startPoly) {
		return 0, pt, Failure | InvalidParam
	}
	q.nodePool.Clear()
	q.openList.Clear()
	startNode := q.nodePool.GetNode(startRef, 0)
	startNode.Pos = centerPos
	startNode.Pidx = 0
	startNode.Cost = 0
	startNode.Total = 0
	startNode.ID = startRef
	startNode.Flags = NodeOpen
	q.openList.Push(startNode)

	status := Success
	radiusSqr := sqr(maxRadius)
	var areaSum float32
	var randomTile *MeshTile
	var randomPoly *Poly
	var randomPolyRef PolyRef

	for !q.openList.Empty() {
		bestNode := q.openList.Pop()
		bestNode.Flags &^= NodeOpen
		bestNode.Flags |= NodeClosed
		bestRef := bestNode.ID
		bestTile, bestPoly, _ := q.nav.tileAndPolyByRefUnsafe(bestRef)

		if bestPoly.Type() == PolyTypeGround {
			polyArea := polyArea2D(bestTile, bestPoly)
			areaSum += polyArea
			u := frand()
			if u*areaSum <= polyArea {
				randomTile = bestTile
				randomPoly = bestPoly
				randomPolyRef = bestRef
			}
		}

		var parentRef PolyRef
		if bestNode.Pidx != 0 {
			parentRef = q.nodePool.NodeAtIdx(bestNode.Pidx).ID
		}

		for i := bestPoly.FirstLink; i != NullLink; i = bestTile.Links[i].Next {
			link := &bestTile.Links[i]
			neighbourRef := link.Ref
			if neighbourRef == 0 || neighbourRef == parentRef {
				continue
			}
			neighbourTile, neighbourPoly, _ := q.nav.tileAndPolyByRefUnsafe(neighbourRef)
			if !filter.PassFilter(neighbourRef, neighbourTile, neighbourPoly) {
				continue
			}
			// Upstream tests `!getPortalPoints(...)`, which is never true
			// for a dtStatus, so a failed portal lookup is not skipped.
			var va, vb [3]float32
			q.getPortalPointsTP(bestRef, bestPoly, bestTile, neighbourRef, neighbourPoly, neighbourTile, va[:], vb[:])
			distSqr, _ := distancePtSegSqr2D(centerPos[:], va[:], vb[:])
			if distSqr > radiusSqr {
				continue
			}
			neighbourNode := q.nodePool.GetNode(neighbourRef, 0)
			if neighbourNode == nil {
				status |= OutOfNodes
				continue
			}
			if neighbourNode.Flags&NodeClosed != 0 {
				continue
			}
			if neighbourNode.Flags == 0 {
				vlerp(neighbourNode.Pos[:], va[:], vb[:], 0.5)
			}
			total := bestNode.Total + vdist(bestNode.Pos[:], neighbourNode.Pos[:])
			if neighbourNode.Flags&NodeOpen != 0 && total >= neighbourNode.Total {
				continue
			}
			neighbourNode.ID = neighbourRef
			neighbourNode.Flags &^= NodeClosed
			neighbourNode.Pidx = q.nodePool.NodeIdx(bestNode)
			neighbourNode.Total = total
			if neighbourNode.Flags&NodeOpen != 0 {
				q.openList.Modify(neighbourNode)
			} else {
				neighbourNode.Flags = NodeOpen
				q.openList.Push(neighbourNode)
			}
		}
	}
	if randomPoly == nil {
		return 0, pt, Failure
	}
	var verts [3 * VertsPerPolygon]float32
	var areas [VertsPerPolygon]float32
	polyVerts(randomTile, randomPoly, verts[:])
	s := frand()
	t := frand()
	randomPointInConvexPoly(verts[:], int(randomPoly.VertCount), areas[:], s, t, pt[:])
	var closest [3]float32
	q.nav.closestPointOnPoly(randomPolyRef, pt[:], closest[:])
	return randomPolyRef, closest, status
}

// ClosestPointOnPoly returns the closest point on poly ref to pos (using
// the detail mesh for height) and whether pos is over the poly.
func (q *NavMeshQuery) ClosestPointOnPoly(ref PolyRef, pos [3]float32) ([3]float32, bool, Status) {
	var closest [3]float32
	if !q.nav.IsValidPolyRef(ref) || !visfinite(pos[:]) {
		return closest, false, Failure | InvalidParam
	}
	over := q.nav.closestPointOnPoly(ref, pos[:], closest[:])
	return closest, over, Success
}

// ClosestPointOnPolyBoundary returns the closest point on the boundary of
// poly ref (pos itself if it is inside, in 2D). The height is not adjusted
// to the detail mesh.
func (q *NavMeshQuery) ClosestPointOnPolyBoundary(ref PolyRef, pos [3]float32) ([3]float32, Status) {
	var closest [3]float32
	st := q.closestPointOnPolyBoundary(ref, pos[:], closest[:])
	return closest, st
}

func (q *NavMeshQuery) closestPointOnPolyBoundary(ref PolyRef, pos, closest []float32) Status {
	tile, poly, err := q.nav.TileAndPolyByRef(ref)
	if err != nil {
		return Failure | InvalidParam
	}
	if !visfinite(pos) {
		return Failure | InvalidParam
	}
	var verts [VertsPerPolygon * 3]float32
	var edged, edget [VertsPerPolygon]float32
	nv := polyVerts(tile, poly, verts[:])
	inside := distancePtPolyEdgesSqr(pos, verts[:], nv, edged[:], edget[:])
	if inside {
		vcopy(closest, pos)
	} else {
		dmin := edged[0]
		imin := 0
		for i := 1; i < nv; i++ {
			if edged[i] < dmin {
				dmin = edged[i]
				imin = i
			}
		}
		va := verts[imin*3:]
		vb := verts[((imin+1)%nv)*3:]
		vlerp(closest, va, vb, edget[imin])
	}
	return Success
}

// GetPolyHeight returns the height of poly ref at pos (x, z), using the
// detail mesh. It fails if pos is not over the poly.
func (q *NavMeshQuery) GetPolyHeight(ref PolyRef, pos [3]float32) (float32, Status) {
	tile, poly, err := q.nav.TileAndPolyByRef(ref)
	if err != nil {
		return 0, Failure | InvalidParam
	}
	if !visfinite2D(pos[:]) {
		return 0, Failure | InvalidParam
	}
	// We used to return success for offmesh connections, but the
	// getPolyHeight in DetourNavMesh does not do this, so special case it here.
	if poly.Type() == PolyTypeOffMeshConnection {
		v0 := tile.Verts[int(poly.Verts[0])*3:]
		v1 := tile.Verts[int(poly.Verts[1])*3:]
		_, t := distancePtSegSqr2D(pos[:], v0, v1)
		return v0[1] + (v1[1]-v0[1])*t, Success
	}
	_, _, ip := q.nav.DecodePolyID(ref)
	if h, ok := q.nav.getPolyHeight(tile, poly, int(ip), pos[:]); ok {
		return h, Success
	}
	return 0, Failure | InvalidParam
}

type findNearestPolyQuery struct {
	q                  *NavMeshQuery
	center             []float32
	nearestDistanceSqr float32
	nearestRef         PolyRef
	nearestPoint       [3]float32
	overPoly           bool
}

func (f *findNearestPolyQuery) Process(tile *MeshTile, polys []*Poly, refs []PolyRef) {
	for _, ref := range refs {
		var closestPtPoly, diff [3]float32
		posOverPoly := false
		if f.q.nav.IsValidPolyRef(ref) && visfinite(f.center) {
			posOverPoly = f.q.nav.closestPointOnPoly(ref, f.center, closestPtPoly[:])
		}
		vsub(diff[:], f.center, closestPtPoly[:])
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
		if d < f.nearestDistanceSqr {
			f.nearestPoint = closestPtPoly
			f.nearestDistanceSqr = d
			f.nearestRef = ref
			f.overPoly = posOverPoly
		}
	}
}

// FindNearestPoly finds the poly nearest to center within the box
// center±halfExtents. ref is 0 if none was found (still a success).
func (q *NavMeshQuery) FindNearestPoly(center, halfExtents [3]float32, filter QueryFilter) (ref PolyRef, pt [3]float32, overPoly bool, st Status) {
	q.scr.center = center
	fq := &q.scr.fnq
	*fq = findNearestPolyQuery{q: q, center: q.scr.center[:], nearestDistanceSqr: fltMax}
	st = q.QueryPolygonsWith(center, halfExtents, filter, fq)
	if st.Failed() {
		return 0, pt, false, st
	}
	ref = fq.nearestRef
	if ref != 0 {
		pt = fq.nearestPoint
		overPoly = fq.overPoly
	}
	return ref, pt, overPoly, Success
}

func (q *NavMeshQuery) queryPolygonsInTile(tile *MeshTile, qmin, qmax []float32, filter QueryFilter, query PolyQuery) {
	const batchSize = len(q.scr.refs)
	polyRefs, polys := &q.scr.refs, &q.scr.polys
	n := 0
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

		base := q.nav.PolyRefBase(tile)
		i := 0
		for i < len(nodes) {
			node := &nodes[i]
			overlap := overlapQuantBounds(&bmin, &bmax, &node.Bmin, &node.Bmax)
			isLeafNode := node.I >= 0
			if isLeafNode && overlap {
				ref := base | PolyRef(node.I)
				if filter.PassFilter(ref, tile, &tile.Polys[node.I]) {
					polyRefs[n] = ref
					polys[n] = &tile.Polys[node.I]
					if n == batchSize-1 {
						query.Process(tile, polys[:], polyRefs[:])
						n = 0
					} else {
						n++
					}
				}
			}
			if overlap || isLeafNode {
				i++
			} else {
				i += int(-node.I)
			}
		}
	} else {
		var bmin, bmax [3]float32
		base := q.nav.PolyRefBase(tile)
		for i := 0; i < int(tile.Header.PolyCount); i++ {
			p := &tile.Polys[i]
			if p.Type() == PolyTypeOffMeshConnection {
				continue
			}
			ref := base | PolyRef(i)
			if !filter.PassFilter(ref, tile, p) {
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
				polyRefs[n] = ref
				polys[n] = p
				if n == batchSize-1 {
					query.Process(tile, polys[:], polyRefs[:])
					n = 0
				} else {
					n++
				}
			}
		}
	}
	if n > 0 {
		query.Process(tile, polys[:n], polyRefs[:n])
	}
}

type collectPolysQuery struct {
	polys    []PolyRef
	maxPolys int
	overflow bool
}

func (c *collectPolysQuery) Process(tile *MeshTile, polys []*Poly, refs []PolyRef) {
	numLeft := c.maxPolys - len(c.polys)
	toCopy := len(refs)
	if toCopy > numLeft {
		c.overflow = true
		toCopy = numLeft
	}
	c.polys = append(c.polys, refs[:toCopy]...)
}

// QueryPolygons returns up to maxPolys polys overlapping the box
// center±halfExtents (BufferTooSmall is set if there were more).
func (q *NavMeshQuery) QueryPolygons(center, halfExtents [3]float32, filter QueryFilter, maxPolys int) ([]PolyRef, Status) {
	if maxPolys < 0 {
		return nil, Failure | InvalidParam
	}
	c := collectPolysQuery{maxPolys: maxPolys}
	st := q.QueryPolygonsWith(center, halfExtents, filter, &c)
	if st.Failed() {
		return nil, st
	}
	if c.overflow {
		return c.polys, Success | BufferTooSmall
	}
	return c.polys, Success
}

// QueryPolygonsWith passes all polys overlapping the box center±halfExtents
// to query in batches.
func (q *NavMeshQuery) QueryPolygonsWith(center, halfExtents [3]float32, filter QueryFilter, query PolyQuery) Status {
	if !visfinite(center[:]) || !visfinite(halfExtents[:]) || filter == nil || query == nil {
		return Failure | InvalidParam
	}
	var bmin, bmax [3]float32
	vsub(bmin[:], center[:], halfExtents[:])
	vadd(bmax[:], center[:], halfExtents[:])
	minx, miny := q.nav.CalcTileLoc(bmin[:])
	maxx, maxy := q.nav.CalcTileLoc(bmax[:])
	const maxNeis = 32
	var neis [maxNeis]*MeshTile
	for y := miny; y <= maxy; y++ {
		for x := minx; x <= maxx; x++ {
			nneis := q.nav.tilesAt(x, y, neis[:])
			for j := 0; j < nneis; j++ {
				q.queryPolygonsInTile(neis[j], bmin[:], bmax[:], filter, query)
			}
		}
	}
	return Success
}

// FindPath finds a poly corridor from startRef to endRef with A*. If the end
// cannot be reached the path leads to the poly closest to it and the status
// has PartialResult.
func (q *NavMeshQuery) FindPath(startRef, endRef PolyRef, startPos, endPos [3]float32, filter QueryFilter, maxPath int) ([]PolyRef, Status) {
	if !q.nav.IsValidPolyRef(startRef) || !q.nav.IsValidPolyRef(endRef) ||
		!visfinite(startPos[:]) || !visfinite(endPos[:]) || filter == nil || maxPath <= 0 {
		return nil, Failure | InvalidParam
	}
	if startRef == endRef {
		return []PolyRef{startRef}, Success
	}
	q.nodePool.Clear()
	q.openList.Clear()

	startNode := q.nodePool.GetNode(startRef, 0)
	startNode.Pos = startPos
	startNode.Pidx = 0
	startNode.Cost = 0
	startNode.Total = vdist(startPos[:], endPos[:]) * hScale
	startNode.ID = startRef
	startNode.Flags = NodeOpen
	q.openList.Push(startNode)

	lastBestNode := startNode
	lastBestNodeCost := startNode.Total
	outOfNodes := false

	for !q.openList.Empty() {
		bestNode := q.openList.Pop()
		bestNode.Flags &^= NodeOpen
		bestNode.Flags |= NodeClosed

		if bestNode.ID == endRef {
			lastBestNode = bestNode
			break
		}

		bestRef := bestNode.ID
		bestTile, bestPoly, _ := q.nav.tileAndPolyByRefUnsafe(bestRef)

		var parentRef PolyRef
		var parentTile *MeshTile
		var parentPoly *Poly
		if bestNode.Pidx != 0 {
			parentRef = q.nodePool.NodeAtIdx(bestNode.Pidx).ID
		}
		if parentRef != 0 {
			parentTile, parentPoly, _ = q.nav.tileAndPolyByRefUnsafe(parentRef)
		}

		for i := bestPoly.FirstLink; i != NullLink; i = bestTile.Links[i].Next {
			neighbourRef := bestTile.Links[i].Ref
			if neighbourRef == 0 || neighbourRef == parentRef {
				continue
			}
			neighbourTile, neighbourPoly, _ := q.nav.tileAndPolyByRefUnsafe(neighbourRef)
			if !filter.PassFilter(neighbourRef, neighbourTile, neighbourPoly) {
				continue
			}

			// deal explicitly with crossing tile boundaries
			var crossSide uint8
			if bestTile.Links[i].Side != 0xff {
				crossSide = bestTile.Links[i].Side >> 1
			}

			neighbourNode := q.nodePool.GetNode(neighbourRef, crossSide)
			if neighbourNode == nil {
				outOfNodes = true
				continue
			}

			if neighbourNode.Flags == 0 {
				q.getEdgeMidPointTP(bestRef, bestPoly, bestTile, neighbourRef, neighbourPoly, neighbourTile, neighbourNode.Pos[:])
			}

			var cost, heuristic float32
			if neighbourRef == endRef {
				curCost := filter.Cost(bestNode.Pos[:], neighbourNode.Pos[:],
					parentRef, parentTile, parentPoly,
					bestRef, bestTile, bestPoly,
					neighbourRef, neighbourTile, neighbourPoly)
				endCost := filter.Cost(neighbourNode.Pos[:], endPos[:],
					bestRef, bestTile, bestPoly,
					neighbourRef, neighbourTile, neighbourPoly,
					0, nil, nil)
				cost = bestNode.Cost + curCost + endCost
				heuristic = 0
			} else {
				curCost := filter.Cost(bestNode.Pos[:], neighbourNode.Pos[:],
					parentRef, parentTile, parentPoly,
					bestRef, bestTile, bestPoly,
					neighbourRef, neighbourTile, neighbourPoly)
				cost = bestNode.Cost + curCost
				heuristic = vdist(neighbourNode.Pos[:], endPos[:]) * hScale
			}
			total := cost + heuristic

			if neighbourNode.Flags&NodeOpen != 0 && total >= neighbourNode.Total {
				continue
			}
			if neighbourNode.Flags&NodeClosed != 0 && total >= neighbourNode.Total {
				continue
			}

			neighbourNode.Pidx = q.nodePool.NodeIdx(bestNode)
			neighbourNode.ID = neighbourRef
			neighbourNode.Flags &^= NodeClosed
			neighbourNode.Cost = cost
			neighbourNode.Total = total

			if neighbourNode.Flags&NodeOpen != 0 {
				q.openList.Modify(neighbourNode)
			} else {
				neighbourNode.Flags |= NodeOpen
				q.openList.Push(neighbourNode)
			}

			if heuristic < lastBestNodeCost {
				lastBestNodeCost = heuristic
				lastBestNode = neighbourNode
			}
		}
	}

	path, status := q.getPathToNode(lastBestNode, maxPath)
	if lastBestNode.ID != endRef {
		status |= PartialResult
	}
	if outOfNodes {
		status |= OutOfNodes
	}
	return path, status
}

func (q *NavMeshQuery) getPathToNode(endNode *Node, maxPath int) ([]PolyRef, Status) {
	curNode := endNode
	length := 0
	for {
		length++
		curNode = q.nodePool.NodeAtIdx(curNode.Pidx)
		if curNode == nil {
			break
		}
	}
	curNode = endNode
	writeCount := length
	for ; writeCount > maxPath; writeCount-- {
		curNode = q.nodePool.NodeAtIdx(curNode.Pidx)
	}
	path := make([]PolyRef, writeCount)
	for i := writeCount - 1; i >= 0; i-- {
		path[i] = curNode.ID
		curNode = q.nodePool.NodeAtIdx(curNode.Pidx)
	}
	if length > maxPath {
		return path, Success | BufferTooSmall
	}
	return path, Success
}

// InitSlicedFindPath starts a findPath that is advanced with
// UpdateSlicedFindPath. options may contain FindPathAnyAngle.
func (q *NavMeshQuery) InitSlicedFindPath(startRef, endRef PolyRef, startPos, endPos [3]float32, filter QueryFilter, options uint32) Status {
	q.query = queryData{}
	q.query.status = Failure
	q.query.startRef = startRef
	q.query.endRef = endRef
	q.query.startPos = startPos
	q.query.endPos = endPos
	q.query.filter = filter
	q.query.options = options
	q.query.raycastLimitSqr = fltMax

	if !q.nav.IsValidPolyRef(startRef) || !q.nav.IsValidPolyRef(endRef) ||
		!visfinite(startPos[:]) || !visfinite(endPos[:]) || filter == nil {
		return Failure | InvalidParam
	}

	// trade quality with performance?
	if options&FindPathAnyAngle != 0 {
		// limiting to several times the character radius yields nice results. It is not sensitive
		// so it is enough to compute it from the first tile.
		tile := q.nav.TileByRef(TileRef(startRef))
		agentRadius := tile.Header.WalkableRadius
		q.query.raycastLimitSqr = sqr(agentRadius * RayCastLimitProportions)
	}

	if startRef == endRef {
		q.query.status = Success
		return Success
	}

	q.nodePool.Clear()
	q.openList.Clear()

	startNode := q.nodePool.GetNode(startRef, 0)
	startNode.Pos = startPos
	startNode.Pidx = 0
	startNode.Cost = 0
	startNode.Total = vdist(startPos[:], endPos[:]) * hScale
	startNode.ID = startRef
	startNode.Flags = NodeOpen
	q.openList.Push(startNode)

	q.query.status = InProgress
	q.query.lastBestNode = startNode
	q.query.lastBestNodeCost = startNode.Total
	return q.query.status
}

// UpdateSlicedFindPath runs up to maxIter iterations of the sliced search.
func (q *NavMeshQuery) UpdateSlicedFindPath(maxIter int) (doneIters int, st Status) {
	if !q.query.status.InProgress() {
		return 0, q.query.status
	}
	// Make sure the request is still valid.
	if !q.nav.IsValidPolyRef(q.query.startRef) || !q.nav.IsValidPolyRef(q.query.endRef) {
		q.query.status = Failure
		return 0, Failure
	}

	var rayHit RaycastHit
	iter := 0
	for iter < maxIter && !q.openList.Empty() {
		iter++

		bestNode := q.openList.Pop()
		bestNode.Flags &^= NodeOpen
		bestNode.Flags |= NodeClosed

		if bestNode.ID == q.query.endRef {
			q.query.lastBestNode = bestNode
			details := q.query.status & StatusDetailMask
			q.query.status = Success | details
			return iter, q.query.status
		}

		bestRef := bestNode.ID
		bestTile, bestPoly, err := q.nav.TileAndPolyByRef(bestRef)
		if err != nil {
			// The polygon has disappeared during the sliced query, fail.
			q.query.status = Failure
			return iter, q.query.status
		}

		var parentRef, grandpaRef PolyRef
		var parentTile *MeshTile
		var parentPoly *Poly
		var parentNode *Node
		if bestNode.Pidx != 0 {
			parentNode = q.nodePool.NodeAtIdx(bestNode.Pidx)
			parentRef = parentNode.ID
			if parentNode.Pidx != 0 {
				grandpaRef = q.nodePool.NodeAtIdx(parentNode.Pidx).ID
			}
		}
		if parentRef != 0 {
			var perr error
			parentTile, parentPoly, perr = q.nav.TileAndPolyByRef(parentRef)
			if perr != nil || (grandpaRef != 0 && !q.nav.IsValidPolyRef(grandpaRef)) {
				// The polygon has disappeared during the sliced query, fail.
				q.query.status = Failure
				return iter, q.query.status
			}
		}

		// decide whether to test raycast to previous nodes
		tryLOS := false
		if q.query.options&FindPathAnyAngle != 0 {
			if parentRef != 0 && vdistSqr(parentNode.Pos[:], bestNode.Pos[:]) < q.query.raycastLimitSqr {
				tryLOS = true
			}
		}

		for i := bestPoly.FirstLink; i != NullLink; i = bestTile.Links[i].Next {
			neighbourRef := bestTile.Links[i].Ref
			if neighbourRef == 0 || neighbourRef == parentRef {
				continue
			}
			neighbourTile, neighbourPoly, _ := q.nav.tileAndPolyByRefUnsafe(neighbourRef)
			if !q.query.filter.PassFilter(neighbourRef, neighbourTile, neighbourPoly) {
				continue
			}

			neighbourNode := q.nodePool.GetNode(neighbourRef, 0)
			if neighbourNode == nil {
				q.query.status |= OutOfNodes
				continue
			}

			// do not expand to nodes that were already visited from the same parent
			if neighbourNode.Pidx != 0 && neighbourNode.Pidx == bestNode.Pidx {
				continue
			}

			if neighbourNode.Flags == 0 {
				q.getEdgeMidPointTP(bestRef, bestPoly, bestTile, neighbourRef, neighbourPoly, neighbourTile, neighbourNode.Pos[:])
			}

			var cost, heuristic float32

			// raycast parent
			foundShortCut := false
			rayHit.PathCost = 0
			rayHit.T = 0
			if tryLOS {
				q.raycast(parentRef, parentNode.Pos[:], neighbourNode.Pos[:], q.query.filter, RaycastUseCosts, &rayHit, nil, grandpaRef)
				foundShortCut = rayHit.T >= 1.0
			}

			// update move cost
			if foundShortCut {
				// shortcut found using raycast. Using shorter cost instead
				cost = parentNode.Cost + rayHit.PathCost
			} else {
				// No shortcut found.
				curCost := q.query.filter.Cost(bestNode.Pos[:], neighbourNode.Pos[:],
					parentRef, parentTile, parentPoly,
					bestRef, bestTile, bestPoly,
					neighbourRef, neighbourTile, neighbourPoly)
				cost = bestNode.Cost + curCost
			}

			// Special case for last node.
			if neighbourRef == q.query.endRef {
				endCost := q.query.filter.Cost(neighbourNode.Pos[:], q.query.endPos[:],
					bestRef, bestTile, bestPoly,
					neighbourRef, neighbourTile, neighbourPoly,
					0, nil, nil)
				cost = cost + endCost
				heuristic = 0
			} else {
				heuristic = vdist(neighbourNode.Pos[:], q.query.endPos[:]) * hScale
			}

			total := cost + heuristic

			if neighbourNode.Flags&NodeOpen != 0 && total >= neighbourNode.Total {
				continue
			}
			if neighbourNode.Flags&NodeClosed != 0 && total >= neighbourNode.Total {
				continue
			}

			if foundShortCut {
				neighbourNode.Pidx = bestNode.Pidx
			} else {
				neighbourNode.Pidx = q.nodePool.NodeIdx(bestNode)
			}
			neighbourNode.ID = neighbourRef
			neighbourNode.Flags &^= NodeClosed | NodeParentDetached
			neighbourNode.Cost = cost
			neighbourNode.Total = total
			if foundShortCut {
				neighbourNode.Flags |= NodeParentDetached
			}

			if neighbourNode.Flags&NodeOpen != 0 {
				q.openList.Modify(neighbourNode)
			} else {
				neighbourNode.Flags |= NodeOpen
				q.openList.Push(neighbourNode)
			}

			if heuristic < q.query.lastBestNodeCost {
				q.query.lastBestNodeCost = heuristic
				q.query.lastBestNode = neighbourNode
			}
		}
	}

	// Exhausted all nodes, but could not find path.
	if q.openList.Empty() {
		details := q.query.status & StatusDetailMask
		q.query.status = Success | details
	}
	return iter, q.query.status
}

// FinalizeSlicedFindPath returns the path of a finished (or stopped) sliced search.
func (q *NavMeshQuery) FinalizeSlicedFindPath(maxPath int) ([]PolyRef, Status) {
	if maxPath <= 0 {
		return nil, Failure | InvalidParam
	}
	if q.query.status.Failed() {
		q.query = queryData{}
		return nil, Failure
	}
	path := make([]PolyRef, maxPath)
	n := 0
	if q.query.startRef == q.query.endRef {
		// Special case: the search starts and ends at same poly.
		path[n] = q.query.startRef
		n++
	} else {
		if q.query.lastBestNode.ID != q.query.endRef {
			q.query.status |= PartialResult
		}
		n = q.reverseAndStorePath(q.query.lastBestNode, path)
	}
	details := q.query.status & StatusDetailMask
	q.query = queryData{}
	return path[:n], Success | details
}

// FinalizeSlicedFindPathPartial returns the path to the furthest poly of
// existing that the search visited (or the best node if none).
func (q *NavMeshQuery) FinalizeSlicedFindPathPartial(existing []PolyRef, maxPath int) ([]PolyRef, Status) {
	if len(existing) == 0 || maxPath <= 0 {
		return nil, Failure | InvalidParam
	}
	if q.query.status.Failed() {
		q.query = queryData{}
		return nil, Failure
	}
	path := make([]PolyRef, maxPath)
	n := 0
	if q.query.startRef == q.query.endRef {
		path[n] = q.query.startRef
		n++
	} else {
		// Find furthest existing node that was visited.
		var node *Node
		for i := len(existing) - 1; i >= 0; i-- {
			if nodes := q.nodePool.FindNodes(existing[i], 1); len(nodes) > 0 {
				node = nodes[0]
				break
			}
		}
		if node == nil {
			q.query.status |= PartialResult
			node = q.query.lastBestNode
		}
		n = q.reverseAndStorePath(node, path)
	}
	details := q.query.status & StatusDetailMask
	q.query = queryData{}
	return path[:n], Success | details
}

// reverseAndStorePath reverses the parent chain of node and writes the
// polys to path, expanding raycast shortcuts. Shared tail of the two
// finalize functions.
func (q *NavMeshQuery) reverseAndStorePath(node *Node, path []PolyRef) int {
	maxPath := len(path)
	var prev *Node
	prevRay := uint8(0)
	for {
		next := q.nodePool.NodeAtIdx(node.Pidx)
		node.Pidx = q.nodePool.NodeIdx(prev)
		prev = node
		nextRay := node.Flags & NodeParentDetached                // keep track of whether parent is not adjacent (i.e. due to raycast shortcut)
		node.Flags = (node.Flags &^ NodeParentDetached) | prevRay // and store it in the reversed path's node
		prevRay = nextRay
		node = next
		if node == nil {
			break
		}
	}

	// Store path
	n := 0
	node = prev
	for {
		next := q.nodePool.NodeAtIdx(node.Pidx)
		var status Status
		if node.Flags&NodeParentDetached != 0 {
			var hit RaycastHit
			status = q.raycast(node.ID, node.Pos[:], next.Pos[:], q.query.filter, 0, &hit, path[n:], 0)
			n += len(hit.Path)
			// raycast ends on poly boundary and the path might include the next poly boundary.
			if path[n-1] == next.ID {
				n-- // remove to avoid duplicates
			}
		} else {
			path[n] = node.ID
			n++
			if n >= maxPath {
				status = BufferTooSmall
			}
		}
		if status&StatusDetailMask != 0 {
			q.query.status |= status & StatusDetailMask
			break
		}
		node = next
		if node == nil {
			break
		}
	}
	return n
}

// straightPathBuf accumulates straight path vertices like upstream's
// output arrays.
type straightPathBuf struct {
	pts   []float32
	flags []uint8
	refs  []PolyRef
	count int
	max   int
}

func (b *straightPathBuf) appendVertex(pos []float32, flags uint8, ref PolyRef) Status {
	if b.count > 0 && vequal(b.pts[(b.count-1)*3:], pos) {
		// The vertices are equal, update flags and poly.
		b.flags[b.count-1] = flags
		b.refs[b.count-1] = ref
	} else {
		// Append new vertex.
		vcopy(b.pts[b.count*3:], pos)
		b.flags[b.count] = flags
		b.refs[b.count] = ref
		b.count++
		// If there is no space to append more vertices, return.
		if b.count >= b.max {
			return Success | BufferTooSmall
		}
		// If reached end of path, return.
		if flags == StraightPathEnd {
			return Success
		}
	}
	return InProgress
}

func (q *NavMeshQuery) appendPortals(startIdx, endIdx int, endPos []float32, path []PolyRef, b *straightPathBuf, options int) Status {
	var startPos [3]float32
	copy(startPos[:], b.pts[(b.count-1)*3:b.count*3])
	// Append or update last vertex
	for i := startIdx; i < endIdx; i++ {
		// Calculate portal
		from := path[i]
		fromTile, fromPoly, err := q.nav.TileAndPolyByRef(from)
		if err != nil {
			return Failure | InvalidParam
		}
		to := path[i+1]
		toTile, toPoly, err := q.nav.TileAndPolyByRef(to)
		if err != nil {
			return Failure | InvalidParam
		}
		var left, right [3]float32
		if q.getPortalPointsTP(from, fromPoly, fromTile, to, toPoly, toTile, left[:], right[:]).Failed() {
			break
		}
		if options&StraightPathAreaCrossings != 0 {
			// Skip intersection if only area crossings are requested.
			if fromPoly.Area() == toPoly.Area() {
				continue
			}
		}
		// Append intersection
		if _, t, ok := intersectSegSeg2D(startPos[:], endPos, left[:], right[:]); ok {
			var pt [3]float32
			vlerp(pt[:], left[:], right[:], t)
			stat := b.appendVertex(pt[:], 0, path[i+1])
			if stat != InProgress {
				return stat
			}
		}
	}
	return InProgress
}

// FindStraightPath turns a poly corridor into a string of points (funnel
// algorithm). options may contain StraightPathAreaCrossings or
// StraightPathAllCrossings.
func (q *NavMeshQuery) FindStraightPath(startPos, endPos [3]float32, path []PolyRef, maxStraightPath int, options int) ([]StraightPathPoint, Status) {
	if !visfinite(startPos[:]) || !visfinite(endPos[:]) || len(path) == 0 || path[0] == 0 || maxStraightPath <= 0 {
		return nil, Failure | InvalidParam
	}
	b := &straightPathBuf{
		pts:   make([]float32, maxStraightPath*3),
		flags: make([]uint8, maxStraightPath),
		refs:  make([]PolyRef, maxStraightPath),
		max:   maxStraightPath,
	}
	st := q.findStraightPath(startPos[:], endPos[:], path, b, options)
	if st.Failed() && b.count == 0 {
		return nil, st
	}
	out := make([]StraightPathPoint, b.count)
	for i := range out {
		copy(out[i].Pos[:], b.pts[i*3:i*3+3])
		out[i].Flags = b.flags[i]
		out[i].Ref = b.refs[i]
	}
	return out, st
}

func (q *NavMeshQuery) findStraightPath(startPos, endPos []float32, path []PolyRef, b *straightPathBuf, options int) Status {
	pathSize := len(path)
	var closestStartPos, closestEndPos [3]float32
	if q.closestPointOnPolyBoundary(path[0], startPos, closestStartPos[:]).Failed() {
		return Failure | InvalidParam
	}
	if q.closestPointOnPolyBoundary(path[pathSize-1], endPos, closestEndPos[:]).Failed() {
		return Failure | InvalidParam
	}

	// Add start point.
	stat := b.appendVertex(closestStartPos[:], StraightPathStart, path[0])
	if stat != InProgress {
		return stat
	}

	const crossings = StraightPathAreaCrossings | StraightPathAllCrossings
	if pathSize > 1 {
		var portalApex, portalLeft, portalRight [3]float32
		portalApex = closestStartPos
		portalLeft = portalApex
		portalRight = portalApex
		apexIndex := 0
		leftIndex := 0
		rightIndex := 0

		var leftPolyType, rightPolyType uint8

		leftPolyRef := path[0]
		rightPolyRef := path[0]

		for i := 0; i < pathSize; i++ {
			var left, right [3]float32
			var toType uint8

			if i+1 < pathSize {
				// Next portal.
				var ok Status
				_, toType, ok = q.getPortalPoints(path[i], path[i+1], left[:], right[:])
				if ok.Failed() {
					// Failed to get portal points, in practice this means that path[i+1] is invalid polygon.
					// Clamp the end point to path[i], and return the path so far.
					if q.closestPointOnPolyBoundary(path[i], endPos, closestEndPos[:]).Failed() {
						// This should only happen when the first polygon is invalid.
						return Failure | InvalidParam
					}
					// Append portals along the current straight path segment.
					if options&crossings != 0 {
						// Ignore status return value as we're just about to return anyway.
						q.appendPortals(apexIndex, i, closestEndPos[:], path, b, options)
					}
					// Ignore status return value as we're just about to return anyway.
					b.appendVertex(closestEndPos[:], 0, path[i])
					st := Success | PartialResult
					if b.count >= b.max {
						st |= BufferTooSmall
					}
					return st
				}

				// If starting really close the portal, advance.
				if i == 0 {
					if d, _ := distancePtSegSqr2D(portalApex[:], left[:], right[:]); d < sqr(0.001) {
						continue
					}
				}
			} else {
				// End of the path.
				left = closestEndPos
				right = closestEndPos
				toType = PolyTypeGround
			}

			// Right vertex.
			if triArea2D(portalApex[:], portalRight[:], right[:]) <= 0.0 {
				if vequal(portalApex[:], portalRight[:]) || triArea2D(portalApex[:], portalLeft[:], right[:]) > 0.0 {
					portalRight = right
					if i+1 < pathSize {
						rightPolyRef = path[i+1]
					} else {
						rightPolyRef = 0
					}
					rightPolyType = toType
					rightIndex = i
				} else {
					// Append portals along the current straight path segment.
					if options&crossings != 0 {
						stat = q.appendPortals(apexIndex, leftIndex, portalLeft[:], path, b, options)
						if stat != InProgress {
							return stat
						}
					}

					portalApex = portalLeft
					apexIndex = leftIndex

					var flags uint8
					if leftPolyRef == 0 {
						flags = StraightPathEnd
					} else if leftPolyType == PolyTypeOffMeshConnection {
						flags = StraightPathOffMeshConnection
					}
					ref := leftPolyRef

					// Append or update vertex
					stat = b.appendVertex(portalApex[:], flags, ref)
					if stat != InProgress {
						return stat
					}

					portalLeft = portalApex
					portalRight = portalApex
					leftIndex = apexIndex
					rightIndex = apexIndex

					// Restart
					i = apexIndex
					continue
				}
			}

			// Left vertex.
			if triArea2D(portalApex[:], portalLeft[:], left[:]) >= 0.0 {
				if vequal(portalApex[:], portalLeft[:]) || triArea2D(portalApex[:], portalRight[:], left[:]) < 0.0 {
					portalLeft = left
					if i+1 < pathSize {
						leftPolyRef = path[i+1]
					} else {
						leftPolyRef = 0
					}
					leftPolyType = toType
					leftIndex = i
				} else {
					// Append portals along the current straight path segment.
					if options&crossings != 0 {
						stat = q.appendPortals(apexIndex, rightIndex, portalRight[:], path, b, options)
						if stat != InProgress {
							return stat
						}
					}

					portalApex = portalRight
					apexIndex = rightIndex

					var flags uint8
					if rightPolyRef == 0 {
						flags = StraightPathEnd
					} else if rightPolyType == PolyTypeOffMeshConnection {
						flags = StraightPathOffMeshConnection
					}
					ref := rightPolyRef

					// Append or update vertex
					stat = b.appendVertex(portalApex[:], flags, ref)
					if stat != InProgress {
						return stat
					}

					portalLeft = portalApex
					portalRight = portalApex
					leftIndex = apexIndex
					rightIndex = apexIndex

					// Restart
					i = apexIndex
					continue
				}
			}
		}

		// Append portals along the current straight path segment.
		if options&crossings != 0 {
			stat = q.appendPortals(apexIndex, pathSize-1, closestEndPos[:], path, b, options)
			if stat != InProgress {
				return stat
			}
		}
	}

	// Ignore status return value as we're just about to return anyway.
	b.appendVertex(closestEndPos[:], StraightPathEnd, 0)
	if b.count >= b.max {
		return Success | BufferTooSmall
	}
	return Success
}

// MoveAlongSurface moves from startPos towards endPos constrained to the
// navmesh surface (2D, no height). It returns the reached position and the
// visited polys.
func (q *NavMeshQuery) MoveAlongSurface(startRef PolyRef, startPos, endPos [3]float32, filter QueryFilter, maxVisitedSize int) ([3]float32, []PolyRef, Status) {
	var resultPos [3]float32
	if !q.nav.IsValidPolyRef(startRef) || !visfinite(startPos[:]) || !visfinite(endPos[:]) ||
		filter == nil || maxVisitedSize <= 0 {
		return resultPos, nil, Failure | InvalidParam
	}

	status := Success

	const maxStack = 48
	var stack [maxStack]*Node
	nstack := 0

	q.tinyNodePool.Clear()

	startNode := q.tinyNodePool.GetNode(startRef, 0)
	startNode.Pidx = 0
	startNode.Cost = 0
	startNode.Total = 0
	startNode.ID = startRef
	startNode.Flags = NodeClosed
	stack[nstack] = startNode
	nstack++

	var bestPos [3]float32
	bestDist := fltMax
	var bestNode *Node
	bestPos = startPos

	// Search constraints
	var searchPos [3]float32
	vlerp(searchPos[:], startPos[:], endPos[:], 0.5)
	searchRadSqr := sqr(vdist(startPos[:], endPos[:])/2.0 + 0.001)

	var verts [VertsPerPolygon * 3]float32

	for nstack != 0 {
		// Pop front.
		curNode := stack[0]
		for i := 0; i < nstack-1; i++ {
			stack[i] = stack[i+1]
		}
		nstack--

		// Get poly and tile.
		// The API input has been checked already, skip checking internal data.
		curRef := curNode.ID
		curTile, curPoly, _ := q.nav.tileAndPolyByRefUnsafe(curRef)

		// Collect vertices.
		nverts := polyVerts(curTile, curPoly, verts[:])

		// If target is inside the poly, stop search.
		if pointInPolygon(endPos[:], verts[:], nverts) {
			bestNode = curNode
			bestPos = endPos
			break
		}

		// Find wall edges and find nearest point inside the walls.
		for i, j := 0, int(curPoly.VertCount)-1; i < int(curPoly.VertCount); j, i = i, i+1 {
			// Find links to neighbours.
			const maxNeis = 8
			nneis := 0
			var neis [maxNeis]PolyRef

			if curPoly.Neis[j]&ExtLink != 0 {
				// Tile border.
				for k := curPoly.FirstLink; k != NullLink; k = curTile.Links[k].Next {
					link := &curTile.Links[k]
					if int(link.Edge) == j {
						if link.Ref != 0 {
							neiTile, neiPoly, _ := q.nav.tileAndPolyByRefUnsafe(link.Ref)
							if filter.PassFilter(link.Ref, neiTile, neiPoly) {
								if nneis < maxNeis {
									neis[nneis] = link.Ref
									nneis++
								}
							}
						}
					}
				}
			} else if curPoly.Neis[j] != 0 {
				idx := uint32(curPoly.Neis[j] - 1)
				ref := q.nav.PolyRefBase(curTile) | PolyRef(idx)
				if filter.PassFilter(ref, curTile, &curTile.Polys[idx]) {
					// Internal edge, encode id.
					neis[nneis] = ref
					nneis++
				}
			}

			if nneis == 0 {
				// Wall edge, calc distance.
				vj := verts[j*3:]
				vi := verts[i*3:]
				distSqr, tseg := distancePtSegSqr2D(endPos[:], vj, vi)
				if distSqr < bestDist {
					// Update nearest distance.
					vlerp(bestPos[:], vj, vi, tseg)
					bestDist = distSqr
					bestNode = curNode
				}
			} else {
				for k := 0; k < nneis; k++ {
					// Skip if no node can be allocated.
					neighbourNode := q.tinyNodePool.GetNode(neis[k], 0)
					if neighbourNode == nil {
						continue
					}
					// Skip if already visited.
					if neighbourNode.Flags&NodeClosed != 0 {
						continue
					}

					// Skip the link if it is too far from search constraint.
					// TODO: Maybe should use getPortalPoints(), but this one is way faster.
					vj := verts[j*3:]
					vi := verts[i*3:]
					distSqr, _ := distancePtSegSqr2D(searchPos[:], vj, vi)
					if distSqr > searchRadSqr {
						continue
					}

					// Mark as the node as visited and push to queue.
					if nstack < maxStack {
						neighbourNode.Pidx = q.tinyNodePool.NodeIdx(curNode)
						neighbourNode.Flags |= NodeClosed
						stack[nstack] = neighbourNode
						nstack++
					}
				}
			}
		}
	}

	var visited []PolyRef
	if bestNode != nil {
		// Reverse the path.
		var prev *Node
		node := bestNode
		for {
			next := q.tinyNodePool.NodeAtIdx(node.Pidx)
			node.Pidx = q.tinyNodePool.NodeIdx(prev)
			prev = node
			node = next
			if node == nil {
				break
			}
		}

		// Store result
		node = prev
		for {
			visited = append(visited, node.ID)
			if len(visited) >= maxVisitedSize {
				status |= BufferTooSmall
				break
			}
			node = q.tinyNodePool.NodeAtIdx(node.Pidx)
			if node == nil {
				break
			}
		}
	}

	resultPos = bestPos
	return resultPos, visited, status
}

// getPortalPoints returns the portal between two polys and their types.
func (q *NavMeshQuery) getPortalPoints(from, to PolyRef, left, right []float32) (fromType, toType uint8, st Status) {
	fromTile, fromPoly, err := q.nav.TileAndPolyByRef(from)
	if err != nil {
		return 0, 0, Failure | InvalidParam
	}
	fromType = fromPoly.Type()
	toTile, toPoly, err := q.nav.TileAndPolyByRef(to)
	if err != nil {
		return fromType, 0, Failure | InvalidParam
	}
	toType = toPoly.Type()
	return fromType, toType, q.getPortalPointsTP(from, fromPoly, fromTile, to, toPoly, toTile, left, right)
}

// getPortalPointsTP returns the portal points between from and to.
func (q *NavMeshQuery) getPortalPointsTP(from PolyRef, fromPoly *Poly, fromTile *MeshTile,
	to PolyRef, toPoly *Poly, toTile *MeshTile, left, right []float32) Status {
	// Find the link that points to the 'to' polygon.
	var link *Link
	for i := fromPoly.FirstLink; i != NullLink; i = fromTile.Links[i].Next {
		if fromTile.Links[i].Ref == to {
			link = &fromTile.Links[i]
			break
		}
	}
	if link == nil {
		return Failure | InvalidParam
	}

	// Handle off-mesh connections.
	if fromPoly.Type() == PolyTypeOffMeshConnection {
		// Find link that points to first vertex.
		for i := fromPoly.FirstLink; i != NullLink; i = fromTile.Links[i].Next {
			if fromTile.Links[i].Ref == to {
				v := fromTile.Links[i].Edge
				vcopy(left, fromTile.Verts[int(fromPoly.Verts[v])*3:])
				vcopy(right, fromTile.Verts[int(fromPoly.Verts[v])*3:])
				return Success
			}
		}
		return Failure | InvalidParam
	}

	if toPoly.Type() == PolyTypeOffMeshConnection {
		for i := toPoly.FirstLink; i != NullLink; i = toTile.Links[i].Next {
			if toTile.Links[i].Ref == from {
				v := toTile.Links[i].Edge
				vcopy(left, toTile.Verts[int(toPoly.Verts[v])*3:])
				vcopy(right, toTile.Verts[int(toPoly.Verts[v])*3:])
				return Success
			}
		}
		return Failure | InvalidParam
	}

	// Find portal vertices.
	v0 := int(fromPoly.Verts[link.Edge])
	v1 := int(fromPoly.Verts[(int(link.Edge)+1)%int(fromPoly.VertCount)])
	vcopy(left, fromTile.Verts[v0*3:])
	vcopy(right, fromTile.Verts[v1*3:])

	// If the link is at tile boundary, dtClamp the vertices to
	// the link width.
	if link.Side != 0xff {
		// Unpack portal limits.
		if link.Bmin != 0 || link.Bmax != 255 {
			const s = 1.0 / 255.0
			tmin := float32(link.Bmin) * s
			tmax := float32(link.Bmax) * s
			vlerp(left, fromTile.Verts[v0*3:], fromTile.Verts[v1*3:], tmin)
			vlerp(right, fromTile.Verts[v0*3:], fromTile.Verts[v1*3:], tmax)
		}
	}
	return Success
}

// getEdgeMidPointTP writes the middle of the portal between from and to into mid.
func (q *NavMeshQuery) getEdgeMidPointTP(from PolyRef, fromPoly *Poly, fromTile *MeshTile,
	to PolyRef, toPoly *Poly, toTile *MeshTile, mid []float32) Status {
	var left, right [3]float32
	if q.getPortalPointsTP(from, fromPoly, fromTile, to, toPoly, toTile, left[:], right[:]).Failed() {
		return Failure | InvalidParam
	}
	mid[0] = (left[0] + right[0]) * 0.5
	mid[1] = (left[1] + right[1]) * 0.5
	mid[2] = (left[2] + right[2]) * 0.5
	return Success
}

// Raycast casts a "walkability" ray along the surface from startPos
// towards endPos (2D). hit.T is math.MaxFloat32 if the end was reached;
// otherwise the hit point is startPos + (endPos-startPos)*hit.T and
// hit.HitNormal is the wall normal. hit.Path lists up to maxPath visited polys.
// As upstream, the ray stops (with PartialResult) once the path buffer is
// full, so maxPath must cover the polys the ray crosses.
func (q *NavMeshQuery) Raycast(startRef PolyRef, startPos, endPos [3]float32, filter QueryFilter, maxPath int) (RaycastHit, Status) {
	return q.RaycastWith(startRef, startPos, endPos, filter, 0, maxPath, 0)
}

// RaycastInto is Raycast writing the visited polys into path (its length is
// the most it keeps; hit.Path is a prefix of it), so a caller can reuse one
// buffer and not allocate. As in Detour, the ray stops (PartialResult) when
// the buffer is full: a zero-length path stops it at the first poly edge.
func (q *NavMeshQuery) RaycastInto(startRef PolyRef, startPos, endPos [3]float32, filter QueryFilter, path []PolyRef) (RaycastHit, Status) {
	var hit RaycastHit
	q.scr.startPos, q.scr.endPos = startPos, endPos
	st := q.raycast(startRef, q.scr.startPos[:], q.scr.endPos[:], filter, 0, &hit, path, 0)
	return hit, st
}

// RaycastWith is Raycast with options (RaycastUseCosts) and the poly
// visited before startRef (for cost computation), as in the second
// dtNavMeshQuery::raycast overload.
func (q *NavMeshQuery) RaycastWith(startRef PolyRef, startPos, endPos [3]float32, filter QueryFilter, options uint32, maxPath int, prevRef PolyRef) (RaycastHit, Status) {
	var hit RaycastHit
	var path []PolyRef
	if maxPath > 0 {
		path = make([]PolyRef, maxPath)
	}
	q.scr.startPos, q.scr.endPos = startPos, endPos
	st := q.raycast(startRef, q.scr.startPos[:], q.scr.endPos[:], filter, options, &hit, path, prevRef)
	return hit, st
}

// raycast writes visited polys into path (its length is maxPath) and sets
// hit.Path to the written part.
func (q *NavMeshQuery) raycast(startRef PolyRef, startPos, endPos []float32, filter QueryFilter, options uint32,
	hit *RaycastHit, path []PolyRef, prevRef PolyRef) Status {
	hit.T = 0
	hit.Path = path[:0]
	hit.PathCost = 0

	// Validate input
	if !q.nav.IsValidPolyRef(startRef) || !visfinite(startPos) || !visfinite(endPos) || filter == nil ||
		(prevRef != 0 && !q.nav.IsValidPolyRef(prevRef)) {
		return Failure | InvalidParam
	}

	maxPath := len(path)
	var dir [3]float32
	curPos, lastPos := &q.scr.curPos, &q.scr.lastPos
	*curPos, *lastPos = [3]float32{}, [3]float32{}
	var verts [VertsPerPolygon*3 + 3]float32
	n := 0

	vcopy(curPos[:], startPos)
	vsub(dir[:], endPos, startPos)
	hit.HitNormal = [3]float32{}

	status := Success

	// The API input has been checked already, skip checking internal data.
	curRef := startRef
	tile, poly, _ := q.nav.tileAndPolyByRefUnsafe(curRef)
	nextTile, prevTile := tile, tile
	nextPoly, prevPoly := poly, poly
	if prevRef != 0 {
		prevTile, prevPoly, _ = q.nav.tileAndPolyByRefUnsafe(prevRef)
	}

	for curRef != 0 {
		// Cast ray against current polygon.

		// Collect vertices.
		nv := polyVerts(tile, poly, verts[:])

		ok, _, tmax, _, segMax := intersectSegmentPoly2D(startPos, endPos, verts[:], nv)
		if !ok {
			// Could not hit the polygon, keep the old t and report hit.
			hit.Path = path[:n]
			return status
		}

		hit.HitEdgeIndex = segMax

		// Keep track of furthest t so far.
		if tmax > hit.T {
			hit.T = tmax
		}

		// Store visited polygons.
		if n < maxPath {
			path[n] = curRef
			n++
		} else {
			status |= BufferTooSmall
		}

		// Ray end is completely inside the polygon.
		if segMax == -1 {
			hit.T = fltMax
			hit.Path = path[:n]

			// add the cost
			if options&RaycastUseCosts != 0 {
				hit.PathCost += filter.Cost(curPos[:], endPos, prevRef, prevTile, prevPoly, curRef, tile, poly, curRef, tile, poly)
			}
			return status
		}

		// Follow neighbours.
		var nextRef PolyRef

		for i := poly.FirstLink; i != NullLink; i = tile.Links[i].Next {
			link := &tile.Links[i]

			// Find link which contains this edge.
			if int(link.Edge) != segMax {
				continue
			}

			// Get pointer to the next polygon.
			nextTile, nextPoly, _ = q.nav.tileAndPolyByRefUnsafe(link.Ref)

			// Skip off-mesh connections.
			if nextPoly.Type() == PolyTypeOffMeshConnection {
				continue
			}

			// Skip links based on filter.
			if !filter.PassFilter(link.Ref, nextTile, nextPoly) {
				continue
			}

			// If the link is internal, just return the ref.
			if link.Side == 0xff {
				nextRef = link.Ref
				break
			}

			// If the link is at tile boundary,

			// Check if the link spans the whole edge, and accept.
			if link.Bmin == 0 && link.Bmax == 255 {
				nextRef = link.Ref
				break
			}

			// Check for partial edge links.
			v0 := int(poly.Verts[link.Edge])
			v1 := int(poly.Verts[(int(link.Edge)+1)%int(poly.VertCount)])
			left := tile.Verts[v0*3:]
			right := tile.Verts[v1*3:]

			// Check that the intersection lies inside the link portal.
			if link.Side == 0 || link.Side == 4 {
				// Calculate link size.
				const s = 1.0 / 255.0
				lmin := left[2] + (right[2]-left[2])*(float32(link.Bmin)*s)
				lmax := left[2] + (right[2]-left[2])*(float32(link.Bmax)*s)
				if lmin > lmax {
					lmin, lmax = lmax, lmin
				}

				// Find Z intersection.
				z := startPos[2] + (endPos[2]-startPos[2])*tmax
				if z >= lmin && z <= lmax {
					nextRef = link.Ref
					break
				}
			} else if link.Side == 2 || link.Side == 6 {
				// Calculate link size.
				const s = 1.0 / 255.0
				lmin := left[0] + (right[0]-left[0])*(float32(link.Bmin)*s)
				lmax := left[0] + (right[0]-left[0])*(float32(link.Bmax)*s)
				if lmin > lmax {
					lmin, lmax = lmax, lmin
				}

				// Find X intersection.
				x := startPos[0] + (endPos[0]-startPos[0])*tmax
				if x >= lmin && x <= lmax {
					nextRef = link.Ref
					break
				}
			}
		}

		// add the cost
		if options&RaycastUseCosts != 0 {
			// compute the intersection point at the furthest end of the polygon
			// and correct the height (since the raycast moves in 2d)
			*lastPos = *curPos
			vmad(curPos[:], startPos, dir[:], hit.T)
			e1 := verts[segMax*3:]
			e2 := verts[((segMax+1)%nv)*3:]
			var eDir, diff [3]float32
			vsub(eDir[:], e2, e1)
			vsub(diff[:], curPos[:], e1)
			var s float32
			if sqr(eDir[0]) > sqr(eDir[2]) {
				s = diff[0] / eDir[0]
			} else {
				s = diff[2] / eDir[2]
			}
			curPos[1] = e1[1] + eDir[1]*s

			hit.PathCost += filter.Cost(lastPos[:], curPos[:], prevRef, prevTile, prevPoly, curRef, tile, poly, nextRef, nextTile, nextPoly)
		}

		if nextRef == 0 {
			// No neighbour, we hit a wall.

			// Calculate hit normal.
			a := segMax
			b := 0
			if segMax+1 < nv {
				b = segMax + 1
			}
			va := verts[a*3:]
			vb := verts[b*3:]
			dx := vb[0] - va[0]
			dz := vb[2] - va[2]
			hit.HitNormal[0] = dz
			hit.HitNormal[1] = 0
			hit.HitNormal[2] = -dx
			vnormalize(hit.HitNormal[:])

			hit.Path = path[:n]
			return status
		}

		// No hit, advance to neighbour polygon.
		prevRef = curRef
		curRef = nextRef
		prevTile = tile
		tile = nextTile
		prevPoly = poly
		poly = nextPoly

		if status&BufferTooSmall != 0 {
			status |= PartialResult
			break
		}
	}

	hit.Path = path[:n]
	return status
}

// FindPolysAroundCircle does a Dijkstra search from startRef and returns the
// polys whose portals touch the circle, with their parents and path costs.
func (q *NavMeshQuery) FindPolysAroundCircle(startRef PolyRef, centerPos [3]float32, radius float32, filter QueryFilter, maxResult int) (refs, parents []PolyRef, costs []float32, st Status) {
	if !q.nav.IsValidPolyRef(startRef) || !visfinite(centerPos[:]) || radius < 0 || !isfinite(radius) ||
		filter == nil || maxResult < 0 {
		return nil, nil, nil, Failure | InvalidParam
	}
	radiusSqr := sqr(radius)
	return q.dijkstraAround(startRef, centerPos, filter, maxResult, func(va, vb []float32) bool {
		distSqr, _ := distancePtSegSqr2D(centerPos[:], va, vb)
		return distSqr <= radiusSqr
	})
}

// FindPolysAroundShape is FindPolysAroundCircle with a convex shape (verts
// has 3 floats per vertex).
func (q *NavMeshQuery) FindPolysAroundShape(startRef PolyRef, verts []float32, filter QueryFilter, maxResult int) (refs, parents []PolyRef, costs []float32, st Status) {
	nverts := len(verts) / 3
	if !q.nav.IsValidPolyRef(startRef) || nverts < 3 || filter == nil || maxResult < 0 {
		return nil, nil, nil, Failure | InvalidParam
	}
	var centerPos [3]float32
	for i := 0; i < nverts; i++ {
		vadd(centerPos[:], centerPos[:], verts[i*3:])
	}
	vscale(centerPos[:], centerPos[:], 1.0/float32(nverts))
	return q.dijkstraAround(startRef, centerPos, filter, maxResult, func(va, vb []float32) bool {
		ok, tmin, tmax, _, _ := intersectSegmentPoly2D(va, vb, verts, nverts)
		if !ok {
			return false
		}
		return !(tmin > 1.0 || tmax < 0.0)
	})
}

// dijkstraAround is the shared body of findPolysAroundCircle and
// findPolysAroundShape; accept decides whether a portal is inside.
func (q *NavMeshQuery) dijkstraAround(startRef PolyRef, centerPos [3]float32, filter QueryFilter, maxResult int,
	accept func(va, vb []float32) bool) (refs, parents []PolyRef, costs []float32, st Status) {
	q.nodePool.Clear()
	q.openList.Clear()

	startNode := q.nodePool.GetNode(startRef, 0)
	startNode.Pos = centerPos
	startNode.Pidx = 0
	startNode.Cost = 0
	startNode.Total = 0
	startNode.ID = startRef
	startNode.Flags = NodeOpen
	q.openList.Push(startNode)

	status := Success

	for !q.openList.Empty() {
		bestNode := q.openList.Pop()
		bestNode.Flags &^= NodeOpen
		bestNode.Flags |= NodeClosed

		bestRef := bestNode.ID
		bestTile, bestPoly, _ := q.nav.tileAndPolyByRefUnsafe(bestRef)

		var parentRef PolyRef
		var parentTile *MeshTile
		var parentPoly *Poly
		if bestNode.Pidx != 0 {
			parentRef = q.nodePool.NodeAtIdx(bestNode.Pidx).ID
		}
		if parentRef != 0 {
			parentTile, parentPoly, _ = q.nav.tileAndPolyByRefUnsafe(parentRef)
		}

		if len(refs) < maxResult {
			refs = append(refs, bestRef)
			parents = append(parents, parentRef)
			costs = append(costs, bestNode.Total)
		} else {
			status |= BufferTooSmall
		}

		for i := bestPoly.FirstLink; i != NullLink; i = bestTile.Links[i].Next {
			link := &bestTile.Links[i]
			neighbourRef := link.Ref
			// Skip invalid neighbours and do not follow back to parent.
			if neighbourRef == 0 || neighbourRef == parentRef {
				continue
			}
			neighbourTile, neighbourPoly, _ := q.nav.tileAndPolyByRefUnsafe(neighbourRef)
			if !filter.PassFilter(neighbourRef, neighbourTile, neighbourPoly) {
				continue
			}
			// Find edge and calc distance to the edge. (Upstream's failure
			// check here never triggers, see FindRandomPointAroundCircle.)
			var va, vb [3]float32
			q.getPortalPointsTP(bestRef, bestPoly, bestTile, neighbourRef, neighbourPoly, neighbourTile, va[:], vb[:])
			if !accept(va[:], vb[:]) {
				continue
			}

			neighbourNode := q.nodePool.GetNode(neighbourRef, 0)
			if neighbourNode == nil {
				status |= OutOfNodes
				continue
			}
			if neighbourNode.Flags&NodeClosed != 0 {
				continue
			}
			// Cost
			if neighbourNode.Flags == 0 {
				vlerp(neighbourNode.Pos[:], va[:], vb[:], 0.5)
			}
			cost := filter.Cost(bestNode.Pos[:], neighbourNode.Pos[:],
				parentRef, parentTile, parentPoly,
				bestRef, bestTile, bestPoly,
				neighbourRef, neighbourTile, neighbourPoly)
			total := bestNode.Total + cost

			// The node is already in open list and the new result is worse, skip.
			if neighbourNode.Flags&NodeOpen != 0 && total >= neighbourNode.Total {
				continue
			}

			neighbourNode.ID = neighbourRef
			neighbourNode.Pidx = q.nodePool.NodeIdx(bestNode)
			neighbourNode.Total = total

			if neighbourNode.Flags&NodeOpen != 0 {
				q.openList.Modify(neighbourNode)
			} else {
				neighbourNode.Flags = NodeOpen
				q.openList.Push(neighbourNode)
			}
		}
	}
	return refs, parents, costs, status
}

// GetPathFromDijkstraSearch returns the path to endRef found by the last
// FindPolysAroundCircle/Shape call.
func (q *NavMeshQuery) GetPathFromDijkstraSearch(endRef PolyRef, maxPath int) ([]PolyRef, Status) {
	if !q.nav.IsValidPolyRef(endRef) || maxPath < 0 {
		return nil, Failure | InvalidParam
	}
	nodes := q.nodePool.FindNodes(endRef, 1)
	if len(nodes) != 1 || nodes[0].Flags&NodeClosed == 0 {
		return nil, Failure | InvalidParam
	}
	return q.getPathToNode(nodes[0], maxPath)
}

// FindLocalNeighbourhood returns non-overlapping polys around centerPos
// (used by the crowd's local boundary).
func (q *NavMeshQuery) FindLocalNeighbourhood(startRef PolyRef, centerPos [3]float32, radius float32, filter QueryFilter, maxResult int) (refs, parents []PolyRef, st Status) {
	if !q.nav.IsValidPolyRef(startRef) || !visfinite(centerPos[:]) || radius < 0 || !isfinite(radius) ||
		filter == nil || maxResult < 0 {
		return nil, nil, Failure | InvalidParam
	}

	const maxStack = 48
	var stack [maxStack]*Node
	nstack := 0

	q.tinyNodePool.Clear()

	startNode := q.tinyNodePool.GetNode(startRef, 0)
	startNode.Pidx = 0
	startNode.ID = startRef
	startNode.Flags = NodeClosed
	stack[nstack] = startNode
	nstack++

	radiusSqr := sqr(radius)

	var pa, pb [VertsPerPolygon * 3]float32

	status := Success

	if len(refs) < maxResult {
		refs = append(refs, startNode.ID)
		parents = append(parents, 0)
	} else {
		status |= BufferTooSmall
	}

	for nstack != 0 {
		// Pop front.
		curNode := stack[0]
		for i := 0; i < nstack-1; i++ {
			stack[i] = stack[i+1]
		}
		nstack--

		// Get poly and tile.
		// The API input has been checked already, skip checking internal data.
		curRef := curNode.ID
		curTile, curPoly, _ := q.nav.tileAndPolyByRefUnsafe(curRef)

		for i := curPoly.FirstLink; i != NullLink; i = curTile.Links[i].Next {
			link := &curTile.Links[i]
			neighbourRef := link.Ref
			// Skip invalid neighbours.
			if neighbourRef == 0 {
				continue
			}

			// Skip if cannot allocate more nodes.
			neighbourNode := q.tinyNodePool.GetNode(neighbourRef, 0)
			if neighbourNode == nil {
				continue
			}
			// Skip visited.
			if neighbourNode.Flags&NodeClosed != 0 {
				continue
			}

			// Expand to neighbour
			neighbourTile, neighbourPoly, _ := q.nav.tileAndPolyByRefUnsafe(neighbourRef)

			// Skip off-mesh connections.
			if neighbourPoly.Type() == PolyTypeOffMeshConnection {
				continue
			}

			// Do not advance if the polygon is excluded by the filter.
			if !filter.PassFilter(neighbourRef, neighbourTile, neighbourPoly) {
				continue
			}

			// Find edge and calc distance to the edge.
			var va, vb [3]float32
			q.getPortalPointsTP(curRef, curPoly, curTile, neighbourRef, neighbourPoly, neighbourTile, va[:], vb[:])

			// If the circle is not touching the next polygon, skip it.
			distSqr, _ := distancePtSegSqr2D(centerPos[:], va[:], vb[:])
			if distSqr > radiusSqr {
				continue
			}

			// Mark node visited, this is done before the overlap test so that
			// we will not visit the poly again if the test fails.
			neighbourNode.Flags |= NodeClosed
			neighbourNode.Pidx = q.tinyNodePool.NodeIdx(curNode)

			// Check that the polygon does not collide with existing polygons.

			// Collect vertices of the neighbour poly.
			npa := polyVerts(neighbourTile, neighbourPoly, pa[:])

			overlap := false
			for j := 0; j < len(refs); j++ {
				pastRef := refs[j]

				// Connected polys do not overlap.
				connected := false
				for k := curPoly.FirstLink; k != NullLink; k = curTile.Links[k].Next {
					if curTile.Links[k].Ref == pastRef {
						connected = true
						break
					}
				}
				if connected {
					continue
				}

				// Potentially overlapping.
				pastTile, pastPoly, _ := q.nav.tileAndPolyByRefUnsafe(pastRef)

				// Get vertices and test overlap
				npb := polyVerts(pastTile, pastPoly, pb[:])

				if overlapPolyPoly2D(pa[:], npa, pb[:], npb) {
					overlap = true
					break
				}
			}
			if overlap {
				continue
			}

			// This poly is fine, store and advance to the poly.
			if len(refs) < maxResult {
				refs = append(refs, neighbourRef)
				parents = append(parents, curRef)
			} else {
				status |= BufferTooSmall
			}

			if nstack < maxStack {
				stack[nstack] = neighbourNode
				nstack++
			}
		}
	}
	return refs, parents, status
}

type segInterval struct {
	ref        PolyRef
	tmin, tmax int16
}

func insertInterval(ints []segInterval, nints *int, tmin, tmax int16, ref PolyRef) {
	if *nints+1 > len(ints) {
		return
	}
	// Find insertion point.
	idx := 0
	for idx < *nints {
		if tmax <= ints[idx].tmin {
			break
		}
		idx++
	}
	// Move current results.
	if *nints-idx != 0 {
		copy(ints[idx+1:*nints+1], ints[idx:*nints])
	}
	// Store
	ints[idx] = segInterval{ref: ref, tmin: tmin, tmax: tmax}
	*nints++
}

// GetPolyWallSegments returns the wall segments of poly ref (6 floats per
// segment). With storePortals, portal segments are returned too and refs
// holds the neighbour of each segment (0 for walls).
func (q *NavMeshQuery) GetPolyWallSegments(ref PolyRef, filter QueryFilter, maxSegments int, storePortals bool) (segmentVerts []float32, segmentRefs []PolyRef, st Status) {
	tile, poly, err := q.nav.TileAndPolyByRef(ref)
	if err != nil {
		return nil, nil, Failure | InvalidParam
	}
	if filter == nil || maxSegments < 0 {
		return nil, nil, Failure | InvalidParam
	}

	n := 0
	const maxInterval = 16
	var ints [maxInterval]segInterval
	var nints int

	status := Success

	addSeg := func(a, b []float32, r PolyRef) {
		if n < maxSegments {
			segmentVerts = append(segmentVerts, a[0], a[1], a[2], b[0], b[1], b[2])
			if storePortals {
				segmentRefs = append(segmentRefs, r)
			}
			n++
		} else {
			status |= BufferTooSmall
		}
	}

	for i, j := 0, int(poly.VertCount)-1; i < int(poly.VertCount); j, i = i, i+1 {
		// Skip non-solid edges.
		nints = 0
		if poly.Neis[j]&ExtLink != 0 {
			// Tile border.
			for k := poly.FirstLink; k != NullLink; k = tile.Links[k].Next {
				link := &tile.Links[k]
				if int(link.Edge) == j {
					if link.Ref != 0 {
						neiTile, neiPoly, _ := q.nav.tileAndPolyByRefUnsafe(link.Ref)
						if filter.PassFilter(link.Ref, neiTile, neiPoly) {
							insertInterval(ints[:], &nints, int16(link.Bmin), int16(link.Bmax), link.Ref)
						}
					}
				}
			}
		} else {
			// Internal edge
			var neiRef PolyRef
			if poly.Neis[j] != 0 {
				idx := uint32(poly.Neis[j] - 1)
				neiRef = q.nav.PolyRefBase(tile) | PolyRef(idx)
				if !filter.PassFilter(neiRef, tile, &tile.Polys[idx]) {
					neiRef = 0
				}
			}

			// If the edge leads to another polygon and portals are not stored, skip.
			if neiRef != 0 && !storePortals {
				continue
			}

			vj := tile.Verts[int(poly.Verts[j])*3:]
			vi := tile.Verts[int(poly.Verts[i])*3:]
			addSeg(vj, vi, neiRef)
			continue
		}

		// Add sentinels
		insertInterval(ints[:], &nints, -1, 0, 0)
		insertInterval(ints[:], &nints, 255, 256, 0)

		// Store segments.
		vj := tile.Verts[int(poly.Verts[j])*3:]
		vi := tile.Verts[int(poly.Verts[i])*3:]
		for k := 1; k < nints; k++ {
			// Portal segment.
			if storePortals && ints[k].ref != 0 {
				tmin := float32(ints[k].tmin) / 255.0
				tmax := float32(ints[k].tmax) / 255.0
				var a, b [3]float32
				vlerp(a[:], vj, vi, tmin)
				vlerp(b[:], vj, vi, tmax)
				addSeg(a[:], b[:], ints[k].ref)
			}

			// Wall segment.
			imin := int(ints[k-1].tmax)
			imax := int(ints[k].tmin)
			if imin != imax {
				tmin := float32(imin) / 255.0
				tmax := float32(imax) / 255.0
				var a, b [3]float32
				vlerp(a[:], vj, vi, tmin)
				vlerp(b[:], vj, vi, tmax)
				addSeg(a[:], b[:], 0)
			}
		}
	}
	return segmentVerts, segmentRefs, status
}

// FindDistanceToWall returns the distance from centerPos to the nearest
// wall within maxRadius, the hit point and the wall normal.
func (q *NavMeshQuery) FindDistanceToWall(startRef PolyRef, centerPos [3]float32, maxRadius float32, filter QueryFilter) (hitDist float32, hitPos, hitNormal [3]float32, st Status) {
	if !q.nav.IsValidPolyRef(startRef) || !visfinite(centerPos[:]) || maxRadius < 0 || !isfinite(maxRadius) || filter == nil {
		return 0, hitPos, hitNormal, Failure | InvalidParam
	}

	q.nodePool.Clear()
	q.openList.Clear()

	startNode := q.nodePool.GetNode(startRef, 0)
	startNode.Pos = centerPos
	startNode.Pidx = 0
	startNode.Cost = 0
	startNode.Total = 0
	startNode.ID = startRef
	startNode.Flags = NodeOpen
	q.openList.Push(startNode)

	radiusSqr := sqr(maxRadius)

	status := Success

	for !q.openList.Empty() {
		bestNode := q.openList.Pop()
		bestNode.Flags &^= NodeOpen
		bestNode.Flags |= NodeClosed

		// Get poly and tile.
		// The API input has been checked already, skip checking internal data.
		bestRef := bestNode.ID
		bestTile, bestPoly, _ := q.nav.tileAndPolyByRefUnsafe(bestRef)

		// Get parent poly and tile.
		var parentRef PolyRef
		if bestNode.Pidx != 0 {
			parentRef = q.nodePool.NodeAtIdx(bestNode.Pidx).ID
		}

		// Hit test walls.
		for i, j := 0, int(bestPoly.VertCount)-1; i < int(bestPoly.VertCount); j, i = i, i+1 {
			// Skip non-solid edges.
			if bestPoly.Neis[j]&ExtLink != 0 {
				// Tile border.
				solid := true
				for k := bestPoly.FirstLink; k != NullLink; k = bestTile.Links[k].Next {
					link := &bestTile.Links[k]
					if int(link.Edge) == j {
						if link.Ref != 0 {
							neiTile, neiPoly, _ := q.nav.tileAndPolyByRefUnsafe(link.Ref)
							if filter.PassFilter(link.Ref, neiTile, neiPoly) {
								solid = false
							}
						}
						break
					}
				}
				if !solid {
					continue
				}
			} else if bestPoly.Neis[j] != 0 {
				// Internal edge
				idx := uint32(bestPoly.Neis[j] - 1)
				ref := q.nav.PolyRefBase(bestTile) | PolyRef(idx)
				if filter.PassFilter(ref, bestTile, &bestTile.Polys[idx]) {
					continue
				}
			}

			// Calc distance to the edge.
			vj := bestTile.Verts[int(bestPoly.Verts[j])*3:]
			vi := bestTile.Verts[int(bestPoly.Verts[i])*3:]
			distSqr, tseg := distancePtSegSqr2D(centerPos[:], vj, vi)

			// Edge is too far, skip.
			if distSqr > radiusSqr {
				continue
			}

			// Hit wall, update radius.
			radiusSqr = distSqr
			// Calculate hit pos.
			hitPos[0] = vj[0] + (vi[0]-vj[0])*tseg
			hitPos[1] = vj[1] + (vi[1]-vj[1])*tseg
			hitPos[2] = vj[2] + (vi[2]-vj[2])*tseg
		}

		for i := bestPoly.FirstLink; i != NullLink; i = bestTile.Links[i].Next {
			link := &bestTile.Links[i]
			neighbourRef := link.Ref
			// Skip invalid neighbours and do not follow back to parent.
			if neighbourRef == 0 || neighbourRef == parentRef {
				continue
			}

			// Expand to neighbour.
			neighbourTile, neighbourPoly, _ := q.nav.tileAndPolyByRefUnsafe(neighbourRef)

			// Skip off-mesh connections.
			if neighbourPoly.Type() == PolyTypeOffMeshConnection {
				continue
			}

			// Calc distance to the edge.
			va := bestTile.Verts[int(bestPoly.Verts[link.Edge])*3:]
			vb := bestTile.Verts[int(bestPoly.Verts[(int(link.Edge)+1)%int(bestPoly.VertCount)])*3:]
			distSqr, _ := distancePtSegSqr2D(centerPos[:], va, vb)

			// If the circle is not touching the next polygon, skip it.
			if distSqr > radiusSqr {
				continue
			}

			if !filter.PassFilter(neighbourRef, neighbourTile, neighbourPoly) {
				continue
			}

			neighbourNode := q.nodePool.GetNode(neighbourRef, 0)
			if neighbourNode == nil {
				status |= OutOfNodes
				continue
			}

			if neighbourNode.Flags&NodeClosed != 0 {
				continue
			}

			// Cost
			if neighbourNode.Flags == 0 {
				q.getEdgeMidPointTP(bestRef, bestPoly, bestTile, neighbourRef, neighbourPoly, neighbourTile, neighbourNode.Pos[:])
			}

			total := bestNode.Total + vdist(bestNode.Pos[:], neighbourNode.Pos[:])

			// The node is already in open list and the new result is worse, skip.
			if neighbourNode.Flags&NodeOpen != 0 && total >= neighbourNode.Total {
				continue
			}

			neighbourNode.ID = neighbourRef
			neighbourNode.Flags &^= NodeClosed
			neighbourNode.Pidx = q.nodePool.NodeIdx(bestNode)
			neighbourNode.Total = total

			if neighbourNode.Flags&NodeOpen != 0 {
				q.openList.Modify(neighbourNode)
			} else {
				neighbourNode.Flags |= NodeOpen
				q.openList.Push(neighbourNode)
			}
		}
	}

	// Calc hit normal.
	vsub(hitNormal[:], centerPos[:], hitPos[:])
	vnormalize(hitNormal[:])

	hitDist = sqrtf(radiusSqr)
	return hitDist, hitPos, hitNormal, status
}

// IsValidPolyRef reports whether ref is valid and passes filter.
func (q *NavMeshQuery) IsValidPolyRef(ref PolyRef, filter QueryFilter) bool {
	tile, poly, err := q.nav.TileAndPolyByRef(ref)
	if err != nil {
		return false
	}
	// If cannot pass filter, assume flags has changed and boundary is invalid.
	return filter.PassFilter(ref, tile, poly)
}

// IsInClosedList reports whether ref was closed by the last search.
func (q *NavMeshQuery) IsInClosedList(ref PolyRef) bool {
	if q.nodePool == nil {
		return false
	}
	for _, n := range q.nodePool.FindNodes(ref, maxStatesPerNode) {
		if n.Flags&NodeClosed != 0 {
			return true
		}
	}
	return false
}
