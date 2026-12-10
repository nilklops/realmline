package devbot

import (
	"math"

	"ryoiki/sim"
)

// Riding (M14). A bot rides its horse for long trips: respawn → the front
// or the army's line, a carrier to a far node, a builder to a far site. It
// mounts when it is walking toward a goal more than rideMinM away, sees no
// enemy within rideEnemyM·1.3, has been neither hurt nor attacking for
// rideQuietTicks (the server's combat lock is 5 s) and its horse is not
// down; it stands still through the cast. It gets off when the goal comes
// within rideOffM, when the role stops walking (it fights, mines, builds),
// when an enemy comes within rideEnemyM, or when the role wants to cast.
// While riding, the path walk is kept (the sim turns the horse toward it
// and slows it in a hard turn) and rideGovern keeps the speed to what the
// way ahead allows: slow enough to make the next path corner's turn, and
// to stop or turn away before the heading leaves the navmesh (a ledge or a
// wall); it brakes by letting go of the keys. A rider that stays blocked or
// gets stuck gets off and walks.
//
// The commander (army.go) is unchanged: its orders give places on a line;
// a bot far from its place rides there and gets off short of it.

const (
	rideMinM        = 70  // mount for a walk goal at least this far
	rideOffM        = 28  // get off this close to the goal
	rideEnemyM      = 45  // get off with an enemy this close (mount: 1.3×)
	rideQuietTicks  = 170 // ticks since last hurt or cast before mounting (5.7 s)
	rideLookS       = 0.4 // rideGovern looks this many seconds ahead along the heading, plus the stopping distance
	rideMarginM     = 1.5 // ... and keeps this far from the navmesh edge
	rideDriftM      = 1.0 // a corner's turn may swing out this far
	rideLedgeDriftM = 0.3 // ... a corner on a ledge this far
	rideDropM       = 2.0 // the ground falling this much is a ledge
	rideCommitTicks = 4   // rideSafe holds the keys this long before braking
	rideBlockTicks  = 30  // braked to a stop this long: get off
	rideNoMountT    = 300 // after getting off a blocked or stuck ride, no mount this long (10 s)
)

// RideStats count the bot's riding (mapwars).
type RideStats struct {
	Mounts       int          // mount casts started
	Mounted      int          // mount casts that completed
	Offs         int          // gets-off the bot pressed
	Ticks        int          // ticks ridden
	Brakes       int          // ticks rideGovern let go of the keys
	FreeStuck    int          // Nav.FreeStuck episodes while riding
	SimSaves     int          // ticks rideSafe changed the keys (brake, or back to the path)
	SimNoWay     int          // ticks no keys were safe (braked anyway)
	LedgeCorners int          // corner checks that found a ledge past the corner
	LedgeFalls   int          // Nav.Falls that happened mounted (took off or landed riding)
	FallFrom     [][4]float32 // their takeoffs: x, z, ride speed, drop (the first 16; mapwars)
	Blocked      int          // rides given up: braked to a stop or stuck (the bot got off)
	Falls        int          // the horse fell under the bot (horse HP 0)
	Metres       float64
	prevMtd      bool
	prevDown     bool
}

