package botnav

import (
	"cmp"
	"math"
	"slices"

	"ryoiki/nav/crowd"
	"ryoiki/nav/detour"
	"ryoiki/sim"
)

// Query sizes.
const (
	maxNodes = 8192 // A* node pool: a whole-map search on rough terrain (a 450 m map; bigger maps scale it: nodesFor)
	maxPath  = 2048 // polys in a path (and a Walker's corridor)
)

// Snap extents (half sizes, m) for mapping a position to the navmesh: near
// first, then wider (a body pressed against a wall or a goal inside a
// building footprint).
var (
	nearExt = [3]float32{1.5, 2, 1.5}
	wideExt = [3]float32{6, 3, 6}
	farExt  = [3]float32{16, 10, 16} // a goal on a cliff or in a rock
	outExt  = [3]float32{32, 12, 32} // the way out of a slot (start)
)

// offGoalM: a goal whose nearest navmesh point is farther than this
// (horizontally) cannot be reached; the route to that point is Partial.
const offGoalM = 1.5

// Query runs path queries on one Version. Not safe for concurrent use: one
// per goroutine (bot).
type Query struct {
	v *Version
	q *detour.NavMeshQuery
	f *detour.DefaultQueryFilter
	// ray: the polys a raycast visits (Detour's raycast stops at the first
	// poly edge without room for them)
	ray [rayPolys]detour.PolyRef
}

// rayPolys: the most polys a ray (Ahead, Clear) crosses; a longer one is not
// clear.
const rayPolys = 128

// NewQuery makes a query on v.
func (v *Version) NewQuery() *Query {
	q, err := detour.NewNavMeshQuery(v.nav, nodesFor(v))
	if err != nil {
		panic("botnav: " + err.Error()) // only for maxNodes out of range
	}
	return &Query{v: v, q: q, f: detour.NewDefaultQueryFilter()}
}

// Version is the version the query runs on.
func (q *Query) Version() *Version { return q.v }

// Retarget moves the query to another version, reusing its node pool.
func (q *Query) Retarget(v *Version) {
	if q.v == v {
		return
	}
	q.v = v
	q.q.Init(v.nav, nodesFor(v))
}

// nodesFor is the A* node pool for v's map: maxNodes for up to the 29×29
// tiles of a 450 m map, more in proportion to the tiles beyond (M8: a 640 m
// map has 1600 tiles, an 800 m map 2500; a cross-map search with the 450 m
// pool ran out of nodes and came back partial), at most 65535.
func nodesFor(v *Version) int {
	t := v.mesh.tw * v.mesh.th
	// M11: the war maps' dressing (trees, rocks) cuts the walkable polys finer: twice the nodes
	return min(65535, 2*max(maxNodes, maxNodes*t/841))
}

func f32(p [3]float64) [3]float32 { return [3]float32{float32(p[0]), float32(p[1]), float32(p[2])} }
func f64(p [3]float32) [3]float64 { return [3]float64{float64(p[0]), float64(p[1]), float64(p[2])} }

// Nearest maps p to the navmesh: the nearest poly within the near extents
// (1.5 m), else within the wide ones (6 m).
func (q *Query) Nearest(p [3]float64) (detour.PolyRef, [3]float32, bool) {
	return q.nearest(p, false)
}

// nearest is Nearest; far adds a last try with the far extents.
func (q *Query) nearest(p [3]float64, far bool) (detour.PolyRef, [3]float32, bool) {
	c := f32(p)
	exts := [][3]float32{nearExt, wideExt, farExt}
	if !far {
		exts = exts[:2]
	}
	for _, ext := range exts {
		ref, pt, _, st := q.q.FindNearestPoly(c, ext, q.f)
		if st.Succeeded() && ref != 0 {
			return ref, pt, true
		}
	}
	return 0, [3]float32{}, false
}

// climbSlackM: how far a navmesh point may lie above the terrain the body
// walks to it over (beyond the step-up): the detail mesh's height error
// (walkableLine).
const climbSlackM = 0.5

// nearSlackM: a poly point within the near extents and at most the step-up
// plus this above the feet is the body's own (start).
const nearSlackM = 0.25

