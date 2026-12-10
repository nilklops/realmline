package war

import "math"

// Gauge units: every gauge value in this package is fixed-point milli —
// 1/1000 of a GDD §2.2 display unit — in an int64. A full gauge is
// config war_hp (10000 display units) = 10,000,000 milli. The war_5
// calibration (data.Rules, from mode war_5):
//
//	territory  TerritoryDmgMilli 125000 per territory_tick_sec (5 s) at 100% enemy share
//	death      DeathDmgMilli     100000 per death
//	building   BuildingUnitMilli 375000 × destruction_weight
//
// 600 s at 40% enemy share = 120 ticks × 50000 = 6,000,000 (60%), 25 deaths
// = 2,500,000 (25%), building weight 4 = 1,500,000 (15%): 10,000,000 total.

// Losses is what one team's gauge lost this war, per source (milli,
// before clamping at 0).
type Losses struct {
	Territory, Death, Building int64
}

// DisplayUnits converts milli to GDD display units (10000 = full).
func DisplayUnits(milli int64) float64 { return float64(milli) / 1000 }

// halfUp rounds a non-negative x to the nearest integer, halves up.
func halfUp(x float64) int64 { return int64(math.Floor(x + 0.5)) }

// AddDeath records one death on team (GDD §2.2: any death event, suicide
// and falls included). It is applied, with everything else of the tick, at
// the next Tick. Ignored outside Active.
func (w *War) AddDeath(team int) {
	if w.Phase != Active || (team != 0 && team != 1) {
		return
	}
	w.pend[team] += w.deathMilli
	w.Lost[team].Death += w.deathMilli
}

// AddBuildingLoss records the destruction of a completed team building of
// destruction_weight weight: round-half-up(weight × BuildingUnitMilli).
// Ignored outside Active or for weight <= 0 (scaffold, screen).
func (w *War) AddBuildingLoss(team int, weight float64) {
	if w.Phase != Active || (team != 0 && team != 1) || !(weight > 0) {
		return
	}
	d := halfUp(weight * float64(w.unitMilli))
	w.pend[team] += d
	w.Lost[team].Building += d
}

// territoryDamage is round-half-up(enemyShare × TerritoryDmgMilli) for each
// team, in exact integer arithmetic (share = enemy-only cells / mask cells).
func (w *War) territoryDamage() [2]int64 {
	a, b, total := w.Terr.Counts()
	if total == 0 {
		return [2]int64{}
	}
	n := int64(total)
	f := func(enemy int) int64 { return (2*int64(enemy)*w.terrMilli + n) / (2 * n) }
	return [2]int64{f(b), f(a)}
}

// applyActive is one Active tick: aggregate every decrement of the tick
// (pending deaths and building losses, the extra dmg, and the territory
// damage when a territory tick is due), apply them to both gauges at once,
// clamp at 0, then decide: both 0 → draw, one 0 → the other wins, time up →
// the higher gauge wins (equal → draw, P1 ruling).
func (w *War) applyActive(nowMs int64, dmg [2]int64) {
	total := w.pend
	w.pend = [2]int64{}
	for k := range total {
		total[k] += max(dmg[k], 0)
	}
	if w.Hold {
		w.PhaseUntilMs = nowMs + w.activeMs
	}
	if nowMs >= w.nextTerrMs && w.NoTerritory {
		w.nextTerrMs += w.terrTickMs
	} else if nowMs >= w.nextTerrMs {
		td := w.territoryDamage()
		for k := range total {
			total[k] += td[k]
			w.Lost[k].Territory += td[k]
		}
		w.nextTerrMs += w.terrTickMs
	}
	for k := range w.Gauge {
		w.Gauge[k] = max(w.Gauge[k]-total[k], 0)
	}
	switch {
	case w.Gauge[0] == 0 && w.Gauge[1] == 0:
		w.finish(nowMs, Result{Winner: -1, Reason: ReasonBothZero})
	case w.Gauge[0] == 0:
		w.finish(nowMs, Result{Winner: 1, Reason: ReasonGauge})
	case w.Gauge[1] == 0:
		w.finish(nowMs, Result{Winner: 0, Reason: ReasonGauge})
	case nowMs >= w.PhaseUntilMs:
		switch {
		case w.Gauge[0] > w.Gauge[1]:
			w.finish(nowMs, Result{Winner: 0, Reason: ReasonTimeout})
		case w.Gauge[1] > w.Gauge[0]:
			w.finish(nowMs, Result{Winner: 1, Reason: ReasonTimeout})
		default:
			w.finish(nowMs, Result{Winner: -1, Reason: ReasonTimeoutTie})
		}
	}
}
