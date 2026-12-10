// Ported from recastnavigation DetourCrowd/Include/DetourPathCorridor.h and
// DetourCrowd/Source/DetourPathCorridor.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port.

package crowd

import "ryoiki/nav/detour"

// MergeCorridorStartMoved merges the polys visited while moving the start
// of a corridor into path (dtMergeCorridorStartMoved). path holds npath
// polys and has room for len(path) (maxPath). Returns the new count.
func MergeCorridorStartMoved(path []detour.PolyRef, npath int, visited []detour.PolyRef) int {
	maxPath := len(path)
	nvisited := len(visited)
	furthestPath := -1
	furthestVisited := -1

	// Find furthest common polygon.
	for i := npath - 1; i >= 0; i-- {
		found := false
		for j := nvisited - 1; j >= 0; j-- {
			if path[i] == visited[j] {
				furthestPath = i
				furthestVisited = j
				found = true
			}
		}
		if found {
			break
		}
	}

	// If no intersection found just return current path.
	if furthestPath == -1 || furthestVisited == -1 {
		return npath
	}

	// Concatenate paths.

	// Adjust beginning of the buffer to include the visited.
	req := nvisited - furthestVisited
	orig := min(furthestPath+1, npath)
	size := max(0, npath-orig)
	if req+size > maxPath {
		size = maxPath - req
	}
	if size > 0 {
		copy(path[req:req+size], path[orig:orig+size])
	}

	// Store visited
	for i, n := 0, min(req, maxPath); i < n; i++ {
		path[i] = visited[(nvisited-1)-i]
	}

	return req + size
}

// MergeCorridorEndMoved merges the polys visited while moving the end of a
// corridor into path (dtMergeCorridorEndMoved).
func MergeCorridorEndMoved(path []detour.PolyRef, npath int, visited []detour.PolyRef) int {
	maxPath := len(path)
	nvisited := len(visited)
	furthestPath := -1
	furthestVisited := -1

	// Find furthest common polygon.
	for i := 0; i < npath; i++ {
		found := false
		for j := nvisited - 1; j >= 0; j-- {
			if path[i] == visited[j] {
				furthestPath = i
				furthestVisited = j
				found = true
			}
		}
		if found {
			break
		}
	}

	// If no intersection found just return current path.
	if furthestPath == -1 || furthestVisited == -1 {
		return npath
	}

	// Concatenate paths.
	ppos := furthestPath + 1
	vpos := furthestVisited + 1
	count := min(nvisited-vpos, maxPath-ppos)
	if count != 0 {
		copy(path[ppos:ppos+count], visited[vpos:vpos+count])
	}

	return ppos + count
}

// MergeCorridorStartShortcut replaces the start of path with a shortcut
// (dtMergeCorridorStartShortcut).
func MergeCorridorStartShortcut(path []detour.PolyRef, npath int, visited []detour.PolyRef) int {
	maxPath := len(path)
	nvisited := len(visited)
	furthestPath := -1
	furthestVisited := -1

	// Find furthest common polygon.
	for i := npath - 1; i >= 0; i-- {
		found := false
		for j := nvisited - 1; j >= 0; j-- {
			if path[i] == visited[j] {
				furthestPath = i
				furthestVisited = j
				found = true
			}
		}
		if found {
			break
		}
	}

	// If no intersection found just return current path.
	if furthestPath == -1 || furthestVisited == -1 {
		return npath
	}

	// Concatenate paths.

	// Adjust beginning of the buffer to include the visited.
	req := furthestVisited
	if req <= 0 {
		return npath
	}

	orig := furthestPath
	size := max(0, npath-orig)
	if req+size > maxPath {
		size = maxPath - req
	}
	if size != 0 {
		copy(path[req:req+size], path[orig:orig+size])
	}

	// Store visited
	for i := 0; i < req; i++ {
		path[i] = visited[i]
	}

	return req + size
}

// PathCorridor is a dynamic polygon corridor from a position to a target
// (dtPathCorridor). It is loaded with a path (usually from FindPath), then
// FindCorners plans local movement and MovePosition feeds the movement back,
// adjusting the corridor as needed. Position and target always stay on the
// navmesh.
type PathCorridor struct {
	pos    [3]float32
	target [3]float32

	path    []detour.PolyRef
	npath   int
	maxPath int
}

// NewPathCorridor creates a corridor that holds up to maxPath polys
// (dtPathCorridor::init). maxPath must be at least 3.
func NewPathCorridor(maxPath int) *PathCorridor {
	c := &PathCorridor{}
	c.init(maxPath)
	return c
}

func (c *PathCorridor) init(maxPath int) {
	c.path = make([]detour.PolyRef, maxPath)
	c.npath = 0
	c.maxPath = maxPath
}

