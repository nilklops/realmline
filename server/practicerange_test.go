package main

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"ryoiki/combat"
	"ryoiki/data"
	"ryoiki/mapdata"
	"ryoiki/war"
)

type rangeRig struct {
	g     *Game
	cp    *capture
	c     *Client
	exits int
}

func newRange(t *testing.T) *rangeRig {
	t.Helper()
	m, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	def := m.Maps["range_1"]
	if def == nil || !def.Range || def.Enabled || def.Tutorial || def.ModeID != "war_5" {
		t.Fatalf("range map entry %+v", def)
	}
	r, err := m.Rules("war_5")
	if err != nil {
		t.Fatal(err)
	}
	p, err := m.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	mp, err := mapdata.Load("../maps/range_1", def, p)
	if err != nil {
		t.Fatal(err)
	}
	spec, err := loadRangeSpec("../maps/range_1")
	if err != nil {
		t.Fatal(err)
	}
	g := NewGame(m, r, mp)
	g.MapID = "range_1"
	cp := &capture{dgrams: map[uint32][][]byte{}, json: map[uint32][]map[string]any{}, keep: true, size: mp.World.Size}
	g.sendDgram = func(c *Client, b []byte) {}
	g.sendJSON = func(c *Client, p []byte) {
		var v map[string]any
		if err := json.Unmarshal(p, &v); err != nil {
			t.Fatalf("bad json %s: %v", p, err)
		}
		cp.json[c.ID] = append(cp.json[c.ID], v)
	}
	g.EnableRange(spec)
	rig := &rangeRig{g: g, cp: cp}
	g.rng.exit = func(int) { rig.exits++ }
	rig.c = addTestClient(t, g, 0, "guardian", spec.Start[0], spec.Start[1])
	stepUntil(t, g, 60, func() bool { return len(g.rng.dummies) > 0 })
	return rig
}

func (r *rangeRig) e() *entity { return r.g.ents[r.c.ID] }

func (r *rangeRig) ticks(n int) {
	for i := 0; i < n; i++ {
		r.g.step()
	}
}

