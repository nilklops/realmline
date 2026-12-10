package devbot

import (
	"math"

	"ryoiki/botnav"
	"ryoiki/mapdata"
	"ryoiki/sim"
)

// nav walks the bot to a goal. Two path finders (Config.Path):
//
//   - PathNavmesh (default): botnav's navmesh of the map plus the boxes of
//     the completed buildings the bot was told of (the boxes message); the
//     navmesh is shared by every bot of the process (one immutable version
//     per box set). The route is a poly corridor (botnav.Walker): each tick
//     the corridor start follows the body and the bot walks at the next
//     string-pulled corner. A goal that cannot be reached gives a partial
//     route to the closest reachable point, where the bot waits (re-planning
//     every 2 s). While summoned the navmesh is eroded by the summon's hit
//     radius (a separate shared navmesh per radius), so a wide body keeps
//     out of narrow passages.
//   - PathGrid: mapdata.FindPathAvoid (A* over the Playable cells, with the
//     buildings as avoided rectangles; FindPathClear's clearance while
//     summoned), goals offset up to 7 m when the goal cell is unreachable,
//     and a 2 s straight walk when nothing is found.
//
// Either way the route is recomputed when the goal moves, when the bot gets
// stuck (less than 1 m in 1.5 s: then also a random strafe and jump), and
// (grid) when the search failed while airborne.
type nav struct {
	goal     [2]float64
	have     bool
	arrived  bool
	retryAt  int // tick to retry a failed search
	direct   bool
	lastPos  [2]float64
	lastMove int // tick the bot last made progress
	stuck    int // consecutive stuck episodes
	strafe   uint16
	strafeTo int
	walkTick int     // brain tick walkTo last pressed a walk (faceWalking)
	walkYaw  float32 // the yaw walkTo walked at (moveGuard)
	// the navmesh corners meshSteer steered at this tick (rideGovern):
	// corner, and after it when cornerN > 1
	cornerTick int
	cornerN    int
	corner     [2]float64
	after      [2]float64
	dither     float64 // faceWalking's error diffusion between two sectors
	faceTick   int     // brain tick faceWalking re-expressed the walk
	faceYaw    float32 // ... facing this way
	faceBtn    uint16  // ... with these move buttons
	walkRun    int     // consecutive ticks walkTo pressed a walk
	freeRun    int     // consecutive ticks of those the bot was free to walk (Bot.freeToWalk)
	mv         uint8   // walkTo's last outcome (flow.go mv*), at brain tick mvTick
	mvTick     int
	waitAt     [2]float64 // where the current wait (mvNavWait) began
	waitFrom   int        // and its brain tick

	// grid
	path   [][2]float64
	k      int  // next waypoint
	offset bool // the path leads to a point beside the goal

	// navmesh
	w       *botnav.Walker
	ver     *botnav.Version
	gen     int     // Bot.boxGen ver was made for
	clear   float64 // clearance ver was made for
	planned bool
	planAt  int
	far     int // ticks the body was far from the corridor
	meshErr bool

	// snapGoal's last answer
	snapFrom, snapTo [2]float64
	snapHave         bool

	// falls (NavStats.Falls): airborne since a stand at standY
	air    bool
	standY float64
	// the takeoff of the fall (M14: where riders leave the ground)
	takeoff [4]float64 // x, z, ride speed, mounted (1)
}

// unstickAfter: consecutive stuck episodes before the bot switches action;
// unstickNearM: it then stands if the goal is within arrive + this.
const (
	unstickAfter = 3
	unstickNearM = 8.0
)

// fallM: coming down more than this below the last stand is a fall.
const fallM = 3.0

// noteFall counts a landing more than fallM below the last stand (a jump
// on flat ground is no fall).
func (br *brain) noteFall() {
	b, n := br.b, &br.nav
	if !b.onGround {
		if !n.air {
			m := 0.0
			if b.mounted {
				m = 1
			}
			n.takeoff = [4]float64{b.pos[0], b.pos[2], float64(b.rideV), m}
		}
		n.air = true
		return
	}
	if n.air && n.standY-b.pos[1] > fallM {
		b.stats.Nav.Falls++
		if b.mounted || n.takeoff[3] == 1 {
			b.stats.Ride.LedgeFalls++
			if len(b.stats.Ride.FallFrom) < 16 {
				b.stats.Ride.FallFrom = append(b.stats.Ride.FallFrom, [4]float32{float32(n.takeoff[0]), float32(n.takeoff[1]), float32(n.takeoff[2]), float32(n.standY - b.pos[1])})
			}
		}
		if len(b.stats.Nav.FallAt) < 64 {
			b.stats.Nav.FallAt = append(b.stats.Nav.FallAt, [2]float32{float32(b.pos[0]), float32(b.pos[2])})
		}
	}
	n.air, n.standY = false, b.pos[1]
}

