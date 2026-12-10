package devbot

import (
	"math"

	"ryoiki/sim"
)

// Keeping on the move (bot-flow round). A player who reached the place he
// meant to be does not freeze there: he follows the group as it walks on,
// shifts his feet, takes a step aside and looks at the enemy. Bots stood
// dead still at their place whenever it did not move (an army waiting for
// stragglers, a line in contact with no enemy in reach, a rally, a lull),
// and on a slowly moving place they walked a step at full speed and stood
// again. From a player's eye they looked stopped part-way.
//
// keepMoving is the shared layer every hold uses once the bot is at its
// place (holdPlace, from holdBand: the band, a formation slot, the regroup
// rally, a lull; also the end of a partial route, where the place cannot be
// reached):
//
//   - follow: the place's own velocity (from its last samples) is matched
//     and the gap to it closed (arrive steering: speed = place speed + gain
//     × gap), so a bot walks along with a marching or creeping line at
//     its pace instead of stop-and-go;
//   - loiter: with the place still, the bot shifts round it at a slow
//     shuffle (loiterMps) between offsets about loiterR off (in the line's
//     frame: a little more sideways than forward or back), a short pause
//     after each, the offsets going one way round, so consecutive steps
//     never double back (the first continues the way the bot came in);
//     the centre is the walking goal, which follows the place only once it
//     moved goalMoveM (no tug back and forth by a drifting place);
//   - pace: the body only walks at full speed, so slower walks are pulse
//     width modulated: the share of ticks a walk is pressed (quiet ticks
//     of the think throttle step it too: quietIdle);
//   - the walk is a direction, re-expressed relative to the facing the
//     caller chose (the enemy watched, the front), so the bot side-steps
//     and steps back while it keeps its eyes on the enemy; the move guard
//     (guard.go) keeps it on the navmesh.
//
// The draws come from the bot's own small generator (not Bot.rand), so the
// rest of the brain's draws stay as they were.
type idleState struct {
	on        bool       // at the place: keepMoving drives the walk
	place     [2]float64 // the last place sample
	placeAt   int        // and its brain tick
	vel       [2]float64 // the place's velocity (m/s), smoothed
	off       [2]float64 // the loiter offset in the line's frame (side, depth)
	haveOff   bool
	offUntil  int // give up an offset not reached by then
	pauseTo   int // stand until then (after reaching an offset)
	ang       float64
	turn      float64 // +1 / -1: the way round the offsets go
	acc       float64 // pace modulation accumulator (ticks of walk owed)
	dither    float64 // sector error diffusion (as faceWalking's)
	stuckFrom int     // the bot pressed a walk without moving since
	stuckPos  [2]float64
	seenAt    int // the last brain tick holdPlace ran
	// keepMoving's choice at its last thought (brain tick `thought`): the
	// target, the pace (m/s; 0 stand) and whether it follows the place
	tgt     [2]float64
	spd     float64
	follow  bool
	thought int
	rng     uint64
}

// Steering constants (bot behaviour).
const (
	idleKeepM     = 3.5 // keepMoving keeps the place while within this of it (beyond: walkGoal's path)
	followMinMps  = 0.8 // a place moving at least this fast is followed (slower: loiter round it)
	followLeadS   = 0.3 // the bot aims this far ahead of the moving place
	followGain    = 1.2 // m/s per metre of gap
	followMaxJump = 6.0 // a place that jumps this far between samples is not moving, it was moved
	velSmooth     = 0.2 // velocity smoothing per sample (an anchor stepping to and fro averages out)
	loiterR       = 1.4 // loiter offsets about this far from the place
	loiterDepth   = 0.8 // depth offsets are this share of the side ones
	loiterMps     = 0.9 // loiter pace (a slow shuffle)
	loiterPauseLo = 10  // ticks of pause after an offset is reached…
	loiterPauseHi = 38  // …up to this
	idleStuckT    = 30  // pressing a walk this long without 0.3 m of progress: back to the path walk
)

func (s *idleState) rand() float64 {
	s.rng += 0x9E3779B97F4A7C15
	z := s.rng
	z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9
	z = (z ^ (z >> 27)) * 0x94D049BB133111EB
	z ^= z >> 31
	return float64(z>>11) / (1 << 53)
}

// idleReset leaves the place (a walk elsewhere, death, a phase change).
func (br *brain) idleReset() {
	s := &br.idle
	rng, turn, ang := s.rng, s.turn, s.ang
	*s = idleState{rng: rng, turn: turn, ang: ang}
}

