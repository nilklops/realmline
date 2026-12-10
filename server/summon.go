package main

import (
	"errors"
	"math"

	"ryoiki/combat"
	"ryoiki/war"
)

// Summons (P2b, spec §5.1): a player on foot pays crystals near the
// summon's facility and turns into a summon (combat.Form swap); the
// infantry form is stored and comes back on unsummon (after the
// summon_cancel_ms wind-up, EvUnsummoned) or right after a death (the
// respawn is then the normal full-HP one on foot).
//
// While summoned: no items, no mining, no normal step (mods), and trade,
// trade accept, warehouse and build only if the summon's can_trade /
// can_build allow it (warglue.go).

// summonState is a player's running summon. Stored is the infantry form
// to restore; Facility is the building it was summoned at (0 = base).
type summonState struct {
	ID       string
	Facility uint32
	Stored   combat.Form
}

// Summon refusal reasons (wire codes in errCode).
var (
	errSumType     = errors.New("summon: unknown or disabled summon")
	errSumPhase    = errors.New("summon: war not active")
	errSumDead     = errors.New("summon: dead")
	errSummoned    = errors.New("summon: already summoned")
	errSumStealth  = errors.New("summon: stealthed")
	errSumBusy     = errors.New("summon: not idle")
	errSumFacility = errors.New("summon: no completed facility")
	errSumPlace    = errors.New("summon: too far from the facility")
	errSumCap      = errors.New("summon: summon cap reached")
	errSumFunds    = errors.New("summon: not enough crystals")
	errNotSummoned = errors.New("summon: not summoned")
	// errSumBlocked refuses what a summon may not do: items, and trade,
	// warehouse or build unless its can_trade / can_build allow it.
	errSumBlocked = errors.New("summon: not allowed while summoned")
)

// summon turns e into summon id at now, checking in this order: known
// enabled summon, war Active, alive, not summoned, not stealthed, Idle or
// jumping and not in item stiffness, a completed own facility (buildings),
// within reach of it (base: base_radius_m from the base centre; building:
// summon_facility_range_m from its box, horizontally; the nearest one is
// recorded), the team's total and per-type caps (summons in their unsummon
// wind-up count), and the crystals. On success the cost is paid, mining
// and item regens stop (no refund), the infantry form is stored and the
// summon form is set; everyone gets the player message.
func (g *Game) summon(now int64, e *entity, id string) error {
	st, ok := g.rules.Summon(id)
	if !ok {
		return errSumType
	}
	a, p := e.actor, e.econ
	team := int(a.Team)
	switch {
	case g.lobby.war == nil || g.lobby.war.Phase != war.Active:
		return errSumPhase
	case a.Dead:
		return errSumDead
	case e.summon != nil:
		return errSummoned
	case a.Status("stealth", now) != nil:
		return errSumStealth
	case (a.State != combat.Idle && a.State != combat.Jump) || g.itemLocked(e, now):
		return errSumBusy
	}
	var facility uint32
	if st.Building == "base" {
		b := g.mp.Bases[team]
		if math.Hypot(a.X-b.X, a.Z-b.Z) > g.rules.Mode.BaseRadiusM {
			return errSumPlace
		}
	} else {
		found, best := false, math.Inf(1)
		for _, b := range g.site.Buildings() {
			if b.Team != team || b.Type != st.Building || !b.Done {
				continue
			}
			found = true
			dx := math.Max(0, math.Max(float64(b.Box.Min[0])-a.X, a.X-float64(b.Box.Max[0])))
			dz := math.Max(0, math.Max(float64(b.Box.Min[2])-a.Z, a.Z-float64(b.Box.Max[2])))
			if d := math.Hypot(dx, dz); d <= g.m.Tuning.SummonFacilityRangeM && d < best {
				best, facility = d, b.ID
			}
		}
		if !found {
			return errSumFacility
		}
		if facility == 0 {
			return errSumPlace
		}
	}
	total, same := 0, 0
	for _, o := range g.order {
		if o.summon != nil && o.actor.Team == a.Team {
			total++
			if o.summon.ID == id {
				same++
			}
		}
	}
	if total >= g.rules.Mode.SummonTotalCap || (st.TypeCap > 0 && same >= st.TypeCap) {
		return errSumCap
	}
	if p.Held < st.Cost {
		return errSumFunds
	}
	p.Held -= st.Cost
	g.flow.Spent += st.Cost
	g.ledger.Interrupt(p)
	g.ledger.StopRegens(p)
	g.horseOff(e, now, "action") // a summon gets off the horse
	e.summon = &summonState{ID: id, Facility: facility, Stored: a.Form()}
	g.eng.SetForm(now, a, combat.Form{
		Kind: combat.KindSummon, Summon: id, Loadout: st.Skills,
		HP: st.HP, MaxHP: st.HP, Pw: st.Pw, MaxPw: st.Pw,
		HitRadius: st.HitRadius, HitHeight: st.HitHeight, SpeedMul: st.SpeedMul,
	})
	g.broadcast(g.playerMsg(e))
	return nil
}

// unsummon starts e's unsummon wind-up (Engine.StartUnsummon); the form
// comes back on EvUnsummoned (handleEvents).
func (g *Game) unsummon(now int64, e *entity) error {
	if e.summon == nil {
		return errNotSummoned
	}
	if !g.eng.StartUnsummon(now, e.actor) {
		return errSumBusy
	}
	return nil
}

// endSummon restores e's stored infantry form and tells everyone. Nothing
// happens if e is not summoned (a form is never restored twice).
//
// With secret points secs (a summon killed: the kill secret, dstSecret) the
// player message goes now only to the recipients that cover them: the
// victim's id in the kill tick would pin it on an ally's straight shot
// (pos + vel*t) like the kill message itself. Everyone else hears of the
// restored form when e is back (releaseForm: respawn or the war start),
// where its position is no secret.
func (g *Game) endSummon(now int64, e *entity, secs []secretPt) {
	if e.summon == nil {
		return
	}
	g.eng.SetForm(now, e.actor, e.summon.Stored)
	e.summon = nil
	g.broadcastGuarded(g.playerMsg(e), nil, secs)
	e.formHeld = len(secs) > 0
}

// releaseForm broadcasts e's player message held back by endSummon, if any.
// Recipients that already had it get it again (it is idempotent).
func (g *Game) releaseForm(e *entity) {
	if !e.formHeld {
		return
	}
	e.formHeld = false
	g.broadcast(g.playerMsg(e))
}

// summonAllows reports whether e may trade (or build, with build true):
// always on foot; summoned only if the summon's can_trade / can_build
// say so.
func (g *Game) summonAllows(e *entity, build bool) bool {
	if e.summon == nil {
		return true
	}
	st, _ := g.rules.Summon(e.summon.ID)
	if build {
		return st.CanBuild
	}
	return st.CanTrade
}
