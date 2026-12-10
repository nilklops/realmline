package main

import (
	"bytes"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"ryoiki/data"
	"ryoiki/devbot"
	"ryoiki/netframe"
	"ryoiki/war"
)

// TestBotAIDuel (development measurement, skipped unless BOTMETRICS=1):
// dev bot AIs against each other (devbot Config.AITeams). For every seed
// in BOTDUEL_SEEDS (default "1,2") it plays two wars of BOTDUEL_MODE
// (war_5 or war_50, default war_50; a scratch master copy enables war_50,
// data/master.json is never edited) on twin_river_5: AI BOTDUEL_A (default
// v2) on team 0 and BOTDUEL_B (default v1) on team 1, then swapped, so the
// map's and the role/style cycle's asymmetries cancel. Each war runs for
// BOTMETRICS_MIN minutes of Active (default: the mode's full duration).
//
// Per war and summed per AI it reports: kills, deaths, K/D, damage dealt
// to the other team, focus (per 5 s window, the share of the side's
// direct player damage that went to its most damaged enemy, weighted by
// the window's damage), outnumbered deaths (the dead player had more
// living enemy than allied players, itself included, within outnumberedM),
// the gauge left and its losses by source, the winner (the war's result,
// or the gauge leader when the run ended before Resolution), and the
// v2-vs-v2 sanity numbers of TestBotBattleMetrics: kills per minute,
// share_in_contact, free_stuck episodes; per dodge class (area, aimed
// with a wind-up of 400 ms or more, quicker aimed) the direct enemy
// hits that reached a bot on foot: dodged (blocked by its step's
// invincibility) or taken; dodge rate = dodged / (dodged + taken). BOTDUEL_DIFFICULTY sets devbot Config.Difficulty. Written as JSON to BOTMETRICS_OUT
// when set.
func TestBotAIDuel(t *testing.T) {
	if os.Getenv("BOTMETRICS") == "" {
		t.Skip("BOTMETRICS=1 runs the bot AI duel measurement")
	}
	mode := os.Getenv("BOTDUEL_MODE")
	if mode == "" {
		mode = "war_50"
	}
	aiA, err := devbot.ParseAI(cmpOr(os.Getenv("BOTDUEL_A"), devbot.AIv2))
	if err != nil {
		t.Fatal(err)
	}
	aiB, err := devbot.ParseAI(cmpOr(os.Getenv("BOTDUEL_B"), devbot.AIv1))
	if err != nil {
		t.Fatal(err)
	}
	var seeds []uint64
	for _, f := range strings.Split(cmpOr(os.Getenv("BOTDUEL_SEEDS"), "1,2"), ",") {
		v, err := strconv.ParseUint(strings.TrimSpace(f), 10, 64)
		if err != nil {
			t.Fatalf("BOTDUEL_SEEDS: %v", err)
		}
		seeds = append(seeds, v)
	}
	minutes := 0.0
	if v, err := strconv.ParseFloat(os.Getenv("BOTMETRICS_MIN"), 64); err == nil && v > 0 {
		minutes = v
	}
	var wars []duelWar
	for _, seed := range seeds {
		for swap := 0; swap < 2; swap++ {
			ais := [2]string{aiA, aiB}
			if swap == 1 {
				ais = [2]string{aiB, aiA}
			}
			w := runDuel(t, mode, seed, ais, minutes)
			wars = append(wars, w)
			t.Logf("seed %d %s(A)/%s(B): winner %d by %s gauge %.0f/%.0f | %s", seed, ais[0], ais[1], w.Winner, w.By, w.Gauge[0], w.Gauge[1], w.line())
		}
	}
	type sum struct {
		Wars, Wins, Draws                          int
		Kills, Deaths, Damage, Outnumbered         int
		KD, FocusTop1, OutnumberedShare, GaugeLeft float64
		LostTerritory, LostDeath, LostBuilding     float64
		focusW, focusD                             float64
		KillsPerMin, ShareInContact                float64
		FreeStuck                                  int
		contactN                                   int
	}
	per := map[string]*sum{}
	for _, w := range wars {
		for k := 0; k < 2; k++ {
			s := per[w.AI[k]]
			if s == nil {
				s = &sum{}
				per[w.AI[k]] = s
			}
			tm := w.Teams[k]
			s.Wars++
			switch w.Winner {
			case k:
				s.Wins++
			case -1:
				s.Draws++
			}
			s.Kills += tm.Kills
			s.Deaths += tm.Deaths
			s.Damage += tm.Damage
			s.Outnumbered += tm.OutnumberedDeaths
			s.focusW += tm.FocusTop1 * tm.FocusDamage
			s.focusD += tm.FocusDamage
			s.GaugeLeft += w.Gauge[k]
			s.LostTerritory += tm.Lost[0]
			s.LostDeath += tm.Lost[1]
			s.LostBuilding += tm.Lost[2]
			s.ShareInContact += tm.ShareInContact
			s.contactN++
			s.FreeStuck += tm.FreeStuck
			s.KillsPerMin += float64(tm.Kills) / w.Minutes
		}
	}
	for ai, s := range per {
		s.KD = float64(s.Kills) / math.Max(1, float64(s.Deaths))
		s.FocusTop1 = s.focusW / math.Max(1, s.focusD)
		s.OutnumberedShare = float64(s.Outnumbered) / math.Max(1, float64(s.Deaths))
		n := float64(s.Wars)
		s.GaugeLeft /= n
		s.LostTerritory /= n
		s.LostDeath /= n
		s.LostBuilding /= n
		s.ShareInContact /= math.Max(1, float64(s.contactN))
		s.KillsPerMin /= n
		t.Logf("%s: wars %d wins %d draws %d | kills %d deaths %d K/D %.2f damage %d | focus %.3f | outnumbered deaths %d (%.0f%%) | gauge left %.0f lost terr %.0f death %.0f bld %.0f | kills/min/team %.1f in_contact %.2f free_stuck %d",
			ai, s.Wars, s.Wins, s.Draws, s.Kills, s.Deaths, s.KD, s.Damage, s.FocusTop1, s.Outnumbered, 100*s.OutnumberedShare,
			s.GaugeLeft, s.LostTerritory, s.LostDeath, s.LostBuilding, s.KillsPerMin, s.ShareInContact, s.FreeStuck)
	}
	if p := os.Getenv("BOTMETRICS_OUT"); p != "" {
		js, _ := json.MarshalIndent(map[string]any{"mode": mode, "wars": wars, "per_ai": per}, "", "  ")
		if err := os.WriteFile(p, js, 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func cmpOr(s, def string) string {
	if s == "" {
		return def
	}
	return s
}

// duelTeam is one team's numbers in one duel war.
type duelTeam struct {
	Kills, Deaths, Damage int
	OutnumberedDeaths     int
	FocusTop1             float64 // damage-weighted mean top-1 target share per window
	FocusDamage           float64 // direct player damage in the focus windows
	Lost                  [3]float64
	ShareInContact        float64
	FreeStuck             int
	// Dodge[class] = {direct enemy hits dodged, taken} (devbot
	// Stats.Dodge: area, aimed slow, aimed fast)
	Dodge [3][2]int
}

type duelWar struct {
	Seed    uint64
	AI      [2]string
	Winner  int
	By      string
	Gauge   [2]float64
	Minutes float64
	Teams   [2]duelTeam
}

func (w *duelWar) line() string {
	var b strings.Builder
	for k, tm := range w.Teams {
		b.WriteString(w.AI[k] + ": k " + strconv.Itoa(tm.Kills) + " d " + strconv.Itoa(tm.Deaths) + " dmg " + strconv.Itoa(tm.Damage) +
			" focus " + strconv.FormatFloat(tm.FocusTop1, 'f', 3, 64) + " outn " + strconv.Itoa(tm.OutnumberedDeaths) +
			" contact " + strconv.FormatFloat(tm.ShareInContact, 'f', 2, 64) + " fstuck " + strconv.Itoa(tm.FreeStuck) + "  ")
	}
	return b.String()
}

const (
	outnumberedM = 15.0 // outnumbered deaths: players this close count
	focusWindowS = 5    // focus: window length
	duelContactM = 40.0 // share_in_contact: an enemy player this close
)

// runDuel plays one war of mode with ais[t] on team t.
func runDuel(t *testing.T, mode string, seed uint64, ais [2]string, minutes float64) duelWar {
	t.Helper()
	raw, err := os.ReadFile("../data/master.json")
	if err != nil {
		t.Fatal(err)
	}
	var mj map[string]any
	if err := json.Unmarshal(raw, &mj); err != nil {
		t.Fatal(err)
	}
	for _, md := range mj["modes"].([]any) {
		if mm := md.(map[string]any); mm["id"] == mode {
			mm["enabled"] = true
		}
	}
	cp := filepath.Join(t.TempDir(), "master.json")
	out, _ := json.Marshal(mj)
	if err := os.WriteFile(cp, out, 0o644); err != nil {
		t.Fatal(err)
	}
	m, err := data.Load(cp, "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.Rules(mode)
	if err != nil {
		t.Fatal(err)
	}
	bd, err := loadBotData(cp, "../data/tuning.json", "../maps/twin_river_5", "twin_river_5", mode)
	if err != nil {
		t.Fatal(err)
	}
	smp, err := loadBotData(cp, "../data/tuning.json", "../maps/twin_river_5", "twin_river_5", mode)
	if err != nil {
		t.Fatal(err)
	}
	g := NewGame(m, r, smp.mp)
	s := NewServer(ServerConfig{Version: m.Version, Map: "twin_river_5", Mode: mode, Game: g})
	hz := int(g.hz)
	type hit struct {
		src, dst uint32
		n        int
	}
	var window []hit
	var focusW, focusD [2]float64
	g.sendJSON = func(c *Client, p []byte) {
		if bytes.Contains(p, []byte(`"t":"hit"`)) {
			var hm hitMsg
			if json.Unmarshal(p, &hm) == nil && hm.Src == c.ID && hm.Amount > 0 && hm.Status == "" {
				window = append(window, hit{hm.Src, hm.Dst, hm.Amount})
			}
		}
		c.SendFrame(netframe.FrJSON, p)
	}
	g.sendDgram = func(c *Client, b []byte) { c.conn.SendDatagram(b) }
	difficulty, _ := strconv.ParseFloat(os.Getenv("BOTDUEL_DIFFICULTY"), 64) // 0 = the default
	nBots := 2 * r.Mode.PlayersPerTeam
	var bots []*lockBot
	for i := 0; i < nBots; i++ {
		bots = append(bots, joinLockBotCfg(t, s, devbot.Config{Index: i, Seed: seed, Master: bd.master, Map: bd.mp, Mode: bd.mode, AITeams: ais, Difficulty: difficulty}))
	}
	w := g.lobby.war
	activeAt := -1
	full := float64(r.Mode.MaxDurationSec) / 60
	if minutes <= 0 || minutes > full {
		minutes = full
	}
	maxTicks := hz * (m.Config.PreparationSec + 60 + int(minutes*60) + 10)
	dead := map[uint32]bool{}
	res := duelWar{Seed: seed, AI: ais, Minutes: minutes}
	var contact [2]float64
	var contactN [2]int
	flush := func() {
		var per [2]map[uint32]int
		var tot [2]int
		for _, h := range window {
			se, de := g.ents[h.src], g.ents[h.dst]
			if se == nil || de == nil || !de.isPlayer() || se.actor.Team == de.actor.Team || se.actor.Team > 1 {
				continue
			}
			k := se.actor.Team
			if per[k] == nil {
				per[k] = map[uint32]int{}
			}
			per[k][h.dst] += h.n
			tot[k] += h.n
		}
		for k := 0; k < 2; k++ {
			top := 0
			for _, n := range per[k] {
				top = max(top, n)
			}
			if tot[k] > 0 {
				focusW[k] += float64(top)
				focusD[k] += float64(tot[k])
			}
		}
		window = window[:0]
	}
	tick := 0
	for ; tick < maxTicks && w.Phase != war.Resolution; tick++ {
		g.step()
		for _, lb := range bots {
			lb.exchange(t, s)
		}
		if w.Phase != war.Active {
			window = window[:0]
			continue
		}
		if activeAt < 0 {
			activeAt = tick
		}
		if tick-activeAt >= int(minutes*60*float64(hz)) {
			break
		}
		// deaths this tick: outnumbered?
		for _, e := range g.order {
			if !e.isPlayer() {
				continue
			}
			if e.actor.Dead && !dead[e.id] {
				al, en := 0, 0
				for _, o := range g.order {
					if !o.isPlayer() || (o.actor.Dead && o != e) {
						continue
					}
					if math.Hypot(o.actor.X-e.actor.X, o.actor.Z-e.actor.Z) > outnumberedM {
						continue
					}
					if o.actor.Team == e.actor.Team {
						al++
					} else {
						en++
					}
				}
				if en > al && e.actor.Team < 2 {
					res.Teams[e.actor.Team].OutnumberedDeaths++
				}
			}
			dead[e.id] = e.actor.Dead
		}
		if (tick-activeAt)%(focusWindowS*hz) == focusWindowS*hz-1 {
			flush()
		}
		if (tick-activeAt)%hz == 0 {
			// share_in_contact: living front bots on foot with an enemy player near
			for k := 0; k < 2; k++ {
				fb, in := 0, 0
				for _, lb := range bots {
					e := g.ents[lb.c.ID]
					if e == nil || e.actor.Dead || int(e.actor.Team) != k || e.actor.Kind != 0 || lb.bot.Stats().Role != devbot.RoleFront {
						continue
					}
					fb++
					for _, o := range g.order {
						if o.isPlayer() && !o.actor.Dead && int(o.actor.Team) != k && math.Hypot(o.actor.X-e.actor.X, o.actor.Z-e.actor.Z) <= duelContactM {
							in++
							break
						}
					}
				}
				if fb > 0 {
					contact[k] += float64(in) / float64(fb)
					contactN[k]++
				}
			}
		}
	}
	if activeAt < 0 {
		t.Fatalf("the war never became Active (phase %v)", w.Phase)
	}
	res.Minutes = math.Min(minutes, float64(tick-activeAt)/float64(hz)/60)
	for _, e := range g.order {
		if e.isPlayer() && e.actor.Team < 2 {
			tm := &res.Teams[e.actor.Team]
			tm.Kills += e.kills
			tm.Deaths += e.deaths
			tm.Damage += e.damage
		}
	}
	for _, lb := range bots {
		st := lb.bot.Stats()
		if st.Team == 0 || st.Team == 1 {
			res.Teams[st.Team].FreeStuck += st.Nav.FreeStuck
			for c := range st.Dodge {
				res.Teams[st.Team].Dodge[c][0] += st.Dodge[c].Dodged
				res.Teams[st.Team].Dodge[c][1] += st.Dodge[c].Hit
			}
		}
	}
	for k := 0; k < 2; k++ {
		tm := &res.Teams[k]
		tm.FocusTop1 = focusW[k] / math.Max(1, focusD[k])
		tm.FocusDamage = focusD[k]
		tm.Lost = [3]float64{war.DisplayUnits(w.Lost[k].Territory), war.DisplayUnits(w.Lost[k].Death), war.DisplayUnits(w.Lost[k].Building)}
		tm.ShareInContact = contact[k] / math.Max(1, float64(contactN[k]))
		res.Gauge[k] = war.DisplayUnits(w.Gauge[k])
	}
	res.Winner, res.By = int(w.Result.Winner), "result"
	if w.Phase != war.Resolution {
		res.By = "gauge"
		switch {
		case w.Gauge[0] > w.Gauge[1]:
			res.Winner = 0
		case w.Gauge[1] > w.Gauge[0]:
			res.Winner = 1
		default:
			res.Winner = -1
		}
	}
	return res
}
