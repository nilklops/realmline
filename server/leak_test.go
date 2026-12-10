package main

import (
	"math"
	"testing"

	"ryoiki/combat"
	"ryoiki/sim"
)

// addTestClientLoadout is addTestClient with an explicit loadout.
func addTestClientLoadout(t testing.TB, g *Game, team int, style string, skills []string, x, z float64) *Client {
	t.Helper()
	st, lo, err := g.ResolveLoadout(style, skills, nil)
	if err != nil {
		t.Fatal(err)
	}
	nextTestID++
	c := NewClient(&fakeConn{}, "p")
	t.Cleanup(c.Stop)
	c.ID, c.Team, c.Style, c.Loadout = nextTestID, team, st, lo
	g.AddClient(c)
	g.step()
	place(g, c.ID, x, z)
	return c
}

// byProj is the message of type typ about projectile id that viewer got, or nil.
func byProj(cp *capture, viewer uint32, typ string, id uint32) map[string]any {
	for _, m := range cp.msgs(viewer, typ) {
		if m["proj"] == float64(id) {
			return m
		}
	}
	return nil
}

// noLeak fails if any JSON message to viewer names en with a position or
// carries a coordinate near (x, z).
func noLeak(t *testing.T, cp *capture, viewer, en uint32, x, z float64) {
	t.Helper()
	for _, m := range cp.json[viewer] {
		if leaks(m, en, x, z) {
			t.Fatalf("message to %d carries the enemy's position: %v", viewer, m)
		}
	}
}

// An ally's projectile that ends on an enemy 30-35 m away (outside the
// 20 m infantry radar, no building radar in practice) must not carry the
// enemy's id with a position, nor the impact point, to a teammate ~140 m
// away; nor may an arc's landing point. The shooter (who sees the enemy)
// gets everything; a teammate whose team radar covers the enemy does too.
// A stealthed target is hidden even from the shooter.
func TestNoEnemyPosFromAllyProjEnd(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "ranger", 100, 100)
	mate := addTestClient(t, g, 0, "vanguard", 230, 200)
	en := addTestClient(t, g, 1, "vanguard", 133, 100)
	place(g, a.ID, 100, 100)
	place(g, mate.ID, 230, 200)
	ex, ez := 133.0, 100.0
	if in, _ := inRadar(g.radarCircles(0), ex, ez); in {
		t.Fatal("setup: enemy inside the radar")
	}
	if d := math.Hypot(230-ex, 200-ez); d < 130 {
		t.Fatalf("setup: teammate %v m from the enemy", d)
	}
	ey := float64(g.ents[en.ID].body.Y)
	hit := [3]float64{ex, ey + 1, ez}
	cp.reset()
	g.handleEvents([]combat.Event{
		{Kind: combat.EvProjSpawn, Src: a.ID, Proj: 901, Skill: "basic_bow", Pos: [3]float64{100, ey + 1.5, 100}, Vel: [3]float64{60, 0, 0}},
		{Kind: combat.EvProjEnd, Src: a.ID, Proj: 901, Dst: en.ID, Pos: hit},
		{Kind: combat.EvProjSpawn, Src: a.ID, Proj: 902, Skill: "arrow_arc", Pos: [3]float64{100, ey + 1.5, 100}, Vel: [3]float64{55, 10, 0}, To: [3]float64{ex, ey, ez}, Amount: 600},
		{Kind: combat.EvProjEnd, Src: a.ID, Proj: 902, Pos: [3]float64{ex, ey, ez}},
	}, g.nowMs)
	g.flush()

	noLeak(t, cp, mate.ID, en.ID, ex, ez)
	// the ally's straight shot (its own position and velocity) still flows
	if byProj(cp, mate.ID, "proj", 901) == nil {
		t.Fatal("teammate lost the ally's straight projectile")
	}
	if m := byProj(cp, mate.ID, "proj", 902); m != nil {
		t.Fatalf("teammate got the arc with its landing point: %v", m)
	}
	// not even a bare end: its tick would time the straight shot to the
	// impact (pos + vel*t); the teammate's client flies it to full range
	for _, id := range []uint32{901, 902} {
		if m := byProj(cp, mate.ID, "projEnd", id); m != nil {
			t.Fatalf("teammate got projEnd %d: %v", id, m)
		}
	}
	// the shooter sees the enemy: full messages
	if m := byProj(cp, a.ID, "projEnd", 901); m == nil || m["dst"] != float64(en.ID) || m["pos"] == nil {
		t.Fatalf("shooter's projEnd %v", m)
	}
	if m := byProj(cp, a.ID, "proj", 902); m == nil || m["to"] == nil {
		t.Fatalf("shooter's arc %v", m)
	}
	// the enemy team sees its own member: full
	if m := byProj(cp, en.ID, "projEnd", 901); m == nil || m["dst"] != float64(en.ID) {
		t.Fatalf("target's projEnd %v", m)
	}

	// a stealthed target: hidden from the shooter (33 m > stealth_reveal_m) too
	stealthed(g, en)
	place(g, en.ID, ex, ez)
	cp.reset()
	g.handleEvents([]combat.Event{
		{Kind: combat.EvProjEnd, Src: a.ID, Proj: 903, Dst: en.ID, Pos: hit},
	}, g.nowMs)
	g.flush()
	for _, v := range []*Client{a, mate} {
		if m := byProj(cp, v.ID, "projEnd", 903); m != nil {
			t.Fatalf("projEnd on a stealthed enemy to %d: %v", v.ID, m)
		}
		noLeak(t, cp, v.ID, en.ID, ex, ez)
	}

	// inside the shooter's infantry radar: the team may know it, so the
	// far teammate gets the full message
	g.eng.BreakStealth(g.nowMs, g.ents[en.ID].actor)
	place(g, en.ID, 115, 100)
	cp.reset()
	g.handleEvents([]combat.Event{
		{Kind: combat.EvProjEnd, Src: a.ID, Proj: 904, Dst: en.ID, Pos: [3]float64{115, ey + 1, 100}},
	}, g.nowMs)
	g.flush()
	if m := byProj(cp, mate.ID, "projEnd", 904); m == nil || m["dst"] != float64(en.ID) || m["pos"] == nil {
		t.Fatalf("projEnd on an enemy in the team radar: %v", m)
	}
}

