package main

import (
	"maps"
	"math"

	"ryoiki/combat"
	"ryoiki/data"
	"ryoiki/sim"
)

// Horses.
//
// Every player (wars and -practice) has a horse
// with the gear of its ticket (starters without one). The mount key
// (sim.BtnMount, pressed on foot) starts the mount cast when the player is
// alive, on foot, on the ground, idle, not summoned and has neither been
// hit nor attacked for combat_lock_ms, and the horse is not down. The cast
// roots the player (Mods) for the gear's cast time; a direct hit, a skill
// press, a second mount press, death, a summon, a build or an item cuts it
// off. When it completes the body is mounted (sim.Body.Mount) and the
// snapshot carries it; sim moves the horse from then on.
//
// Getting off: sim does it on a press of Mount, Cast or Crouch (mining);
// the server on death, a summon, a build or an item, and when the horse
// falls. After getting off, casts are refused for dismount_cast_lock_ms.
//
// Damage: while mounted the horse takes the HP damage (combat.Actor.Mounted
// and HorseHP; no hitstun). At 0 it falls (combat.EvHorseDown): the rider is
// thrown off into the Down state for thrown_stagger_ms and the horse cannot
// be summoned for fall_cooldown_ms. A horse that is not ridden heals
// regen_share_per_s of its max HP per second (also while down, so it comes
// back about full).

// horseState is a player's horse (entity.horse; nil: no horses here).
type horseState struct {
	set       map[string]string // slot → gear id (full set)
	num       data.HorseNumbers
	ride      sim.RideMods
	castStart int64   // > 0: the mount cast runs since then
	castUntil int64   // ... and completes then
	downUntil int64   // > now: fallen, not summonable
	offAt     int64   // when the rider last got off (cast lock)
	combatAt  int64   // last direct hit taken or skill cast (combat lock); math.MinInt64/2 none
	regen     float64 // fractional HP healed, carried over between ticks

	// metrics (mapwars, tests)
	mounts, falls, rideTicks int
}

// horseMsg tells the players who see the rider what its horse does:
// ev "cast" (mount cast started, until untilMs), "on" (mounted), "off" (got
// off: why = "self" | "death" | "action"), "cancel" (cast cut off: why
// "hit" | "self" | "action" | "death"), "down" (fell: src hit it), and to the
// player alone "fail" (why: "combat" | "down" | "busy" | "air" | "summoned"
// | "dead").
type horseMsg struct {
	T       string `json:"t"`
	ID      uint32 `json:"id"`
	Ev      string `json:"ev"`
	Why     string `json:"why,omitempty"`
	UntilMs int64  `json:"untilMs,omitempty"`
	Src     uint32 `json:"src,omitempty"`
}

// horseInfo is the welcome's horse: the gear set and its effective numbers
// (Ride* are the sim.Mods.Ride the client predicts with).
type horseInfo struct {
	Set          map[string]string `json:"set"`
	RideSpeed    float32           `json:"rideSpeed"`
	RideAccel    float32           `json:"rideAccel"`
	RideTurn     float32           `json:"rideTurn"`
	MaxHP        int               `json:"maxHp"`
	CastMs       int64             `json:"castMs"`
	CooldownMs   int64             `json:"cooldownMs"`
	CombatLockMs int64             `json:"combatLockMs"`
}

// newHorse builds the horse of a gear set (ticket; nil = starters).
func (g *Game) newHorse(gear map[string]string) *horseState {
	set := g.m.HorseSet(gear)
	n := g.m.HorseFor(set)
	return &horseState{set: set, num: n, combatAt: math.MinInt64 / 2,
		ride: sim.RideMods{Speed: float32(n.SpeedMul), Accel: float32(n.AccelMul), Turn: float32(n.TurnMul)}}
}

// attachHorse gives a newly joined player its horse at full HP.
func (g *Game) attachHorse(e *entity, gear map[string]string) {
	if !e.isPlayer() {
		return
	}
	e.horse = g.newHorse(gear)
	e.actor.HorseHP = e.horse.num.MaxHP
}

func (g *Game) horseWelcome(gear map[string]string) *horseInfo {
	h := g.newHorse(gear)
	t := &g.m.Tuning.Horse
	return &horseInfo{Set: maps.Clone(h.set), RideSpeed: h.ride.Speed, RideAccel: h.ride.Accel, RideTurn: h.ride.Turn,
		MaxHP: h.num.MaxHP, CastMs: h.num.MountCastMs, CooldownMs: t.FallCooldownMs, CombatLockMs: t.CombatLockMs}
}

func (g *Game) horseSay(e *entity, ev, why string, until int64, src uint32) {
	g.broadcastAbout(horseMsg{T: "horse", ID: e.id, Ev: ev, Why: why, UntilMs: until, Src: src}, g.actorPt(e.id))
}

// horseCasting reports a running mount cast.
func (h *horseState) casting() bool { return h != nil && h.castStart > 0 }

// horseFailReason is why e cannot start a mount cast now ("" = it can).
func (g *Game) horseFailReason(e *entity, now int64) string {
	h, a := e.horse, e.actor
	switch {
	case a.Dead:
		return "dead"
	case e.summon != nil:
		return "summoned"
	case now < h.downUntil:
		return "down"
	case now-h.combatAt < g.m.Tuning.Horse.CombatLockMs:
		return "combat"
	case !e.body.OnGround:
		return "air"
	case a.State != combat.Idle || g.itemLocked(e, now) || e.body.Stepping():
		return "busy"
	}
	return ""
}

