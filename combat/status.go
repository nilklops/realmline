package combat

import (
	"math"
	"slices"

	"ryoiki/data"
	"ryoiki/sim"
)

// Status effects (GDD §5.5, §5.6; master "statuses"; the 2026-12-08
// mass-war set of 15). Generic rules for every status:
//
//   - duration_ms from the master; magnitude from the skill effect. A
//     magnitude of 0 is replaced by tuning status_default_magnitude[id]
//     when that key exists.
//   - stack_rule reject: refused while active. refresh: duration restarts,
//     magnitude replaced. stronger: a larger magnitude replaces it (and
//     restarts the duration), an equal one only restarts the duration, a
//     smaller one is refused. stack: each application adds
//     max(1, round(magnitude)) stacks to the magnitude (a fresh one starts
//     at that count) and restarts the duration.
//   - Immunity: when a status ends (expiry, a snare broken by a melee hit,
//     a knockdown replaced by stun) the same status is refused for
//     immunity_after_ms.
//   - Buildings take no statuses. Death and respawn clear statuses and
//     immunities.
//
// Specific behaviour:
//
//   - stun (崩れ, 1.2 s, immune 8 s after): State Stun for the duration
//     (cancels a cast), rooted. Hard CC never chains (reject + immunity).
//     Stun has priority over knockdown: a knockdown is refused while
//     stunned; a stun replaces a knockdown.
//   - knockdown (転倒): State Down (invulnerable to direct attacks), rooted.
//   - snare (縛り, 2.5 s): rooted, can still act; ended by an accepted hit
//     with positive damage from a melee skill (cone, circle, dash, donut,
//     quake), not by bolts, lines, ground or arc spells, tower shots, DoT
//     or static arcs.
//   - slow (鈍り): Mods.SpeedMul = 1 - magnitude.
//   - burn (焦げ)/poison (毒): separate slots; every config dot_tick_ms from
//     the application, magnitude damage via ApplyDoT (stops at HP 1, no
//     kill, no overlap). Ticks fall at start + k*dot_tick_ms while that is
//     <= the end time (burn 9000 ms: 3 ticks).
//   - disarm (封, 4 s, immune 12 s after): Cast refuses (ErrState) every
//     skill but the basic attack (basic_*).
//   - poise (踏ん張り): no normal hitstun (§5.5).
//   - stealth (影): ended when its owner starts any cast (except the skill
//     that grants it) or takes an accepted hit. The first damaging skill
//     hit of the cast that ended it applies mark (印) to its target.
//   - summon_resist: while active, the statuses in tuning
//     summon_resist_blocks are refused (no immunity starts, no event).
//   - chill (冷え, stack): when its stacks reach tuning
//     mass_war.chill_stacks (3) it ends (EvStatusOff) and snare is applied
//     from the same source (snare's own rules: immunity, summon_resist).
//   - static (痺れ, reject): the next accepted skill hit with positive
//     damage on its holder ends it and arcs to up to mass_war.static_arc_n
//     (2) living allies of the holder (enemies of the attacker) within
//     static_arc_m (4 m) of it, nearest first, each a fixed hit (no
//     hitstun, no statuses, overlap window and invulnerability apply) of
//     static_arc_mul (50 %) of that hit's amount; EvHit Skill
//     "static_arc". An arc never sets off another static. It goes off
//     even when the hit kills the holder.
//   - mark (印): a skill hit on its holder deals ×(1+magnitude) (massMul).
//   - brace (盾構え): front bolts and lines stop, other front blows are
//     softened, no stagger (hit; tuning mass_war).
//   - rally (昂り): its holder's skill hits deal ×(1+magnitude), infantry
//     allies of an infantry holder within rally_aura_m ×(1+magnitude/2).
//   - aegis (加護, stronger): a barrier; magnitude = the damage it still
//     absorbs from direct hits (heal.go).
//   - haste (追い風): Mods.SpeedMul ×(1 + magnitude).