// Reset sets the corridor to one poly with the target at the position.
func (c *PathCorridor) Reset(ref detour.PolyRef, pos [3]float32) {
	c.pos = pos
	c.target = pos
	c.path[0] = ref
	c.npath = 1
}

// FindCorners finds the corners in the corridor from the position toward
// the target, at most len(corners)-1 of them (like upstream, one slot is
// used internally). The corners go to corners[:n] and n is returned. If the
// target is within range it is the last corner, with Ref 0.
func (c *PathCorridor) FindCorners(corners []detour.StraightPathPoint, navquery *detour.NavMeshQuery, filter detour.QueryFilter) int {
	const minTargetDist = 0.01

	pts, _ := navquery.FindStraightPath(c.pos, c.target, c.path[:c.npath], len(corners), 0)
	ncorners := copy(corners, pts)

	// Prune points in the beginning of the path which are too close.
	for ncorners != 0 {
		if corners[0].Flags&detour.StraightPathOffMeshConnection != 0 ||
			vdist2DSqr(corners[0].Pos[:], c.pos[:]) > sqr(minTargetDist) {
			break
		}
		ncorners--
		if ncorners != 0 {
			copy(corners[:ncorners], corners[1:ncorners+1])
		}
	}

	// Prune points after an off-mesh connection.
	for i := 0; i < ncorners; i++ {
		if corners[i].Flags&detour.StraightPathOffMeshConnection != 0 {
			ncorners = i + 1
			break
		}
	}

	return ncorners
}

// OptimizePathVisibility shortcuts the start of the corridor toward next
// if it is directly visible (within pathOptimizationRange).
func (c *PathCorridor) OptimizePathVisibility(next [3]float32, pathOptimizationRange float32,
	navquery *detour.NavMeshQuery, filter detour.QueryFilter) {
	// Clamp the ray to max distance.
	goal := next
	dist := vdist2D(c.pos[:], goal[:])

	// If too close to the goal, do not try to optimize.
	if dist < 0.01 {
		return
	}

	// Overshoot a little. This helps to optimize open fields in tiled meshes.
	dist = fminf(dist+0.01, pathOptimizationRange)

	// Adjust ray length.
	var delta [3]float32
	vsub(delta[:], goal[:], c.pos[:])
	vmad(goal[:], c.pos[:], delta[:], pathOptimizationRange/dist)

	const maxRes = 32
	hit, _ := navquery.Raycast(c.path[0], c.pos, goal, filter, maxRes)
	if len(hit.Path) > 1 && hit.T > 0.99 {
		c.npath = MergeCorridorStartShortcut(c.path, c.npath, hit.Path)
	}
}

// OptimizePathTopology re-searches the start of the corridor locally (32
// iterations) and shortcuts it if a better route is found.
func (c *PathCorridor) OptimizePathTopology(navquery *detour.NavMeshQuery, filter detour.QueryFilter) bool {
	if c.npath < 3 {
		return false
	}

	const maxIter = 32
	const maxRes = 32

	navquery.InitSlicedFindPath(c.path[0], c.path[c.npath-1], c.pos, c.target, filter, 0)
	navquery.UpdateSlicedFindPath(maxIter)
	res, status := navquery.FinalizeSlicedFindPathPartial(c.path[:c.npath], maxRes)

	if status.Succeeded() && len(res) > 0 {
		c.npath = MergeCorridorStartShortcut(c.path, c.npath, res)
		return true
	}

	return false
}

// MoveOverOffmeshConnection advances the corridor over the off-mesh
// connection offMeshConRef. It returns the polys before and of the
// connection and its start and end points; the position moves to the end.
func (c *PathCorridor) MoveOverOffmeshConnection(offMeshConRef detour.PolyRef, navquery *detour.NavMeshQuery) (refs [2]detour.PolyRef, startPos, endPos [3]float32, ok bool) {
	// Advance the path up to and over the off-mesh connection.
	var prevRef detour.PolyRef
	polyRef := c.path[0]
	npos := 0
	for npos < c.npath && polyRef != offMeshConRef {
		prevRef = polyRef
		polyRef = c.path[npos]
		npos++
	}
	if npos == c.npath {
		// Could not find offMeshConRef
		return refs, startPos, endPos, false
	}

	// Prune path
	for i := npos; i < c.npath; i++ {
		c.path[i-npos] = c.path[i]
	}
	c.npath -= npos

	refs[0] = prevRef
	refs[1] = polyRef

	nav := navquery.NavMesh()
	if err := nav.OffMeshConnectionPolyEndPoints(refs[0], refs[1], startPos[:], endPos[:]); err == nil {
		c.pos = endPos
		return refs, startPos, endPos, true
	}

	return refs, startPos, endPos, false
}