// horsePress handles a press of the mount key on foot (applyInput, before
// sim.Step): start the cast, or cut a running one off.
func (g *Game) horsePress(e *entity, now int64) {
	h := e.horse
	if h.casting() {
		g.horseCancel(e, "self")
		return
	}
	if why := g.horseFailReason(e, now); why != "" {
		g.send(e, horseMsg{T: "horse", ID: e.id, Ev: "fail", Why: why, UntilMs: h.failUntil(g, why)})
		return
	}
	h.castStart, h.castUntil = now, now+h.num.MountCastMs
	g.horseSay(e, "cast", "", h.castUntil, 0)
}

// failUntil: when a refused mount could work (the cooldown or combat lock end).
func (h *horseState) failUntil(g *Game, why string) int64 {
	switch why {
	case "down":
		return h.downUntil
	case "combat":
		return h.combatAt + g.m.Tuning.Horse.CombatLockMs
	}
	return 0
}

// horseCancel cuts a running mount cast off.
func (g *Game) horseCancel(e *entity, why string) {
	if h := e.horse; h.casting() {
		h.castStart, h.castUntil = 0, 0
		g.horseSay(e, "cancel", why, 0, 0)
	}
}

// horseOff puts a mounted rider on foot (the server's reasons; sim's own
// get-off is noticed in applyInput) and cuts a mount cast off.
func (g *Game) horseOff(e *entity, now int64, why string) {
	if e.horse == nil {
		return
	}
	g.horseCancel(e, why)
	if e.body.Mounted {
		e.body.Dismount()
		e.actor.Mounted = false
		e.horse.offAt = now
		g.horseSay(e, "off", why, 0, 0)
	}
}

// horseCombat marks e in combat (a direct hit taken or a skill cast).
func (g *Game) horseCombat(e *entity, now int64) {
	if e != nil && e.horse != nil {
		e.horse.combatAt = now
	}
}

// horseHit: a direct hit on e cuts its mount cast off and starts the combat lock.
func (g *Game) horseHit(e *entity, ev *combat.Event, now int64) {
	if e == nil || e.horse == nil || ev.Status != "" {
		return
	}
	g.horseCombat(e, now)
	g.horseCancel(e, "hit")
}

// horseDown: e's horse fell (EvHorseDown): the rider is thrown off.
func (g *Game) horseDown(e *entity, src uint32, now int64) {
	h := e.horse
	if h == nil {
		return
	}
	t := &g.m.Tuning.Horse
	e.body.Dismount()
	e.actor.Mounted, e.actor.HorseHP = false, 0
	h.offAt, h.downUntil, h.regen = now, now+t.FallCooldownMs, 0
	h.falls++
	g.eng.ForceState(now, e.actor, combat.Down, int(t.ThrownStaggerMs))
	g.horseSay(e, "down", "", h.downUntil, src)
}

// horseTick runs once per tick after the inputs: completes mount casts,
// heals horses that are not ridden.
func (g *Game) horseTick(now int64) {
	t := &g.m.Tuning.Horse
	for _, e := range g.order {
		h := e.horse
		if h == nil {
			continue
		}
		a := e.actor
		if a.Dead {
			if h.casting() {
				g.horseCancel(e, "death")
			}
		} else if h.casting() && now >= h.castUntil {
			h.castStart, h.castUntil = 0, 0
			e.body.Mount(e.body.Yaw)
			a.Mounted = true
			h.mounts++
			g.horseSay(e, "on", "", 0, 0)
		}
		if e.body.Mounted {
			h.rideTicks++
			continue
		}
		if a.HorseHP < h.num.MaxHP {
			h.regen += float64(h.num.MaxHP) * t.RegenSharePerS / float64(g.hz)
			if n := int(h.regen); n > 0 {
				h.regen -= float64(n)
				a.HorseHP = min(h.num.MaxHP, a.HorseHP+n)
			}
		}
	}
}

// horseMods adds the horse to e's movement mods: rooted during the mount
// cast, the gear's ride multipliers, no steps while mounted.
func (g *Game) horseMods(e *entity, m *sim.Mods) {
	h := e.horse
	if h == nil {
		return
	}
	m.Ride = h.ride
	if h.casting() {
		m.Rooted, m.NoStep = true, true
	}
	if e.body.Mounted {
		m.NoStep = true
	}
}

// horseCastLocked: casts are refused right after getting off.
func (g *Game) horseCastLocked(e *entity, now int64) bool {
	h := e.horse
	return h != nil && h.offAt > 0 && now-h.offAt < g.m.Tuning.Horse.DismountCastLockMs
}

// horseSelf fills the snapshot's horse fields.
func (g *Game) horseSelf(e *entity, s *sim.SnapSelf) {
	h := e.horse
	if h == nil {
		return
	}
	s.HorseHP, s.HorseMaxHP = u16(e.actor.HorseHP), u16(h.num.MaxHP)
	var left int64
	switch {
	case h.casting():
		s.HorseFlags |= sim.HorseCasting
		left = h.castUntil - g.nowMs
	case g.nowMs < h.downUntil:
		s.HorseFlags |= sim.HorseDown
		left = h.downUntil - g.nowMs
	}
	s.HorseWait = uint16(max(0, min(65535, (left+99)/100)))
}
