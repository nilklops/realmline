package combat

import (
	"math"
	"sort"

	"ryoiki/data"
)

// The healer, 祈り手.
//
// An ally skill (data.Skill.Ally) resolves on the caster's own team instead
// of its enemies (alliesOf: living infantry, summoned players and own-team
// dummies, the caster included; never an enemy, a building or a neutral
// pillar) and never goes through hit(): no damage, no overlap window, no
// hitstun, no kill credit. On each ally it reaches (allyApply), in order:
//
//   - Heal: HP back (Engine.heal: the anti-stall scales, capped at max HP;
//     EvHeal with the HP actually restored);
//   - Cleanse: that many harmful statuses end (mass_war.cleanse_ids order;
//     each ends as if it expired, so its immunity starts; 印 is never in
//     the list);
//   - Effects: its statuses on the ally (aegis: its magnitude ×heal_mark_mul
//     on a marked ally).
//
// Shapes: circle — the allies within radius of the caster's feet that its
// eye sees; ground — the allies within radius of the point seen from the
// point lifted, or with Pick only the nearest of them (ID breaks a tie);
// ground with ZoneTicks — that, once at the cast and again every
// ZoneTickMs, ZoneTicks times in all, on whoever stands inside then (the
// point stays; the caster is free; a zone tick still falls after the
// caster's death, like a barrage landing).
//
// Anti-stall (tuning mass_war, healScale): a heal is remembered on its
// target for heal_window_ms with its stream (source, skill); a new heal is
// scaled by max(heal_floor, 1 - heal_stack_cut × n), n the other streams
// that healed the target within the window, and by heal_mark_mul while the
// target carries 印 (mark).
//
// The barrier (status aegis, magnitude = damage still absorbed) takes the
// final amount of a direct hit (after every other rule) before HP does;
// emptied, it ends. A hit it absorbs whole does not stagger. DoT ticks are
// not absorbed.

// healRec is one heal a target received (healScale).
type healRec struct {
	src   uint32
	skill string
	at    int64
}