func (n *nav) reset() {
	n.have, n.path, n.direct, n.planned = false, nil, false, false
}

// yawTo is the yaw that faces (dx, dz) (sim: forward = (-sin yaw, -cos yaw)).
func yawTo(dx, dz float64) float32 { return float32(math.Atan2(-dx, -dz)) }

func (br *brain) gridPath() bool {
	return br.b.cfg.Path == PathGrid || br.nav.meshErr || br.b.mp == nil
}

// walkTo steers toward goal: it returns true once within arrive metres
// (horizontal). in gets the yaw and movement buttons.
func (br *brain) walkTo(goal [2]float64, arrive float64, in *sim.InputRec) bool {
	b, n := br.b, &br.nav
	goal = br.snapGoal(goal)
	if br.ticks < br.unstickUntil && b.dist(goal[0], goal[1]) <= arrive+unstickNearM {
		// stuck again and again short of the goal: it stands for a moment
		// where it got to instead of pushing into the same wall
		n.lastMove = br.ticks
		n.mv, n.mvTick = mvUnstick, br.ticks
		return true
	}
	if b.dist(goal[0], goal[1]) <= arrive {
		n.lastMove = br.ticks
		n.mv, n.mvTick = mvArrived, br.ticks
		if n.have && !n.arrived {
			n.arrived = true
			b.stats.Nav.Arrived++
		}
		return true
	}
	b.stats.Nav.WalkTicks++
	if !n.have || math.Hypot(goal[0]-n.goal[0], goal[1]-n.goal[1]) > 3 {
		n.reset()
		n.goal, n.have, n.arrived = goal, true, false
		n.lastMove = br.ticks
		n.lastPos = [2]float64{b.pos[0], b.pos[2]}
	}
	var t [2]float64
	var ok bool
	if br.gridPath() {
		t, ok = br.gridSteer(goal)
	} else {
		t, ok = br.meshSteer(goal, true)
	}
	if !ok {
		if n.mv != mvNavWait {
			n.waitAt, n.waitFrom = [2]float64{b.pos[0], b.pos[2]}, br.ticks
		}
		n.mv, n.mvTick = mvNavWait, br.ticks
		return false // waiting (to land, to retry the search, at the end of a partial route): stand still
	}
	in.Yaw = yawTo(t[0]-b.pos[0], t[1]-b.pos[2])
	in.Buttons |= sim.BtnFwd
	n.walkYaw = in.Yaw
	n.mv, n.mvTick = mvWalk, br.ticks
	if n.walkTick == br.ticks-1 {
		n.walkRun++
	} else {
		n.walkRun, n.freeRun = 1, 0
	}
	if b.freeToWalk() {
		n.freeRun++
	} else {
		n.freeRun = 0
	}
	n.walkTick = br.ticks
	// stuck detection: less than 1 m in 1.5 s while walking
	if math.Hypot(b.pos[0]-n.lastPos[0], b.pos[2]-n.lastPos[1]) > 1 {
		n.lastPos = [2]float64{b.pos[0], b.pos[2]}
		n.lastMove = br.ticks
		n.stuck = 0
	} else if br.ticks-n.lastMove > 45 {
		n.lastMove = br.ticks
		n.stuck++
		b.stats.Nav.StuckEpisodes++
		if n.walkRun > 45 && n.freeRun > 45 {
			b.stats.Nav.FreeStuck++
			if b.mounted {
				b.stats.Ride.FreeStuck++
			}
			if len(b.stats.Nav.FreeAt) < 64 {
				b.stats.Nav.FreeAt = append(b.stats.Nav.FreeAt, [2]float32{float32(b.pos[0]), float32(b.pos[2])})
			}
		}
		n.path, n.direct, n.planned = nil, false, false // search again from here
		if n.stuck >= unstickAfter {
			// switch action (bot-brain round): a new place in the line a
			// little aside, and a moment's stand if the goal is near
			n.stuck = 0
			b.stats.Behave.Unstick++
			br.latJit = (2*b.rand() - 1) * 3
			br.unstickUntil = br.ticks + 45 + int(b.rand()*45)
		}
		n.strafe = sim.BtnLeft
		if b.rand() < 0.5 {
			n.strafe = sim.BtnRight
		}
		n.strafeTo = br.ticks + 10 + int(b.rand()*20)
	}
	if br.ticks < n.strafeTo {
		in.Buttons |= n.strafe | sim.BtnJump
	}
	return false
}