// start is the route's start for a body at `from`: the nearest poly
// (nearest with the far extents), unless the body cannot walk to its point
// (walkableLine: it is higher above the feet than a body climbs, or a wall
// rises in between; M12: a body that fell into the slot between two ramp
// legs snapped to the leg above it and walked into the slot's wall for
// good). Then the start is the closest poly point (in 2D, within 32 m) the
// body can walk to, so the route leads out along the slot's floor; the
// nearest poly if there is none (a closed pit).
func (q *Query) start(from [3]float64) (detour.PolyRef, [3]float32, bool) {
	ref, pt, ok := q.nearest(from, true)
	if !ok {
		return ref, pt, ok
	}
	// a near point within a step of the feet: the poly under the body (also
	// on a bridge deck, which walkableLine's terrain does not know)
	near := math.Hypot(float64(pt[0])-from[0], float64(pt[2])-from[2]) <= float64(nearExt[0]) &&
		float64(pt[1]) <= from[1]+float64(q.v.mesh.mp.Params().StepUp)+nearSlackM
	if near || q.walkableLine(from, pt) {
		return ref, pt, ok
	}
	c := f32(from)
	c[1] -= outExt[1] / 2
	refs, st := q.q.QueryPolygons(c, outExt, q.f, 1024)
	if st.Failed() {
		return ref, pt, ok
	}
	type cand struct {
		ref detour.PolyRef
		p   [3]float32
		d   float64
	}
	var cs []cand
	for _, r := range refs {
		p, _, st := q.q.ClosestPointOnPoly(r, f32(from))
		if st.Failed() {
			continue
		}
		cs = append(cs, cand{r, p, math.Hypot(float64(p[0])-from[0], float64(p[2])-from[2])})
	}
	slices.SortFunc(cs, func(a, b cand) int {
		if a.d != b.d {
			return cmp.Compare(a.d, b.d)
		}
		return cmp.Compare(a.ref, b.ref)
	})
	for _, k := range cs {
		if q.walkableLine(from, k.p) {
			return k.ref, k.p, true
		}
	}
	return ref, pt, ok
}

// walkableLine reports whether a body at `from` (feet) can walk straight
// to p over the terrain, by the sim's rule (sampled every 0.25 m): it does
// not rise anywhere the slope is too steep to walk up (sim.TooSteep: the
// gradient, whichever way the line crosses it) or by more than the step-up
// at once, and p is not higher above the last sample than the step-up and
// climbSlackM. The way out of a slot along its floor passes; the way up its
// wall does not.
func (q *Query) walkableLine(from [3]float64, p [3]float32) bool {
	mp := q.v.mesh.mp
	w, prm := mp.World, mp.Params()
	const step, eps = 0.25, 0.01
	dx, dz := float64(p[0])-from[0], float64(p[2])-from[2]
	l := math.Hypot(dx, dz)
	prev := from[1]
	for i := 1; float64(i)*step < l; i++ {
		t := float64(i) * step / l
		x, z := float32(from[0]+dx*t), float32(from[2]+dz*t)
		h := float64(w.HeightAt(x, z))
		if h > prev+float64(prm.StepUp) || h > prev+eps && sim.TooSteep(w, prm, x, z) {
			return false
		}
		prev = h
	}
	return float64(p[1])-prev <= float64(prm.StepUp)+climbSlackM
}

// Ahead casts a ray on the navmesh from the body at `from` (feet) along
// (dx, dz) (normalised here) for at most dist metres and returns how far it
// stays on the navmesh (dist when it does all the way) and the 2D normal of
// the edge it meets (zero when none). A body off the navmesh (no poly
// within the near extents) gets dist: nothing is known there (M12: the
// bots' move guard).
func (q *Query) Ahead(from [3]float64, dx, dz, dist float64) (free float64, nx, nz float64) {
	l := math.Hypot(dx, dz)
	if l < 1e-9 || dist <= 0 {
		return dist, 0, 0
	}
	ref, p, _, st := q.q.FindNearestPoly(f32(from), nearExt, q.f)
	if st.Failed() || ref == 0 {
		return dist, 0, 0
	}
	// the ray starts where the body is (in 2D) when that is over the poly,
	// else at the poly's point nearest to it (a body in the erosion margin:
	// a move out of the margin then meets the edge at once)
	end := [3]float32{p[0] + float32(dx/l*dist), p[1], p[2] + float32(dz/l*dist)}
	hit, st := q.q.RaycastInto(ref, p, end, q.f, q.ray[:])
	if st.Failed() {
		return dist, 0, 0
	}
	if st&detour.PartialResult != 0 {
		return 0, 0, 0
	}
	if hit.T >= 1 {
		return dist, 0, 0
	}
	return float64(hit.T) * dist, float64(hit.HitNormal[0]), float64(hit.HitNormal[2])
}

