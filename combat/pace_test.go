package combat

import (
	"fmt"
	"math"
	"os"
	"strconv"
	"strings"
	"testing"

	"ryoiki/data"
)

// Combat pace (M16): time-to-kill in idealised duels on the real engine.
//
// Every fighter stands at duelGapM from its target (a melee reach; it is
// put back there before each cast, as if it walked in at once), aims
// straight at it and, whenever Idle, casts the strongest damaging skill of
// its master loadout it can afford (power × hit_count; self buffs and
// skills that need a status are skipped), else its basic attack. Statuses,
// hitstun, Pw regen (skipped while attacking) and the overlap window all
// run as in a war. Nobody steps or blocks, so the numbers are the floor of
// a focused fight; a real fight adds walking, missing and dodging.
//
// pace is the war pace (Engine.InfantryTakenMul / PwRegenAmount); the
// zero value is the master behaviour (PvE, and wars before M16).

const duelGapM = 2.5

type pace struct {
	mul float64
	pw  int
}

func warPace(m *data.Master) pace {
	if p := m.Tuning.WarPace; p != nil {
		return pace{p.InfantryTakenMul, p.PwRegenAmount}
	}
	return pace{}
}

// duelPick is the fighter's next skill: the strongest affordable damaging
// skill, else the first basic attack of its loadout.
func duelPick(e *Engine, a *Actor) string {
	best, bestV := "", 0
	basic := ""
	for _, id := range a.Loadout {
		sk := e.SkillDef(id)
		if sk == nil || !sk.Enabled || sk.Power <= 0 || sk.RequiredEffect != "" || sk.Geometry == "self" {
			continue
		}
		if sk.PwCost == 0 {
			if basic == "" {
				basic = id
			}
			continue
		}
		if v := sk.Power * max(1, sk.HitCount); a.Pw >= sk.PwCost && v > bestV {
			best, bestV = id, v
		}
	}
	if best == "" {
		return basic
	}
	return best
}

// duelResult: ms until the side lost its last fighter (-1: not within the
// limit), and the attackers' HP left (fraction of their total).
type duelResult struct {
	ms     int64
	winner int
	hpLeft float64
}

// runDuel plays team 0 (styles a) against team 1 (styles b) until one side
// is dead. passive[k]: team k does not attack (a one-sided kill).
func runDuel(t *testing.T, p pace, a, b []string, passive [2]bool) duelResult {
	m, e := newEngine(t, flatWorld())
	e.InfantryTakenMul, e.PwRegenAmount = p.mul, p.pw
	var teams [2][]*Actor
	id := uint32(1)
	for k, styles := range [2][]string{a, b} {
		for i, st := range styles {
			// team 0 at z 50, team 1 at z 50+gap, side by side 1 m apart
			f := fighter(m, id, uint8(k), st, 49.5+float64(i), 50+duelGapM*float64(k))
			id++
			e.Add(f)
			teams[k] = append(teams[k], f)
		}
	}
	alive := func(k int) []*Actor {
		var out []*Actor
		for _, f := range teams[k] {
			if !f.Dead {
				out = append(out, f)
			}
		}
		return out
	}
	const limitMs = 120000
	for tick := int64(0); ; tick++ {
		now := tick * 1000 / 30
		if now > limitMs {
			return duelResult{ms: -1, winner: -1}
		}
		e.Tick(now)
		for k := 0; k < 2; k++ {
			if len(alive(1-k)) == 0 {
				var hp, max0 int
				for _, f := range teams[k] {
					hp += f.HP
					max0 += f.MaxHP
				}
				return duelResult{ms: now, winner: k, hpLeft: float64(hp) / float64(max0)}
			}
		}
		for k := 0; k < 2; k++ {
			if passive[k] {
				continue
			}
			for i, f := range alive(k) {
				// a second attacker comes in 400 ms later (in step, both
				// would hit on the same tick and one hit would fall in the
				// overlap window)
				if f.State != Idle || now < int64(i)*400 {
					continue
				}
				tg := alive(1 - k)[0]
				dx, dz := tg.X-f.X, tg.Z-f.Z
				if d := math.Hypot(dx, dz); d > duelGapM {
					f.X, f.Z = tg.X-dx/d*duelGapM, tg.Z-dz/d*duelGapM
					dx, dz = tg.X-f.X, tg.Z-f.Z
				}
				yaw := math.Atan2(-dx, -dz)
				_ = e.Cast(now, f, duelPick(e, f), Aim{Yaw: yaw, GX: tg.X, GZ: tg.Z, Target: tg.ID})
			}
		}
	}
}

