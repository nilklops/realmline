package main

import (
	"cmp"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"testing"

	"ryoiki/data"
	"ryoiki/devbot"
	"ryoiki/mapdata"
	"ryoiki/war"
)

// TestMapBotWars (M7 map check, skipped unless MAPWARS=1): full bot wars
// on every war map with geometry (or MAPWARS_MAPS, comma separated), with
// the same AI (MAPWARS_AI, default the bots' default) on both teams, so
// the win split measures the map's fairness between the sides. Each map
// plays MAPWARS_N wars (default 8) of its mode's full length, in lockstep:
// seed k plays twice, the second time with the two teams' bot rosters
// swapped (bot i joins where bot i^1 did), so the roles, styles and skill
// levels cancel out and the split is the map's. Per map it reports: wars ended by a result (not the tick
// cap), team A / B wins and draws, the mean Active duration, kills, the
// bots' stuck episodes (all, and FreeStuck: walking, idle, not rooted,
// the path is to blame), failed path searches, completed towers, and how
// close each team came to every crystal node and to the enemy base.
// MAPWARS_OUT writes the numbers as JSON.
func TestMapBotWars(t *testing.T) {
	if os.Getenv("MAPWARS") == "" {
		t.Skip("MAPWARS=1 runs the bot wars on every war map")
	}
	m0, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	if v := os.Getenv("MAPWARS_MAPS"); v != "" {
		ids = strings.Split(v, ",")
	} else {
		for id, def := range m0.Maps {
			if !def.Enabled {
				continue
			}
			if _, err := os.Stat(filepath.Join("..", "maps", id, "meta.json")); err == nil {
				ids = append(ids, id)
			}
		}
		sort.Strings(ids)
	}
	n := 8
	seed0 := 0 // MAPWARS_SEED0: the first seed is seed0+1 (fresh wars)
	if v, err := strconv.Atoi(os.Getenv("MAPWARS_SEED0")); err == nil && v >= 0 {
		seed0 = v
	}
	if v, err := strconv.Atoi(os.Getenv("MAPWARS_N")); err == nil && v > 0 {
		n = v
	}
	ai := os.Getenv("MAPWARS_AI")
	out := map[string]any{}
	for _, id := range ids {
		def := m0.Maps[id]
		if def == nil {
			t.Fatalf("map %s is not in master.json", id)
		}
		var wars []mapWar
		for k := 0; k < n; k++ {
			seed, swap := uint64(k/2+1+seed0), k%2 == 1
			w := runMapWar(t, id, def.ModeID, seed, swap, ai)
			wars = append(wars, w)
			t.Logf("%s seed %d swap %v bases %v: winner %d (%s, side %d) %.1f min, gauge %.0f/%.0f area %.2f/%.2f, kills %d/%d, stuck %d/%d free %d/%d, failed searches %d, towers %d/%d | contact %.0fs big %.0fs maxfight %d together %.0f%% meanfight %.1f bigsec %d",
				id, seed, swap, w.SwapBases, w.Winner, w.Reason, w.WinSide, w.Minutes, w.Gauge[0], w.Gauge[1], w.Area[0], w.Area[1], w.Kills[0], w.Kills[1], w.Stuck[0], w.Stuck[1], w.FreeStuck[0], w.FreeStuck[1], w.Failed, w.Towers[0], w.Towers[1],
				w.FirstContact, w.FirstBig, w.MaxFight, 100*w.Together, w.MeanFight, w.BigSec)
		}
		s := summarise(wars)
		t.Logf("%s (%s, %d wars): results %d/%d | A %d B %d draw %d | %.1f min (%.1f..%.1f) | kills/war %.1f | stuck %d (free %d) | failed searches %d | towers/war %.1f | node reach %s | enemy base reach %s",
			id, def.ModeID, len(wars), s.Results, len(wars), s.Wins[0], s.Wins[1], s.Draws, s.MeanMin, s.MinMin, s.MaxMin, s.KillsPerWar, s.Stuck, s.FreeStuck, s.Failed, s.TowersPerWar, s.NodeReach, s.BaseReach)
		t.Logf("%s army: first contact %.1f min | first big fight (>=%d) %.1f min (%d/%d wars) | largest fight max %.0f, mean peak %.1f, mean while fighting %.1f | together %.0f%% | big-fight seconds/war %.0f | gauge ends %d/%d | wins by side west %d east %d",
			id, s.FirstContact, wars[0].BigT, s.FirstBig, s.BigWars, len(wars), s.MaxFight, s.MeanPeak, s.MeanFight, 100*s.Together, s.BigSec, s.GaugeEnds, len(wars), s.WinSide[0], s.WinSide[1])
		spots := func(at func(w mapWar) map[[2]int]int) string {
			hot := map[[2]int]int{}
			for _, w := range wars {
				for c, k := range at(w) {
					hot[c] += k
				}
			}
			cells := slices.SortedFunc(maps.Keys(hot), func(a, b [2]int) int {
				if hot[a] != hot[b] {
					return hot[b] - hot[a]
				}
				return cmp.Compare(a[0]*100000+a[1], b[0]*100000+b[1])
			})
			var hs []string
			for _, c := range cells[:min(10, len(cells))] {
				hs = append(hs, fmt.Sprintf("(%d,%d)x%d", c[0]+4, c[1]+4, hot[c]))
			}
			return strings.Join(hs, " ")
		}
		var kd []string
		for _, st := range slices.Sorted(maps.Keys(s.StyleKD)) {
			kd = append(kd, fmt.Sprintf("%s %d/%d", st, s.StyleKD[st][0], s.StyleKD[st][1]))
		}
		t.Logf("%s pace: mean life %.0f s | style kills/deaths: %s", id, s.MeanLifeSec, strings.Join(kd, ", "))
		t.Logf("%s free stuck spots (8 m cells): %s", id, spots(func(w mapWar) map[[2]int]int { return w.FreeAt }))
		falls := 0
		var guard [4]int
		for _, w := range wars {
			falls += w.Falls[0] + w.Falls[1]
			for k := range guard {
				guard[k] += w.Guard[k]
			}
		}
		t.Logf("%s falls %d (%.1f/war), spots (8 m cells): %s", id, falls, float64(falls)/float64(len(wars)), spots(func(w mapWar) map[[2]int]int { return w.FallAt }))
		t.Logf("%s move guard: walks turned %d stopped %d, side-steps turned %d dropped %d", id, guard[0], guard[1], guard[2], guard[3])
		var ride [9]int
		var km, travel float64
		trips := 0
		for _, w := range wars {
			for k := range ride {
				ride[k] += w.Ride[k]
			}
			km += w.RideKm
			travel += w.Travel * float64(w.TravelN)
			trips += w.TravelN
		}
		nw := float64(len(wars))
		t.Logf("%s riding per war: mount casts %.1f, mounted %.1f, got off %.1f, ridden %.0f s (%.1f km), horses fallen %.1f, governor brakes %.0f, ledge falls mounted %.1f, rides given up %.1f, free stuck riding %.1f | spawn->engaged %.1f s over %d trips",
			id, float64(ride[0])/nw, float64(ride[1])/nw, float64(ride[2])/nw, float64(ride[3])/nw, km/nw, float64(ride[4])/nw, float64(ride[5])/nw, float64(ride[6])/nw, float64(ride[7])/nw, float64(ride[8])/nw, travel/math.Max(1, float64(trips)), trips)
		var rf []string
		for _, w := range wars {
			rf = append(rf, w.RideFalls...)
		}
		if len(rf) > 0 {
			t.Logf("%s mounted ledge falls (takeoff, speed, drop): %s", id, strings.Join(rf[:min(len(rf), 30)], " "))
		}
		out[id] = map[string]any{"wars": wars, "summary": s}
		if s.Results < len(wars) {
			t.Errorf("%s: %d of %d wars did not end with a result", id, len(wars)-s.Results, len(wars))
		}
	}
	if p := os.Getenv("MAPWARS_OUT"); p != "" {
		js, _ := json.MarshalIndent(out, "", "  ")
		if err := os.WriteFile(p, js, 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

type mapWar struct {
	Seed      uint64
	Winner    int
	Reason    string
	Result    bool // ended with the war's result (not the tick cap)
	Minutes   float64
	Kills     [2]int
	Stuck     [2]int
	FreeStuck [2]int
	FreeAt    map[[2]int]int `json:"-"` // free stuck episodes per 8 m cell
	Falls     [2]int         // M12: landings more than 3 m below the last stand
	FallAt    map[[2]int]int `json:"-"` // falls per 8 m cell (where they landed)
	// Guard: the bots' move guard (M12): walks turned, walks stopped,
	// side-steps turned to the other side, side-steps dropped
	Guard  [4]int
	Failed int
	Towers [2]int
	// NodeMin[t][k]: the closest any bot of team t came to crystal node k
	NodeMin [2][]float64
	// BaseMin[t]: the closest any bot of team t came to the enemy base
	BaseMin [2]float64
	// Army metrics (M9), sampled once per second of Active:
	//   - FirstContact: the first second with a fight (an engaged pair: two
	//     living enemies within fightEngageM); -1 if none.
	//   - FirstBig: the first second with a fight of at least BigT bodies.
	//   - MaxFight: the most bodies in one fight (engaged players of both
	//     teams joined by fightLinkM links, with both teams in it).
	//   - BigSec: seconds with a fight of at least BigT bodies.
	//   - Together: the mean share of all engaged bodies that were in the
	//     largest fight, over the seconds with at least 6 engaged.
	//   - MeanFight: the mean largest fight over those seconds.
	//   - Front: the side the winner started on (0 = the map's base 0, "west").
	FirstContact, FirstBig float64
	MaxFight, BigSec       int
	Together, MeanFight    float64
	BigT                   int
	WinSide                int
	Gauge                  [2]float64
	Area                   [2]float64
	SwapBases              bool
	// M14 riding: Travel is the mean seconds from a (re)spawn to the first
	// second engaged (an enemy within fightEngageM), over TravelN trips;
	// Ride sums the bots' RideStats: mount casts started, mounted, got off,
	// seconds ridden, horses fallen, ride guard brakes; RideKm the distance.
	Travel    float64
	TravelN   int
	Ride      [9]int
	RideFalls []string `json:"-"` // mounted ledge falls: takeoff, speed, drop
	RideKm    float64
	// M16 pace: player deaths, living player-seconds of Active (sampled
	// once per second), and kills/deaths per style.
	Deaths   [2]int
	AliveSec int
	StyleKD  map[string][2]int
}

type mapWarSummary struct {
	Results, Draws            int
	Wins                      [2]int
	MeanMin, MinMin, MaxMin   float64
	KillsPerWar, TowersPerWar float64
	Stuck, FreeStuck, Failed  int
	NodeReach, BaseReach      string
	NodeReachWars             []int // wars in which some bot came within mining range of node k
	EnemyBaseWars             [2]int
	// M9 army metrics (see mapWar)
	WinSide                       [2]int  // wins by the side started on: base 0 ("west") / base 1
	GaugeEnds                     int     // wars ended by a gauge reaching 0 (a base kill)
	FirstContact, FirstBig        float64 // mean minutes (wars without one count as the war length)
	MaxFight, MeanPeak, MeanFight float64 // largest fight: overall max, mean of per-war peaks, mean while fighting
	Together                      float64
	BigSec                        float64 // mean seconds per war with a big fight
	BigWars                       int     // wars with a big fight
	// M16 pace
	MeanLifeSec float64           // living player-seconds / player deaths, over all wars
	StyleKD     map[string][2]int // kills, deaths per style, summed
}

func summarise(wars []mapWar) mapWarSummary {
	s := mapWarSummary{MinMin: math.Inf(1)}
	if len(wars) == 0 {
		return s
	}
	s.NodeReachWars = make([]int, len(wars[0].NodeMin[0]))
	s.StyleKD = map[string][2]int{}
	alive, deaths := 0, 0
	for _, w := range wars {
		alive += w.AliveSec
		deaths += w.Deaths[0] + w.Deaths[1]
		for st, kd := range w.StyleKD {
			c := s.StyleKD[st]
			c[0] += kd[0]
			c[1] += kd[1]
			s.StyleKD[st] = c
		}
		if w.Result {
			s.Results++
		}
		switch w.Winner {
		case 0, 1:
			s.Wins[w.Winner]++
		default:
			s.Draws++
		}
		s.MeanMin += w.Minutes
		s.MinMin = math.Min(s.MinMin, w.Minutes)
		s.MaxMin = math.Max(s.MaxMin, w.Minutes)
		s.KillsPerWar += float64(w.Kills[0] + w.Kills[1])
		s.TowersPerWar += float64(w.Towers[0] + w.Towers[1])
		for k := 0; k < 2; k++ {
			s.Stuck += w.Stuck[k]
			s.FreeStuck += w.FreeStuck[k]
			if w.BaseMin[k] <= 30 {
				s.EnemyBaseWars[k]++
			}
		}
		s.Failed += w.Failed
		if w.Winner == 0 || w.Winner == 1 {
			s.WinSide[w.WinSide]++
		}
		if w.Reason == war.ReasonGauge || w.Reason == war.ReasonBothZero {
			s.GaugeEnds++
		}
		fc, fb := w.FirstContact, w.FirstBig
		if fc < 0 {
			fc = w.Minutes * 60
		}
		if fb < 0 {
			fb = w.Minutes * 60
		} else {
			s.BigWars++
		}
		s.FirstContact += fc / 60
		s.FirstBig += fb / 60
		s.MaxFight = math.Max(s.MaxFight, float64(w.MaxFight))
		s.MeanPeak += float64(w.MaxFight)
		s.MeanFight += w.MeanFight
		s.Together += w.Together
		s.BigSec += float64(w.BigSec)
		for k := range s.NodeReachWars {
			if math.Min(w.NodeMin[0][k], w.NodeMin[1][k]) <= 5 {
				s.NodeReachWars[k]++
			}
		}
	}
	nf := float64(len(wars))
	if deaths > 0 {
		s.MeanLifeSec = float64(alive) / float64(deaths)
	}
	s.MeanMin /= nf
	s.KillsPerWar /= nf
	s.TowersPerWar /= nf
	s.FirstContact /= nf
	s.FirstBig /= nf
	s.MeanPeak /= nf
	s.MeanFight /= nf
	s.Together /= nf
	s.BigSec /= nf
	var b strings.Builder
	for k, c := range s.NodeReachWars {
		fmt.Fprintf(&b, "c%d %d/%d ", k+1, c, len(wars))
	}
	s.NodeReach = strings.TrimSpace(b.String())
	s.BaseReach = fmt.Sprintf("A %d/%d B %d/%d", s.EnemyBaseWars[0], len(wars), s.EnemyBaseWars[1], len(wars))
	return s
}

// runMapWar plays one full war of mode on map id with ai on both teams.
func runMapWar(t *testing.T, id, mode string, seed uint64, swap bool, ai string) mapWar {
	t.Helper()
	m, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.Rules(mode)
	if err != nil {
		t.Fatal(err)
	}
	if v, err := strconv.Atoi(os.Getenv("MAPWARS_MAXSEC")); err == nil && v > 0 {
		r.Mode.MaxDurationSec = v // a short war (profiling, smoke runs)
	}
	dir := filepath.Join("..", "maps", id)
	bd, err := loadBotData("../data/master.json", "../data/tuning.json", dir, id, mode)
	if err != nil {
		t.Fatal(err)
	}
	smp, err := loadBotData("../data/master.json", "../data/tuning.json", dir, id, mode) // the server's own map copy
	if err != nil {
		t.Fatal(err)
	}
	if os.Getenv("MAPWARS_SWAPBASES") != "" {
		// team A at the east base (M8): on a rotate180 map the same war
		// turned round, so a lean to one compass side shows against the teams
		for _, mp := range []*mapdata.Map{smp.mp, bd.mp} {
			mp.Bases[0], mp.Bases[1] = mp.Bases[1], mp.Bases[0]
		}
	}
	g := NewGame(m, r, smp.mp)
	s := NewServer(ServerConfig{Version: m.Version, Map: id, Mode: mode, Game: g})
	g.sendJSON = func(c *Client, p []byte) { c.SendFrame(frameType(p), p) }
	g.sendDgram = func(c *Client, b []byte) { c.conn.SendDatagram(b) }
	hz := int(g.hz)
	var ais [2]string
	if ai != "" {
		ais = [2]string{ai, ai}
	}
	nBots := 2 * r.Mode.PlayersPerTeam
	var bots []*lockBot
	var hub *devbot.ArmyHub // MAPWARS_NOARMY: the bots without commanders (the M8 tactics)
	if os.Getenv("MAPWARS_NOARMY") == "" {
		hub = devbot.NewArmyHub()
	}
	for i := 0; i < nBots; i++ {
		idx := i
		if swap {
			idx ^= 1
		}
		bots = append(bots, joinLockBotCfg(t, s, devbot.Config{Index: idx, Seed: seed, Master: bd.master, Map: bd.mp, Mode: bd.mode, AITeams: ais, Army: hub,
			NoRide: os.Getenv("MAPWARS_NORIDE") != ""}))
	}
	w := g.lobby.war
	res := mapWar{Seed: seed, BaseMin: [2]float64{math.Inf(1), math.Inf(1)}, FreeAt: map[[2]int]int{}, FallAt: map[[2]int]int{},
		FirstContact: -1, FirstBig: -1, BigT: bigFightT(r.Mode.PlayersPerTeam), SwapBases: os.Getenv("MAPWARS_SWAPBASES") != ""}
	var fs fightSampler
	fightSecs := 0
	var ptIDs []uint32
	tripFrom := map[uint32]int{} // player → the second it (re)spawned, until it is engaged
	wasDead := map[uint32]bool{}
	nodes := smp.mp.Crystals
	for k := 0; k < 2; k++ {
		res.NodeMin[k] = make([]float64, len(nodes))
		for i := range res.NodeMin[k] {
			res.NodeMin[k][i] = math.Inf(1)
		}
	}
	maxTicks := hz * (m.Config.PreparationSec + 60 + r.Mode.MaxDurationSec + 30)
	tr := newWarTracker(id, seed, swap)
	defer tr.close()
	activeAt, tick := -1, 0
	for ; tick < maxTicks && w.Phase != war.Resolution; tick++ {
		g.step()
		for _, lb := range bots {
			lb.exchange(t, s)
		}
		if w.Phase != war.Active {
			continue
		}
		if activeAt < 0 {
			activeAt = tick
		}
		tr.sample(g, tick-activeAt)
		if (tick-activeAt)%hz != 0 {
			continue
		}
		fs.pts, ptIDs = fs.pts[:0], ptIDs[:0]
		sec := (tick - activeAt) / hz
		for _, e := range g.order {
			if !e.isPlayer() || e.actor.Team > 1 {
				continue
			}
			if e.actor.Dead {
				wasDead[e.id] = true
				delete(tripFrom, e.id)
				continue
			}
			if _, ok := tripFrom[e.id]; (wasDead[e.id] || sec == 0) && !ok {
				tripFrom[e.id] = sec
			}
			wasDead[e.id] = false
			fs.pts = append(fs.pts, fightPt{e.actor.X, e.actor.Z, int(e.actor.Team)})
			ptIDs = append(ptIDs, e.id)
		}
		largest, engaged := fs.sample()
		for _, i := range fs.eng {
			if from, ok := tripFrom[ptIDs[i]]; ok {
				res.Travel += float64(sec - from)
				res.TravelN++
				delete(tripFrom, ptIDs[i])
			}
		}
		if os.Getenv("MAPWARS_DEBUG") != "" && (tick-activeAt)%(15*hz) == 0 {
			var alive, eng [2]int
			for i, p := range fs.pts {
				alive[p.team]++
				if slices.Contains(fs.eng, i) {
					eng[p.team]++
				}
			}
			t.Logf("  t=%3ds alive %d/%d engaged %d/%d largest fight %d", (tick-activeAt)/hz, alive[0], alive[1], eng[0], eng[1], largest)
		}
		if engaged > 0 {
			sec := float64(tick-activeAt) / float64(hz)
			if res.FirstContact < 0 {
				res.FirstContact = sec
			}
			if largest >= res.BigT {
				if res.FirstBig < 0 {
					res.FirstBig = sec
				}
				res.BigSec++
			}
			res.MaxFight = max(res.MaxFight, largest)
			if engaged >= 6 {
				res.Together += float64(largest) / float64(engaged)
				res.MeanFight += float64(largest)
				fightSecs++
			}
		}
		for _, e := range g.order {
			if !e.isPlayer() || e.actor.Dead || e.actor.Team > 1 {
				continue
			}
			res.AliveSec++
			k := int(e.actor.Team)
			for i, c := range nodes {
				res.NodeMin[k][i] = math.Min(res.NodeMin[k][i], math.Hypot(e.actor.X-c.X, e.actor.Z-c.Z))
			}
			eb := smp.mp.Bases[1-k]
			res.BaseMin[k] = math.Min(res.BaseMin[k], math.Hypot(e.actor.X-eb.X, e.actor.Z-eb.Z))
		}
	}
	if activeAt < 0 {
		t.Fatalf("%s: the war never became Active (phase %v)", id, w.Phase)
	}
	res.Minutes = float64(tick-activeAt) / float64(hz) / 60
	res.Result = w.Phase == war.Resolution
	res.Winner, res.Reason = int(w.Result.Winner), w.Result.Reason
	if !res.Result {
		res.Winner, res.Reason = -1, "tick_cap"
	}
	if res.TravelN > 0 {
		res.Travel /= float64(res.TravelN)
	}
	if fightSecs > 0 {
		res.Together /= float64(fightSecs)
		res.MeanFight /= float64(fightSecs)
	}
	res.WinSide = -1
	if res.Winner == 0 || res.Winner == 1 {
		res.WinSide = res.Winner
		if res.SwapBases {
			res.WinSide = 1 - res.Winner
		}
	}
	res.Gauge = [2]float64{war.DisplayUnits(w.Gauge[0]), war.DisplayUnits(w.Gauge[1])}
	res.Area[0], res.Area[1] = w.Terr.Area()
	res.StyleKD = map[string][2]int{}
	for _, e := range g.order {
		if e.isPlayer() && e.actor.Team < 2 {
			res.Kills[e.actor.Team] += e.kills
			res.Deaths[e.actor.Team] += e.deaths
			kd := res.StyleKD[e.style]
			kd[0] += e.kills
			kd[1] += e.deaths
			res.StyleKD[e.style] = kd
		}
	}
	if os.Getenv("MAPWARS_DEBUG") != "" && hub != nil {
		for k := 0; k < 2; k++ {
			for _, l := range hub.Trace(k) {
				t.Logf("  army %d: %s", k, l)
			}
		}
	}
	if os.Getenv("MAPWARS_DEBUG") != "" {
		a, b, tot := w.Terr.Counts()
		t.Logf("%s seed %d swap %v: territory A %d B %d of %d; lost A %+v B %+v", id, seed, swap, a, b, tot, w.Lost[0], w.Lost[1])
		for _, bl := range g.site.Buildings() {
			t.Logf("  building %s team %d at %.0f,%.0f done %v (rotated %.0f,%.0f)", bl.Type, bl.Team, bl.X, bl.Z, bl.Done, smp.mp.Size-bl.X, smp.mp.Size-bl.Z)
		}
	}
	for _, lb := range bots {
		st := lb.bot.Stats()
		if st.Team == 0 || st.Team == 1 {
			res.Stuck[st.Team] += st.Nav.StuckEpisodes
			res.FreeStuck[st.Team] += st.Nav.FreeStuck
			res.Falls[st.Team] += st.Nav.Falls
			rd := st.Ride
			for k, v := range [...]int{rd.Mounts, rd.Mounted, rd.Offs, rd.Ticks / 30, rd.Falls, rd.Brakes, rd.LedgeFalls, rd.Blocked, rd.FreeStuck} {
				res.Ride[k] += v
			}
			res.RideKm += rd.Metres / 1000
			for _, f := range rd.FallFrom {
				res.RideFalls = append(res.RideFalls, fmt.Sprintf("(%.0f,%.0f) v%.1f drop %.1f", f[0], f[1], f[2], f[3]))
			}
			for k, v := range [...]int{st.Nav.GuardTurns, st.Nav.GuardStops, st.Nav.GuardSteps, st.Nav.GuardStepStops} {
				res.Guard[k] += v
			}
			for _, at := range st.Nav.FallAt {
				res.FallAt[[2]int{int(at[0]) / 8 * 8, int(at[1]) / 8 * 8}]++
			}
			for _, at := range st.Nav.FreeAt {
				res.FreeAt[[2]int{int(at[0]) / 8 * 8, int(at[1]) / 8 * 8}]++
				if tr != nil {
					fmt.Fprintf(tr.f, "S %d %.2f %.2f\n", st.Team, at[0], at[1])
				}
			}
			res.Failed += st.Nav.Failed
			for k := 0; k < 2; k++ {
				res.Towers[k] = max(res.Towers[k], st.TowersDone[k])
			}
		}
	}
	return res
}

// Fight detection (M9 army metrics): a living player is engaged with an
// enemy within fightEngageM; engaged players (both teams) closer than
// fightLinkM are in the same fight (single linkage); a fight counts only
// with both teams in it.
const (
	fightEngageM = 25.0 // a caster's or archer's reach: the line it shoots at is in the fight
	fightLinkM   = 25.0
)

// bigFightT is the fight size that counts as a big battle for a mode.
func bigFightT(perTeam int) int {
	switch {
	case perTeam >= 50:
		return 30
	case perTeam >= 30:
		return 20
	case perTeam >= 15:
		return 10
	}
	return 4
}

type fightPt struct {
	x, z float64
	team int
}

type fightSampler struct {
	pts    []fightPt
	eng    []int
	parent []int
}

func (f *fightSampler) find(i int) int {
	for f.parent[i] != i {
		f.parent[i] = f.parent[f.parent[i]]
		i = f.parent[i]
	}
	return i
}

// sample returns the largest fight's size and the number of engaged
// players this second.
func (f *fightSampler) sample() (largest, engaged int) {
	f.eng = f.eng[:0]
	e2, l2 := fightEngageM*fightEngageM, fightLinkM*fightLinkM
	for i, p := range f.pts {
		for _, q := range f.pts {
			if q.team != p.team && (q.x-p.x)*(q.x-p.x)+(q.z-p.z)*(q.z-p.z) <= e2 {
				f.eng = append(f.eng, i)
				break
			}
		}
	}
	n := len(f.eng)
	f.parent = f.parent[:0]
	for i := 0; i < n; i++ {
		f.parent = append(f.parent, i)
	}
	for a := 0; a < n; a++ {
		p := f.pts[f.eng[a]]
		for b := a + 1; b < n; b++ {
			q := f.pts[f.eng[b]]
			if (q.x-p.x)*(q.x-p.x)+(q.z-p.z)*(q.z-p.z) <= l2 {
				if ra, rb := f.find(a), f.find(b); ra != rb {
					f.parent[ra] = rb
				}
			}
		}
	}
	size := map[int][2]int{}
	for a := 0; a < n; a++ {
		r := f.find(a)
		c := size[r]
		c[f.pts[f.eng[a]].team]++
		size[r] = c
	}
	for _, c := range size {
		if c[0] > 0 && c[1] > 0 {
			largest = max(largest, c[0]+c[1])
		}
	}
	return largest, n
}

// warTracker (MAPWARS_TRACK=x0,z0,x1,z1[;x0,z0,x1,z1...], MAPWARS_TRACKOUT
// a file prefix): every 3rd tick of Active, one line per living player
// inside a rectangle: "tick id team x y z" (M12: the bots' tracks at a
// switchback, plotted by tools/botplot.py).
type warTracker struct {
	rects [][4]float64
	f     *os.File
}

func newWarTracker(id string, seed uint64, swap bool) *warTracker {
	v, out := os.Getenv("MAPWARS_TRACK"), os.Getenv("MAPWARS_TRACKOUT")
	if v == "" || out == "" {
		return nil
	}
	tr := &warTracker{}
	for _, r := range strings.Split(v, ";") {
		var q [4]float64
		if n, _ := fmt.Sscanf(r, "%g,%g,%g,%g", &q[0], &q[1], &q[2], &q[3]); n == 4 {
			tr.rects = append(tr.rects, q)
		}
	}
	f, err := os.Create(fmt.Sprintf("%s-%s-s%d-%v-%v.txt", out, id, seed, swap, os.Getenv("MAPWARS_SWAPBASES") != ""))
	if err != nil {
		return nil
	}
	tr.f = f
	return tr
}

func (tr *warTracker) sample(g *Game, tick int) {
	if tr == nil || tick%3 != 0 {
		return
	}
	for _, e := range g.order {
		if !e.isPlayer() || e.actor.Dead || e.actor.Team > 1 {
			continue
		}
		x, z := e.actor.X, e.actor.Z
		for _, r := range tr.rects {
			if x >= r[0] && x <= r[2] && z >= r[1] && z <= r[3] {
				fmt.Fprintf(tr.f, "%d %d %d %.2f %.2f %.2f\n", tick, e.id, e.actor.Team, x, e.actor.Y, z)
				break
			}
		}
	}
}

func (tr *warTracker) close() {
	if tr != nil && tr.f != nil {
		tr.f.Close()
	}
}