// The same through real casts: a ranger lobs an arc (ground aim on the
// enemy) and fires a long shot at an enemy 30 m away. A teammate ~140 m
// away gets the ally's long-shot cast (with the ally's own position as
// gx/gz) but no message with the enemy's id and a position, no ground aim,
// no landing or impact point.
func TestNoEnemyPosFromAllyCasts(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClientLoadout(t, g, 0, "ranger", []string{"basic_bow", "arrow_arc", "longshot"}, 100, 100)
	mate := addTestClient(t, g, 0, "vanguard", 230, 200)
	en := addTestClient(t, g, 1, "vanguard", 130, 100)
	place(g, a.ID, 100, 100)
	place(g, mate.ID, 230, 200)
	ex, ez := 130.0, 100.0
	en0 := g.ents[en.ID].actor
	en0.InvulnUntilMs = 0
	if in, _ := inRadar(g.radarCircles(0), ex, ez); in {
		t.Fatal("setup: enemy inside the radar")
	}
	ea, ee := g.ents[a.ID].body, g.ents[en.ID].body
	yaw := float32(-math.Pi / 2) // facing +x
	pitch := float32(math.Atan2(float64(ee.Y-ea.Y)+0.2, 30))
	cp.reset()
	a.pushInputs([]sim.InputRec{
		{Seq: 1},
		{Seq: 2, Buttons: sim.BtnCast, Slot: slotOf(a, "arrow_arc"), Yaw: yaw, GX: float32(ex), GZ: float32(ez)},
	})
	g.step()
	a.pushInputs([]sim.InputRec{{Seq: 3, Yaw: yaw}})
	for i := 0; i < 60; i++ {
		place(g, en.ID, ex, ez)
		g.step()
	}
	a.pushInputs([]sim.InputRec{
		{Seq: 4, Yaw: yaw, Pitch: pitch},
		{Seq: 5, Buttons: sim.BtnCast, Slot: slotOf(a, "longshot"), Yaw: yaw, Pitch: pitch, GX: float32(ex), GZ: float32(ez)},
	})
	g.step()
	a.pushInputs([]sim.InputRec{{Seq: 6, Yaw: yaw, Pitch: pitch}})
	for i := 0; i < 60; i++ {
		place(g, en.ID, ex, ez)
		g.step()
	}

	// setup: both casts happened and the shooter learnt where they landed
	casts := map[string]map[string]any{}
	for _, m := range cp.msgs(a.ID, "cast") {
		casts[m["skill"].(string)] = m
	}
	if casts["arrow_arc"] == nil || casts["longshot"] == nil {
		t.Fatalf("setup: casts %v", cp.msgs(a.ID, "cast"))
	}
	arcAim := casts["arrow_arc"]["aim"].(map[string]any)
	if arcAim["gx"] != ex || arcAim["gz"] != ez {
		t.Fatalf("shooter's arc aim %v", arcAim)
	}
	shotHit := false
	for _, m := range cp.msgs(a.ID, "projEnd") {
		if m["dst"] == float64(en.ID) {
			shotHit = true
		}
	}
	if !shotHit {
		t.Fatalf("setup: the long shot missed: %v", cp.msgs(a.ID, "projEnd"))
	}

	noLeak(t, cp, mate.ID, en.ID, ex, ez)
	got := map[string]map[string]any{}
	for _, m := range cp.msgs(mate.ID, "cast") {
		got[m["skill"].(string)] = m
	}
	if got["arrow_arc"] != nil {
		t.Fatalf("teammate got the ground-aimed cast: %v", got["arrow_arc"])
	}
	ls := got["longshot"]
	if ls == nil {
		t.Fatal("teammate lost the ally's long-shot cast")
	}
	if aim := ls["aim"].(map[string]any); aim["gx"] != 100.0 || aim["gz"] != 100.0 {
		t.Fatalf("teammate's long-shot aim %v, want the caster's position", aim)
	}
	if cp.count(mate.ID, "proj") == 0 {
		t.Fatal("teammate lost the ally's straight projectile")
	}
	if n := cp.count(mate.ID, "projEnd"); n != 0 {
		t.Fatalf("teammate got %d projEnd", n)
	}
	for _, typ := range []string{"hit", "status", "kill", "respawn"} {
		for _, m := range cp.msgs(mate.ID, typ) {
			if names(m, en.ID) {
				t.Fatalf("teammate's %s names the enemy: %v", typ, m)
			}
		}
	}
}

