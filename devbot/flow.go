package devbot

import (
	"math"

	"ryoiki/mapdata"
	"ryoiki/sim"
)

// Flow measurements (bot-flow round): how often a bot looks stopped to a
// player. A bot is counted on Active ticks alive and on foot (not
// summoned). A tick is busy when the bot has a reason a watcher sees to
// stand: casting or under crowd control (not free to walk), an enemy within
// its engage reach (engageDist), mining or channelling (a crouch of a
// builder or carrier, a summon channel), or holding a spot a human called
// (ping.go). On the other ticks (free) the bot is stopped when its body
// moved less than flowSlowMps over the last flowWin ticks.
//
// Each stopped tick gets a cause (stopCause): pressing a walk but not
// moving (blocked, by what is under or around the body), the path finder
// waiting (a partial route's end, no route, landing), the unstick stand,
// or standing at its goal, by why the goal did not move on (the
// commander's state in the bot's order).
type FlowStats struct {
	Ticks, Free, Stop int
	// Role-split: front bots (incl. raiders) and the economy (builders,
	// carriers)
	FrontFree, FrontStop int
	// Cause: stopped ticks by cause, front bots; CauseEco the economy's
	Cause, CauseEco [scCount]int
	// Ep: stop episodes (consecutive stopped free ticks) longer than 1.5,
	// 3 and 6 s; EpCause the episodes over 3 s by their main cause
	Ep      [3]int
	EpCause [scCount]int
	// Heat: stopped ticks by flowCellM cell and cause group (0 blocked, 1
	// path, 2 waiting at the goal, 3 other)
	Heat map[[3]int16]int32 `json:"-"`
	// Moving: free ticks with a speed of at least flowSlowMps, and the
	// summed speed of free ticks (mean speed = SpeedSum / Free)
	SpeedSum float64
	// Sprint: ticks the bot held Shift (sprint.go), of Ticks
	Sprint int
}

type stopCause uint8

const (
	scBlockedWater  stopCause = iota // walk pressed, body in water
	scBlockedBridge                  // …on or by a bridge or railing
	scBlockedCliff                   // …at a steep step (> flowCliffM within flowCliffR)
	scBlockedCrowd                   // …bodies pressed against it
	scBlockedOther                   // …none of those
	scNavWait                        // walkTo stands: partial route end, no route, landing
	scUnstick                        // walkTo's stand after repeated stuck episodes
	scGather                         // at its place, the wing gathering
	scWingWait                       // …the wing's anchor waiting for stragglers (cohesion)
	scRegroup                        // …the wing regrouping at the rally
	scRally                          // …falling back: at the rally (crouching for Pw)
	scRaze                           // …the anchor held at an enemy building out of the bot's reach
	scEngageHold                     // …the wing engaged, no enemy within the bot's reach
	scSlotWait                       // …advancing: arrived at its slot before the anchor moved
	scNoOrder                        // …no order (no commander, 5 v 5, economy)
	scTargetGap                      // a target or an enemy chosen, not walking toward it
	scOther                          // not walking, none of the above
	scCount
)

var stopCauseNames = [scCount]string{
	"blocked_water", "blocked_bridge", "blocked_cliff", "blocked_crowd", "blocked_other",
	"nav_wait", "unstick", "gather", "wing_wait", "regroup", "rally", "raze", "engage_hold",
	"slot_wait", "no_order", "target_gap", "other",
}

// StopCauseName is cause k's metric name.
func StopCauseName(k int) string { return stopCauseNames[k] }

// StopCauseGroup: 0 blocked, 1 path, 2 waiting at the goal, 3 other.
func StopCauseGroup(k int) int {
	switch {
	case k <= int(scBlockedOther):
		return 0
	case k <= int(scUnstick):
		return 1
	case k <= int(scNoOrder):
		return 2
	}
	return 3
}

const (
	flowWin     = 15  // ticks: the speed window (0.5 s)
	flowSlowMps = 0.3 // under this a bot is stopped
	flowCellM   = 4.0 // heat map cell
	flowCliffM  = 1.0
	flowCliffR  = 1.5
)

// walkTo's last outcome (nav.mv), for the flow measurement.
const (
	mvNone uint8 = iota
	mvWalk
	mvArrived
	mvUnstick
	mvNavWait
)

type flowState struct {
	ring  [flowWin][2]float64
	n     int
	run   int // ticks of the current stop episode
	runC  [scCount]int
	ready bool
}

