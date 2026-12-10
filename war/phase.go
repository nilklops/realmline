// Package war is the war layer of one battlefield: the phase flow, the two
// war-power gauges (GDD §2.2) and the territory grid (GDD §2.3). It is pure
// game logic driven by the server tick (nowMs = tick*1000/hz); the server
// feeds it head counts, deaths and building losses and reads the state back.
package war

import (
	"fmt"

	"ryoiki/data"
	"ryoiki/mapdata"
)

// Phase of the war (P1: QUEUE → PREPARATION → ACTIVE → RESOLUTION → QUEUE).
type Phase uint8

const (
	Queue       Phase = iota // waiting until both teams have min_humans_per_team
	Preparation              // preparation_sec; style/loadout may change
	Active                   // max_duration_sec of war; gauges fall
	Resolution               // tuning war_resolution_sec of result display
)

func (p Phase) String() string {
	switch p {
	case Queue:
		return "queue"
	case Preparation:
		return "preparation"
	case Active:
		return "active"
	case Resolution:
		return "resolution"
	}
	return fmt.Sprintf("phase(%d)", uint8(p))
}

// Result of a war. Winner: -1 draw, 0 team A, 1 team B. Reason is empty
// until the war is decided.
type Result struct {
	Winner int8
	Reason string
}

// Result reasons.
const (
	ReasonGauge      = "gauge"       // the loser's gauge reached 0
	ReasonBothZero   = "both_zero"   // both gauges reached 0 in the same tick (draw)
	ReasonTimeout    = "timeout"     // time up, higher gauge wins
	ReasonTimeoutTie = "timeout_tie" // time up with equal gauges (draw; P1 ruling, design §8)

	// NoticeCancelled: Preparation ended with a team below TeamSize, so the
	// war was called off and the lobby is back in Queue (GDD §3.2).
	NoticeCancelled = "cancelled_short"
)

// War is one battlefield's war state. Gauge is in milli (see gauge.go).
type War struct {
	Phase        Phase
	PhaseUntilMs int64 // end of Preparation/Active/Resolution; 0 in Queue
	Gauge        [2]int64
	Result       Result

	Notice  string // why the war is in Queue ("" or NoticeCancelled); cleared when Preparation starts
	Terr    *Territory
	Lost    [2]Losses // this war's losses per team and source
	StartMs int64     // when the current/last Active began

	// Hold (the tutorial, server/tutorial.go): while Active the war clock
	// stands still (PhaseUntilMs moves along with now: no time-up).
	// NoTerritory: territory does not drain the gauges. Deaths and building
	// losses still count either way.
	Hold, NoTerritory bool

	mp         *mapdata.Map
	baseR      float64
	full       int64
	teamSize   int
	prepMs     int64
	activeMs   int64
	resolveMs  int64
	terrTickMs int64
	terrMilli  int64
	deathMilli int64
	unitMilli  int64

	players    [2]int
	nextTerrMs int64
	pend       [2]int64
}

// NewWar makes a war in Queue over the rules (mode values, config
// preparation_sec / territory_tick_sec / war_hp, tuning war_resolution_sec)
// and the map (Territory mask, bases). Both base circles (base_radius_m)
// are registered as permanent territory sources. Panics on unusable data.
func NewWar(r *data.Rules, mp *mapdata.Map) *War {
	m := r.Master()
	c := &m.Config
	if c.TerritoryGridResolution != mapdata.Grid {
		panic(fmt.Sprintf("NewWar: territory_grid_resolution %d != map grid %d", c.TerritoryGridResolution, mapdata.Grid))
	}
	if c.PreparationSec <= 0 || c.TerritoryTickSec <= 0 || c.WarHP <= 0 || r.Mode.MaxDurationSec <= 0 || r.Mode.MinHumansPerTeam <= 0 || m.Tuning.WarResolutionSec <= 0 {
		panic("NewWar: preparation_sec / territory_tick_sec / war_hp / max_duration_sec / min_humans_per_team / war_resolution_sec must be > 0")
	}
	w := &War{
		Terr:       NewTerritory(mp),
		mp:         mp,
		baseR:      r.Mode.BaseRadiusM,
		full:       int64(c.WarHP) * 1000,
		teamSize:   r.Mode.MinHumansPerTeam,
		prepMs:     int64(c.PreparationSec) * 1000,
		activeMs:   int64(r.Mode.MaxDurationSec) * 1000,
		resolveMs:  int64(m.Tuning.WarResolutionSec) * 1000,
		terrTickMs: int64(c.TerritoryTickSec) * 1000,
		terrMilli:  r.TerritoryDmgMilli,
		deathMilli: r.DeathDmgMilli,
		unitMilli:  r.BuildingUnitMilli,
	}
	w.Gauge = [2]int64{w.full, w.full}
	w.setBases()
	return w
}

func (w *War) setBases() {
	for team, b := range w.mp.Bases {
		w.Terr.SetCircle(team, BaseID(team), b.X, b.Z, w.baseR)
	}
}

