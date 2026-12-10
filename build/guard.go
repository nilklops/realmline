package build

import (
	"math"

	"ryoiki/combat"
	"ryoiki/sim"
)

// guardShot fires a completed guard tower when its time has come (GDD §4.3,
// config guard_tower_*): shots are attempted at DoneAtMs + k·interval
// (k >= 1, integer ms), each on the first Tick with nowMs >= that time; a
// time with no target passes (the next attempt is one interval later).
//
// Target: the nearest living enemy infantry/dummy actor (buildings are
// never targeted) using combat's box-actor area convention: horizontal
// distance between the tower centre and the target's centre <=
// guard_tower_range_m, the target's feet within hit_vertical_reach_m of the
// tower box's height span [Box.Min.Y, Box.Max.Y] (combat boxesInArea), and
// a clear line of sight (Engine.CanSeeFrom) from the tower top: (X,
// Box.Max.Y − cast_origin_h, Z); the tower's own box does not block.
// Stealthed actors are skipped. Ties on distance go to the lower actor ID.
//
// The shot is combat.Engine.ApplyTowerHit with guard_tower_damage: it
// obeys the 180 ms overlap window and invulnerability, gives kill credit,
// and causes no hitstun and no snare break. Its EvHit/EvKill come out of
// the next Engine.Tick; the Site reports EvTowerShot.
func (s *Site) guardShot(now int64, b *Building) {
	if now < b.nextShotMs {
		return
	}
	for b.nextShotMs <= now {
		b.nextShotMs += s.guardMs
	}
	from := [3]float64{b.X, float64(b.Box.Max[1]) - s.m.Tuning.CastOriginH, b.Z}
	var best *combat.Actor
	bestD := math.Inf(1)
	for _, a := range s.eng.Actors() {
		if a.Dead || a.Kind == combat.KindBuilding || int(a.Team) == b.Team || a.Status("stealth", now) != nil {
			continue
		}
		d := math.Hypot(a.X-b.X, a.Z-b.Z)
		if d > s.guardR+eps || vertGap(&b.Box, a.Y) > s.reach+eps || d >= bestD {
			continue
		}
		if !s.eng.CanSeeFrom(from, b.Actor, a) {
			continue
		}
		best, bestD = a, d
	}
	if best == nil {
		return
	}
	ev, ok := s.eng.ApplyTowerHit(now, b.Actor, best, s.guardDmg)
	s.emit(Event{Kind: EvTowerShot, AtMs: now, Building: b.ID, Type: b.Type, Team: b.Team,
		Src: b.ID, Dst: best.ID, Amount: int64(ev.Amount), Hit: ok && ev.Kind == combat.EvHit})
}

// vertGap is how far y lies outside the box's [Min.Y, Max.Y] span.
func vertGap(bx *sim.Box, y float64) float64 {
	return math.Max(0, math.Max(float64(bx.Min[1])-y, y-float64(bx.Max[1])))
}