// noteFlow counts one tick (Bot.Tick, after the brain).
func (b *Bot) noteFlow(in sim.InputRec) {
	br := &b.br
	f := &br.flow
	if !b.haveSelf || b.dead() || b.phase != "active" || b.summon != "" {
		b.endStop()
		*f = flowState{}
		return
	}
	s := &b.stats.Flow
	s.Ticks++
	p := [2]float64{b.pos[0], b.pos[2]}
	old := f.ring[f.n%flowWin]
	f.ring[f.n%flowWin] = p
	f.n++
	if f.n < flowWin {
		return
	}
	speed := math.Hypot(p[0]-old[0], p[1]-old[1]) / (float64(flowWin) / 30)
	if f.n == flowWin {
		// the first full window: old is the first sample
		speed = math.Hypot(p[0]-f.ring[0][0], p[1]-f.ring[0][1]) / (float64(flowWin-1) / 30)
	}
	if br.flowBusy(in) {
		b.endStop()
		return
	}
	front := b.stats.Role == RoleFront
	s.Free++
	s.SpeedSum += speed
	if front {
		s.FrontFree++
	}
	if speed >= flowSlowMps {
		b.endStop()
		return
	}
	c := br.stopCause(in)
	s.Stop++
	if front {
		s.FrontStop++
	}
	if front {
		s.Cause[c]++
	} else {
		s.CauseEco[c]++
	}
	f.run++
	f.runC[c]++
	if s.Heat == nil {
		s.Heat = map[[3]int16]int32{}
	}
	s.Heat[[3]int16{int16(p[0] / flowCellM), int16(p[1] / flowCellM), int16(StopCauseGroup(int(c)))}]++
}

// endStop closes a stop episode.
func (b *Bot) endStop() {
	f, s := &b.br.flow, &b.stats.Flow
	if f.run == 0 {
		return
	}
	sec := float64(f.run) / 30
	for i, t := range [3]float64{1.5, 3, 6} {
		if sec > t {
			s.Ep[i]++
		}
	}
	if sec > 3 {
		k := 0
		for i, n := range f.runC {
			if n > f.runC[k] {
				k = i
			}
		}
		s.EpCause[k]++
	}
	f.run = 0
	f.runC = [scCount]int{}
}

// flowBusy: the bot has a visible reason to stand this tick.
func (br *brain) flowBusy(in sim.InputRec) bool {
	b := br.b
	if !b.freeToWalk() || br.channel || b.horseFlags&sim.HorseCasting != 0 {
		return true // casting (a horse call too), crowd control, channelling
	}
	if in.Buttons&sim.BtnCrouch != 0 && b.stats.Role != RoleFront {
		return true // mining
	}
	if es := b.enemies(); len(es) > 0 && b.dist(es[0].x, es[0].z) <= br.engageDist() {
		return true
	}
	if p := br.pingNow(); p != nil && !p.heal && b.dist(p.x, p.z) <= 12 {
		return true // holding a spot a human called
	}
	return false
}

// stopCause classifies a stopped free tick.
func (br *brain) stopCause(in sim.InputRec) stopCause {
	const move = sim.BtnFwd | sim.BtnBack | sim.BtnLeft | sim.BtnRight
	if in.Buttons&move != 0 {
		return br.blockedCause()
	}
	n := &br.nav
	fresh := n.mvTick == br.lastAt
	if fresh {
		switch n.mv {
		case mvUnstick:
			return scUnstick
		case mvNavWait:
			return scNavWait
		}
	}
	if br.target != 0 || (fresh && n.mv != mvArrived && br.fmode == fmEngage) {
		return scTargetGap
	}
	if !fresh || n.mv != mvArrived {
		if in.Buttons&sim.BtnCrouch != 0 && br.ord.ok && br.ord.retreat {
			return scRally
		}
		return scOther
	}
	o := &br.ord
	if !o.ok {
		return scNoOrder
	}
	switch {
	case o.retreat || o.st == stFallback:
		return scRally
	case o.st == stGather:
		return scGather
	case o.st == stRegroup:
		return scRegroup
	case o.st == stEngage:
		return scEngageHold
	case o.wait:
		return scWingWait
	case o.raze != 0:
		return scRaze
	}
	return scSlotWait
}

// blockedCause: what holds a bot that presses a walk.
func (br *brain) blockedCause() stopCause {
	b := br.b
	mp := b.mp
	if mp == nil {
		return scBlockedOther
	}
	x, z := b.pos[0], b.pos[2]
	if i, j := mp.GridOf(x, z); mp.Masks.Water.Has(i, j) {
		return scBlockedWater
	}
	bridge := false
	mp.PropsIn(x-2, z-2, x+2, z+2, func(p *mapdata.Prop) bool {
		if (p.Kind == "bridge" || p.Kind == "railing") && float64(p.Min[0])-2 < x && float64(p.Max[0])+2 > x && float64(p.Min[2])-2 < z && float64(p.Max[2])+2 > z {
			bridge = true
			return false
		}
		return true
	})
	if bridge {
		return scBlockedBridge
	}
	h0 := float64(mp.World.HeightAt(float32(x), float32(z)))
	for k := 0; k < 8; k++ {
		a := float64(k) * math.Pi / 4
		h := float64(mp.World.HeightAt(float32(x+flowCliffR*math.Cos(a)), float32(z+flowCliffR*math.Sin(a))))
		if math.Abs(h-h0) > flowCliffM {
			return scBlockedCliff
		}
	}
	near := 0
	for _, e := range b.ents {
		if e.id != b.id && isPlayerKind(e.kind) && e.state != StateDead && math.Abs(e.x-x) < 1.1 && math.Abs(e.z-z) < 1.1 {
			near++
		}
	}
	if near >= 2 {
		return scBlockedCrowd
	}
	return scBlockedOther
}