// faceWalking turns the bot to yaw (to aim at a target) without changing
// the direction walkTo chose this tick: the walk is re-expressed with
// Fwd/Back/Left/Right relative to yaw. Only 8 directions can be pressed;
// a walk between two of them alternates between both (error diffusion), so
// on average the body goes the way walkTo chose (M12: the nearest of the 8
// was up to 22.5° off, and a bot aiming sideways drifted off a narrow ramp).
// Without a walk this tick it only sets the yaw. (Setting the yaw alone
// after a walkTo would walk straight at the target, off the path.)
func (br *brain) faceWalking(in *sim.InputRec, yaw float32) {
	const move = sim.BtnFwd | sim.BtnBack | sim.BtnLeft | sim.BtnRight
	if br.nav.walkTick != br.ticks || in.Buttons&move == 0 {
		in.Yaw = yaw
		return
	}
	mx, mz := moveDir(float64(in.Yaw), in.Buttons)
	in.Buttons &^= move
	in.Yaw = yaw
	if math.Hypot(mx, mz) == 0 {
		return
	}
	// the walk's angle from the new facing, in eighths of a turn (0: Fwd,
	// 2: Right, 4: Back, 6: Left)
	s, c := math.Sincos(float64(yaw))
	f, r := -mx*s-mz*c, mx*c-mz*s
	k := math.Atan2(r, f) / (math.Pi / 4)
	if k < 0 {
		k += 8
	}
	lo := math.Floor(k)
	n := &br.nav
	n.dither += k - lo
	sec := int(lo)
	if n.dither >= 1 {
		n.dither--
		sec++
	}
	in.Buttons |= sectorBtns[sec%8]
	n.faceTick, n.faceYaw, n.faceBtn = br.ticks, yaw, sectorBtns[sec%8]
}

// sectorBtns are the 8 walk directions, Fwd first, clockwise (seen from
// above: Right is +X when facing -Z).
var sectorBtns = [8]uint16{
	sim.BtnFwd, sim.BtnFwd | sim.BtnRight, sim.BtnRight, sim.BtnBack | sim.BtnRight,
	sim.BtnBack, sim.BtnBack | sim.BtnLeft, sim.BtnLeft, sim.BtnFwd | sim.BtnLeft,
}

// moveDir is the world-space walk (x, z) that buttons make facing yaw
// (sim: forward (-sin, -cos), right (cos, -sin)); not normalised; steps
// count as their side.
func moveDir(yaw float64, buttons uint16) (mx, mz float64) {
	s, c := math.Sincos(yaw)
	if buttons&sim.BtnFwd != 0 {
		mx, mz = mx-s, mz-c
	}
	if buttons&sim.BtnBack != 0 {
		mx, mz = mx+s, mz+c
	}
	if buttons&(sim.BtnRight|sim.BtnStepR) != 0 {
		mx, mz = mx+c, mz-s
	}
	if buttons&(sim.BtnLeft|sim.BtnStepL) != 0 {
		mx, mz = mx-c, mz+s
	}
	return mx, mz
}

// gridSteer is the PathGrid target point: the next waypoint, or the goal
// itself on the straight-walk fallback; false: stand still.
func (br *brain) gridSteer(goal [2]float64) ([2]float64, bool) {
	b, n := br.b, &br.nav
	if n.direct && br.ticks >= n.retryAt {
		n.direct = false
	}
	if n.path == nil && !n.direct && br.ticks >= n.retryAt {
		br.search(goal)
	}
	if n.path == nil {
		b.stats.Nav.NoRouteTicks++
		return goal, n.direct
	}
	if n.offset {
		b.stats.Nav.PartialTicks++
	}
	for n.k < len(n.path)-1 && b.dist(n.path[n.k][0], n.path[n.k][1]) < 1.0 {
		n.k++
	}
	// look ahead: skip to a later waypoint while it is close and in front
	for n.k < len(n.path)-2 && b.dist(n.path[n.k+1][0], n.path[n.k+1][1]) < 1.6 {
		n.k++
	}
	return n.path[n.k], true
}

// meshVersion is the navmesh version for the bot's clearance and the
// building boxes it knows; a new version re-plans. nil: the navmesh failed
// to build (logged; the bot falls back to the grid).
func (br *brain) meshVersion() *botnav.Version {
	b, n := br.b, &br.nav
	clear := br.clearM()
	if n.ver != nil && n.gen == b.boxGen && n.clear == clear {
		return n.ver
	}
	v, err := botnav.For(b.mp, clear).Version(b.boxes)
	if err != nil {
		b.logf("bot %s: navmesh: %v (grid paths from now on)", b.name, err)
		n.meshErr = true
		return nil
	}
	if v != n.ver {
		if n.w == nil {
			n.w = botnav.NewWalker(v.NewQuery())
		} else {
			n.w.Query().Retarget(v)
		}
		n.planned = false
	}
	n.ver, n.gen, n.clear = v, b.boxGen, clear
	return v
}