// samplePlace updates the place's velocity from its sample this thought.
func (s *idleState) samplePlace(p [2]float64, tick int) {
	if s.placeAt == 0 || tick-s.placeAt > 30 {
		s.place, s.placeAt, s.vel = p, tick, [2]float64{}
		return
	}
	dt := float64(tick-s.placeAt) / 30
	if dt <= 0 {
		return
	}
	d := [2]float64{p[0] - s.place[0], p[1] - s.place[1]}
	v := [2]float64{d[0] / dt, d[1] / dt}
	if math.Hypot(d[0], d[1]) > followMaxJump {
		v = [2]float64{}
	}
	s.vel[0] += (v[0] - s.vel[0]) * velSmooth
	s.vel[1] += (v[1] - s.vel[1]) * velSmooth
	s.place, s.placeAt = p, tick
}

// holdPlace walks the bot to place (walkGoal within arrive) and, there,
// keeps it moving round it (keepMoving) facing face. It reports whether the
// bot is at its place.
func (br *brain) holdPlace(place [2]float64, arrive float64, face func() float32, in *sim.InputRec) bool {
	b, s := br.b, &br.idle
	if s.rng == 0 {
		s.rng = uint64(b.cfg.Index)*0x9E3779B97F4A7C15 ^ b.cfg.Seed*0xD1B54A32D192ED03 ^ 0x5DEECE66D
		s.turn = 1
		if s.rand() < 0.5 {
			s.turn = -1
		}
		s.ang = s.rand() * 2 * math.Pi
	}
	if br.ticks-s.seenAt > 8 {
		s.on, s.placeAt = false, 0 // it did something else meanwhile
	}
	s.seenAt = br.ticks
	s.samplePlace(place, br.ticks)
	if s.on && br.ticks >= br.unstickUntil {
		// the loiter centre is the walking goal, which follows the place
		// only once it moved goalMoveM (small shifts of the place, a front
		// estimate drifting, a squad anchor stepping to and fro, do not
		// pull the bot back and forth)
		br.trackGoal(place)
		if math.Hypot(s.vel[0], s.vel[1]) >= followMinMps {
			br.goal = place // following: the goal goes with the place
		}
	}
	if s.on && b.dist(br.goal[0], br.goal[1]) <= idleKeepM && br.ticks >= br.unstickUntil {
		in.Yaw = face()
		if br.keepMoving(place, br.goal, arrive, in) {
			n := &br.nav
			n.mv, n.mvTick, n.lastMove = mvArrived, br.ticks, br.ticks
			return true
		}
		// blocked on the straight walk: the path walk takes over
	}
	if br.walkGoal(place, arrive, in) {
		if !s.on {
			s.on, s.haveOff, s.pauseTo, s.stuckFrom = true, false, 0, 0
			s.ang = br.arrivalAngle(br.goal)
		}
		in.Yaw = face()
		br.keepMoving(place, br.goal, arrive, in)
		return true
	}
	n := &br.nav
	if n.mv == mvNavWait && n.mvTick == br.ticks && n.w != nil && n.w.Partial() {
		// at the end of a partial route (the place cannot be reached from
		// here): that end is the place for now
		end := n.waitAt
		in.Yaw = face()
		br.keepMoving(end, end, 1.5, in)
		return false
	}
	s.on = false
	return false
}

// arrivalAngle is the loiter angle (keepMoving's frame round centre) the
// first offset continues from: the way the bot came in over the last half
// second (no turn back at arrival), or where it stands off centre.
func (br *brain) arrivalAngle(centre [2]float64) float64 {
	b, f := br.b, &br.flow
	u, v, _ := br.axis()
	w := [2]float64{b.pos[0] - centre[0], b.pos[2] - centre[1]}
	if f.n >= flowWin {
		old, now := f.ring[f.n%flowWin], f.ring[(f.n-1)%flowWin]
		if d := [2]float64{now[0] - old[0], now[1] - old[1]}; math.Hypot(d[0], d[1]) > 0.3 {
			w = d
		}
	}
	if math.Hypot(w[0], w[1]) < 1e-6 {
		return br.idle.ang
	}
	// the first offset is one step on from this angle
	return math.Atan2(-dot(w, u)/loiterDepth, dot(w, v)) - br.idle.turn*55*math.Pi/180
}