// ApplyStatus applies status id with magnitude mag to dst at nowMs (no
// source: DoT ticks credit nobody). It returns false when refused.
func (e *Engine) ApplyStatus(nowMs int64, dst *Actor, id string, mag float64) bool {
	return e.applyStatus(nowMs, 0, dst, id, mag)
}

func (e *Engine) applyStatus(now int64, src uint32, dst *Actor, id string, mag float64) bool {
	def := e.m.Statuses[id]
	if def == nil || dst == nil || dst.Dead || dst.Kind == KindBuilding {
		return false
	}
	if dst.status("summon_resist", now) != nil && slices.Contains(e.m.Tuning.SummonResistBlocks, id) {
		return false
	}
	if dst.Statuses == nil {
		dst.Statuses = map[string]*StatusInst{}
	}
	if mag == 0 {
		if v, ok := e.m.Tuning.StatusDefaultMagnitude[id]; ok {
			mag = v
		}
	}
	// A status past its end whose end item has not run yet (direct call
	// between ticks) ends now at its own end time, starting its immunity.
	if st := dst.Statuses[id]; st != nil && st.UntilMs <= now {
		e.endStatusAt(st.UntilMs, now, dst, id)
	}
	if now < dst.immune[id] {
		return false
	}
	if id == "knockdown" && dst.status("stun", now) != nil {
		return false
	}
	dur := int64(def.DurationMs)
	if def.StackRule == "stack" {
		mag = max(1, math.Floor(mag+0.5))
	}
	if cur := dst.Statuses[id]; cur != nil {
		switch def.StackRule {
		case "stack":
			cur.Magnitude += mag
		case "refresh":
			cur.Magnitude = mag
		case "stronger":
			if mag < cur.Magnitude {
				return false
			}
			cur.Magnitude = mag
		default: // reject
			return false
		}
		cur.Src = src
		e.setUntil(dst, cur, now+dur)
		e.emit(Event{Seq: e.nextSeq(), AtMs: now, Kind: EvStatusOn, Src: src, Dst: dst.ID, Status: id, Refresh: true})
		e.chillTurn(now, src, dst, cur)
		return true
	}
	if id == "stun" && dst.Statuses["knockdown"] != nil {
		e.endStatus(now, dst, "knockdown")
	}
	st := &StatusInst{ID: id, Src: src, Magnitude: mag}
	dst.Statuses[id] = st
	e.setUntil(dst, st, now+dur)
	if iv := e.tickInterval(def, id); iv > 0 {
		st.dotGen = e.nextGen()
		st.NextTickMs = now + iv
		e.push(&item{at: st.NextTickMs, kind: itDot, actor: dst.ID, gen: st.dotGen, status: id})
	}
	e.emit(Event{Seq: e.nextSeq(), AtMs: now, Kind: EvStatusOn, Src: src, Dst: dst.ID, Status: id})
	switch id {
	case "stun":
		e.ForceState(now, dst, Stun, def.DurationMs)
	case "knockdown":
		e.ForceState(now, dst, Down, def.DurationMs)
	}
	e.chillTurn(now, src, dst, st)
	return true
}

// chillTurn: a chill that reached mass_war.chill_stacks ends and becomes
// snare (from the same source).
func (e *Engine) chillTurn(now int64, src uint32, dst *Actor, st *StatusInst) {
	if st.ID != "chill" || st.Magnitude < float64(e.m.Tuning.MassWar.ChillStacks) {
		return
	}
	e.endStatus(now, dst, "chill")
	e.applyStatus(now, src, dst, "snare", 0)
}

// tickInterval is the tick spacing of a ticking status (burn/poison), 0 for
// any other.
func (e *Engine) tickInterval(def *data.Status, id string) int64 {
	if def.Category == "dot" {
		return int64(e.cfg.DotTickMS)
	}
	return 0
}

// setUntil (re)schedules the status end.
func (e *Engine) setUntil(a *Actor, st *StatusInst, until int64) {
	st.UntilMs = until
	st.gen = e.nextGen()
	e.push(&item{at: until, kind: itStatusEnd, actor: a.ID, gen: st.gen, status: st.ID})
}