// meshSteer is the PathNavmesh target point; false: stand still.
func (br *brain) meshSteer(goal [2]float64, again bool) ([2]float64, bool) {
	b, n := br.b, &br.nav
	if br.meshVersion() == nil {
		return br.gridSteer(goal)
	}
	if n.direct && br.ticks >= n.retryAt {
		n.direct = false
	}
	if n.direct {
		b.stats.Nav.NoRouteTicks++
		return goal, true
	}
	if !n.planned {
		b.stats.Nav.Searches++
		to := [3]float64{goal[0], b.goalY(goal[0], goal[1]), goal[1]}
		if !n.w.Plan(b.pos, to) {
			// off the navmesh (a rock top, mid-air over a gap): walk
			// straight for 2 s, then try again
			b.stats.Nav.Failed++
			b.stats.Nav.NoRouteTicks++
			n.direct, n.retryAt = true, br.ticks+60
			return goal, true
		}
		n.planned, n.planAt, n.far = true, br.ticks, 0
	}
	s := n.w.Steer(b.pos)
	if s.Far {
		n.far++
	} else {
		n.far = 0
	}
	if s.Off || n.far > 20 {
		n.planned = false
		if again {
			return br.meshSteer(goal, false)
		}
		b.stats.Nav.NoRouteTicks++
		return goal, true
	}
	if n.w.Partial() {
		b.stats.Nav.PartialTicks++
		if s.Done {
			// at the reachable point closest to the goal: wait there, and
			// look again every 2 s (a building may be gone, the goal moved)
			if br.ticks-n.planAt > 60 {
				n.planned = false
			}
			n.lastMove = br.ticks
			return goal, false
		}
	} else if s.Done {
		return goal, true
	}
	n.cornerTick, n.cornerN = br.ticks, s.Corners
	n.corner = [2]float64{float64(s.Next[0]), float64(s.Next[2])}
	n.after = [2]float64{float64(s.After[0]), float64(s.After[2])}
	return [2]float64{float64(s.Next[0]), float64(s.Next[2])}, true
}

// lineSlackM: lineClear accepts a line that ends this close to the point
// (an enemy against a rock or on a slope edge, just off the navmesh).
const lineSlackM = 2.0

// lineClear reports whether the bot can walk straight to (x, z): always
// true with PathGrid (it has no line test).
func (br *brain) lineClear(x, z float64) bool {
	if br.gridPath() || br.meshVersion() == nil {
		return true
	}
	b := br.b
	return br.nav.w.Query().Clear(b.pos, [3]float64{x, b.pos[1], z}, lineSlackM)
}

// reachable reports whether a path leads from the bot to `to` (feet
// position).
func (br *brain) reachable(to [3]float64) bool {
	b := br.b
	if br.gridPath() || br.meshVersion() == nil {
		_, _, ok := mapdata.FindPath(b.mp, b.pos, to)
		return ok
	}
	r, ok := br.nav.w.Query().Plan(b.pos, to)
	return ok && !r.Partial
}

// clearM is the free width the path needs: the summon's hit radius
// (Rules.Summon) while summoned, 0 on foot.
func (br *brain) clearM() float64 {
	if s := br.b.summon; s != "" {
		st, _ := br.b.rules.Summon(s)
		return st.HitRadius
	}
	return 0
}

// buildingRects are the ground areas of the buildings the bot knows of
// (their footprints, either way round, widened by the body radius, half a
// cell and clear), except those the goal or the bot itself lies in (a
// builder next to its tower, a summon fighting beside a building: the start
// must be able to leave): the map's nav graph has no buildings, and a path
// through one ends against its wall.
func (br *brain) buildingRects(goal [2]float64, clear float64) []mapdata.Rect {
	b := br.b
	var out []mapdata.Rect
	for _, x := range b.blds {
		fp := b.m.Tuning.Footprints[x.Type]
		h := math.Max(fp[0], fp[1])/2 + navBodyMarginM + clear
		r := mapdata.Rect{MinX: x.X - h, MinZ: x.Z - h, MaxX: x.X + h, MaxZ: x.Z + h}
		in := func(x, z float64) bool { return x >= r.MinX && x <= r.MaxX && z >= r.MinZ && z <= r.MaxZ }
		if in(goal[0], goal[1]) || in(b.pos[0], b.pos[2]) {
			continue
		}
		out = append(out, r)
	}
	return out
}