// MovePosition moves the position toward npos along the navmesh surface,
// adjusting the corridor start. The new position is in the first poly.
func (c *PathCorridor) MovePosition(npos [3]float32, navquery *detour.NavMeshQuery, filter detour.QueryFilter) bool {
	// Move along navmesh and update new position.
	const maxVisited = 16
	result, visited, status := navquery.MoveAlongSurface(c.path[0], c.pos, npos, filter, maxVisited)
	if status.Succeeded() {
		c.npath = MergeCorridorStartMoved(c.path, c.npath, visited)

		// Adjust the position to stay on top of the navmesh.
		h := c.pos[1]
		if ph, st := navquery.GetPolyHeight(c.path[0], result); st.Succeeded() {
			h = ph
		}
		result[1] = h
		c.pos = result
		return true
	}
	return false
}

// MoveTargetPosition moves the target toward npos along the navmesh
// surface, adjusting the corridor end.
func (c *PathCorridor) MoveTargetPosition(npos [3]float32, navquery *detour.NavMeshQuery, filter detour.QueryFilter) bool {
	// Move along navmesh and update new position.
	const maxVisited = 16
	result, visited, status := navquery.MoveAlongSurface(c.path[c.npath-1], c.target, npos, filter, maxVisited)
	if status.Succeeded() {
		c.npath = MergeCorridorEndMoved(c.path, c.npath, visited)
		// TODO: should we do that?
		// Adjust the position to stay on top of the navmesh.
		/*	float h = m_target[1];
			navquery->getPolyHeight(m_path[m_npath-1], result, &h);
			result[1] = h;*/

		c.target = result
		return true
	}
	return false
}

// SetCorridor loads a new path and target. The position is expected to be
// in path[0] and the target in the last poly; len(path) must be 1..MaxPath.
func (c *PathCorridor) SetCorridor(target [3]float32, path []detour.PolyRef) {
	c.target = target
	c.npath = copy(c.path, path)
}

// FixPathStart puts safeRef at the start of the path and moves the
// position to safePos.
func (c *PathCorridor) FixPathStart(safeRef detour.PolyRef, safePos [3]float32) bool {
	c.pos = safePos
	if c.npath < 3 && c.npath > 0 {
		c.path[2] = c.path[c.npath-1]
		c.path[0] = safeRef
		c.path[1] = 0
		c.npath = 3
	} else {
		c.path[0] = safeRef
		c.path[1] = 0
	}
	return true
}

// TrimInvalidPath keeps the valid start of the path (or resets it to
// safeRef/safePos) and clamps the target to the last poly.
func (c *PathCorridor) TrimInvalidPath(safeRef detour.PolyRef, safePos [3]float32,
	navquery *detour.NavMeshQuery, filter detour.QueryFilter) bool {
	// Keep valid path as far as possible.
	n := 0
	for n < c.npath && navquery.IsValidPolyRef(c.path[n], filter) {
		n++
	}

	if n == c.npath {
		// All valid, no need to fix.
		return true
	} else if n == 0 {
		// The first polyref is bad, use current safe values.
		c.pos = safePos
		c.path[0] = safeRef
		c.npath = 1
	} else {
		// The path is partially usable.
		c.npath = n
	}

	// Clamp target pos to last poly
	tgt := c.target
	if t, st := navquery.ClosestPointOnPolyBoundary(c.path[c.npath-1], tgt); st.Succeeded() {
		c.target = t
	}

	return true
}

// IsValid reports whether the first maxLookAhead polys are valid and pass
// filter.
func (c *PathCorridor) IsValid(maxLookAhead int, navquery *detour.NavMeshQuery, filter detour.QueryFilter) bool {
	// Check that all polygons still pass query filter.
	n := min(c.npath, maxLookAhead)
	for i := 0; i < n; i++ {
		if !navquery.IsValidPolyRef(c.path[i], filter) {
			return false
		}
	}
	return true
}

// Pos returns the current position.
func (c *PathCorridor) Pos() [3]float32 { return c.pos }

// Target returns the target.
func (c *PathCorridor) Target() [3]float32 { return c.target }

// FirstPoly returns the poly containing the position (0 if empty).
func (c *PathCorridor) FirstPoly() detour.PolyRef {
	if c.npath != 0 {
		return c.path[0]
	}
	return 0
}

// LastPoly returns the poly containing the target (0 if empty).
func (c *PathCorridor) LastPoly() detour.PolyRef {
	if c.npath != 0 {
		return c.path[c.npath-1]
	}
	return 0
}

// Path returns the corridor polys. The slice is owned by the corridor.
func (c *PathCorridor) Path() []detour.PolyRef { return c.path[:c.npath] }

// PathCount returns the number of polys in the corridor.
func (c *PathCorridor) PathCount() int { return c.npath }

// MaxPath returns the capacity of the corridor.
func (c *PathCorridor) MaxPath() int { return c.maxPath }