func (br *brain) rideTick(in *sim.InputRec, press *bool) {
	b, n := br.b, &br.nav
	if b.cfg.NoRide || b.horseMax == 0 || b.summon != "" {
		br.mountBtn = false
		return
	}
	st := &b.stats.Ride
	down := b.horseFlags&sim.HorseDown != 0
	if down && !st.prevDown {
		st.Falls++
	}
	if b.mounted && !st.prevMtd {
		st.Mounted++
	}
	st.prevDown, st.prevMtd = down, b.mounted
	if b.hp < br.lastHP || b.horseHP < br.lastHorseHP {
		br.hurtAt = br.ticks
	}
	br.lastHP, br.lastHorseHP = b.hp, b.horseHP
	if *press {
		br.castAt = br.ticks
	}
	const move = sim.BtnFwd | sim.BtnBack | sim.BtnLeft | sim.BtnRight
	walking := n.walkTick == br.ticks && n.have && in.Buttons&move != 0
	goal := math.Inf(1)
	if walking {
		goal = b.dist(n.goal[0], n.goal[1])
	}
	near := math.Inf(1)
	for _, e := range b.enemies() {
		near = math.Min(near, b.dist(e.x, e.z))
	}
	want := false // press the mount key this tick
	switch {
	case b.mounted:
		blocked := walking && br.rideGovern(in)
		if blocked {
			br.mountTry = br.ticks + rideNoMountT
		}
		if *press || !walking || goal < rideOffM || near < rideEnemyM || in.Buttons&sim.BtnCrouch != 0 || blocked {
			want = true
			*press = false // the press would only get off; cast next tick
			break
		}
		st.Ticks++
		st.Metres += float64(b.rideV) / 30
	case b.horseFlags&sim.HorseCasting != 0:
		if near < rideEnemyM || *press {
			want = true // cut it off: fight on foot
			break
		}
		in.Buttons &^= move | sim.BtnJump | sim.BtnStepL | sim.BtnStepR
		n.lastMove = br.ticks // standing through the cast is no stuck walk
	default:
		quiet := br.ticks-br.hurtAt > rideQuietTicks && br.ticks-br.castAt > rideQuietTicks
		if walking && goal > rideMinM && near > rideEnemyM*1.3 && quiet && !down && b.onGround && b.state == StateIdle &&
			!*press && in.Buttons&(sim.BtnCrouch|sim.BtnStepL|sim.BtnStepR) == 0 && br.ticks-br.mountTry > 60 {
			want = true
			br.mountTry = br.ticks
			st.Mounts++
			in.Buttons &^= move | sim.BtnJump
			n.lastMove = br.ticks
		}
	}
	// the mount key acts on a press: one tick down, then up
	if want && !br.mountBtn {
		in.Buttons |= sim.BtnMount
		br.mountBtn = true
		if b.mounted {
			st.Offs++
		}
	} else {
		in.Buttons &^= sim.BtnMount
		br.mountBtn = false
	}
}

// rideGovern keeps a riding bot's speed to what the way ahead allows and
// reports a blocked ride (braked to a stop, or stuck: the bot should get
// off). Two limits, each the highest speed (in 0.25 m/s steps) that passes:
//
//   - the path corner: the speed at the corner must make the turn to the
//     corner after it within rideDriftM of swing (arc radius v/ω(v),
//     ω from the turn rates), braking at RideBrake from here to there;
//   - the heading: a navmesh ray along the heading (v·rideLookS plus the
//     stopping distance long, M12's Query.Ahead) must stay on the navmesh
//     for the stopping distance, or for the arc that turns the horse to the
//     path direction (when that direction is clear), plus rideMarginM.
//
// Over the limit the keys are let go (the sim brakes); in a turn of more
// than 15° only every other tick, so the horse still turns.
func (br *brain) rideGovern(in *sim.InputRec) bool {
	const keys = sim.BtnFwd | sim.BtnBack | sim.BtnLeft | sim.BtnRight
	want := in.Buttons & keys
	if br.rideLimit(in) {
		return true
	}
	// the last word is the sim's: the chosen keys for rideCommitTicks, then
	// braking to a stop, must not ride off a ledge; else brake now, or keep
	// to the path, whichever stays up (wide turns drift sideways, which the
	// rays ahead do not see)
	b := br.b
	cur := in.Buttons & keys
	if b.mp != nil && !br.rideSafe(in.Yaw, cur) {
		saved := false
		for _, alt := range [...]uint16{0, want} {
			if alt != cur && br.rideSafe(in.Yaw, alt) {
				in.Buttons = in.Buttons&^keys | alt
				b.stats.Ride.SimSaves++
				saved = true
				break
			}
		}
		if !saved {
			in.Buttons &^= keys
			b.stats.Ride.SimNoWay++
		}
	}
	// keys let go on purpose are no stuck walk: braking (the horse still
	// moves) is progress; held at a stop, the ride is given up in a second
	if want != 0 && in.Buttons&keys == 0 {
		br.nav.lastMove = br.ticks
		if b.rideV < 0.5 {
			br.rideBlock++
			if br.rideBlock > rideBlockTicks {
				br.rideBlock = 0
				b.stats.Ride.Blocked++
				return true
			}
		} else {
			br.rideBlock = 0
		}
	} else {
		br.rideBlock = 0
	}
	return false
}