// navBodyMarginM widens a building for the path: a body radius plus half a
// cell diagonal.
const navBodyMarginM = 1.1

// search runs FindPath (FindPathClear while summoned) from the feet to
// goal, around the known buildings (FindPathAvoid). A failure while airborne is
// retried after landing; otherwise nearby goals are tried, and as a last
// resort the bot walks straight at the goal for a while.
func (br *brain) search(goal [2]float64) {
	b, n := br.b, &br.nav
	if !b.onGround {
		n.retryAt = br.ticks + 3
		return
	}
	b.stats.Nav.Searches++
	from, clear := b.pos, br.clearM()
	avoid := br.buildingRects(goal, clear)
	for _, r := range []float64{0, 2, 4, 7} {
		steps := 1
		if r > 0 {
			steps = 8
		}
		for s := 0; s < steps; s++ {
			a := float64(s) * math.Pi / 4
			gx, gz := goal[0]+r*math.Cos(a), goal[1]+r*math.Sin(a)
			gx = math.Max(0.5, math.Min(b.mp.Size-0.5, gx))
			gz = math.Max(0.5, math.Min(b.mp.Size-0.5, gz))
			to := [3]float64{gx, float64(b.mp.World.HeightAt(float32(gx), float32(gz))), gz}
			if p, _, ok := mapdata.FindPathAvoid(b.mp, from, to, clear, avoid); ok {
				n.path, n.k, n.offset = p, 1, r > 0
				if len(p) < 2 {
					n.k = 0
				}
				return
			}
		}
	}
	// no path: walk straight for 2 s, then try again
	b.stats.Nav.Failed++
	n.direct = true
	n.retryAt = br.ticks + 60
}

// snapGoalM: how far snapGoal looks for a playable cell.
const snapGoalM = 24.0

// snapGoal moves a goal off the playable area (a front point on a canyon
// wall, a band slot past the map's edge) to the nearest playable cell within
// snapGoalM, preferring cells near the body's height. A goal there has no
// route: the bot walked straight at it into the wall until the goal moved.
func (br *brain) snapGoal(g [2]float64) [2]float64 {
	b, n := br.b, &br.nav
	mp := b.mp
	if mp == nil || len(mp.Masks.Playable) == 0 {
		return g
	}
	if n.snapHave && n.snapFrom == g {
		return n.snapTo
	}
	out := g
	i0, j0 := mp.GridOf(g[0], g[1])
	if !mp.Masks.Playable.Has(i0, j0) {
		r := int(math.Ceil(snapGoalM / mp.Cell))
		best := math.Inf(1)
		// ties (twin cells at the same distance and height) go by the
		// team's own frame, not by the scan order: on a rotate180 map both
		// teams then pick twin cells (M9: no compass tie-break)
		u, _, _ := br.baseAxis()
		var bestKey [2]float64
		for j := j0 - r; j <= j0+r; j++ {
			for i := i0 - r; i <= i0+r; i++ {
				if !mp.Masks.Playable.Has(i, j) {
					continue
				}
				x, z := (float64(i)+0.5)*mp.Cell, (float64(j)+0.5)*mp.Cell
				d := math.Hypot(x-g[0], z-g[1])
				if d > snapGoalM {
					continue
				}
				c := d + 2*math.Abs(b.goalY(x, z)-b.pos[1])
				key := [2]float64{(x-g[0])*u[0] + (z-g[1])*u[1], -(x-g[0])*u[1] + (z-g[1])*u[0]}
				if c < best-1e-9 || (c <= best+1e-9 && (key[0] < bestKey[0] || key[0] == bestKey[0] && key[1] < bestKey[1])) {
					best, out, bestKey = c, [2]float64{x, z}, key
				}
			}
		}
	}
	n.snapFrom, n.snapTo, n.snapHave = g, out, true
	return out
}

// goalY is the walking height at (x, z): the ground, or a bridge's deck
// above it.
func (b *Bot) goalY(x, z float64) float64 {
	h := float64(b.mp.World.HeightAt(float32(x), float32(z)))
	for k := range b.mp.Props {
		if pr := &b.mp.Props[k]; pr.Kind == "bridge" && x >= float64(pr.Min[0]) && x <= float64(pr.Max[0]) && z >= float64(pr.Min[2]) && z <= float64(pr.Max[2]) {
			h = math.Max(h, float64(pr.Max[1]))
		}
	}
	return h
}