func repeat(st string, n int) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = st
	}
	return out
}

type paceRow struct {
	style                 string
	solo, mirror, twoVOne float64 // seconds
	twoVOneHP             float64
	basicsSolo            float64
}

func paceTable(t *testing.T, m *data.Master, p pace) []paceRow {
	var rows []paceRow
	for _, st := range m.Tuning.OfferedStyles {
		r := paceRow{style: st}
		r.solo = float64(runDuel(t, p, []string{st}, []string{st}, [2]bool{false, true}).ms) / 1000
		r.mirror = float64(runDuel(t, p, []string{st}, []string{st}, [2]bool{}).ms) / 1000
		d := runDuel(t, p, repeat(st, 2), []string{st}, [2]bool{})
		r.twoVOne, r.twoVOneHP = float64(d.ms)/1000, d.hpLeft
		if d.winner != 0 {
			r.twoVOne = -1
		}
		rows = append(rows, r)
	}
	return rows
}

// TestCombatPaceTTK logs the TTK table for the master pace and the war
// pace (PACE=1 prints it) and checks the war pace's targets: a mirror duel
// between equal styles ends in 3–7 s on average (it took about twice that
// before M16), every style kills a lone equal enemy with a partner faster
// than alone, and the war pace is at least 1.6x faster than the master's.
func TestCombatPaceTTK(t *testing.T) {
	m := loadMaster(t)
	wp := warPace(m)
	if wp.mul == 0 {
		t.Fatal("tuning.war_pace missing")
	}
	// PACE_MUL / PACE_PW try other numbers (exploration)
	if v, err := strconv.ParseFloat(os.Getenv("PACE_MUL"), 64); err == nil {
		wp.mul = v
	}
	if v, err := strconv.Atoi(os.Getenv("PACE_PW")); err == nil {
		wp.pw = v
	}
	before, after := paceTable(t, m, pace{}), paceTable(t, m, wp)
	var b strings.Builder
	fmt.Fprintf(&b, "\nstyle         | solo (target passive) | mirror duel | 2v1 (HP left) |\n")
	mean := [2]float64{}
	for i := range before {
		x, y := before[i], after[i]
		fmt.Fprintf(&b, "%-13s | %5.1f -> %4.1f s | %5.1f -> %4.1f s | %4.1f -> %4.1f s (%2.0f%% -> %2.0f%%)\n",
			x.style, x.solo, y.solo, x.mirror, y.mirror, x.twoVOne, y.twoVOne, 100*x.twoVOneHP, 100*y.twoVOneHP)
		mean[0] += x.mirror
		mean[1] += y.mirror
		if y.twoVOne <= 0 {
			t.Errorf("%s: the pair lost a 2v1", x.style)
		}
		if y.mirror <= 0 {
			t.Errorf("%s: mirror duel did not end", x.style)
		}
	}
	n := float64(len(before))
	mean[0] /= n
	mean[1] /= n
	fmt.Fprintf(&b, "mean mirror duel %.1f -> %.1f s\n", mean[0], mean[1])
	// cross-style duels, each pair played with either side first: wins of
	// 2*(styles-1) and the mean length
	styles := m.Tuning.OfferedStyles
	fmt.Fprintf(&b, "cross-style duels: wins (master -> war pace), mean s\n")
	for _, x := range styles {
		var wins [2]int
		var secs [2]float64
		for k, p := range []pace{{}, wp} {
			for _, y := range styles {
				if y == x {
					continue
				}
				d := runDuel(t, p, []string{x}, []string{y}, [2]bool{})
				if d.winner == 0 {
					wins[k]++
				}
				secs[k] += float64(d.ms) / 1000
				d = runDuel(t, p, []string{y}, []string{x}, [2]bool{})
				if d.winner == 1 {
					wins[k]++
				}
				secs[k] += float64(d.ms) / 1000
			}
		}
		g := float64(2 * (len(styles) - 1))
		fmt.Fprintf(&b, "%-13s | %2d -> %2d of %.0f | %4.1f -> %4.1f s\n", x, wins[0], wins[1], g, secs[0]/g, secs[1]/g)
	}
	if os.Getenv("PACE") != "" {
		t.Log(b.String())
	}
	if mean[1] < 3 || mean[1] > 7 {
		t.Errorf("war pace mean mirror duel %.1f s, want 3..7 s", mean[1])
	}
	if mean[0] < 1.6*mean[1] {
		t.Errorf("war pace %.1f s is not 1.6x faster than master %.1f s", mean[1], mean[0])
	}
}

