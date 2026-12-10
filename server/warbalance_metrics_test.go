package main

import (
	"encoding/json"
	"math"
	"os"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"ryoiki/combat"
	"ryoiki/data"
	"ryoiki/devbot"
	"ryoiki/netframe"
	"ryoiki/war"
)

// TestWarBalanceMetrics (development measurement, skipped unless
// WARMETRICS=1): a dev-bot war in lockstep, faster than real time, measuring
// the mass-war balance.
//
//	WARMETRICS_MODE   the mode (default war_30; 2 × players_per_team bots)
//	WARMETRICS_MAP    the map (default takane_30)
//	WARMETRICS_MIN    the Active minutes to run at most (default: the whole war)
//	WARMETRICS_WARSEC the war's length in seconds (a battle room's 試合時間: the
//	                  gauge damage scaled, data.Rules.WithWarLength; default the mode's)
//	WARMETRICS_SEEDS  comma-separated bot seeds (default 1,2,3): one war each
//	WARMETRICS_TUNING / WARMETRICS_MASTER  other data files
//	WARMETRICS_OUT    the JSON of every run and their mean
//	WARMETRICS_DETAIL any value: also hss_<style>/<skill> and dss_… (damaging
//	                  hits and damage on enemy players per player of the style)
//	WARMETRICS_STYLES "classic": the 7 styles before the healer
//	                  (devbot.ClassicStyleOf; the healer round's baseline);
//	                  "" (default): devbot.StyleOf, one healer in six
//	WARMETRICS_SYNC   any value: snapshots and frames reach the bots
//	                  synchronously, so a seed always gives the same war
//	WARMETRICS_SAME   any value (with formation): no per-war variety of the
//	                  commanders (devbot ArmyHub.Same)
//	WARMETRICS_ARMY   "" (default: no commander, each bot on its own, as in
//	                  round 1), "army" (the team commanders' one line) or
//	                  "formation" (the commanders' squads in formation, as
//	                  -dev-bots runs them)
//
// Per war: deaths per minute, life length and time to kill (from the first
// enemy hit after full HP to the death), the kills by the killing skill's
// geometry (area: circle, cone, ground, line, dash, arc; single: projectile
// and the rest), the damage share of barrages (land_ms > 0), each side's
// gauge drain per minute (and its sources), the mean targets per area hit
// (direct hits of one skill by one caster in one tick), how often one such
// hit reaches more than war_pace.area_share_cap (6) infantry, the share of
// living players under brace and mark, kills per player per style, and
// (round 3) assists per player per style and the contribution per player
// (kills + 0.5·assists; cpp_*). Bot-pace round: deaths per minute by
// 3-minute window (deaths_win*), the front bots' time and calm share by
// the commander's state in their order (bh_st_share*, bh_st_calm*:
// gather, advance, engage, fallback, regroup, none) and the wings'
// marches to another wing's fight (cmd_joins_t*).
func TestWarBalanceMetrics(t *testing.T) {
	if os.Getenv("WARMETRICS") == "" {
		t.Skip("WARMETRICS=1 runs the dev-bot war balance measurement")
	}
	seeds := []uint64{1, 2, 3}
	if v := os.Getenv("WARMETRICS_SEEDS"); v != "" {
		seeds = nil
		for _, f := range strings.Split(v, ",") {
			n, err := strconv.ParseUint(strings.TrimSpace(f), 10, 64)
			if err != nil {
				t.Fatal(err)
			}
			seeds = append(seeds, n)
		}
	}
	var runs []map[string]float64
	var keys []string
	for _, seed := range seeds {
		r := warBalanceRun(t, seed)
		runs = append(runs, r)
		ks := make([]string, 0, len(r))
		for k := range r {
			ks = append(ks, k)
		}
		sort.Strings(ks)
		var b strings.Builder
		for _, k := range ks {
			b.WriteString("  " + k + " = " + strconv.FormatFloat(r[k], 'f', 3, 64) + "\n")
		}
		t.Logf("seed %d:\n%s", seed, b.String())
		for _, k := range ks {
			found := false
			for _, x := range keys {
				if x == k {
					found = true
				}
			}
			if !found {
				keys = append(keys, k)
			}
		}
	}
	sort.Strings(keys)
	mean := map[string]float64{}
	var b strings.Builder
	for _, k := range keys {
		var s float64
		n := 0
		for _, r := range runs {
			if v, ok := r[k]; ok && !math.IsNaN(v) {
				s += v
				n++
			}
		}
		if n > 0 {
			mean[k] = s / float64(n)
		}
		b.WriteString("  " + k + " = " + strconv.FormatFloat(mean[k], 'f', 3, 64) + "\n")
	}
	t.Logf("mean of %d wars:\n%s", len(runs), b.String())
	if p := os.Getenv("WARMETRICS_OUT"); p != "" {
		js, _ := json.MarshalIndent(map[string]any{"runs": runs, "mean": mean}, "", "  ")
		if err := os.WriteFile(p, js, 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// warGeomClass: "area" (circle, cone, ground, line, dash, donut, quake),
// "single" (projectile, arc and the basic attacks), "other" (self, a
// summon's skill, none: a kill by a DoT alone).
func warGeomClass(id string, sk *data.Skill) string {
	if sk == nil {
		return "other"
	}
	if strings.HasPrefix(id, "basic_") {
		return "single"
	}
	switch sk.Geometry {
	case "circle", "cone", "ground", "line", "dash", "donut", "quake":
		return "area"
	case "projectile", "arc":
		return "single"
	}
	return "other"
}

func warBalanceRun(t *testing.T, seed uint64) map[string]float64 {
	mode := cmpOr(os.Getenv("WARMETRICS_MODE"), "war_30")
	mapID := cmpOr(os.Getenv("WARMETRICS_MAP"), "takane_30")
	master := cmpOr(os.Getenv("WARMETRICS_MASTER"), "../data/master.json")
	tuning := cmpOr(os.Getenv("WARMETRICS_TUNING"), "../data/tuning.json")
	m, err := data.Load(master, tuning)
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.Rules(mode)
	if err != nil {
		t.Fatal(err)
	}
	// WARMETRICS_WARSEC: the war's length in seconds (a battle room's 試合時間, -war-sec)
	if v, err := strconv.Atoi(os.Getenv("WARMETRICS_WARSEC")); err == nil && v > 0 {
		r = r.WithWarLength(v)
	}
	bd, err := loadBotData(master, tuning, "../maps/"+mapID, mapID, mode)
	if err != nil {
		t.Fatal(err)
	}
	smp, err := loadBotData(master, tuning, "../maps/"+mapID, mapID, mode)
	if err != nil {
		t.Fatal(err)
	}
	g := NewGame(m, r, smp.mp)
	s := NewServer(ServerConfig{Version: m.Version, Map: mapID, Mode: mode, Game: g})
	if os.Getenv("WARMETRICS_SYNC") != "" {
		// synchronous delivery (TestBotFullWar): the same seed gives the same war
		g.sendJSON = func(c *Client, p []byte) { c.SendFrame(netframe.FrJSON, p) }
		g.sendDgram = func(c *Client, b []byte) { c.conn.SendDatagram(b) }
	}
	nBots := 2 * r.Mode.PlayersPerTeam
	shareCap := 0
	if m.Tuning.WarPace != nil {
		shareCap = m.Tuning.WarPace.AreaShareCap
	}
	if shareCap <= 0 {
		shareCap = 6 // the AFTER cap, counted as "would share" on an older tree
	}

	w := g.lobby.war
	active := func() bool { return w.Phase == war.Active }
	styleOf := map[uint32]string{}
	type life struct {
		since, engaged int64 // alive since; first enemy hit after full HP (0 = none)
		dead           bool
	}
	lives := map[uint32]*life{}
	var lifeS, ttkS []float64
	lastSkill := map[[2]uint32]string{} // (dst, src) -> the last direct skill
	killsGeom := map[string]int{}
	killsStyle := map[string]int{}
	killsSkill := map[string]int{} // the killer's last direct skill on the victim
	dmgTotal, dmgBarrage := 0, 0
	dmgGeom := map[string]int{}
	dmgStyle := map[string]int{} // damage to enemy players by style
	dmgSkill := map[string]int{}
	detail := os.Getenv("WARMETRICS_DETAIL") != ""
	hitsStyleSkill := map[string]int{} // WARMETRICS_DETAIL: "style/skill" -> damaging hits on enemy players
	dmgStyleSkill := map[string]int{}
	areaHits, areaTargets, shareHits := 0, 0, 0
	areaSkHits, areaSkTgt := map[string]int{}, map[string]int{} // WARMETRICS_DETAIL: per area skill
	barHits, barTargets := 0, 0                                 // barrage area hits (land_ms > 0)
	braceN, markN, aliveN := 0, 0, 0
	gBraceN, gAliveN := 0, 0 // guardians only
	crowdS := 0              // allies within crowdM of each living infantry, summed over the samples
	const crowdM = 4.0
	deaths := [2]int{}
	var deathsWin [4]int // deaths by 3-minute window of the Active phase (bot-pace round)
	act0 := int64(-1)
	// round 4: who killed whom (style pairs), and infiltrator dives
	killPair := map[[2]string]int{} // (killer style, victim style)
	deathsStyle := map[string]int{}
	type dive struct {
		diver, victim                              uint32
		at                                         int64
		killed, killedByDiver, disarmed, diverDied bool
	}
	var dives []*dive
	// the healer (2026-12-09): HP healed on allies, heals by skill, saves
	// (a heal on an ally at or under saveHP of its max that is still alive
	// saveMs later), barrier absorption, deaths and kills of healers
	const saveHP, saveMs = 0.3, 5000
	healTotal, absorbed := 0, 0
	healSkill := map[string]int{}
	type pendSave struct {
		dst uint32
		at  int64
	}
	var pend []pendSave
	saves := 0
	diedAt := map[uint32][]int64{}
	lastDive := map[uint32]int64{} // diver -> start of its last dive
	const diveWinMs, diveGapMs, diveNearM, diveWallM = 8000, 10000, 4.0, 15.0
	baseU := [2][2]float64{}
	{
		a, b := smp.mp.Bases[0], smp.mp.Bases[1]
		l := math.Hypot(float64(b.X-a.X), float64(b.Z-a.Z))
		baseU[0] = [2]float64{float64(b.X-a.X) / l, float64(b.Z-a.Z) / l}
		baseU[1] = [2]float64{-baseU[0][0], -baseU[0][1]}
	}
	isCaster := func(st string) bool { return st == "pyromancer" || st == "frostbinder" || st == "stormcaller" }
	g.evTap = func(now int64, evs []combat.Event) {
		if !active() {
			return
		}
		if act0 < 0 {
			act0 = now
		}
		type key struct {
			src   uint32
			skill string
			at    int64
		}
		groups := map[key]int{}
		for i := range evs {
			ev := &evs[i]
			switch ev.Kind {
			case combat.EvHit:
				d := g.eng.Actor(ev.Dst)
				src := g.eng.Actor(ev.Src)
				if d == nil || src == nil || d.Kind != combat.KindInfantry && d.Kind != combat.KindSummon || d.Team >= 2 || src.Team == d.Team {
					continue
				}
				if l := lives[ev.Dst]; l != nil && l.engaged == 0 && ev.Amount > 0 {
					l.engaged = now
				}
				absorbed += ev.Absorbed
				if _, ok := styleOf[ev.Src]; !ok {
					continue // a tower or other non-player source
				}
				sk := m.Skills[ev.Skill]
				dmgTotal += ev.Amount
				dmgStyle[styleOf[ev.Src]] += ev.Amount
				dmgSkill[ev.Skill] += ev.Amount
				if detail {
					k := styleOf[ev.Src] + "/" + cmpOr(ev.Skill, "dot")
					dmgStyleSkill[k] += ev.Amount
					if ev.Amount > 0 {
						hitsStyleSkill[k]++
					}
				}
				dmgGeom[warGeomClass(ev.Skill, sk)] += ev.Amount
				if sk != nil && sk.LandMs > 0 {
					dmgBarrage += ev.Amount
				}
				if ev.Status == "" {
					lastSkill[[2]uint32{ev.Dst, ev.Src}] = ev.Skill
					if d.Kind == combat.KindInfantry && warGeomClass(ev.Skill, sk) == "area" {
						groups[key{ev.Src, ev.Skill, ev.AtMs}]++
					}
				}
			case combat.EvHeal:
				d := g.eng.Actor(ev.Dst)
				if d == nil || ev.Amount <= 0 {
					continue
				}
				healTotal += ev.Amount
				healSkill[ev.Skill] += ev.Amount
				if float64(d.HP-ev.Amount) <= saveHP*float64(d.MaxHP) {
					pend = append(pend, pendSave{ev.Dst, now})
				}
			case combat.EvStatusOn:
				if ev.Status == "disarm" {
					for _, dv := range dives {
						if dv.diver == ev.Src && dv.victim == ev.Dst && now-dv.at <= diveWinMs {
							dv.disarmed = true
						}
					}
				}
			case combat.EvKill:
				if _, ok := styleOf[ev.Dst]; !ok {
					continue
				}
				diedAt[ev.Dst] = append(diedAt[ev.Dst], now)
				deathsStyle[styleOf[ev.Dst]]++
				if ks, ok := styleOf[ev.Src]; ok {
					killPair[[2]string{ks, styleOf[ev.Dst]}]++
				}
				for _, dv := range dives {
					if now-dv.at > diveWinMs {
						continue
					}
					if dv.victim == ev.Dst && !dv.diverDied {
						dv.killed = true
						dv.killedByDiver = dv.killedByDiver || ev.Src == dv.diver
					}
					if dv.diver == ev.Dst && !dv.killed {
						dv.diverDied = true
					}
				}
				d := g.eng.Actor(ev.Dst)
				if d != nil && d.Team < 2 {
					deaths[d.Team]++
					if k := int((now - act0) / 180000); k >= 0 && k < len(deathsWin) {
						deathsWin[k]++
					}
				}
				if l := lives[ev.Dst]; l != nil && !l.dead {
					lifeS = append(lifeS, float64(now-l.since)/1000)
					if l.engaged > 0 {
						ttkS = append(ttkS, float64(now-l.engaged)/1000)
					}
					l.dead = true
				}
				if ks, ok := styleOf[ev.Src]; ok {
					killsStyle[ks]++
					id := lastSkill[[2]uint32{ev.Dst, ev.Src}]
					killsGeom[warGeomClass(id, m.Skills[id])]++
					killsSkill[cmpOr(id, "none")]++
				} else {
					killsGeom["no_player"]++
				}
			}
		}
		for k, n := range groups {
			areaHits++
			areaTargets += n
			if detail {
				areaSkHits[k.skill]++
				areaSkTgt[k.skill] += n
			}
			if n > shareCap {
				shareHits++
			}
			if sk := m.Skills[k.skill]; sk != nil && sk.LandMs > 0 {
				barHits++
				barTargets += n
			}
		}
	}

	var classic bool
	switch v := os.Getenv("WARMETRICS_STYLES"); v {
	case "":
	case "classic":
		classic = true
	default:
		t.Fatalf("WARMETRICS_STYLES %q: want \"\" or classic", v)
	}
	var hub *devbot.ArmyHub
	switch v := os.Getenv("WARMETRICS_ARMY"); v {
	case "":
	case "army":
		hub = devbot.NewArmyHub()
	case "formation":
		hub = devbot.NewFormationHub()
		hub.Same = os.Getenv("WARMETRICS_SAME") != "" // one wing on the centre lane every war
	default:
		t.Fatalf("WARMETRICS_ARMY %q: want \"\", army or formation", v)
	}
	var bots []*lockBot
	frontIDs := map[uint32]bool{}
	// routes (bot-brain round): where each front bot first crosses the
	// middle of the map in a life, as a lateral offset in its team's frame
	// (share of the map size), binned into routeBins
	const routeBins = 5
	var routeHist, openHist [2][routeBins]int
	crossed := map[uint32]bool{}
	lastBin := map[uint32]int{}
	routeSw, routeN := 0, 0
	// a life's first crossing of the middle line (the perpendicular
	// bisector of the bases) by front bots on foot, and those on a bridge (bot-flow round:
	// a map's high bridges)
	midSide := map[uint32]int{}
	midDone := map[uint32]bool{} // a life's first crossing counted
	crossN, crossBridge := 0, 0
	bridgeOn, bridgeUnder := 0, 0 // front bot samples on a bridge deck / below it
	var bridges []mapdataPropBox
	for _, pr := range smp.mp.Props {
		if pr.Kind == "bridge" {
			bridges = append(bridges, mapdataPropBox{pr.Min, pr.Max})
		}
	}
	mapSize := float64(smp.mp.Size)
	baseA := [2][2]float64{{float64(smp.mp.Bases[0].X), float64(smp.mp.Bases[0].Z)}, {float64(smp.mp.Bases[1].X), float64(smp.mp.Bases[1].Z)}}
	for i := 0; i < nBots; i++ {
		st := devbot.StyleOf(i)
		if classic {
			st = devbot.ClassicStyleOf(i)
		}
		lb := joinLockBotCfg(t, s, devbot.Config{Index: i, Seed: seed, Master: bd.master, Map: bd.mp, Mode: bd.mode, Army: hub, Style: st})
		bots = append(bots, lb)
		styleOf[lb.c.ID] = st
		if devbot.RoleIn(i, r.Mode.PlayersPerTeam) == devbot.RoleFront {
			frontIDs[lb.c.ID] = true
		}
	}
	hz := int(g.hz)
	maxMin := float64(r.Mode.MaxDurationSec) / 60
	if v, err := strconv.ParseFloat(os.Getenv("WARMETRICS_MIN"), 64); err == nil && v > 0 {
		maxMin = math.Min(v, maxMin)
	}
	maxTicks := hz * (m.Config.PreparationSec + 60 + int(maxMin*60))
	activeAt, endTick := -1, -1
	var stepMs, botMs []float64 // the Active phase's game ticks and the bots' exchanges (ms; lockstep, one core)
	for tick := 0; tick < maxTicks && w.Phase != war.Resolution; tick++ {
		t0 := time.Now()
		g.step()
		t1 := time.Now()
		for _, lb := range bots {
			lb.exchange(t, s)
		}
		if !active() {
			continue
		}
		stepMs = append(stepMs, float64(t1.Sub(t0).Microseconds())/1000)
		botMs = append(botMs, float64(time.Since(t1).Microseconds())/1000)
		if activeAt < 0 {
			activeAt = tick
		}
		endTick = tick
		if float64(tick-activeAt) >= maxMin*60*float64(hz) {
			break
		}
		now := g.nowMs
		if (tick-activeAt)%3 == 0 {
			// dives: an infiltrator within diveNearM of an enemy caster or
			// ranger that has a guardian or vanguard of its own within
			// diveWallM standing at least 2 m nearer the diver's side
			for id, st := range styleOf {
				if st != "infiltrator" || now-lastDive[id] < diveGapMs && lastDive[id] != 0 {
					continue
				}
				a := g.eng.Actor(id)
				if a == nil || a.Dead || a.Kind != combat.KindInfantry || a.Team > 1 {
					continue
				}
				u := baseU[a.Team]
				for cid, cst := range styleOf {
					if !isCaster(cst) && cst != "ranger" {
						continue
					}
					c := g.eng.Actor(cid)
					if c == nil || c.Dead || c.Team == a.Team || c.Kind != combat.KindInfantry || math.Hypot(c.X-a.X, c.Z-a.Z) > diveNearM {
						continue
					}
					walled := false
					for wid, wst := range styleOf {
						if wst != "guardian" && wst != "vanguard" {
							continue
						}
						w := g.eng.Actor(wid)
						if w == nil || w.Dead || w.Team != c.Team || math.Hypot(w.X-c.X, w.Z-c.Z) > diveWallM {
							continue
						}
						if (c.X-w.X)*u[0]+(c.Z-w.Z)*u[1] >= 2 {
							walled = true
							break
						}
					}
					if walled {
						dives = append(dives, &dive{diver: id, victim: cid, at: now})
						lastDive[id] = now
						break
					}
				}
			}
		}
		if (tick-activeAt)%hz == 0 {
			// crowding: same-team living infantry within crowdM of each other
			var pos [][3]float64
			for id := range styleOf {
				if a := g.eng.Actor(id); a != nil && !a.Dead && a.Kind == combat.KindInfantry && a.Team < 2 {
					pos = append(pos, [3]float64{a.X, a.Z, float64(a.Team)})
				}
			}
			for i := range pos {
				near := 0
				for j := range pos {
					if i != j && pos[i][2] == pos[j][2] && math.Hypot(pos[i][0]-pos[j][0], pos[i][1]-pos[j][1]) <= crowdM {
						near++
					}
				}
				crowdS += near
			}
		}
		for id := range styleOf {
			a := g.eng.Actor(id)
			if a == nil {
				continue
			}
			l := lives[id]
			if l == nil {
				l = &life{since: now, dead: a.Dead}
				lives[id] = l
			}
			if a.Dead {
				continue
			}
			if l.dead {
				*l = life{since: now}
				delete(crossed, id)
				delete(midSide, id)
				delete(midDone, id)
			}
			if frontIDs[id] && a.Team < 2 && a.Kind == combat.KindInfantry {
				mid := [2]float64{(baseA[0][0] + baseA[1][0]) / 2, (baseA[0][1] + baseA[1][1]) / 2}
				u := baseU[0]
				side := 1
				if (a.X-mid[0])*u[0]+(a.Z-mid[1])*u[1] < 0 {
					side = -1
				}
				for _, bx := range bridges {
					if a.X >= float64(bx.min[0]) && a.X <= float64(bx.max[0]) && a.Z >= float64(bx.min[2]) && a.Z <= float64(bx.max[2]) {
						if a.Y >= float64(bx.min[1])-1.5 {
							bridgeOn++
						} else {
							bridgeUnder++
						}
					}
				}
				if ps, ok := midSide[id]; ok && ps != side && !midDone[id] {
					midDone[id] = true
					crossN++
					for _, bx := range bridges {
						if a.X >= float64(bx.min[0])-2 && a.X <= float64(bx.max[0])+2 && a.Z >= float64(bx.min[2])-2 && a.Z <= float64(bx.max[2])+2 && a.Y >= float64(bx.min[1])-1.5 {
							crossBridge++
							break
						}
					}
				}
				midSide[id] = side
			} else {
				delete(midSide, id)
			}
			if frontIDs[id] && !crossed[id] && a.Team < 2 && a.Kind == combat.KindInfantry {
				ob := baseA[a.Team]
				u := baseU[a.Team]
				dx, dz := a.X-ob[0], a.Z-ob[1]
				L := math.Hypot(baseA[1][0]-baseA[0][0], baseA[1][1]-baseA[0][1])
				if dx*u[0]+dz*u[1] >= 0.45*L {
					crossed[id] = true
					lat := (-dx*u[1] + dz*u[0]) / mapSize // left of the axis: +
					k := int(math.Floor((lat + 0.25) / 0.1))
					k = max(0, min(routeBins-1, k))
					routeHist[a.Team][k]++
					if tick-activeAt < 150*hz {
						openHist[a.Team][k]++ // the opening march (first 150 s)
					}
					if pb, ok := lastBin[id]; ok {
						routeN++
						if pb != k {
							routeSw++
						}
					}
					lastBin[id] = k
				}
			}
			if a.HP >= a.MaxHP {
				l.engaged = 0
			}
			if (tick-activeAt)%hz == 0 && a.Kind == combat.KindInfantry {
				aliveN++
				braced := a.Status("brace", now) != nil
				if braced {
					braceN++
				}
				if styleOf[id] == "guardian" {
					gAliveN++
					if braced {
						gBraceN++
					}
				}
				if a.Status("mark", now) != nil {
					markN++
				}
			}
		}
	}
	if hub != nil && os.Getenv("WARMETRICS_TRACE") != "" {
		for k := 0; k < 2; k++ {
			t.Logf("team %d commander:\n%s", k, strings.Join(hub.Trace(k), "\n"))
		}
	}
	if activeAt < 0 {
		t.Fatalf("the war never became Active (phase %v)", w.Phase)
	}
	min := float64(endTick-activeAt+1) / float64(hz) / 60
	med := func(xs []float64) float64 {
		if len(xs) == 0 {
			return math.NaN()
		}
		sort.Float64s(xs)
		return xs[len(xs)/2]
	}
	full := float64(w.Full())
	res := map[string]float64{
		"active_min":         min,
		"deaths_per_min":     float64(deaths[0]+deaths[1]) / min,
		"life_med_s":         med(lifeS),
		"ttk_med_s":          med(ttkS),
		"ttk_p25_s":          pct(ttkS, 0.25),
		"area_hits_mean_tgt": float64(areaTargets) / math.Max(1, float64(areaHits)),
		"area_share_trig":    float64(shareHits) / math.Max(1, float64(areaHits)),
		"brace_uptime":       float64(braceN) / math.Max(1, float64(aliveN)),
		"brace_uptime_guard": float64(gBraceN) / math.Max(1, float64(gAliveN)),
		"crowd_4m":           float64(crowdS) / math.Max(1, float64(aliveN)),
		"barrage_mean_tgt":   float64(barTargets) / math.Max(1, float64(barHits)),
		"mark_uptime":        float64(markN) / math.Max(1, float64(aliveN)),
		"dmg_barrage_share":  float64(dmgBarrage) / math.Max(1, float64(dmgTotal)),
		"dmg_area_share":     float64(dmgGeom["area"]) / math.Max(1, float64(dmgTotal)),
		"resolved_by_gauge":  0,
		"step_ms_p50":        pct(stepMs, 0.5),
		"step_ms_p99":        pct(stepMs, 0.99),
		"step_ms_max":        pct(stepMs, 1),
		"bots_ms_per_tick":   pct(botMs, 0.5),
		"bots_ms_p99":        pct(botMs, 0.99),
	}
	if b, err := os.ReadFile("/proc/self/status"); err == nil {
		for _, ln := range strings.Split(string(b), "\n") {
			if f := strings.Fields(ln); len(f) >= 2 && f[0] == "VmHWM:" {
				kb, _ := strconv.ParseFloat(f[1], 64)
				res["proc_rss_peak_mb"] = kb / 1024 // the whole test process: game, bots and their map copies
			}
		}
	}
	res["war_len_min"] = float64(r.Mode.MaxDurationSec) / 60
	if w.Phase == war.Resolution && (w.Result.Reason == war.ReasonGauge || w.Result.Reason == war.ReasonBothZero) {
		res["resolved_by_gauge"] = 1
	}
	pk := 0
	for _, n := range killsGeom {
		pk += n
	}
	for _, c := range []string{"area", "single", "other", "no_player"} {
		res["kills_share_"+c] = float64(killsGeom[c]) / math.Max(1, float64(pk))
	}
	for k := 0; k < 2; k++ {
		gk := "gauge_" + strconv.Itoa(k)
		res[gk+"_drain_per_min"] = 100 * (full - float64(w.Gauge[k])) / full / min // % of the full gauge
		res[gk+"_death_per_min"] = 100 * float64(w.Lost[k].Death) / full / min
		res[gk+"_terr_per_min"] = 100 * float64(w.Lost[k].Territory) / full / min
		res[gk+"_bld_per_min"] = 100 * float64(w.Lost[k].Building) / full / min
		res[gk+"_end"] = 100 * float64(w.Gauge[k]) / full // % of the full gauge left at the end
	}
	for id, n := range killsSkill {
		res["ksk_"+id] = float64(n) / math.Max(1, float64(pk))
	}
	for id, n := range dmgSkill {
		res["dsk_"+id] = float64(n) / math.Max(1, float64(dmgTotal))
	}
	nStyle := map[string]int{}
	for _, st := range styleOf {
		nStyle[st]++
	}
	for id, n := range areaSkHits { // WARMETRICS_DETAIL: area hits per war and targets per hit, by skill
		res["ahn_"+id] = float64(n)
		res["aht_"+id] = float64(areaSkTgt[id]) / float64(n)
	}
	for k, n := range hitsStyleSkill { // WARMETRICS_DETAIL: per player
		st := k[:strings.IndexByte(k, '/')]
		res["hss_"+k] = float64(n) / float64(nStyle[st])
		res["dss_"+k] = float64(dmgStyleSkill[k]) / float64(nStyle[st])
	}
	astStyle := map[string]int{} // kill assists (assist.go), counted by the game while Active
	astTotal := 0
	for id, st := range styleOf {
		if e := g.ents[id]; e != nil {
			astStyle[st] += e.assists
			astTotal += e.assists
		}
	}
	// round 4: slot keeping in contact (the commanders), dives, kills by pair
	if hub != nil {
		var ss devbot.SlotStats
		for k := 0; k < 2; k++ {
			x := hub.SlotStats(k)
			ss.Contact, ss.In3, ss.In8, ss.Far = ss.Contact+x.Contact, ss.In3+x.In3, ss.In8+x.In8, ss.Far+x.Far
			ss.Squads, ss.Narrow = ss.Squads+x.Squads, ss.Narrow+x.Narrow
			for i := range x.OutBy {
				ss.OutBy[i] += x.OutBy[i]
			}
			for i := range x.OutLine {
				ss.OutLine[i] += x.OutLine[i]
			}
		}
		for i, n := range ss.OutBy {
			res["slot_out_mode"+strconv.Itoa(i)] = float64(n) / math.Max(1, float64(ss.Contact))
		}
		for i, n := range ss.OutLine {
			res["slot_out_line"+strconv.Itoa(i)] = float64(n) / math.Max(1, float64(ss.Contact))
		}
		res["slot_contact_in8"] = float64(ss.In8) / math.Max(1, float64(ss.Contact))
		res["slot_contact_narrow"] = float64(ss.Narrow) / math.Max(1, float64(ss.Squads))
		res["slot_contact_in3"] = float64(ss.In3) / math.Max(1, float64(ss.Contact))
		res["slot_contact_in8_nojoin"] = float64(ss.In8) / math.Max(1, float64(ss.Contact-ss.Far))
	}
	// routes and behaviour (bot-brain round)
	for k := 0; k < 2; k++ {
		tot := 0
		for _, n := range routeHist[k] {
			tot += n
		}
		ent, mean := 0.0, 0.0
		for bi, n := range routeHist[k] {
			if n == 0 {
				continue
			}
			p := float64(n) / float64(tot)
			ent -= p * math.Log2(p)
			mean += p * (float64(bi) - float64(routeBins-1)/2)
			res["rt_bin"+strconv.Itoa(bi)+"_t"+strconv.Itoa(k)] = p
		}
		res["rt_entropy_t"+strconv.Itoa(k)] = ent
		ot := 0
		for _, n := range openHist[k] {
			ot += n
		}
		for bi, n := range openHist[k] {
			res["rt_open"+strconv.Itoa(bi)+"_t"+strconv.Itoa(k)] = float64(n) / math.Max(1, float64(ot))
		}
		res["rt_mean_t"+strconv.Itoa(k)] = mean
	}
	res["cross_n"] = float64(crossN)
	res["bridge_on_samples"] = float64(bridgeOn)
	res["bridge_under_samples"] = float64(bridgeUnder)
	res["cross_bridge_share"] = float64(crossBridge) / math.Max(1, float64(crossN))
	res["rt_bot_switch"] = float64(routeSw) / math.Max(1, float64(routeN))
	if hub != nil {
		for k := 0; k < 2; k++ {
			cs := hub.CmdStats(k)
			ks := strconv.Itoa(k)
			res["cmd_states_t"+ks] = float64(cs.States)
			res["cmd_lanesw_t"+ks] = float64(cs.LaneSw)
			res["cmd_objsw_t"+ks] = float64(cs.ObjSw)
			res["cmd_moves_t"+ks] = float64(cs.Moves)
			res["cmd_joins_t"+ks] = float64(cs.Joins)
			res["cmd_anchor_rev_per_upd_t"+ks] = float64(cs.AnchorRev) / math.Max(1, float64(cs.ContactUpd))
			res["cmd_squad_rev_per_upd_t"+ks] = float64(cs.SquadRev) / math.Max(1, float64(cs.ContactUpd))
			res["cmd_contact_upd_t"+ks] = float64(cs.ContactUpd)
			for li, n := range cs.Lanes[:4] {
				res["cmd_lane"+strconv.Itoa(li)+"_t"+ks] = float64(n)
			}
		}
	}
	var bh devbot.BehaveStats
	var fl devbot.FlowStats
	heat := map[[3]int16]int32{}
	thinks, actT := 0, 0
	for _, lb := range bots {
		st := lb.bot.Stats()
		{
			f := st.Flow
			fl.Ticks += f.Ticks
			fl.Free += f.Free
			fl.Stop += f.Stop
			fl.FrontFree += f.FrontFree
			fl.FrontStop += f.FrontStop
			fl.SpeedSum += f.SpeedSum
			fl.Sprint += f.Sprint
			for i := range f.Cause {
				fl.Cause[i] += f.Cause[i]
				fl.CauseEco[i] += f.CauseEco[i]
				fl.EpCause[i] += f.EpCause[i]
			}
			for i := range f.Ep {
				fl.Ep[i] += f.Ep[i]
			}

			for k, n := range f.Heat {
				heat[k] += n
			}
		}
		thinks += st.Thinks
		actT += st.ActiveTicks
		x := st.Behave
		bh.Ticks += x.Ticks
		bh.Calm += x.Calm
		bh.MoveRev += x.MoveRev
		bh.MoveRevCalm += x.MoveRevCalm
		bh.YawFlip += x.YawFlip
		bh.TargetSw += x.TargetSw
		bh.GoalSw += x.GoalSw
		bh.Fidget += x.Fidget
		bh.Stand += x.Stand
		bh.Unstick += x.Unstick
		bh.RevStrafe += x.RevStrafe
		bh.SlotRev += x.SlotRev
		for i := range x.TicksSt {
			bh.TicksSt[i] += x.TicksSt[i]
			bh.CalmSt[i] += x.CalmSt[i]
		}
		for i := range x.SlotRevSt {
			bh.SlotRevSt[i] += x.SlotRevSt[i]
		}
		for i := range x.RevBy {
			bh.RevBy[i] += x.RevBy[i]
		}
	}
	for i, n := range bh.RevBy {
		res["bh_revby_mode"+strconv.Itoa(i)] = float64(n) / math.Max(1, float64(bh.MoveRevCalm))
	}
	res["bh_slot_rev_calm_per_min"] = float64(bh.SlotRev) / math.Max(1e-9, float64(bh.Calm)/float64(hz)/60)
	for i, n := range bh.TicksSt {
		// time by the commander's state (gather, advance, engage, fallback,
		// regroup, none) and the calm share in each
		res["bh_st_share"+strconv.Itoa(i)] = float64(n) / math.Max(1, float64(bh.Ticks))
		res["bh_st_calm"+strconv.Itoa(i)] = float64(bh.CalmSt[i]) / math.Max(1, float64(n))
	}
	for i, n := range bh.SlotRevSt {
		res["bh_slotrev_st"+strconv.Itoa(i)] = float64(n) / math.Max(1, float64(bh.SlotRev))
	}
	// flow (bot-flow round): stopped while not fighting (devbot/flow.go)
	{
		botMin := float64(fl.Ticks) / float64(hz) / 60
		res["flow_free_share"] = float64(fl.Free) / math.Max(1, float64(fl.Ticks))
		res["flow_stop_share"] = float64(fl.Stop) / math.Max(1, float64(fl.Free))
		res["flow_stop_share_front"] = float64(fl.FrontStop) / math.Max(1, float64(fl.FrontFree))
		res["flow_stop_share_eco"] = float64(fl.Stop-fl.FrontStop) / math.Max(1, float64(fl.Free-fl.FrontFree))
		res["flow_sprint_share"] = float64(fl.Sprint) / math.Max(1, float64(fl.Ticks))
		res["flow_speed_mean"] = fl.SpeedSum / math.Max(1, float64(fl.Free))
		for i, n := range fl.Ep {
			res["flow_ep"+[]string{"15", "30", "60"}[i]+"_per_botmin"] = float64(n) / math.Max(1e-9, botMin)
		}
		epN := 0
		for _, n := range fl.EpCause {
			epN += n
		}
		for i, n := range fl.Cause {
			res["flow_cause_"+devbot.StopCauseName(i)] = float64(n) / math.Max(1, float64(fl.FrontStop))
			res["flow_ecocause_"+devbot.StopCauseName(i)] = float64(fl.CauseEco[i]) / math.Max(1, float64(fl.Stop-fl.FrontStop))
			res["flow_ep30c_"+devbot.StopCauseName(i)] = float64(fl.EpCause[i]) / math.Max(1, float64(epN))
		}
		if dir := os.Getenv("WARMETRICS_HEAT"); dir != "" {
			var cells [][4]int32
			for k, n := range heat {
				cells = append(cells, [4]int32{int32(k[0]), int32(k[1]), int32(k[2]), n})
			}
			js, _ := json.Marshal(map[string]any{"map": mapID, "mode": mode, "seed": seed, "size": smp.mp.Size, "cell": 4.0, "bot_ticks": fl.Ticks, "cells": cells})
			if err := os.WriteFile(dir+"/"+mapID+"_s"+strconv.FormatUint(seed, 10)+".json", js, 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
	res["think_share"] = float64(thinks) / math.Max(1, float64(actT))
	res["bh_rev_strafe_share"] = float64(bh.RevStrafe) / math.Max(1, float64(bh.MoveRevCalm))
	{
		botMin := float64(bh.Ticks) / float64(hz) / 60
		calmMin := float64(bh.Calm) / float64(hz) / 60
		res["bh_rev_per_min"] = float64(bh.MoveRev) / math.Max(1e-9, botMin)
		res["bh_rev_calm_per_min"] = float64(bh.MoveRevCalm) / math.Max(1e-9, calmMin)
		res["bh_yawflip_calm_per_min"] = float64(bh.YawFlip) / math.Max(1e-9, calmMin)
		res["bh_target_sw_per_min"] = float64(bh.TargetSw) / math.Max(1e-9, botMin)
		res["bh_goal_sw_per_min"] = float64(bh.GoalSw) / math.Max(1e-9, botMin)
		res["bh_fidget_share_calm"] = float64(bh.Fidget) / math.Max(1, float64(bh.Calm))
		res["bh_stand_share_calm"] = float64(bh.Stand) / math.Max(1, float64(bh.Calm))
		res["bh_calm_share"] = float64(bh.Calm) / math.Max(1, float64(bh.Ticks))
		res["bh_unstick_per_min"] = float64(bh.Unstick) / math.Max(1e-9, botMin)
	}
	nDive := 0
	var dKill, dKillD, dDis, dDied float64
	for _, dv := range dives {
		nDive++
		if dv.killed {
			dKill++
		}
		if dv.killedByDiver {
			dKillD++
		}
		if dv.disarmed {
			dDis++
		}
		if dv.diverDied {
			dDied++
		}
	}
	nInf := 0
	for _, st := range styleOf {
		if st == "infiltrator" {
			nInf++
		}
	}
	res["dives_per_inf"] = float64(nDive) / math.Max(1, float64(nInf))
	res["dive_caster_killed"] = dKill / math.Max(1, float64(nDive))
	res["dive_killed_by_diver"] = dKillD / math.Max(1, float64(nDive))
	res["dive_disarmed"] = dDis / math.Max(1, float64(nDive))
	res["dive_diver_died"] = dDied / math.Max(1, float64(nDive))
	cd, cdi, rd, rdi := 0, 0, 0, 0
	for st, n := range deathsStyle {
		if isCaster(st) {
			cd += n
			cdi += killPair[[2]string{"infiltrator", st}]
		}
		if st == "ranger" {
			rd += n
			rdi += killPair[[2]string{"infiltrator", st}]
		}
	}
	res["caster_deaths_by_inf"] = float64(cdi) / math.Max(1, float64(cd))
	res["ranger_deaths_by_inf"] = float64(rdi) / math.Max(1, float64(rd))
	res["assists_per_kill"] = float64(astTotal) / math.Max(1, float64(pk))
	// the healer
	for _, p := range pend {
		died := false
		for _, at := range diedAt[p.dst] {
			died = died || (at >= p.at && at <= p.at+saveMs)
		}
		if !died {
			saves++
		}
	}
	nMend := nStyle[devbot.MenderStyle]
	res["heal_per_min"] = float64(healTotal) / min
	res["heal_share_of_dmg"] = float64(healTotal) / math.Max(1, float64(dmgTotal))
	res["absorbed_per_min"] = float64(absorbed) / min
	res["saves_per_war"] = float64(saves)
	if nMend > 0 {
		res["heal_per_mender_min"] = float64(healTotal) / float64(nMend) / min
		res["saves_per_mender"] = float64(saves) / float64(nMend)
		res["mender_deaths_pp"] = float64(deathsStyle[devbot.MenderStyle]) / float64(nMend)
	}
	for id, n := range healSkill {
		res["hsk_"+id] = float64(n) / math.Max(1, float64(healTotal))
	}
	var per, cper []float64
	for st, n := range nStyle {
		v := float64(killsStyle[st]) / float64(n)
		a := float64(astStyle[st]) / float64(n)
		res["kpp_"+st] = v
		res["app_"+st] = a
		res["cpp_"+st] = v + 0.5*a // contribution = kills + 0.5 assists
		res["dpp_"+st] = float64(dmgStyle[st]) / float64(n) / min
		per = append(per, v)
		cper = append(cper, v+0.5*a)
	}
	sort.Float64s(per)
	if len(per) > 0 && per[len(per)/2] > 0 {
		res["kpp_top_over_median"] = per[len(per)-1] / per[len(per)/2]
	}
	sort.Float64s(cper)
	if len(cper) > 0 && cper[len(cper)/2] > 0 {
		res["cpp_top_over_median"] = cper[len(cper)-1] / cper[len(cper)/2]
		res["cpp_frost_over_median"] = res["cpp_frostbinder"] / cper[len(cper)/2]
		res["cpp_inf_over_median"] = res["cpp_infiltrator"] / cper[len(cper)/2]
	}
	for k, n := range deathsWin {
		res["deaths_win"+strconv.Itoa(k)+"_per_min"] = float64(n) / 3
	}
	return res
}

func pct(xs []float64, p float64) float64 {
	if len(xs) == 0 {
		return math.NaN()
	}
	ys := append([]float64(nil), xs...)
	sort.Float64s(ys)
	return ys[int(p*float64(len(ys)-1))]
}

type mapdataPropBox struct{ min, max [3]float32 }