// Result is a planned route.
type Result struct {
	Polys   []detour.PolyRef
	Start   [3]float32 // the start on the navmesh
	End     [3]float32 // the goal on the navmesh, or the closest reachable point (Partial)
	Partial bool       // the goal is not reachable (or the search ran out of nodes)
}

// Plan finds the poly corridor from `from` to `to` (feet positions); the
// ends are snapped to the navmesh within 16 m. ok is false when either end
// is farther from it or the search failed; a goal that cannot be reached
// (off the navmesh, or in another part of it) gives a Partial route to the
// reachable point closest to it.
func (q *Query) Plan(from, to [3]float64) (Result, bool) {
	var r Result
	sref, spos, ok := q.start(from)
	if !ok {
		return r, false
	}
	eref, epos, ok := q.nearest(to, true)
	if !ok {
		return r, false
	}
	path, st := q.q.FindPath(sref, eref, spos, epos, q.f, maxPath)
	if st.Failed() || len(path) == 0 {
		return r, false
	}
	r.Polys, r.Start, r.End = path, spos, epos
	if math.Hypot(float64(epos[0])-to[0], float64(epos[2])-to[2]) > offGoalM || q.v.inBox(to) {
		r.Partial = true // the goal is off the navmesh (or in a box): its nearest point is the end
	}
	if last := path[len(path)-1]; last != eref || st.Detail(detour.PartialResult) {
		r.Partial = true
		if c, _, st := q.q.ClosestPointOnPoly(last, epos); st.Succeeded() {
			r.End = c
		}
	}
	return r, true
}

// Path is Plan followed by FindStraightPath: the corner points (x, y, z)
// from the start to the end of the route.
func (q *Query) Path(from, to [3]float64) (pts [][3]float32, partial, ok bool) {
	r, ok := q.Plan(from, to)
	if !ok {
		return nil, false, false
	}
	sp, st := q.q.FindStraightPath(r.Start, r.End, r.Polys, maxPath, 0)
	if st.Failed() || len(sp) == 0 {
		return nil, false, false
	}
	pts = make([][3]float32, len(sp))
	for i, p := range sp {
		pts[i] = p.Pos
	}
	return pts, r.Partial, true
}

// Walker follows a route with a crowd.PathCorridor: each tick Steer moves
// the corridor start to the body's position (along the navmesh surface)
// and returns the next string-pulled corner to walk at, so a body pushed
// aside (knockback, sliding, other bodies) still gets a corner it can see.
type Walker struct {
	q        *Query
	c        *crowd.PathCorridor
	corners  [4]detour.StraightPathPoint
	partial  bool
	active   bool
	optTick  int
	steers   int // Steer calls
	replanAt int // the Steer call of the last replan at a corner
	PathLen  int // polys in the last plan
	OffLimit float32
}

// edgePull: a body this far (m, in 2D) from its corridor position walks
// back to it before it goes on (Steer).
const edgePull = 0.45

// cornerPass: a next corner this close (m, in 2D) to the body is skipped
// when there is a later one in a straight line (Steer).
const cornerPass = 0.3

// NewWalker makes a walker using q.
func NewWalker(q *Query) *Walker {
	return &Walker{q: q, c: crowd.NewPathCorridor(maxPath), OffLimit: 1.2}
}

// Query is the walker's query.
func (w *Walker) Query() *Query { return w.q }

// Active reports whether the walker holds a route.
func (w *Walker) Active() bool { return w.active }

// Partial reports whether the route ends short of the goal.
func (w *Walker) Partial() bool { return w.partial }

// Stop drops the route.
func (w *Walker) Stop() { w.active = false }

// End is the end of the route (the goal on the navmesh or the closest
// reachable point).
func (w *Walker) End() [3]float32 { return w.c.Target() }

// Plan plans a route from `from` to `to`; false: no route (the walker
// is then inactive).
func (w *Walker) Plan(from, to [3]float64) bool {
	r, ok := w.q.Plan(from, to)
	w.active = ok
	if !ok {
		return false
	}
	w.c.Reset(r.Polys[0], r.Start)
	w.c.SetCorridor(r.End, r.Polys)
	w.partial = r.Partial
	w.PathLen = len(r.Polys)
	w.optTick = 0
	return true
}