// endStatus removes status id from a at now and starts its immunity.
func (e *Engine) endStatus(now int64, a *Actor, id string) { e.endStatusAt(now, now, a, id) }

// endStatusAt ends the status as of `at` (immunity counts from there) and
// reports it at `now`.
func (e *Engine) endStatusAt(at, now int64, a *Actor, id string) {
	st := a.Statuses[id]
	if st == nil {
		return
	}
	delete(a.Statuses, id)
	if def := e.m.Statuses[id]; def != nil && def.ImmunityAfterMs > 0 {
		if a.immune == nil {
			a.immune = map[string]int64{}
		}
		a.immune[id] = at + int64(def.ImmunityAfterMs)
	}
	e.emit(Event{Seq: e.nextSeq(), AtMs: now, Kind: EvStatusOff, Src: st.Src, Dst: a.ID, Status: id})
}

// BreakStealth ends a's stealth at nowMs (EvStatusOff) for actions the engine
// does not see itself (building, mining, trading, warehouse). Not stealthed:
// nothing happens.
func (e *Engine) BreakStealth(nowMs int64, a *Actor) { e.endStatus(nowMs, a, "stealth") }

func (e *Engine) statusEndItem(it *item) {
	a := e.actors[it.actor]
	if a == nil {
		return
	}
	st := a.Statuses[it.status]
	if st == nil || st.gen != it.gen {
		return
	}
	if st.dotGen != 0 && st.NextTickMs == it.at { // a tick due at the end still lands
		e.dotTick(it.at, a, st)
	}
	if a.Statuses[it.status] == st {
		e.endStatus(it.at, a, it.status)
	}
}

func (e *Engine) dotItem(it *item) {
	a := e.actors[it.actor]
	if a == nil {
		return
	}
	st := a.Statuses[it.status]
	if st == nil || st.dotGen != it.gen || st.NextTickMs != it.at || it.at > st.UntilMs {
		return
	}
	e.dotTick(it.at, a, st)
}

// dotTick runs one tick of a ticking status and queues the next.
func (e *Engine) dotTick(at int64, a *Actor, st *StatusInst) {
	st.NextTickMs = at + e.tickInterval(e.m.Statuses[st.ID], st.ID)
	e.push(&item{at: st.NextTickMs, kind: itDot, actor: a.ID, gen: st.dotGen, status: st.ID})
	n := int(math.Floor(st.Magnitude + 0.5 + 1e-9))
	e.ApplyDoT(at, st.Src, a, n, st.ID)
}

// Mods returns the movement modifiers for a at nowMs, for the glue to pass
// to sim.Step: slow, stealth (tuning stealth_speed_mul) and the actor's
// SpeedMul (summons; 0 = 1) scale speed;
// stun, knockdown and snare root (no walking, jumping or stepping);
// dead actors and the Unsummon wind-up are rooted too.
func (e *Engine) Mods(a *Actor, nowMs int64) sim.Mods {
	m := sim.NormalMods
	if st := a.status("slow", nowMs); st != nil {
		m.SpeedMul = float32(math.Max(0, 1-st.Magnitude))
	}
	if a.status("stealth", nowMs) != nil {
		m.SpeedMul *= float32(e.m.Tuning.StealthSpeedMul)
	}
	if a.SpeedMul > 0 {
		m.SpeedMul *= float32(a.SpeedMul)
	}
	if st := a.status("haste", nowMs); st != nil {
		m.SpeedMul *= float32(1 + st.Magnitude) // 追い風 (the healer)
	}
	rooted := a.Dead || a.State == Stun || a.State == Down || a.State == Unsummon || nowMs < a.PushUntilMs
	for _, id := range [...]string{"stun", "knockdown", "snare"} {
		if a.status(id, nowMs) != nil {
			rooted = true
		}
	}
	if rooted {
		m.Rooted, m.NoStep = true, true
	}
	return m
}
