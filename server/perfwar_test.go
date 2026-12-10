package main

import (
	"encoding/json"
	"os"
	"runtime/metrics"
	"strconv"
	"testing"
	"time"

	"ryoiki/data"
	"ryoiki/devbot"
	"ryoiki/netframe"
	"ryoiki/war"
)

// TestPerfWar (development measurement, skipped unless PERFWAR=1): an
// N v N dev-bot war in lockstep (as TestWarBalanceMetrics runs it), timing
// the game tick alone, without the bots' goroutines competing for the CPU.
// Repeatable on a busy machine where the live probe (tools/perf) is not.
//
//	PERFWAR_PER    players per team (default 100; mode war_50 with
//	               players_per_team = min_humans_per_team = PER)
//	PERFWAR_MODE   a mode as shipped instead (e.g. war_100 with
//	               PERFWAR_MAP=sakaino_100; PERFWAR_PER is ignored)
//	PERFWAR_MAP    the map (default homura_50)
//	PERFWAR_AFTER  Active seconds before sampling (default 150)
//	PERFWAR_SEC    Active seconds sampled (default 60)
//	PERFWAR_SEED   bot seed (default 1)
//	PERFWAR_OUT    the JSON result
//
// Reported over the sampled ticks: step() ms (p50/p95/p99/max) and its
// phase split (perf probe laps), heap allocated inside step() per tick
// (bytes, objects), and the bots' own time per tick (all bots' exchange:
// decoding, brain, encoding).
func TestPerfWar(t *testing.T) {
	if os.Getenv("PERFWAR") == "" {
		t.Skip("PERFWAR=1 runs the lockstep tick measurement")
	}
	envInt := func(k string, d int) int {
		if v, err := strconv.Atoi(os.Getenv(k)); err == nil {
			return v
		}
		return d
	}
	per := envInt("PERFWAR_PER", 100)
	after, sec := envInt("PERFWAR_AFTER", 150), envInt("PERFWAR_SEC", 60)
	seed := uint64(envInt("PERFWAR_SEED", 1))
	mapID := cmpOr(os.Getenv("PERFWAR_MAP"), "homura_50")
	mode := cmpOr(os.Getenv("PERFWAR_MODE"), "war_50")
	master, tuning := "../data/master.json", "../data/tuning.json"
	if mode != "war_50" {
		per = 0 // the mode's own size (below)
	} else if per != 50 {
		raw, err := os.ReadFile(master)
		if err != nil {
			t.Fatal(err)
		}
		var mm map[string]any
		if err := json.Unmarshal(raw, &mm); err != nil {
			t.Fatal(err)
		}
		for _, x := range mm["modes"].([]any) {
			if x := x.(map[string]any); x["id"] == mode {
				x["players_per_team"], x["min_humans_per_team"] = per, per
			}
		}
		raw, _ = json.Marshal(mm)
		master = t.TempDir() + "/master.json"
		if err := os.WriteFile(master, raw, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	m, err := data.Load(master, tuning)
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.Rules(mode)
	if err != nil {
		t.Fatal(err)
	}
	if per == 0 {
		per = r.Mode.PlayersPerTeam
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
	// synchronous delivery (TestBotFullWar): the run is deterministic
	g.sendJSON = func(c *Client, p []byte) { c.SendFrame(netframe.FrJSON, p) }
	g.sendDgram = func(c *Client, b []byte) { c.conn.SendDatagram(b) }
	hub := devbot.NewFormationHub()
	var bots []*lockBot
	for i := 0; i < 2*per; i++ {
		bots = append(bots, joinLockBotCfg(t, s, devbot.Config{Index: i, Seed: seed, Master: bd.master, Map: bd.mp, Mode: bd.mode, Army: hub, Style: devbot.StyleOf(i)}))
	}
	w := g.lobby.war
	hz := int(g.hz)
	sm := []metrics.Sample{{Name: "/gc/heap/allocs:bytes"}, {Name: "/gc/heap/allocs:objects"}}
	read := func() (uint64, uint64) {
		metrics.Read(sm)
		return sm[0].Value.Uint64(), sm[1].Value.Uint64()
	}
	var steps, botMs []float32
	var allocB, allocO []float32
	activeAt := -1
	maxTicks := hz * (m.Config.PreparationSec + 120 + after + sec)
	for tick := 0; tick < maxTicks && w.Phase != war.Resolution; tick++ {
		sampling := activeAt >= 0 && tick-activeAt >= after*hz
		if sampling && tick-activeAt >= (after+sec)*hz {
			break
		}
		if sampling && g.pp == nil {
			p := &perfProbe{deferredNow: g.snapW.deferred.Load}
			p.resetLocked(g.tick)
			g.pp = p
		}
		b0, o0 := read()
		t0 := time.Now()
		g.step()
		d := time.Since(t0)
		b1, o1 := read()
		t1 := time.Now()
		for _, lb := range bots {
			lb.exchange(t, s)
		}
		if sampling {
			steps = append(steps, float32(d.Seconds()*1000))
			allocB = append(allocB, float32(b1-b0))
			allocO = append(allocO, float32(o1-o0))
			botMs = append(botMs, float32(time.Since(t1).Seconds()*1000))
		}
		if activeAt < 0 && w.Phase == war.Active {
			activeAt = tick
		}
	}
	if len(steps) == 0 {
		t.Fatalf("no ticks sampled (phase %v)", w.Phase)
	}
	res := map[string]any{"per": per, "ticks": len(steps), "stepMs": distOf(steps), "allocBytesPerTick": distOf(allocB),
		"allocObjectsPerTick": distOf(allocO), "botsMsPerTick": distOf(botMs)}
	ph := map[string]perfDist{}
	for k, v := range g.pp.phases {
		ph[k] = distOf(v)
	}
	res["phasesMs"] = ph
	js, _ := json.MarshalIndent(res, "", " ")
	t.Logf("%s", js)
	if p := os.Getenv("PERFWAR_OUT"); p != "" {
		if err := os.WriteFile(p, js, 0o644); err != nil {
			t.Fatal(err)
		}
	}
}