// SteerResult tells the caller where to walk.
type SteerResult struct {
	Next    [3]float32 // the corner to walk at
	After   [3]float32 // the corner after Next (Corners > 1; M14: riding bots slow for the turn)
	Corners int        // corners left (1: Next is the end)
	Done    bool       // the body is at the end of the route
	// Far: the body is more than OffLimit from the navmesh corridor (pushed
	// off it, or it started beside the navmesh); Next is the corridor
	// position to walk back to. Plan again if it stays far.
	Far bool
	Off bool // no corridor (not planned, or it broke): plan again
}

// Steer advances the corridor to pos (the body's feet) and returns the next
// corner.
func (w *Walker) Steer(pos [3]float64) SteerResult {
	var s SteerResult
	w.steers++
	if !w.active {
		s.Off = true
		return s
	}
	p := f32(pos)
	q := w.q.q
	if !w.c.MovePosition(p, q, w.q.f) {
		s.Off = true
		return s
	}
	cp := w.c.Pos()
	if dx, dz := cp[0]-p[0], cp[2]-p[2]; dx*dx+dz*dz > w.OffLimit*w.OffLimit || absf(cp[1]-p[1]) > 2.5 {
		s.Far, s.Next, s.Corners = true, cp, 1
		return s
	}
	// a body a little off the navmesh (pressed against the foot of a steep
	// slope the navmesh stops short of: the sim may not let it slide along
	// it toward the next corner) first steps back onto the corridor (M8:
	// a body beside a raised stair stood there for good)
	if dx, dz := cp[0]-p[0], cp[2]-p[2]; dx*dx+dz*dz > edgePull*edgePull {
		s.Next, s.Corners = cp, 1
		return s
	}
	n := w.c.FindCorners(w.corners[:], q, w.q.f)
	// a corner at the body's feet (M8: a body walking exactly along a tile
	// border stepped into a poly beside the corridor; the corridor then ran
	// back through the poly it came from, the next corner was the portal at
	// its feet, and it went back and forth on the spot): plan the rest of
	// the way again from here, at most every 30 calls
	if n > 1 && w.steers-w.replanAt > 30 &&
		math.Hypot(float64(w.corners[0].Pos[0]-p[0]), float64(w.corners[0].Pos[2]-p[2])) < cornerPass {
		w.replanAt = w.steers
		if r, ok := w.q.Plan(pos, f64(w.c.Target())); ok && !r.Partial {
			w.c.Reset(r.Polys[0], r.Start)
			w.c.SetCorridor(r.End, r.Polys)
			n = w.c.FindCorners(w.corners[:], q, w.q.f)
		}
	}
	if n == 0 {
		s.Done = true
		s.Next = w.c.Target()
		return s
	}
	// shortcut the corridor toward a far corner now and then (the A*
	// corridor follows poly centres; a visible later corner straightens it)
	w.optTick++
	if w.optTick%8 == 0 {
		w.c.OptimizePathVisibility(w.corners[n-1].Pos, 30*w.q.v.mesh.radius, q, w.q.f)
	}
	s.Next, s.Corners = w.corners[0].Pos, n
	if n > 1 {
		s.After = w.corners[1].Pos
	}
	if n == 1 {
		t := w.c.Target()
		if dx, dz := t[0]-p[0], t[2]-p[2]; math.Hypot(float64(dx), float64(dz)) < 0.3 {
			s.Done = true
		}
	}
	return s
}

func absf(v float32) float32 {
	if v < 0 {
		return -v
	}
	return v
}

// Clear reports whether a body can walk the straight line from `from` to
// within slack metres of `to` on the navmesh (no wall, building or drop in
// between; in 2D over the surface, like detour's raycast). The slack lets
// a target stand just off the navmesh (against a rock, on a slope edge).
func (q *Query) Clear(from, to [3]float64, slack float64) bool {
	ref, p, _, st := q.q.FindNearestPoly(f32(from), nearExt, q.f)
	if st.Failed() || ref == 0 {
		return false
	}
	t := f32(to)
	hit, st := q.q.RaycastInto(ref, p, t, q.f, q.ray[:])
	if st.Failed() || st&detour.PartialResult != 0 {
		return false
	}
	if hit.T >= 1 {
		return true
	}
	l := math.Hypot(float64(t[0]-p[0]), float64(t[2]-p[2]))
	return (1-float64(hit.T))*l <= slack
}