// names reports whether message m names actor id (as id, src or dst).
func names(m map[string]any, id uint32) bool {
	return m["id"] == float64(id) || m["dst"] == float64(id) || m["src"] == float64(id)
}

// The timing residue of an ally's straight shot: a far teammate gets the
// shot's pos/vel (60 m/s, no gravity), so a message in the impact tick that
// ends the projectile or names the enemy it struck (hit, blocked hit,
// status, kill, respawn) would place that enemy at pos + vel*t. In the
// impact tick the teammate gets nothing that names the enemy or ends the
// shot; the shooter (who sees the enemy) and the enemy team get them all.
// Once the enemy is in the team radar the teammate gets them too.
func TestNoEnemyPosFromAllyShotTiming(t *testing.T) {
	g, cp := newTestGame(t)
	g.EnablePractice()
	a := addTestClient(t, g, 0, "ranger", 100, 100)
	mate := addTestClient(t, g, 0, "vanguard", 230, 200)
	en := addTestClient(t, g, 1, "vanguard", 133, 100)
	enMate := addTestClient(t, g, 1, "vanguard", 140, 104)
	place(g, a.ID, 100, 100)
	place(g, mate.ID, 230, 200)
	place(g, en.ID, 133, 100)
	place(g, enMate.ID, 140, 104)
	ex, ez := 133.0, 100.0
	if in, _ := inRadar(g.radarCircles(0), ex, ez); in {
		t.Fatal("setup: enemy inside the radar")
	}
	ey := float64(g.ents[en.ID].body.Y)
	cp.reset()
	g.handleEvents([]combat.Event{
		{Kind: combat.EvProjSpawn, Src: a.ID, Proj: 901, Skill: "basic_bow", Pos: [3]float64{100, ey + 1.5, 100}, Vel: [3]float64{60, 0, 0}},
	}, g.nowMs)
	g.flush()
	if byProj(cp, mate.ID, "proj", 901) == nil {
		t.Fatal("setup: teammate lost the ally's straight projectile")
	}

	impact := func(proj uint32, dst uint32, at [3]float64) {
		cp.reset()
		g.handleEvents([]combat.Event{
			{Kind: combat.EvProjEnd, Src: a.ID, Proj: proj, Dst: dst, Pos: at},
			{Kind: combat.EvHit, Src: a.ID, Dst: dst, Amount: 12, Skill: "basic_bow"},
			{Kind: combat.EvReject, Src: a.ID, Dst: dst, Skill: "basic_bow"},
			{Kind: combat.EvStatusOn, Src: a.ID, Dst: dst, Status: "slow"},
			{Kind: combat.EvStatusOff, Src: a.ID, Dst: dst, Status: "slow"},
			{Kind: combat.EvKill, Src: a.ID, Dst: dst},
		}, g.nowMs)
		g.flush()
	}
	impact(901, en.ID, [3]float64{ex, ey + 1, ez})
	for _, m := range cp.json[mate.ID] {
		if names(m, en.ID) || (m["t"] == "projEnd" && m["proj"] == float64(901)) {
			t.Fatalf("far teammate got %v in the impact tick", m)
		}
	}
	noLeak(t, cp, mate.ID, en.ID, ex, ez)
	for _, v := range []*Client{a, en, enMate} {
		for _, typ := range []string{"projEnd", "hit", "status", "kill", "respawn"} {
			if cp.count(v.ID, typ) == 0 {
				t.Fatalf("%d (sees the enemy) got no %s", v.ID, typ)
			}
		}
	}
	if n := len(cp.msgs(a.ID, "hit")); n != 2 {
		t.Fatalf("shooter got %d hits, want the hit and the blocked one", n)
	}

	// in the shooter's infantry radar the team may know it: the far
	// teammate gets the impact tick in full
	g.step() // the enemy respawns later; it is still an actor
	place(g, en.ID, 115, 100)
	if in, _ := inRadar(g.radarCircles(0), 115, 100); !in {
		t.Fatal("setup: enemy not in the radar")
	}
	impact(905, en.ID, [3]float64{115, ey + 1, 100})
	for _, typ := range []string{"projEnd", "hit", "status", "kill", "respawn"} {
		if cp.count(mate.ID, typ) == 0 {
			t.Fatalf("teammate got no %s about an enemy in the radar", typ)
		}
	}

	// a summoned enemy: the kill restores its stored form, and that player
	// message names it in the impact tick like the kill does
	summoned := func() {
		e := g.ents[en.ID]
		e.respawnAt = 0
		e.summon = &summonState{ID: "cavalier", Stored: e.actor.Form()}
		g.eng.SetForm(g.nowMs, e.actor, combat.Form{Kind: combat.KindSummon, Summon: "cavalier", HP: 500, MaxHP: 500, Pw: 50, MaxPw: 50, HitRadius: 0.6, HitHeight: 2, SpeedMul: 1})
	}
	g.step()
	place(g, en.ID, ex, ez)
	summoned()
	impact(906, en.ID, [3]float64{ex, ey + 1, ez})
	for _, m := range cp.json[mate.ID] {
		if names(m, en.ID) || (m["t"] == "projEnd" && m["proj"] == float64(906)) {
			t.Fatalf("far teammate got %v in a summoned enemy's impact tick", m)
		}
	}
	noLeak(t, cp, mate.ID, en.ID, ex, ez)
	for _, v := range []*Client{a, en, enMate} {
		for _, typ := range []string{"kill", "player"} {
			if cp.count(v.ID, typ) == 0 {
				t.Fatalf("%d (sees the enemy) got no %s for the summon's death", v.ID, typ)
			}
		}
	}
	if g.ents[en.ID].summon != nil || !g.ents[en.ID].formHeld {
		t.Fatal("summon not ended, or its form not held back from the far teammate")
	}
	// the far teammate hears of the restored form when it is back
	cp.reset()
	g.nowMs = g.ents[en.ID].respawnAt
	g.respawns(g.nowMs)
	g.flush()
	var gotForm bool
	for _, m := range cp.json[mate.ID] {
		if m["t"] == "player" && m["id"] == float64(en.ID) {
			if _, ok := m["summon"]; ok && m["summon"] != "" {
				t.Fatalf("released form still a summon: %v", m)
			}
			gotForm = true
		}
		if m["t"] == "spawn" && m["id"] == float64(en.ID) && !gotForm {
			t.Fatal("spawn before the held player message")
		}
	}
	if !gotForm || g.ents[en.ID].formHeld {
		t.Fatal("far teammate never got the restored form at the respawn")
	}

	// in the radar the far teammate gets it in the kill tick
	g.step()
	place(g, en.ID, 115, 100)
	summoned()
	impact(907, en.ID, [3]float64{115, ey + 1, 100})
	if cp.count(mate.ID, "player") == 0 {
		t.Fatalf("teammate got no player message about a summon killed in the radar: kill=%d %v", cp.count(mate.ID, "kill"), cp.json[mate.ID])
	}
}