// Full is a full gauge in milli.
func (w *War) Full() int64 { return w.full }

// TeamSize is the per-team capacity and the head count needed to start
// (min_humans_per_team; 5 for war_5).
func (w *War) TeamSize() int { return w.teamSize }

// Players returns the head count last given to SetPlayers.
func (w *War) Players() [2]int { return w.players }

// SetPlayers sets the current head count per team (humans, plus bots under
// -dev-bots). Tick uses it to leave Queue and, at the end of Preparation,
// to start or call off the war.
func (w *War) SetPlayers(a, b int) { w.players = [2]int{a, b} }

func (w *War) ready() bool {
	return w.players[0] >= w.teamSize && w.players[1] >= w.teamSize
}

// Tick advances the war to nowMs. dmg is extra gauge damage (milli) for
// this tick, aggregated with the pending deaths/building losses and the
// territory damage (Active only; negative values are ignored).
//
//	Queue        both teams >= TeamSize       → Preparation (until now+preparation_sec)
//	Preparation  now >= until, both >= TeamSize → Active (until now+max_duration_sec)
//	             now >= until, a team short     → Queue, Notice = NoticeCancelled
//	             (a team may drop below TeamSize and refill meanwhile: GDD §3.2,
//	             leavers are replaced during preparation, cancel only if still short)
//	Active       a gauge reaches 0 / time up  → Resolution (until now+war_resolution_sec)
//	Resolution   now >= until                 → Queue
func (w *War) Tick(nowMs int64, dmg [2]int64) {
	switch w.Phase {
	case Queue:
		if w.ready() {
			w.Phase, w.PhaseUntilMs, w.Notice = Preparation, nowMs+w.prepMs, ""
		}
	case Preparation:
		if nowMs >= w.PhaseUntilMs {
			if w.ready() {
				w.startActive(nowMs)
			} else {
				w.Phase, w.PhaseUntilMs, w.Notice = Queue, 0, NoticeCancelled
			}
		}
	case Active:
		w.applyActive(nowMs, dmg)
	case Resolution:
		if nowMs >= w.PhaseUntilMs {
			w.Phase, w.PhaseUntilMs = Queue, 0
		}
	}
}

// startActive resets the gauges, losses and territory (bases only) and
// starts the war clock; the first territory tick is territory_tick_sec later.
func (w *War) startActive(nowMs int64) {
	w.Phase, w.PhaseUntilMs = Active, nowMs+w.activeMs
	w.StartMs = nowMs
	w.Gauge = [2]int64{w.full, w.full}
	w.Lost = [2]Losses{}
	w.Result = Result{}
	w.pend = [2]int64{}
	w.nextTerrMs = nowMs + w.terrTickMs
	w.Terr.Reset()
	w.setBases()
}

func (w *War) finish(nowMs int64, r Result) {
	w.Result = r
	w.Phase, w.PhaseUntilMs = Resolution, nowMs+w.resolveMs
}

// Admit picks the team for a joining player given the current head count
// per team n (humans incl. joins in flight, plus bots). A team has a
// vacancy while n[team] < TeamSize. hint 0/1 asks for that team and is
// refused when it is full; any other hint takes the team with fewer players
// (A on a tie) that has a vacancy. ok is false when no allowed team has a
// vacancy (the caller answers error{code:"full"}). The same cap applies in
// every phase, so a war never starts or runs above TeamSize per side.
func (w *War) Admit(hint int, n [2]int) (team int, ok bool) { return AdmitTeam(w.teamSize, hint, n) }

// AdmitTeam is Admit for a team capacity size (usable without the War,
// e.g. from a session goroutine).
func AdmitTeam(size, hint int, n [2]int) (team int, ok bool) {
	if hint == 0 || hint == 1 {
		return hint, n[hint] < size
	}
	team = 0
	if n[1] < n[0] {
		team = 1
	}
	return team, n[team] < size
}

// Finish ends an Active war now with r (a PvE trial decides its own end:
// the boss is down, or the party is). Ignored outside Active.
func (w *War) Finish(nowMs int64, r Result) {
	if w.Phase != Active {
		return
	}
	w.finish(nowMs, r)
}

// ForceActive starts Active now from any phase, without Queue or
// Preparation (the tutorial's solo war): gauges, losses and territory are
// reset as at a normal start.
func (w *War) ForceActive(nowMs int64) { w.startActive(nowMs) }

// SetGauge sets team's gauge (milli, clamped to 0..Full) during Active.
func (w *War) SetGauge(team int, milli int64) {
	if team == 0 || team == 1 {
		w.Gauge[team] = min(max(milli, 0), w.full)
	}
}

// DeathMilli is what one death costs its team's gauge (milli).
func (w *War) DeathMilli() int64 { return w.deathMilli }

// SetPrepMs sets the Preparation length (a PvE trial's prep_sec) for the
// next Preparation; ms <= 0 is ignored.
func (w *War) SetPrepMs(ms int64) {
	if ms > 0 {
		w.prepMs = ms
	}
}