// rideSafe runs the sim on a copy of the riding body: keys btn (toward yaw)
// for rideCommitTicks, then no keys until it stops (at most 2 s); false
// when it leaves the ground and comes down more than rideDropM.
func (br *brain) rideSafe(yaw float32, btn uint16) bool {
	b := br.b
	p := b.mp.Params()
	body := sim.Body{X: float32(b.pos[0]), Y: float32(b.pos[1]), Z: float32(b.pos[2]), Yaw: b.rideYaw, OnGround: b.onGround,
		Mounted: true, RideV: b.rideV, RideYaw: b.rideYaw}
	airY := body.Y
	for t := 0; t < 60+rideCommitTicks; t++ {
		in := sim.Input{Yaw: yaw}
		if t < rideCommitTicks {
			in.Buttons = btn
		} else if body.RideV == 0 && body.OnGround {
			return true
		}
		sim.Step(&body, in, br.rideWorld(), sim.NormalMods, p)
		if body.OnGround {
			airY = body.Y
		} else if airY-body.Y > rideDropM {
			return false
		}
	}
	return true
}

// rideLimit is rideGovern's speed limit (the doc above); true: give the ride up.
func (br *brain) rideLimit(in *sim.InputRec) bool {
	b, n := br.b, &br.nav
	if n.stuck > 0 {
		b.stats.Ride.Blocked++
		return true
	}
	if b.mp == nil || br.gridPath() || br.meshVersion() == nil {
		return false
	}
	p := b.mp.Params()
	a := float64(p.RideBrake)
	top := float64(p.Speed * p.RideSpeedMul)
	omega := func(v float64) float64 {
		f := math.Min(1, v/math.Max(top, 1))
		return float64(p.RideTurnSlow) + (float64(p.RideTurnFast)-float64(p.RideTurnSlow))*f
	}
	stop := func(v float64) float64 { return v*v/(2*a) + v*0.1 } // + the input's tick of lag
	v := float64(b.rideV)
	limit := math.Inf(1)
	// the corner
	dc := math.Inf(1) // the way to the next path corner (a string-pulled corner is on the navmesh edge)
	if n.cornerTick == br.ticks {
		dc = math.Hypot(n.corner[0]-b.pos[0], n.corner[1]-b.pos[2])
	}
	if n.cornerTick == br.ticks && n.cornerN > 1 {
		cx, cz := n.corner[0]-b.pos[0], n.corner[1]-b.pos[2]
		ax, az := n.after[0]-n.corner[0], n.after[1]-n.corner[1]
		if la := math.Hypot(ax, az); dc > 1e-3 && la > 1e-3 {
			phi := math.Acos(math.Max(-1, math.Min(1, (cx*ax+cz*az)/(dc*la))))
			// a corner on a ledge (the ground falls away just past it, the
			// way the horse comes in): rounding it wide rides off, so take
			// it nearly at a walk
			drift, floor := rideDriftM, 2.0
			ix, iz := cx/dc, cz/dc
			for _, k := range [...]float64{0.6, 1.2} {
				if b.groundBelow(n.corner[0]+ix*k, n.corner[1]+iz*k) < b.pos[1]-rideDropM {
					drift, floor = rideLedgeDriftM, 1
					b.stats.Ride.LedgeCorners++
					break
				}
			}
			vc := top
			for ; vc > floor; vc -= 0.25 {
				r := vc / omega(vc)
				swing := r * (1 - math.Cos(math.Min(phi, math.Pi/2)))
				if phi > math.Pi/2 {
					swing = r
				}
				if swing <= drift {
					break
				}
			}
			limit = math.Sqrt(vc*vc + 2*a*math.Max(0, dc-1))
		}
	}
	// the heading
	q := n.w.Query()
	look := math.Max(4, top*rideLookS+stop(top)+rideMarginM)
	hs, hc := math.Sincos(float64(b.rideYaw))
	free, _, _ := q.Ahead(b.pos, -hs, -hc, look)
	// a heading ray that reaches the corner it heads for meets the edge
	// there: the corner limit covers that (the turn at the corner)
	dx, dz := moveDir(float64(in.Yaw), in.Buttons)
	var off, fp float64 // the turn left to the path direction; the navmesh along it
	if l := math.Hypot(dx, dz); l > 0 {
		off = math.Acos(math.Max(-1, math.Min(1, (-hs*dx-hc*dz)/l)))
		fp, _, _ = q.Ahead(b.pos, dx, dz, look)
	}
	if free < look && !(free >= dc-0.75 && dc < look) {
		vh := top
		for ; vh > 0; vh -= 0.25 {
			// stop on the heading, or turn to the path direction in the room
			// the heading has and then have room to stop along the path
			if stop(vh)+rideMarginM <= free ||
				off > 0.05 && vh*off/omega(vh)+vh*0.1+rideMarginM <= free && stop(vh)+rideMarginM <= fp {
				break
			}
		}
		pathClear := off > 0.05 && fp >= 2*rideMarginM
		if pathClear && vh < 1 {
			vh = 1 // turn away at a walk (the turn is quick standing)
		}
		limit = math.Min(limit, math.Max(0, vh))
	}
	// the ground along the heading: a drop of more than rideDropM from one
	// metre to the next where the navmesh ends too is a ledge (the heading
	// ray alone lets a body at a slow walk past the corner it skipped;
	// a bridge over a ravine is on the navmesh, so it is no ledge); stop
	// short of it
	y0 := b.groundBelow(b.pos[0], b.pos[2])
	for d := 1.0; d <= stop(math.Max(v, 1))+rideMarginM+1; d++ {
		y := b.groundBelow(b.pos[0]-hs*d, b.pos[2]-hc*d)
		if y < y0-rideDropM && free < d+1.5 {
			vd := v
			for ; vd > 0 && stop(vd)+0.75 > d-1; vd -= 0.25 {
			}
			limit = math.Min(limit, math.Max(0, vd))
			break
		}
		y0 = y
	}
	const keys = sim.BtnFwd | sim.BtnBack | sim.BtnLeft | sim.BtnRight
	if limit < 0.5 && v < 1 && off > 0.3 && fp >= 2*rideMarginM {
		// at a stop facing the edge with the path turning away: turn on the
		// spot (the keys turn a standing horse quickly)
		return false
	}
	if limit < 0.5 && v < 1 {
		// nothing ahead to ride on: stand; after a while get off and walk
		in.Buttons &^= keys
		b.stats.Ride.Brakes++
		return false
	}
	if v > limit+0.25 {
		turning := off > 15*math.Pi/180
		if !turning || br.ticks%2 == 0 {
			in.Buttons &^= keys
			b.stats.Ride.Brakes++
		}
	}
	return false
}

// groundBelow is the terrain height at (x, z) (the map's height field).
func (b *Bot) groundBelow(x, z float64) float64 {
	return float64(b.mp.World.HeightAt(float32(x), float32(z)))
}

// rideWorld is the bot's own collision world for rideSafe: the map's
// terrain (shared, read only) with its props and the buildings the bot
// knows. Never the map's World: a server in the same process adds the
// buildings to that one as it runs.
func (br *brain) rideWorld() *sim.World {
	b := br.b
	if br.rideW != nil && br.rideWGen == b.boxGen {
		return br.rideW
	}
	src := b.mp.World
	w := &sim.World{Size: src.Size, Cell: src.Cell, H: src.H, N: src.N}
	bs := make([]sim.Box, 0, len(b.mp.Props)+len(b.boxes))
	for _, pr := range b.mp.Props {
		bs = append(bs, sim.Box{Min: pr.Min, Max: pr.Max, ID: pr.ID})
	}
	w.SetBoxes(append(bs, b.boxes...))
	br.rideW, br.rideWGen = w, b.boxGen
	return w
}