// alliesOf lists the living actors on src's team that an ally skill may
// reach (src included), sorted by ID.
func (e *Engine) alliesOf(src *Actor) []*Actor {
	var out []*Actor
	for _, a := range e.actors {
		if a.Dead || a.Team != src.Team || a.Team >= TeamNeutral || a.Kind == KindBuilding || len(a.Boxes) > 0 {
			continue
		}
		out = append(out, a)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// allyCast resolves one Active hit of an ally skill (castHit).
func (e *Engine) allyCast(now int64, a *Actor, sk *data.Skill) {
	switch sk.Geometry {
	case "circle":
		for _, t := range e.areaTargets(e.alliesOf(a), vec3{a.X, a.Y, a.Z}, sk.RadiusOrHalfWidthM, e.eye(a)) {
			e.allyApply(now, a, t, sk)
		}
	case "ground":
		c := a.cast.ground
		if sk.ZoneTicks > 0 {
			for i := 1; i < sk.ZoneTicks; i++ {
				e.push(&item{at: now + int64(i*sk.ZoneTickMs), kind: itZone, actor: a.ID, idx: i, skill: sk, pos: c})
			}
		}
		e.allyGround(now, a, sk, c)
	}
}

// allyGround applies an ally ground skill at point c: everyone inside, or
// with Pick the ally nearest c.
func (e *Engine) allyGround(now int64, a *Actor, sk *data.Skill, c vec3) {
	ts := e.areaTargets(e.alliesOf(a), c, sk.RadiusOrHalfWidthM, c.add(vec3{0, e.m.Tuning.CastOriginH, 0}))
	if sk.Pick && len(ts) > 1 {
		best, bd := ts[0], math.Inf(1)
		for _, t := range ts { // ID order: the first of equals wins
			if d := math.Hypot(t.X-c[0], t.Z-c[2]); d < bd {
				best, bd = t, d
			}
		}
		ts = []*Actor{best}
	}
	for _, t := range ts {
		e.allyApply(now, a, t, sk)
	}
}

// zoneItem: a later tick of an ally ground zone (癒しの泉).
func (e *Engine) zoneItem(it *item) {
	src := e.actors[it.actor]
	if src == nil {
		return
	}
	e.allyGround(it.at, src, it.skill, it.pos)
}

// allyApply is sk on one ally t: heal, cleanse, effects.
func (e *Engine) allyApply(now int64, src, t *Actor, sk *data.Skill) {
	if t.Dead {
		return
	}
	if sk.Heal > 0 {
		e.heal(now, src, t, sk.ID, sk.Heal)
	}
	if sk.Cleanse > 0 {
		e.cleanse(now, t, sk.Cleanse)
	}
	mw := e.m.Tuning.MassWar
	for _, ef := range sk.Effects {
		mag := ef.Magnitude
		if ef.StatusID == "aegis" && t.status("mark", now) != nil && mw.HealMarkMul > 0 {
			mag *= mw.HealMarkMul
		}
		e.applyStatus(now, src.ID, t, ef.StatusID, mag)
	}
}

// Heal restores up to amount HP of dst from src's skill (EvHeal), under
// the anti-stall rules; it returns the HP actually restored. Dead or
// building targets get nothing.
func (e *Engine) Heal(nowMs int64, src, dst *Actor, skill string, amount int) int {
	if src == nil || dst == nil {
		return 0
	}
	return e.heal(nowMs, src, dst, skill, amount)
}

func (e *Engine) heal(now int64, src, dst *Actor, skill string, amount int) int {
	if dst.Dead || dst.Kind == KindBuilding || amount <= 0 {
		return 0
	}
	f := e.healScale(now, src.ID, dst, skill)
	n := int(math.Floor(float64(amount)*f + 0.5))
	n = max(0, min(n, dst.MaxHP-dst.HP))
	dst.HP += n
	e.emit(Event{Seq: e.nextSeq(), AtMs: now, Kind: EvHeal, Src: src.ID, Dst: dst.ID, Skill: skill, Amount: n})
	return n
}

// healScale is the anti-stall scale of a heal of (src, skill) on dst now,
// and records it: the other streams that healed dst within heal_window_ms
// cut it (heal_stack_cut each, down to heal_floor); 印 halves it
// (heal_mark_mul).
func (e *Engine) healScale(now int64, src uint32, dst *Actor, skill string) float64 {
	mw := e.m.Tuning.MassWar
	kept := dst.heals[:0]
	others := map[[2]any]bool{}
	for _, h := range dst.heals {
		if now-h.at >= int64(mw.HealWindowMs) {
			continue
		}
		kept = append(kept, h)
		if h.src != src || h.skill != skill {
			others[[2]any{h.src, h.skill}] = true
		}
	}
	dst.heals = append(kept, healRec{src: src, skill: skill, at: now})
	f := 1.0
	if mw.HealStackCut > 0 {
		f = math.Max(mw.HealFloor, 1-mw.HealStackCut*float64(len(others)))
	}
	if mw.HealMarkMul > 0 && dst.status("mark", now) != nil {
		f *= mw.HealMarkMul
	}
	return f
}

// cleanse ends up to n harmful statuses of t, in mass_war.cleanse_ids
// order.
func (e *Engine) cleanse(now int64, t *Actor, n int) {
	for _, id := range e.m.Tuning.MassWar.CleanseIDs {
		if n <= 0 {
			return
		}
		if t.status(id, now) != nil {
			e.endStatus(now, t, id)
			n--
		}
	}
}

// absorb takes amount from dst's barrier (aegis) and returns what is left
// for HP and what the barrier took; an emptied barrier ends.
func (e *Engine) absorb(now int64, dst *Actor, amount int) (left, took int) {
	st := dst.status("aegis", now)
	if st == nil || amount <= 0 {
		return amount, 0
	}
	took = min(amount, int(math.Floor(st.Magnitude+1e-9)))
	st.Magnitude -= float64(took)
	if st.Magnitude < 1 {
		e.endStatus(now, dst, "aegis")
	}
	return amount - took, took
}