// keepMoving steers along with place when it moves, else round centre (see
// idleState); false: the straight walk is blocked (the caller walks the
// path instead). It picks the target and the pace at a thought; idleStep
// walks it tick by tick (quiet ticks too: quietIdle).
func (br *brain) keepMoving(place, centre [2]float64, arrive float64, in *sim.InputRec) bool {
	b, s := br.b, &br.idle
	const walk = sim.BtnFwd | sim.BtnBack | sim.BtnLeft | sim.BtnRight
	in.Buttons &^= walk
	pos := [2]float64{b.pos[0], b.pos[2]}
	sp := math.Hypot(s.vel[0], s.vel[1])
	u, v, _ := br.axis()
	s.thought, s.spd, s.follow = br.ticks, 0, false
	if sp >= followMinMps {
		// follow the moving place
		s.haveOff = false
		s.tgt = [2]float64{place[0] + s.vel[0]*followLeadS, place[1] + s.vel[1]*followLeadS}
		gap := math.Hypot(s.tgt[0]-pos[0], s.tgt[1]-pos[1])
		s.spd = math.Min(br.walkSpeed(), sp+followGain*gap)
		if gap < 0.15 {
			s.spd = sp
		}
		s.follow = true
	} else {
		if br.ticks < s.pauseTo {
			s.stuckFrom = 0
			return true
		}
		if !s.haveOff {
			// one way round a circle: consecutive steps turn by 40-75°,
			// never back on themselves
			s.ang += s.turn * (40 + 35*s.rand()) * math.Pi / 180
			k := loiterR * (0.85 + 0.3*s.rand())
			s.off = [2]float64{k * math.Cos(s.ang), k * loiterDepth * math.Sin(s.ang)}
			s.haveOff, s.offUntil = true, br.ticks+90
		}
		s.tgt = [2]float64{centre[0] + v[0]*s.off[0] - u[0]*s.off[1], centre[1] + v[1]*s.off[0] - u[1]*s.off[1]}
		s.spd = loiterMps
	}
	return br.idleStep(in)
}

// idleStep walks one tick toward the target keepMoving chose: pace by
// pulse width (a walk pressed on the ticks the owed walk reaches half a
// tick), a loiter offset reached starts a pause; false: blocked.
func (br *brain) idleStep(in *sim.InputRec) bool {
	b, s := br.b, &br.idle
	pos := [2]float64{b.pos[0], b.pos[2]}
	tgt := s.tgt
	if s.follow {
		dt := float64(br.ticks-s.thought) / 30
		tgt = [2]float64{tgt[0] + s.vel[0]*dt, tgt[1] + s.vel[1]*dt}
	}
	dx, dz := tgt[0]-pos[0], tgt[1]-pos[1]
	if !s.follow && s.haveOff && (math.Hypot(dx, dz) < 0.3 || br.ticks > s.offUntil) {
		s.haveOff, s.spd = false, 0
		s.pauseTo = br.ticks + loiterPauseLo + int(s.rand()*float64(loiterPauseHi-loiterPauseLo))
		s.stuckFrom = 0
		return true
	}
	if s.spd <= 0 || math.Hypot(dx, dz) < 0.05 {
		return true
	}
	if s.follow && dx*s.vel[0]+dz*s.vel[1] < 0 {
		// ahead of a place that slows down: let it come up rather than
		// turn back to it
		s.stuckFrom = 0
		return true
	}
	s.acc += s.spd / br.walkSpeed()
	if s.acc < 0.5 {
		s.stuckFrom = 0
		return true
	}
	s.acc = math.Max(-1, s.acc-1)
	// blocked: pressing a walk without progress
	if s.stuckFrom == 0 || math.Hypot(pos[0]-s.stuckPos[0], pos[1]-s.stuckPos[1]) > 0.3 {
		s.stuckFrom, s.stuckPos = br.ticks, pos
	} else if br.ticks-s.stuckFrom > idleStuckT {
		s.on, s.stuckFrom = false, 0
		return false
	}
	in.Buttons |= br.walkRelative(dx, dz, float64(in.Yaw))
	return true
}

// quietIdle walks a quiet tick of a bot keeping moving at its place (the
// last thought's keepMoving): the pace and the stop at a loiter offset
// need every tick (a repeated walk overshot by a metre at 5 Hz).
func (br *brain) quietIdle(in *sim.InputRec) {
	s := &br.idle
	if !s.on || s.thought != br.lastAt || br.b.mounted {
		return
	}
	const walk = sim.BtnFwd | sim.BtnBack | sim.BtnLeft | sim.BtnRight
	in.Buttons &^= walk
	if br.idleStep(in) {
		br.moveGuard(in)
	}
}

// walkSpeed is the body's walk speed (m/s; the map's sim params).
func (br *brain) walkSpeed() float64 {
	if mp := br.b.mp; mp != nil && mp.Params() != nil && mp.Params().Speed > 0 {
		return float64(mp.Params().Speed)
	}
	return 6.5
}

// walkRelative is the walk buttons that move the body toward (dx, dz)
// while it faces yaw: the nearest of the 8 directions, alternating between
// the two either side with error diffusion (as faceWalking).
func (br *brain) walkRelative(dx, dz, yaw float64) uint16 {
	s := &br.idle
	sn, c := math.Sincos(yaw)
	f, r := -dx*sn-dz*c, dx*c-dz*sn
	k := math.Atan2(r, f) / (math.Pi / 4)
	if k < 0 {
		k += 8
	}
	lo := math.Floor(k)
	s.dither += k - lo
	sec := int(lo)
	if s.dither >= 1 {
		s.dither--
		sec++
	}
	return sectorBtns[sec%8]
}