// TestRangeSpec: range.json has the five kinds of the design (a single
// dummy, a group of 10, a walker, a braced one, a far one ~55 m away).
func TestRangeSpec(t *testing.T) {
	s, err := loadRangeSpec("../maps/range_1")
	if err != nil {
		t.Fatal(err)
	}
	kinds, group, far := map[string]int{}, 0, 0.0
	for _, d := range s.Dummies {
		kinds[d.Kind]++
		if d.Group == "group" {
			group++
		}
		far = math.Max(far, math.Hypot(d.At[0]-s.Start[0], d.At[1]-s.Start[1]))
	}
	if group != 10 || kinds["walk"] != 1 || kinds["brace"] != 1 || kinds["stand"] != 12 {
		t.Fatalf("kinds %v, group %d", kinds, group)
	}
	if far < 52 || far > 58 {
		t.Fatalf("the far dummy is %.1f m away, want ~55", far)
	}
	// malformed files are refused
	dir := t.TempDir()
	for _, bad := range []string{`{"start":[1,1],"dummies":[]}`, `{"dummies":[{"kind":"fly","at":[1,1]}]}`, `{"dummies":[{"kind":"walk","at":[1,1]}]}`, `nope`} {
		if err := os.WriteFile(filepath.Join(dir, "range.json"), []byte(bad), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := loadRangeSpec(dir); err == nil {
			t.Fatalf("%s accepted", bad)
		}
	}
}

func TestPatrol(t *testing.T) {
	a, b := [2]float64{0, 0}, [2]float64{0, 10}
	// 10 m at 2 m/s: 5 s a leg, 0.5 s pause
	cases := []struct {
		t     int64
		z, fz float64
	}{{0, 0, 1}, {2500, 5, 1}, {5000, 10, 1}, {5200, 10, 1}, {5500, 10, -1}, {8000, 5, -1}, {10600, 0, -1}, {11000, 0, 1}, {13500, 5, 1}}
	for _, c := range cases {
		x, z, fx, fz := patrol(a, b, 2, 500, c.t)
		if math.Abs(x) > 1e-9 || math.Abs(z-c.z) > 1e-6 || fx != 0 || fz != c.fz {
			t.Errorf("t %d: (%.2f, %.2f) facing (%.0f, %.0f), want z %.1f facing %.0f", c.t, x, z, fx, fz, c.z, c.fz)
		}
	}
}

func TestRangeMeter(t *testing.T) {
	var m rangeMeter
	if m.DPS(1000) != 0 {
		t.Fatal("dps before any hit")
	}
	m.Cast(1000, "quake", 2000)
	m.Hit(1100, 7, 100, "quake", false)
	m.Hit(1100, 8, 100, "quake", false)
	m.Hit(1150, 7, 50, "quake", false) // the same target again: still 2 targets
	m.Hit(1200, 9, 30, "", true)       // a status tick: damage, not a hit, no target
	if m.total != 280 || m.hits != 3 || m.lastTargets != 2 || m.best != 2 || m.last != "quake" {
		t.Fatalf("meter %+v", m)
	}
	// 280 in 1 s since the first hit (the span is at least a second)
	if d := m.DPS(1500); math.Abs(d-280) > 1e-9 {
		t.Fatalf("dps %.1f, want 280", d)
	}
	// later: the window is the time since the first hit, then 10 s
	if d := m.DPS(5100); math.Abs(d-70) > 1e-9 {
		t.Fatalf("dps %.1f, want 70", d)
	}
	if d := m.DPS(11099); math.Abs(d-28) > 0.01 {
		t.Fatalf("dps %.1f, want 28", d)
	}
	if d := m.DPS(11300); d != 0 {
		t.Fatalf("dps %.1f after the window, want 0", d)
	}
	// a hit after the cast window, or of another skill, adds no target
	m.Cast(20000, "basic_melee", 500)
	m.Hit(20600, 7, 10, "basic_melee", false)
	m.Hit(20100, 8, 10, "quake", false)
	if m.lastTargets != 0 || m.last != "basic_melee" || m.best != 2 {
		t.Fatalf("meter %+v", m)
	}
	m.Reset()
	if m.total != 0 || m.hits != 0 || m.best != 0 || m.last != "" || m.DPS(30000) != 0 {
		t.Fatalf("reset %+v", m)
	}
}

// TestRangeStart: the human's arrival starts a held war with every dummy
// of range.json on the field (enemies of the player, big HP).
func TestRangeStart(t *testing.T) {
	r := newRange(t)
	w := r.g.lobby.war
	if w.Phase != war.Active || !w.Hold || !w.NoTerritory {
		t.Fatalf("war phase %v hold %v", w.Phase, w.Hold)
	}
	if n := len(r.g.rng.dummies); n != len(r.g.rng.spec.Dummies) {
		t.Fatalf("%d dummies", n)
	}
	for _, d := range r.g.rng.dummies {
		a := d.e.actor
		if a.Kind != combat.KindDummy || a.Team != 1 || a.MaxHP != rangeDummyHP || a.HP != a.MaxHP {
			t.Fatalf("dummy %s: %+v", d.spec.Name, a)
		}
	}
	r.ticks(10)
	if m := r.cp.last(r.c.ID, "range"); m == nil || m["style"] != "guardian" {
		t.Fatalf("range message %v", m)
	}
}

// TestRangeDummies: a dummy is full again rangeRegenMs after its last
// damage; the walker moves; the braced one keeps its stance.
func TestRangeDummies(t *testing.T) {
	r := newRange(t)
	g := r.g
	var stand, walk, brace *rangeDummy
	for _, d := range g.rng.dummies {
		switch d.spec.Kind {
		case "stand":
			stand = d
		case "walk":
			walk = d
		case "brace":
			brace = d
		}
	}
	stand.e.actor.HP = 100
	g.rangeEvent(&combat.Event{Kind: combat.EvHit, Src: r.c.ID, Dst: stand.e.id, Amount: 5}, g.nowMs)
	r.ticks(int(g.hz) * 4)
	if stand.e.actor.HP != 100 {
		t.Fatalf("refilled after 4 s: %d", stand.e.actor.HP)
	}
	r.ticks(int(g.hz) * 2)
	if stand.e.actor.HP != rangeDummyHP {
		t.Fatalf("not refilled after 6 s: %d", stand.e.actor.HP)
	}
	z0 := walk.e.body.Z
	r.ticks(int(g.hz))
	if dz := math.Abs(float64(walk.e.body.Z - z0)); dz < 1.5 || dz > 3.5 {
		t.Fatalf("the walker moved %.2f m in 1 s", dz)
	}
	if brace.e.actor.Status("brace", g.nowMs) == nil {
		t.Fatal("the brace dummy is not braced")
	}
}

// TestRangeMeterCasts: the player's accepted cast opens its target window;
// its hits on dummies count (hits on others do not).
func TestRangeMeterCasts(t *testing.T) {
	r := newRange(t)
	g := r.g
	now := g.nowMs
	g.rangeCast(r.e(), "quake", now)
	for _, d := range g.rng.dummies[1:7] {
		g.rangeEvent(&combat.Event{Kind: combat.EvHit, Src: r.c.ID, Dst: d.e.id, Amount: 40, Skill: "quake"}, now+300)
	}
	g.rangeEvent(&combat.Event{Kind: combat.EvHit, Src: r.c.ID, Dst: 9999, Amount: 40, Skill: "quake"}, now+300)
	g.rangeEvent(&combat.Event{Kind: combat.EvHit, Src: 9998, Dst: g.rng.dummies[0].e.id, Amount: 40, Skill: "quake"}, now+300)
	m := g.rng.meter
	if m.total != 240 || m.hits != 6 || m.lastTargets != 6 || m.last != "quake" {
		t.Fatalf("meter %+v", m)
	}
	r.ticks(10)
	mm := r.cp.last(r.c.ID, "range")["meter"].(map[string]any)
	if mm["total"] != 240.0 || mm["targets"] != 6.0 || mm["best"] != 6.0 || mm["last"] != "quake" {
		t.Fatalf("meter message %v", mm)
	}
	g.rangeOp(r.c.ID, "meter", false)
	r.ticks(1)
	if g.rng.meter.total != 0 {
		t.Fatal("meter not reset")
	}
}

// TestRangeLoadout: in the range a loadout changes mid-war, crafted skills
// and over-budget sets included; a skill of another style is refused.
func TestRangeLoadout(t *testing.T) {
	r := newRange(t)
	g := r.g
	all := []string{"basic_bow", "thunder_arrow", "thunder_strike", "arrow_rain", "charged_arrow", "piercing_arrow", "longshot", "retreat_arrow"}
	if err := combat.ValidateLoadout(g.m, "ranger", all, nil); err == nil {
		t.Fatal("the test set should be refused in a war (crafted, over budget)")
	}
	g.RequestLoadout(r.c, "ranger", all)
	r.ticks(1)
	if a := r.e().actor; r.e().style != "ranger" || strings.Join(a.Loadout, ",") != strings.Join(all, ",") {
		t.Fatalf("style %s loadout %v", r.e().style, a.Loadout)
	}
	if m := r.cp.last(r.c.ID, "loadout"); m == nil || m["style"] != "ranger" {
		t.Fatalf("loadout ack %v", m)
	}
	g.RequestLoadout(r.c, "ranger", []string{"basic_bow", "quake"})
	r.ticks(1)
	if m := r.cp.last(r.c.ID, "error"); m == nil || m["code"] != "loadout" {
		t.Fatalf("error %v", m)
	}
	// an empty set: the style's default
	g.RequestLoadout(r.c, "stormcaller", nil)
	r.ticks(1)
	if r.e().style != "stormcaller" || len(r.e().actor.Loadout) == 0 {
		t.Fatalf("style %s loadout %v", r.e().style, r.e().actor.Loadout)
	}
}

// TestRangeOps: Pw stays full with the toggle; reset brings fresh dummies;
// quit ends the war at once; a lobby-linked range match then exits.
func TestRangeOps(t *testing.T) {
	r := newRange(t)
	g := r.g
	a := r.e().actor
	g.rangeOp(r.c.ID, "pw", true)
	r.ticks(1)
	a.Pw = 3
	r.ticks(1)
	if !g.rng.pw || a.Pw != a.MaxPw {
		t.Fatalf("pw toggle %v, pw %d/%d", g.rng.pw, a.Pw, a.MaxPw)
	}
	g.rangeOp(r.c.ID, "pw", false)
	r.ticks(1)
	a.Pw = 3
	r.ticks(1)
	if a.Pw > 3+g.m.Config.PWRegenAmount {
		t.Fatalf("pw %d with the toggle off", a.Pw)
	}
	old := g.rng.dummies[0].e
	old.actor.HP = 10
	g.rangeOp(9999, "reset", false) // not the player: ignored
	r.ticks(1)
	if g.rng.dummies[0].e != old {
		t.Fatal("reset by a stranger")
	}
	g.rangeOp(r.c.ID, "reset", false)
	r.ticks(1)
	if d := g.rng.dummies[0].e; d == old || g.ents[old.id] != nil || d.actor.HP != rangeDummyHP || len(g.rng.dummies) != len(g.rng.spec.Dummies) {
		t.Fatal("reset did not bring fresh dummies")
	}
	g.link = &lobbyLink{} // a lobby-linked match exits after its war
	g.rangeOp(r.c.ID, "quit", false)
	r.ticks(1)
	if w := g.lobby.war; w.Phase != war.Resolution || w.Result.Reason != "range" {
		t.Fatalf("phase %v result %+v", w.Phase, w.Result)
	}
	if len(g.rng.dummies) != 0 {
		t.Fatal("dummies left after the quit")
	}
	stepUntil(t, g, int(g.hz)*3, func() bool { return r.exits > 0 })
}