// TestWarPaceScope: InfantryTakenMul scales skill hits and DoT on infantry
// from infantry and summons only; tower shots and hits on buildings and
// summons are as in master; PwRegenAmount replaces the regen amount.
func TestWarPaceScope(t *testing.T) {
	m := loadMaster(t)
	sk := m.Skills["basic_melee"]
	hitAmount := func(mul float64, src, dst ActorKind) int {
		e := NewEngine(m)
		e.InfantryTakenMul = mul
		a := &Actor{ID: 1, Team: 0, Kind: src, Style: m.Styles["vanguard"], MaxHP: 1000}
		b := &Actor{ID: 2, Team: 1, Kind: dst, Style: m.Styles["vanguard"], MaxHP: 1000}
		e.Add(a)
		e.Add(b)
		ev, ok := e.ApplyHit(0, a, b, sk)
		if !ok {
			t.Fatal("hit not applied")
		}
		return ev.Amount
	}
	base := hitAmount(0, KindInfantry, KindInfantry)
	if got := hitAmount(1.6, KindInfantry, KindInfantry); got != int(math.Floor(float64(base)*1.6+0.5)) {
		t.Errorf("infantry -> infantry %d, want %d x 1.6", got, base)
	}
	if got, want := hitAmount(1.6, KindSummon, KindInfantry), int(math.Floor(float64(hitAmount(0, KindSummon, KindInfantry))*1.6+0.5)); got != want {
		t.Errorf("summon -> infantry %d, want %d", got, want)
	}
	for _, k := range [][2]ActorKind{{KindInfantry, KindBuilding}, {KindInfantry, KindSummon}, {KindDummy, KindInfantry}} {
		if got, want := hitAmount(1.6, k[0], k[1]), hitAmount(0, k[0], k[1]); got != want {
			t.Errorf("%v -> %v: %d, want master's %d", k[0], k[1], got, want)
		}
	}

	e := NewEngine(m)
	e.InfantryTakenMul = 1.5
	tower := &Actor{ID: 1, Team: 0, Kind: KindBuilding, MaxHP: 1000}
	a := &Actor{ID: 2, Team: 0, Kind: KindInfantry, Style: m.Styles["ranger"]}
	b := &Actor{ID: 3, Team: 1, Kind: KindInfantry, Style: m.Styles["ranger"]}
	e.Add(tower)
	e.Add(a)
	e.Add(b)
	if ev, _ := e.ApplyTowerHit(0, tower, b, 100); ev.Amount != 100 {
		t.Errorf("tower shot %d, want 100", ev.Amount)
	}
	if ev, _ := e.ApplyDoT(1000, a.ID, b, 20, "burn"); ev.Amount != 30 {
		t.Errorf("DoT %d, want 30", ev.Amount)
	}
	if ev, _ := e.ApplyDoT(2000, tower.ID, b, 20, "burn"); ev.Amount != 20 {
		t.Errorf("DoT from a building %d, want 20", ev.Amount)
	}

	// Pw regen: one regen tick of PwRegenAmount
	for _, amt := range []int{0, 24} {
		e := NewEngine(m)
		e.PwRegenAmount = amt
		a := &Actor{ID: 1, Kind: KindInfantry, Style: m.Styles["ranger"]}
		e.Add(a)
		a.Pw = 0
		runTo(e, 0, int64(m.Config.PWRegenIntervalMS))
		want := m.Config.PWRegenAmount
		if amt > 0 {
			want = amt
		}
		if a.Pw != want {
			t.Errorf("PwRegenAmount %d: Pw %d after one interval, want %d", amt, a.Pw, want)
		}
	}
}
