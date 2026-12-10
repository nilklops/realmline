package main

import (
	"bytes"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"testing"

	"ryoiki/data"
	"ryoiki/devbot"
	"ryoiki/netframe"
	"ryoiki/war"
)

// TestBotBattleMetrics (development measurement, skipped unless
// BOTMETRICS=1): a war_50 with 100 dev bots in lockstep (a scratch copy of
// master.json with war_50 enabled; data/master.json is never edited), run
// for BOTMETRICS_MIN minutes of the Active phase (default 4). Once a second
// after the first contact it samples, per team:
//
//   - the front point: the mean of the midpoints between each living front
//     bot on foot and its nearest living enemy player within contactM (a
//     sample needs at least 3 such pairs);
//   - the share of the team's living front bots on foot within nearFrontM
//     of that point;
//   - the lateral spread: the standard deviation of those bots' positions
//     across the line between the bases;
//   - (share_in_contact, from the first contact on, also without a front
//     point) the share of the team's living front bots on foot with an
//     enemy player within contactM: unlike share_near_front it does not
//     drop when the fight splits into two fronts.
//
// It also counts the accepted casts (cast messages) per style and skill
// (the Shannon entropy in bits and the top skill's share per style), and
// kills per minute. Printed with t.Log, and written as JSON to
// BOTMETRICS_OUT when set. The same file runs on an older tree to compare.
// BOTMETRICS_TUNING swaps data/tuning.json for another tuning file (e.g. one
// without hit_scale, to compare hits per cast: the -dev-stats counters);
// BOTMETRICS_BOT_TUNING swaps it for the bots' own copy of the data only
// (their reach decisions), so the server's shapes can change alone.
// BOTMETRICS_CRAFTED=even|odd (the crafting balance pass): the server runs
// as with -dev-crafted and the bots on even (odd) indices join with
// devbot.CraftedLoadout; it prints per team kills, deaths, damage, the
// crafted-skill casts per skill and the winner, and per side (crafted or
// not) the kills, plus each crafted skill's share of its style's casts by
// crafted bots ("crafted" in the JSON). BOTMETRICS_SEED sets the bots'
// random seed (devbot Config.Seed), so repeated runs differ.
// BOTMETRICS_AI picks the bots' AI (devbot.ParseAISpec: v1, v2, or v2/v1
// per team; TestBotAIDuel compares two AIs), BOTMETRICS_DIFFICULTY the v2
// bots' skill level centre.
func TestBotBattleMetrics(t *testing.T) {
	if os.Getenv("BOTMETRICS") == "" {
		t.Skip("BOTMETRICS=1 runs the 100-bot war_50 measurement")
	}
	const (
		contactM   = 40.0
		nearFrontM = 40.0
		nBots      = 100
	)
	craftedOn := func(int) bool { return false }
	switch v := os.Getenv("BOTMETRICS_CRAFTED"); v {
	case "", "none":
	case "even", "odd":
		par := 0
		if v == "odd" {
			par = 1
		}
		craftedOn = func(i int) bool { return i%2 == par }
	default:
		t.Fatalf("BOTMETRICS_CRAFTED=%q: want even, odd or none", v)
	}
	var seed uint64 // BOTMETRICS_SEED: the bots' random seed (devbot Config.Seed; 0 = by index alone)
	if v, err := strconv.ParseUint(os.Getenv("BOTMETRICS_SEED"), 10, 64); err == nil {
		seed = v
	}
	crafting := os.Getenv("BOTMETRICS_CRAFTED") == "even" || os.Getenv("BOTMETRICS_CRAFTED") == "odd"
	pathMode, err := devbot.ParsePathMode(os.Getenv("BOTMETRICS_PATH"))
	if err != nil {
		t.Fatal(err)
	}
	ai, aiTeams, err := devbot.ParseAISpec(os.Getenv("BOTMETRICS_AI")) // v1, v2 or v2/v1 (per team)
	if err != nil {
		t.Fatal(err)
	}
	difficulty, _ := strconv.ParseFloat(os.Getenv("BOTMETRICS_DIFFICULTY"), 64) // v2 skill level centre (0 = default)
	minutes := 4.0
	if v, err := strconv.ParseFloat(os.Getenv("BOTMETRICS_MIN"), 64); err == nil && v > 0 {
		minutes = v
	}
	// master copy with war_50 enabled
	raw, err := os.ReadFile("../data/master.json")
	if err != nil {
		t.Fatal(err)
	}
	var mj map[string]any
	if err := json.Unmarshal(raw, &mj); err != nil {
		t.Fatal(err)
	}
	for _, md := range mj["modes"].([]any) {
		if mm := md.(map[string]any); mm["id"] == "war_50" {
			mm["enabled"] = true
		}
	}
	cp := filepath.Join(t.TempDir(), "master.json")
	out, _ := json.Marshal(mj)
	if err := os.WriteFile(cp, out, 0o644); err != nil {
		t.Fatal(err)
	}
	tuning := "../data/tuning.json"
	if p := os.Getenv("BOTMETRICS_TUNING"); p != "" {
		tuning = p
	}
	m, err := data.Load(cp, tuning)
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.Rules("war_50")
	if err != nil {
		t.Fatal(err)
	}
	botTuning := tuning
	if p := os.Getenv("BOTMETRICS_BOT_TUNING"); p != "" {
		botTuning = p
	}
	bd, err := loadBotData(cp, botTuning, "../maps/twin_river_5", "twin_river_5", "war_50")
	if err != nil {
		t.Fatal(err)
	}
	smp, err := loadBotData(cp, tuning, "../maps/twin_river_5", "twin_river_5", "war_50") // the server's own map copy
	if err != nil {
		t.Fatal(err)
	}
	g := NewGame(m, r, smp.mp)
	s := NewServer(ServerConfig{Version: m.Version, Map: "twin_river_5", Mode: "war_50", Game: g, DevCrafted: crafting})

	casts := map[uint32]map[string]int{} // caster id -> skill -> accepted casts
	hitsBy := map[string]int{}           // skill -> hits by a bot (as told to the caster)
	g.sendJSON = func(c *Client, p []byte) {
		if bytes.Contains(p, []byte(`"t":"hit"`)) {
			var hm hitMsg
			if json.Unmarshal(p, &hm) == nil && hm.Src == c.ID && hm.Skill != "" {
				hitsBy[hm.Skill]++
			}
		}
		if bytes.Contains(p, []byte(`"t":"cast"`)) {
			var cm struct {
				ID    uint32 `json:"id"`
				Skill string `json:"skill"`
			}
			if json.Unmarshal(p, &cm) == nil && cm.ID == c.ID {
				if casts[cm.ID] == nil {
					casts[cm.ID] = map[string]int{}
				}
				casts[cm.ID][cm.Skill]++
			}
		}
		c.SendFrame(netframe.FrJSON, p)
	}
	g.sendDgram = func(c *Client, b []byte) { c.conn.SendDatagram(b) }

	var bots []*lockBot
	for i := 0; i < nBots; i++ {
		bots = append(bots, joinLockBotCfg(t, s, devbot.Config{Index: i, Seed: seed, Master: bd.master, Map: bd.mp, Mode: bd.mode, Crafted: craftedOn(i), Path: pathMode, AI: ai, AITeams: aiTeams, Difficulty: difficulty}))
	}
	role := make([]devbot.Role, nBots)
	for i, lb := range bots {
		role[i] = lb.bot.Stats().Role
	}
	w := g.lobby.war
	hz := int(g.hz)
	activeAt, contactAt := -1, -1
	maxTicks := hz * (m.Config.PreparationSec + 60 + int(minutes*60))
	ob := [2][2]float64{}
	for k, b := range smp.mp.Bases {
		if k < 2 {
			ob[k] = [2]float64{b.X, b.Z}
		}
	}
	ux, uz := ob[1][0]-ob[0][0], ob[1][1]-ob[0][1]
	ul := math.Hypot(ux, uz)
	ux, uz = ux/ul, uz/ul
	vx, vz := -uz, ux

	var dump *os.File // BOTMETRICS_DUMP: every sampled second's bot positions, one JSON line each
	if p := os.Getenv("BOTMETRICS_DUMP"); p != "" {
		if dump, err = os.Create(p); err != nil {
			t.Fatal(err)
		}
		defer dump.Close()
	}
	type sample struct{ share, std float64 }
	var samples [2][]sample
	fronts := 0
	var inContact float64 // summed per team-sample share of front bots on foot within contactM of an enemy player
	inContactN := 0
	for tick := 0; tick < maxTicks && w.Phase != war.Resolution; tick++ {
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
		if tick-activeAt >= int(minutes*60)*hz {
			break
		}
		if (tick-activeAt)%hz != 0 {
			continue
		}
		// one sample
		type pos struct{ x, z float64 }
		var players [2][]pos
		for _, e := range g.order {
			if e.isPlayer() && !e.actor.Dead {
				players[e.actor.Team] = append(players[e.actor.Team], pos{e.actor.X, e.actor.Z})
			}
		}
		if dump != nil {
			type dot struct {
				Team, Role, Style int
				X, Z              float64
				Dead              bool
				Kind              int
			}
			var ds []dot
			for i, lb := range bots {
				if e := g.ents[lb.c.ID]; e != nil {
					ds = append(ds, dot{int(e.actor.Team), int(role[i]), i % 7, e.actor.X, e.actor.Z, e.actor.Dead, int(e.actor.Kind)})
				}
			}
			line, _ := json.Marshal(map[string]any{"t": (tick - activeAt) / hz, "bots": ds})
			dump.Write(append(line, '\n'))
		}
		for team := 0; team < 2; team++ {
			var fb []pos
			for i, lb := range bots {
				e := g.ents[lb.c.ID]
				if role[i] != devbot.RoleFront || e == nil || e.actor.Dead || int(e.actor.Team) != team || e.actor.Kind != 0 {
					continue
				}
				fb = append(fb, pos{e.actor.X, e.actor.Z})
			}
			var mx, mz float64
			n := 0
			for _, p := range fb {
				best, bd := pos{}, math.Inf(1)
				for _, q := range players[1-team] {
					if d := math.Hypot(q.x-p.x, q.z-p.z); d < bd {
						best, bd = q, d
					}
				}
				if bd <= contactM {
					mx, mz = mx+(p.x+best.x)/2, mz+(p.z+best.z)/2
					n++
				}
			}
			if len(fb) > 0 && contactAt >= 0 {
				inContact += float64(n) / float64(len(fb))
				inContactN++
			}
			if n < 3 || len(fb) == 0 {
				continue
			}
			if contactAt < 0 {
				contactAt = tick
			}
			mx, mz = mx/float64(n), mz/float64(n)
			near := 0
			var sl, sl2 float64
			for _, p := range fb {
				if math.Hypot(p.x-mx, p.z-mz) <= nearFrontM {
					near++
				}
				l := (p.x-mx)*vx + (p.z-mz)*vz
				sl, sl2 = sl+l, sl2+l*l
			}
			k := float64(len(fb))
			samples[team] = append(samples[team], sample{float64(near) / k, math.Sqrt(math.Max(0, sl2/k-(sl/k)*(sl/k)))})
			fronts++
		}
	}
	if activeAt < 0 {
		t.Fatalf("the war never became Active (phase %v)", w.Phase)
	}
	// results
	mean := func(f func(sample) float64) float64 {
		var s float64
		n := 0
		for _, ss := range samples {
			for _, x := range ss {
				s += f(x)
				n++
			}
		}
		if n == 0 {
			return math.NaN()
		}
		return s / float64(n)
	}
	kills, deaths, mined, builds := 0, 0, 0, 0
	for _, e := range g.order {
		if e.isPlayer() {
			kills += e.kills
			deaths += e.deaths
			mined += e.mined
			builds += e.builds
		}
	}
	activeMin := minutes
	type styleStat struct {
		Casts    int            `json:"casts"`
		Skills   map[string]int `json:"skills"`
		Entropy  float64        `json:"entropy_bits"`
		TopSkill string         `json:"top_skill"`
		TopShare float64        `json:"top_share"`
	}
	styles := map[string]*styleStat{}
	totalCasts := 0
	for i, lb := range bots {
		st := devbot.StyleOf(i)
		ss := styles[st]
		if ss == nil {
			ss = &styleStat{Skills: map[string]int{}}
			styles[st] = ss
		}
		for sk, n := range casts[lb.c.ID] {
			ss.Skills[sk] += n
			ss.Casts += n
			totalCasts += n
		}
	}
	for _, ss := range styles {
		for sk, n := range ss.Skills {
			p := float64(n) / float64(ss.Casts)
			ss.Entropy -= p * math.Log2(p)
			if p > ss.TopShare {
				ss.TopShare, ss.TopSkill = p, sk
			}
		}
	}
	nFront := 0
	for _, r := range role {
		if r == devbot.RoleFront {
			nFront++
		}
	}
	res := map[string]any{
		"bots": nBots, "front_bots": nFront, "active_min": activeMin,
		"first_contact_s":  float64(contactAt-activeAt) / float64(hz),
		"samples":          fronts,
		"share_near_front": mean(func(s sample) float64 { return s.share }),
		"lateral_std_m":    mean(func(s sample) float64 { return s.std }),
		"share_in_contact": inContact / math.Max(1, float64(inContactN)),
		"kills_per_min":    float64(kills) / activeMin,
		"deaths_per_min":   float64(deaths) / activeMin,
		"casts_per_min":    float64(totalCasts) / activeMin,
		"mined":            mined,
		"builds":           builds,
		"styles":           styles,
		"stat_casts":       g.stats.casts, // the -dev-stats counters
		"stat_hits":        g.stats.hits,
		"hits_per_cast":    float64(g.stats.hits) / math.Max(1, float64(g.stats.casts)),
	}
	// hits per accepted cast by geometry (cones longer than 5 m: long_cone)
	geomHits := map[string][2]int{}
	for _, cs := range casts {
		for sk, n := range cs {
			k := m.Skills[sk]
			if k == nil {
				continue
			}
			geo := k.Geometry
			if geo == "cone" && k.RangeM > 5 {
				geo = "long_cone"
			}
			v := geomHits[geo]
			v[0] += n
			geomHits[geo] = v
		}
	}
	for sk, n := range hitsBy {
		if k := m.Skills[sk]; k != nil {
			geo := k.Geometry
			if geo == "cone" && k.RangeM > 5 {
				geo = "long_cone"
			}
			v := geomHits[geo]
			v[1] += n
			geomHits[geo] = v
		}
	}
	byGeom := map[string]any{}
	for geo, v := range geomHits {
		byGeom[geo] = map[string]any{"casts": v[0], "hits": v[1], "hits_per_cast": float64(v[1]) / math.Max(1, float64(v[0]))}
	}
	res["by_geometry"] = byGeom
	var ns devbot.NavStats
	for _, lb := range bots {
		x := lb.bot.Stats().Nav
		ns.WalkTicks += x.WalkTicks
		ns.StuckEpisodes += x.StuckEpisodes
		ns.FreeStuck += x.FreeStuck
		ns.NoRouteTicks += x.NoRouteTicks
		ns.PartialTicks += x.PartialTicks
		ns.Searches += x.Searches
		ns.Failed += x.Failed
		ns.Arrived += x.Arrived
	}
	walkMin := float64(ns.WalkTicks) / float64(hz) / 60
	res["nav"] = map[string]any{
		"path":                   pathMode.String(),
		"walk_bot_min":           walkMin,
		"stuck_episodes":         ns.StuckEpisodes,
		"stuck_per_walk_bot_min": float64(ns.StuckEpisodes) / math.Max(walkMin, 1e-9),
		"free_stuck_episodes":    ns.FreeStuck,
		"no_route_s":             float64(ns.NoRouteTicks) / float64(hz),
		"partial_s":              float64(ns.PartialTicks) / float64(hz),
		"unreachable_share":      float64(ns.NoRouteTicks+ns.PartialTicks) / math.Max(1, float64(ns.WalkTicks)),
		"searches":               ns.Searches,
		"failed_searches":        ns.Failed,
		"arrived":                ns.Arrived,
	}
	if crafting {
		res["crafted"] = craftedMetrics(t, m, g, bots, casts, craftedOn)
	}
	js, _ := json.MarshalIndent(res, "", "  ")
	t.Logf("%s", js)
	names := make([]string, 0, len(styles))
	for k := range styles {
		names = append(names, k)
	}
	sort.Strings(names)
	for _, k := range names {
		ss := styles[k]
		t.Logf("%-12s casts %5d  entropy %.2f bits  top %-14s %.0f%%  %v", k, ss.Casts, ss.Entropy, ss.TopSkill, 100*ss.TopShare, ss.Skills)
	}
	if p := os.Getenv("BOTMETRICS_OUT"); p != "" {
		if err := os.WriteFile(p, js, 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// craftedMetrics is the BOTMETRICS_CRAFTED part of TestBotBattleMetrics:
// per team kills, deaths, damage, crafted-skill casts per skill, crafted
// bots and the winner (the war's result, or the gauge leader when the run
// ended before Resolution: -1 = even); per side (crafted bots or not) the
// kills, deaths and damage; each crafted skill's share of the casts its
// style's crafted bots made.
func craftedMetrics(t *testing.T, m *data.Master, g *Game, bots []*lockBot, casts map[uint32]map[string]int, craftedOn func(int) bool) map[string]any {
	type side struct {
		Bots, Kills, Deaths, Damage int
		CraftedCasts                map[string]int `json:",omitempty"`
	}
	var teams [2]side
	var sides [2]side              // [0] non-crafted bots, [1] crafted bots
	styleCasts := map[string]int{} // style -> casts by its crafted bots
	skillCasts := map[string]int{} // crafted skill -> casts
	for i, lb := range bots {
		e := g.ents[lb.c.ID]
		if e == nil {
			continue
		}
		tm := &teams[e.actor.Team]
		sd := &sides[0]
		if craftedOn(i) {
			sd = &sides[1]
		}
		for _, x := range []*side{tm, sd} {
			x.Bots++
			x.Kills += e.kills
			x.Deaths += e.deaths
			x.Damage += e.damage
		}
		for sk, n := range casts[lb.c.ID] {
			if craftedOn(i) {
				styleCasts[lb.c.Style] += n
			}
			if k := m.Skills[sk]; k != nil && k.RequiresWeapon != "" {
				if tm.CraftedCasts == nil {
					tm.CraftedCasts = map[string]int{}
				}
				tm.CraftedCasts[sk] += n
				skillCasts[sk] += n
			}
		}
	}
	w := g.lobby.war
	winner, by := int(w.Result.Winner), "result"
	if w.Phase != war.Resolution {
		by = "gauge"
		switch {
		case w.Gauge[0] > w.Gauge[1]:
			winner = 0
		case w.Gauge[1] > w.Gauge[0]:
			winner = 1
		default:
			winner = -1
		}
	}
	share := map[string]float64{}
	var ids []string
	for _, wp := range m.Crafting.Weapons {
		for _, id := range wp.Skills {
			ids = append(ids, id)
			share[id] = float64(skillCasts[id]) / math.Max(1, float64(styleCasts[wp.Style]))
		}
	}
	for k, tm := range teams {
		t.Logf("team %d: bots %d kills %d deaths %d damage %d crafted casts %v", k, tm.Bots, tm.Kills, tm.Deaths, tm.Damage, tm.CraftedCasts)
	}
	ratio := float64(sides[1].Kills) / math.Max(1, float64(sides[0].Kills))
	t.Logf("winner %d (by %s, gauge %d/%d); crafted side kills %d, other side %d: ratio %.3f", winner, by, w.Gauge[0], w.Gauge[1], sides[1].Kills, sides[0].Kills, ratio)
	for _, id := range ids {
		t.Logf("  %-16s casts %4d  share of its style's crafted-bot casts %.1f%%", id, skillCasts[id], 100*share[id])
	}
	return map[string]any{
		"teams": teams, "sides": map[string]side{"plain": sides[0], "crafted": sides[1]},
		"winner": winner, "winner_by": by, "gauge": w.Gauge,
		"kill_ratio": ratio, "skill_share": share, "skill_casts": skillCasts, "style_casts": styleCasts,
	}
}
