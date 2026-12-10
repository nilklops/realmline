package main

import (
	"fmt"
	"slices"
	"testing"

	"ryoiki/build"
	"ryoiki/combat"
	"ryoiki/sim"
	"ryoiki/war"
)

// --- helpers ---------------------------------------------------------------

// summonWar is an Active war (stand-in head count) with a guardian on team
// 0 (a), a vanguard ally (c) and a vanguard enemy (b), a at its base.
func summonWar(t *testing.T) (g *Game, cp *capture, s *Server, a, c, b *Client) {
	t.Helper()
	g, cp, s = newWarServer(t)
	a, _ = joinAs(t, s, 0, "guardian", "")
	c, _ = joinAs(t, s, 0, "vanguard", "")
	b, _ = joinAs(t, s, 1, "vanguard", "")
	g.step()
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	toActive(t, g)
	atBase(g, a)
	return g, cp, s, a, c, b
}

// atBase puts c 2 m from its own base centre.
func atBase(g *Game, c *Client) {
	base := g.mp.Bases[c.Team]
	place(g, c.ID, base.X+2, base.Z)
}

// nearBox puts c d metres (horizontally) east of the box, level with its
// middle.
func nearBox(g *Game, c *Client, box sim.Box, d float64) {
	place(g, c.ID, float64(box.Max[0])+d, (float64(box.Min[2])+float64(box.Max[2]))/2)
}

// sendSummon sends summon{req, id} and runs one tick.
func sendSummon(g *Game, s *Server, c *Client, req, id string) {
	frame(s, c, fmt.Sprintf(`{"t":"summon","req":%q,"id":%q}`, req, id))
	g.step()
}

func sendUnsummon(g *Game, s *Server, c *Client, req string) {
	frame(s, c, fmt.Sprintf(`{"t":"unsummon","req":%q}`, req))
	g.step()
}

// result is the last reqResult for req that c received.
func result(cp *capture, c *Client, req string) map[string]any {
	var out map[string]any
	for _, m := range cp.msgs(c.ID, "reqResult") {
		if m["req"] == req {
			out = m
		}
	}
	return out
}

// playerMsgs are the player messages about id that viewer received.
func playerMsgs(cp *capture, viewer, id uint32) []map[string]any {
	var out []map[string]any
	for _, m := range cp.msgs(viewer, "player") {
		if m["id"] == float64(id) {
			out = append(out, m)
		}
	}
	return out
}

// builtFor has c place typ near its base and completes it at once.
func builtFor(t *testing.T, g *Game, cp *capture, s *Server, c *Client, typ string) *build.Building {
	t.Helper()
	g.ents[c.ID].econ.Held = 100
	id, _, _ := findBuild(t, g, cp, s, c, typ)
	bl := g.site.Building(id)
	bl.DoneAtMs = g.nowMs
	stepUntil(t, g, 5, func() bool { return bl.Done })
	return bl
}

// --- tests -----------------------------------------------------------------

func TestSummonAtBase(t *testing.T) {
	g, cp, s, a, c, _ := summonWar(t)
	e := g.ents[a.ID]
	e.econ.Held = 20
	spent := g.flow.Spent
	cp.reset()
	sendSummon(g, s, a, "s1", "cavalier")
	if r := result(cp, a, "s1"); r == nil || r["ok"] != true || r["op"] != "summon" {
		t.Fatalf("result %v", r)
	}
	if e.econ.Held != 3 || g.flow.Spent-spent != 17 {
		t.Fatalf("held %d spent %d", e.econ.Held, g.flow.Spent-spent)
	}
	for _, v := range []*Client{a, c} {
		pm := playerMsgs(cp, v.ID, a.ID)
		if len(pm) != 1 || pm[0]["summon"] != "cavalier" || pm[0]["kind"] != float64(3) || pm[0]["maxHp"] != float64(2730) {
			t.Fatalf("player msgs to %d: %v", v.ID, pm)
		}
	}
	ac := e.actor
	if ac.Kind != combat.KindSummon || ac.Summon != "cavalier" || ac.HP != 2730 || ac.MaxHP != 2730 || ac.Pw != 100 || ac.MaxPw != 100 ||
		!slices.Equal(ac.Loadout, []string{"lance_jab", "lance_thrust", "resist"}) || ac.Style != nil {
		t.Fatalf("actor %+v", ac)
	}
	ss := g.selfState(e)
	if ss.SpeedMul != float32(2.35*5/6.5) || ss.ModFlags&sim.ModNoStep == 0 {
		t.Fatalf("self speed %v flags %b", ss.SpeedMul, ss.ModFlags)
	}
}

func TestSummonRejectReasons(t *testing.T) {
	g, cp, s := newWarServer(t)
	a, _ := joinAs(t, s, 0, "guardian", "")
	c, _ := joinAs(t, s, 0, "vanguard", "")
	joinAs(t, s, 1, "vanguard", "")
	g.step()
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	e := g.ents[a.ID]
	n := 0
	refused := func(code, id string, held int) {
		t.Helper()
		n++
		req := fmt.Sprintf("r%d", n)
		e.econ.Held = held
		frame(s, a, fmt.Sprintf(`{"t":"summon","req":%q,"id":%q}`, req, id))
		g.step()
		if r := result(cp, a, req); r == nil || r["ok"] != false || r["code"] != code {
			t.Fatalf("want %s, got %v", code, r)
		}
		if e.econ.Held != held || e.summon != nil || e.actor.Kind != combat.KindInfantry || e.actor.MaxHP != 1000 {
			t.Fatalf("%s: held %d kind %v maxHP %d", code, e.econ.Held, e.actor.Kind, e.actor.MaxHP)
		}
	}
	atBase(g, a)
	refused("phase", "cavalier", 40)
	toActive(t, g)
	atBase(g, a)
	refused("type", "transport", 40)
	refused("type", "nothing", 40)

	e.actor.Dead = true
	refused("dead", "cavalier", 40)
	e.actor.Dead = false

	g.eng.ApplyStatus(g.nowMs, e.actor, "stealth", 0)
	refused("stealth", "cavalier", 40)
	g.eng.BreakStealth(g.nowMs, e.actor)

	// busy: in a cast's startup (the cast input runs before requests)
	a.pushInputs([]sim.InputRec{{Seq: 1}, {Seq: 2, Buttons: sim.BtnCast, Slot: slotOf(a, "basic_melee")}})
	refused("busy", "cavalier", 40)
	if e.actor.State != combat.Startup && !e.actor.State.Attacking() {
		t.Fatalf("not casting: %v", e.actor.State)
	}
	a.pushInputs([]sim.InputRec{{Seq: 3}})
	steps(g, 30)
	// busy: item-use stiffness
	e.actor.HP = 500
	frame(s, a, `{"t":"item","seq":1,"id":"bread"}`)
	refused("busy", "cavalier", 40)
	steps(g, 30)

	refused("funds", "cavalier", 16)

	// place: just outside the base radius
	base := g.mp.Bases[0]
	place(g, a.ID, base.X+g.rules.Mode.BaseRadiusM+0.05, base.Z)
	refused("place", "cavalier", 40)
	atBase(g, a)

	// facility: no siege foundry, then one under construction, then done
	refused("facility", "siege_beast", 40)
	g.ents[c.ID].econ.Held = 100
	id, _, _ := findBuild(t, g, cp, s, c, "siege_foundry")
	bl := g.site.Building(id)
	nearBox(g, a, bl.Box, 1)
	refused("facility", "siege_beast", 40)
	bl.DoneAtMs = g.nowMs
	stepUntil(t, g, 5, func() bool { return bl.Done })
	nearBox(g, a, bl.Box, 5.1)
	refused("place", "siege_beast", 40)

	// cap: an ally already summoned (war_5: one per side)
	ec := g.ents[c.ID]
	atBase(g, c)
	ec.econ.Held = 20
	sendSummon(g, s, c, "c1", "cavalier")
	if ec.summon == nil {
		t.Fatalf("ally summon: %v", result(cp, c, "c1"))
	}
	// summoned: the ally again
	sendSummon(g, s, c, "c2", "cavalier")
	if r := result(cp, c, "c2"); r["code"] != "summoned" || ec.econ.Held != 3 {
		t.Fatalf("again: %v held %d", r, ec.econ.Held)
	}
	atBase(g, a)
	refused("cap", "cavalier", 40)
}

func TestSummonCapTypeAndTotal(t *testing.T) {
	g, cp, s, a, c, _ := summonWar(t)
	mode := *g.rules.Mode
	mode.SummonTotalCap = 2
	r := *g.rules
	r.Mode = &mode
	g.rules = &r
	gate := builtFor(t, g, cp, s, a, "spirit_gate")
	ea, ec := g.ents[a.ID], g.ents[c.ID]
	nearBox(g, a, gate.Box, 2)
	ea.econ.Held = 40
	sendSummon(g, s, a, "w1", "war_spirit")
	if ea.summon == nil || ea.summon.Facility != gate.ID || ea.econ.Held != 7 {
		t.Fatalf("first war spirit: %v held %d", result(cp, a, "w1"), ea.econ.Held)
	}
	nearBox(g, c, gate.Box, 3)
	ec.econ.Held = 40
	sendSummon(g, s, c, "w2", "war_spirit")
	if r := result(cp, c, "w2"); r["code"] != "cap" || ec.summon != nil || ec.econ.Held != 40 {
		t.Fatalf("second war spirit: %v", r)
	}
	atBase(g, c)
	sendSummon(g, s, c, "w3", "cavalier")
	if r := result(cp, c, "w3"); r["ok"] != true || ec.summon == nil || ec.summon.Facility != 0 {
		t.Fatalf("cavalier: %v", r)
	}
}

func TestSummonRequestIdempotent(t *testing.T) {
	g, cp, s, a, _, _ := summonWar(t)
	e := g.ents[a.ID]
	e.econ.Held = 40
	cp.reset()
	sendSummon(g, s, a, "s1", "cavalier")
	sendSummon(g, s, a, "s1", "cavalier")
	rs := cp.msgs(a.ID, "reqResult")
	if len(rs) != 2 || rs[0]["ok"] != true || rs[1]["ok"] != true || e.econ.Held != 23 {
		t.Fatalf("results %v held %d", rs, e.econ.Held)
	}
	if pm := playerMsgs(cp, a.ID, a.ID); len(pm) != 1 {
		t.Fatalf("player msgs %v", pm)
	}
}

// TestSummonRetrySameReqAfterFunds (Review Focus 2): a request refused for
// funds replays its refusal even once the crystals are there.
func TestSummonRetrySameReqAfterFunds(t *testing.T) {
	g, cp, s, a, _, _ := summonWar(t)
	e := g.ents[a.ID]
	e.econ.Held = 10
	sendSummon(g, s, a, "a", "cavalier")
	if r := result(cp, a, "a"); r["code"] != "funds" {
		t.Fatalf("first %v", r)
	}
	e.econ.Held = 20
	cp.reset()
	sendSummon(g, s, a, "a", "cavalier")
	if r := result(cp, a, "a"); r["code"] != "funds" || e.econ.Held != 20 || e.summon != nil {
		t.Fatalf("retry %v held %d", r, e.econ.Held)
	}
	sendSummon(g, s, a, "b", "cavalier")
	if r := result(cp, a, "b"); r["ok"] != true || e.econ.Held != 3 || e.summon == nil {
		t.Fatalf("new req %v held %d", r, e.econ.Held)
	}
}

func TestUnsummonRestores(t *testing.T) {
	g, cp, s, a, _, _ := summonWar(t)
	e := g.ents[a.ID]
	ac := e.actor
	sendUnsummon(g, s, a, "u0")
	if r := result(cp, a, "u0"); r["code"] != "not_summoned" {
		t.Fatalf("unsummon on foot %v", r)
	}
	ac.HP, ac.Pw = 640, 35
	g.eng.ApplyStatus(g.nowMs, ac, "poison", 0)
	style, loadout := ac.Style, append([]string(nil), ac.Loadout...)
	e.econ.Held = 20
	sendSummon(g, s, a, "s1", "cavalier")
	if e.summon == nil || len(ac.Statuses) != 0 {
		t.Fatalf("summon %v statuses %v", result(cp, a, "s1"), ac.Statuses)
	}
	ac.HP -= 500
	cp.reset()
	sendUnsummon(g, s, a, "u1")
	start := g.nowMs
	if r := result(cp, a, "u1"); r["ok"] != true || r["op"] != "unsummon" || ac.State != combat.Unsummon {
		t.Fatalf("unsummon %v state %v", r, ac.State)
	}
	stepUntil(t, g, 40, func() bool { return e.summon == nil })
	if g.nowMs-start < int64(g.m.Config.SummonCancelMS) {
		t.Fatalf("restored after %d ms", g.nowMs-start)
	}
	if ac.Kind != combat.KindInfantry || ac.HP != 640 || ac.MaxHP != 1000 || ac.Pw != 35 || ac.Style != style ||
		!slices.Equal(ac.Loadout, loadout) || len(ac.Statuses) != 0 || ac.Summon != "" {
		t.Fatalf("restored %+v", ac)
	}
	pm := playerMsgs(cp, a.ID, a.ID)
	if len(pm) != 1 || pm[0]["summon"] != nil || pm[0]["kind"] != float64(0) || pm[0]["maxHp"] != float64(1000) {
		t.Fatalf("player msgs %v", pm)
	}
}

func TestSummonDeath(t *testing.T) {
	g, cp, s, a, _, b := summonWar(t)
	ea, eb := g.ents[a.ID], g.ents[b.ID]
	ea.actor.HP, ea.actor.Pw = 640, 35
	ea.econ.Held = 20
	sendSummon(g, s, a, "s1", "cavalier")
	if ea.summon == nil {
		t.Fatalf("summon %v", result(cp, a, "s1"))
	}
	w := g.lobby.war
	death0, kh := w.Lost[0].Death, eb.econ.Held
	cp.reset()
	var seq uint32
	meleeKill(t, g, cp, b, a, &seq)
	if w.Lost[0].Death-death0 != g.rules.DeathDmgMilli || ea.deaths != 1 {
		t.Fatalf("death loss %d deaths %d", w.Lost[0].Death-death0, ea.deaths)
	}
	if ea.econ.Held != 0 || eb.econ.Held != kh+g.m.Config.KillCrystalGain {
		t.Fatalf("held %d killer %d", ea.econ.Held, eb.econ.Held)
	}
	pm := playerMsgs(cp, a.ID, a.ID)
	if ea.summon != nil || len(pm) != 1 || pm[0]["summon"] != nil || pm[0]["kind"] != float64(0) {
		t.Fatalf("after death: %v", pm)
	}
	stepUntil(t, g, 30*60, func() bool { return !ea.actor.Dead })
	if ac := ea.actor; ac.Kind != combat.KindInfantry || ac.HP != 1000 || ac.Pw != 100 || ac.MaxHP != 1000 {
		t.Fatalf("respawned %+v", ac)
	}
}

func TestSummonDeathDuringUnsummon(t *testing.T) {
	g, cp, s, a, _, b := summonWar(t)
	ea := g.ents[a.ID]
	ea.econ.Held = 20
	sendSummon(g, s, a, "s1", "cavalier")
	sendUnsummon(g, s, a, "u1")
	if ea.actor.State != combat.Unsummon {
		t.Fatalf("state %v", ea.actor.State)
	}
	w := g.lobby.war
	death0 := w.Lost[0].Death
	cp.reset()
	var seq uint32
	meleeKill(t, g, cp, b, a, &seq)
	steps(g, 45) // past the wind-up's end
	if !ea.actor.Dead || ea.summon != nil || ea.actor.Kind != combat.KindInfantry || w.Lost[0].Death-death0 != g.rules.DeathDmgMilli {
		t.Fatalf("dead %v summon %v kind %v", ea.actor.Dead, ea.summon, ea.actor.Kind)
	}
	if pm := playerMsgs(cp, a.ID, a.ID); len(pm) != 1 {
		t.Fatalf("restored %d times: %v", len(pm), pm)
	}
}

// TestSummonBlocksItemsTradeBuild (Review Focus 1).
func TestSummonBlocksItemsTradeBuild(t *testing.T) {
	g, cp, s, a, c, _ := summonWar(t)
	ea := g.ents[a.ID]
	ac := ea.actor
	// a regen in progress stops when the summon starts; no refund
	ac.HP = 300
	frame(s, a, `{"t":"item","seq":1,"id":"regen"}`)
	g.step()
	if r := cp.last(a.ID, "itemResult"); r["ok"] != true {
		t.Fatalf("regen %v", r)
	}
	steps(g, 20) // past the item stiffness
	spent := ea.econ.ItemSpent
	ea.econ.Held = 100
	sendSummon(g, s, a, "s1", "cavalier")
	if ea.summon == nil {
		t.Fatalf("summon %v", result(cp, a, "s1"))
	}
	ac.HP = 2000
	steps(g, 60)
	if ac.HP != 2000 || ea.econ.ItemSpent != spent {
		t.Fatalf("hp %d spent %d->%d", ac.HP, spent, ea.econ.ItemSpent)
	}
	// items: refused while summoned
	frame(s, a, `{"t":"item","seq":2,"id":"bread"}`)
	g.step()
	if r := cp.last(a.ID, "itemResult"); r["seq"] != float64(2) || r["code"] != "summoned" || ac.HP != 2000 {
		t.Fatalf("item %v", r)
	}
	// the cavalier may trade, use the warehouse and build
	place(g, c.ID, float64(ea.body.X)+2, float64(ea.body.Z))
	frame(s, a, fmt.Sprintf(`{"t":"trade","req":"t1","to":%d,"n":1}`, c.ID))
	frame(s, a, `{"t":"warehouse","req":"w1","n":1,"deposit":true}`)
	g.step()
	if r1, r2 := result(cp, a, "t1"), result(cp, a, "w1"); r1["ok"] != true || r2["ok"] != true {
		t.Fatalf("cavalier trade %v warehouse %v", r1, r2)
	}
	findBuild(t, g, cp, s, a, "territory_tower")
	// back on foot, then a siege beast
	sendUnsummon(g, s, a, "u1")
	stepUntil(t, g, 40, func() bool { return ea.summon == nil })
	foundry := builtFor(t, g, cp, s, c, "siege_foundry")
	nearBox(g, a, foundry.Box, 2)
	ea.econ.Held = 100
	sendSummon(g, s, a, "s2", "siege_beast")
	if ea.summon == nil || ea.summon.Facility != foundry.ID {
		t.Fatalf("siege beast %v", result(cp, a, "s2"))
	}
	place(g, c.ID, float64(ea.body.X)+2, float64(ea.body.Z))
	frame(s, a, fmt.Sprintf(`{"t":"trade","req":"t2","to":%d,"n":1}`, c.ID))
	frame(s, a, `{"t":"warehouse","req":"w2","n":1,"deposit":true}`)
	frame(s, a, `{"t":"build","req":"b2","type":"wall","x":1,"z":1,"rot":0}`)
	g.step()
	for _, req := range []string{"t2", "w2", "b2"} {
		if r := result(cp, a, req); r["code"] != "summoned" {
			t.Fatalf("siege beast %s: %v", req, r)
		}
	}
	// an ally's offer cannot be accepted either
	g.ents[c.ID].econ.Held, ea.econ.Held = 5, 0
	frame(s, c, fmt.Sprintf(`{"t":"trade","req":"t3","to":%d,"n":1}`, a.ID))
	g.step()
	frame(s, a, `{"t":"tradeAccept","req":"t3"}`)
	g.step()
	if r := result(cp, a, "t3"); r["code"] != "summoned" {
		t.Fatalf("accept %v (offer %v)", r, result(cp, c, "t3"))
	}
	// crouching at a node mines nothing
	n := g.mp.Crystals[0]
	place(g, a.ID, n.X+1, n.Z)
	held := ea.econ.Held
	for i := uint32(10); i < 10+uint32(g.rules.MiningMs(held)*30/1000)+5; i++ {
		a.pushInputs([]sim.InputRec{{Seq: i, Buttons: sim.BtnCrouch}})
		g.step()
	}
	if ea.econ.Mining || ea.econ.Held != held {
		t.Fatalf("summon mines: mining %v held %d->%d", ea.econ.Mining, held, ea.econ.Held)
	}
}

// TestSummonSlotBeyondSkills (Review Focus 3).
func TestSummonSlotBeyondSkills(t *testing.T) {
	g, cp, s, a, _, _ := summonWar(t)
	e := g.ents[a.ID]
	e.econ.Held = 20
	sendSummon(g, s, a, "s1", "cavalier")
	pw := e.actor.Pw
	a.pushInputs([]sim.InputRec{{Seq: 1}, {Seq: 2, Buttons: sim.BtnCast, Slot: 5}})
	g.step()
	if f := cp.last(a.ID, "castFail"); f == nil || f["reason"] != "slot" || f["slot"] != float64(5) || e.actor.Pw != pw || e.actor.State != combat.Idle {
		t.Fatalf("castFail %v pw %d state %v", f, e.actor.Pw, e.actor.State)
	}
}

func TestDarkAuraChannelMessages(t *testing.T) {
	g, cp, s, a, c, b := summonWar(t)
	gate := builtFor(t, g, cp, s, a, "spirit_gate")
	e := g.ents[a.ID]
	nearBox(g, a, gate.Box, 2)
	e.econ.Held = 40
	sendSummon(g, s, a, "s1", "war_spirit")
	if e.summon == nil {
		t.Fatalf("summon %v", result(cp, a, "s1"))
	}
	place(g, c.ID, float64(e.body.X)+3, float64(e.body.Z))
	place(g, b.ID, float64(e.body.X)-3, float64(e.body.Z))
	slot := uint8(slices.Index(e.actor.Loadout, "dark_aura"))
	cp.reset()
	a.pushInputs([]sim.InputRec{{Seq: 1}, {Seq: 2, Buttons: sim.BtnCast, Slot: slot}})
	g.step()
	a.pushInputs([]sim.InputRec{{Seq: 3}})
	stepUntil(t, g, 60, func() bool { return cp.count(a.ID, "channel") > 0 })
	a.pushInputs([]sim.InputRec{{Seq: 4, Buttons: sim.BtnCast, Slot: slot}})
	steps(g, 2) // the re-press's EvChannelOff comes out of the next Tick
	for _, v := range []*Client{a, b, c} {
		ms := cp.msgs(v.ID, "channel")
		if len(ms) != 2 || ms[0]["on"] != true || ms[1]["on"] != false || ms[0]["id"] != float64(a.ID) || ms[0]["skill"] != "dark_aura" {
			t.Fatalf("channel msgs to %d: %v", v.ID, ms)
		}
	}
	if n := cp.count(a.ID, "castFail"); n != 0 {
		t.Fatalf("castFail %v", cp.msgs(a.ID, "castFail"))
	}
}

// --- Task 6: facility destruction, war end, disconnect ----------------------

// capTo sets the team's total summon cap to n (1: a held slot is visible), so a held slot is visible.
func capTo(g *Game, n int) {
	mode := *g.rules.Mode
	mode.SummonTotalCap = n
	r := *g.rules
	r.Mode = &mode
	g.rules = &r
}

// destroyBuilding has victim-team enemy attacker kill bl (one hit at 1 HP)
// and runs one tick.
func destroyBuilding(t *testing.T, g *Game, attacker *Client, bl *build.Building) {
	t.Helper()
	bl.Actor.HP = 1
	if _, ok := g.eng.ApplyHit(g.nowMs, g.ents[attacker.ID].actor, bl.Actor, g.m.Skills["basic_melee"]); !ok {
		t.Fatal("hit on building refused")
	}
	g.step()
	if g.site.Building(bl.ID) != nil {
		t.Fatal("building not destroyed after one tick")
	}
}

// siegeBeastAt summons a siege beast for a at a fresh siege foundry (built
// by c) with stored HP/Pw set to 640/35.
func siegeBeastAt(t *testing.T, g *Game, cp *capture, s *Server, a, c *Client) *build.Building {
	t.Helper()
	ea := g.ents[a.ID]
	ea.actor.HP, ea.actor.Pw = 640, 35
	foundry := builtFor(t, g, cp, s, c, "siege_foundry")
	nearBox(g, a, foundry.Box, 2)
	ea.econ.Held = 100
	sendSummon(g, s, a, "s1", "siege_beast")
	if ea.summon == nil || ea.summon.Facility != foundry.ID {
		t.Fatalf("siege beast %v", result(cp, a, "s1"))
	}
	return foundry
}

func TestFacilityDestroyedEndsSummon(t *testing.T) {
	g, cp, s, a, c, b := summonWar(t)
	capTo(g, 1)
	ea, ec := g.ents[a.ID], g.ents[c.ID]
	foundry := siegeBeastAt(t, g, cp, s, a, c)
	atBase(g, c)
	ec.econ.Held = 100
	sendSummon(g, s, c, "c1", "cavalier")
	if r := result(cp, c, "c1"); r["code"] != "cap" {
		t.Fatalf("cap not held: %v", r)
	}
	cp.reset()
	destroyBuilding(t, g, b, foundry)
	ac := ea.actor
	if ea.summon != nil || ac.Kind != combat.KindInfantry || ac.State != combat.Idle || ac.HP != 640 || ac.Pw != 35 || ac.MaxHP != 1000 {
		t.Fatalf("after destruction: summon %v %+v", ea.summon, ac)
	}
	if pm := playerMsgs(cp, c.ID, a.ID); len(pm) != 1 || pm[0]["summon"] != nil {
		t.Fatalf("player msgs %v", pm)
	}
	sendSummon(g, s, c, "c2", "cavalier")
	if r := result(cp, c, "c2"); r["ok"] != true || ec.summon == nil {
		t.Fatalf("slot not free: %v", r)
	}
}

// TestFacilityDestroyedDuringUnsummon (Review Focus 4).
func TestFacilityDestroyedDuringUnsummon(t *testing.T) {
	g, cp, s, a, c, b := summonWar(t)
	ea := g.ents[a.ID]
	foundry := siegeBeastAt(t, g, cp, s, a, c)
	sendUnsummon(g, s, a, "u1")
	if ea.actor.State != combat.Unsummon {
		t.Fatalf("state %v", ea.actor.State)
	}
	steps(g, 14) // about 500 ms into the 1000 ms wind-up
	if ea.summon == nil {
		t.Fatal("restored early")
	}
	cp.reset()
	destroyBuilding(t, g, b, foundry)
	if ac := ea.actor; ea.summon != nil || ac.State != combat.Idle || ac.HP != 640 || ac.Pw != 35 || ac.Kind != combat.KindInfantry {
		t.Fatalf("not restored at once: %+v", ac)
	}
	steps(g, 45) // well past the wind-up's end
	if pm := playerMsgs(cp, a.ID, a.ID); len(pm) != 1 {
		t.Fatalf("restored %d times: %v", len(pm), pm)
	}
	if ac := ea.actor; ac.HP != 640 || ac.Pw != 35 || ac.State != combat.Idle || ac.Kind != combat.KindInfantry {
		t.Fatalf("after the wind-up's end: %+v", ac)
	}
}

func TestOtherFacilityKeepsSummon(t *testing.T) {
	g, cp, s, a, c, b := summonWar(t)
	ea := g.ents[a.ID]
	// build requests share their ids per client (replayed from the id
	// window), so each client builds one thing: a the gate, b the enemy
	// foundry, c the foundry a summons at
	capTo(g, 3)
	other := builtFor(t, g, cp, s, a, "spirit_gate")
	enemy := builtFor(t, g, cp, s, b, "siege_foundry")
	foundry := siegeBeastAt(t, g, cp, s, a, c)
	// an enemy siege foundry (the same type, another team) falls
	destroyBuilding(t, g, c, enemy)
	if ea.summon == nil || ea.actor.Kind != combat.KindSummon {
		t.Fatal("enemy facility's destruction ended the summon")
	}
	// another own building falls: still summoned
	destroyBuilding(t, g, b, other)
	if ea.summon == nil || ea.summon.Facility != foundry.ID {
		t.Fatalf("another own building: summon %v", ea.summon)
	}
	// a base cavalier survives any building falling
	cav := g.ents[c.ID]
	atBase(g, c)
	cav.econ.Held = 100
	sendSummon(g, s, c, "c1", "cavalier")
	if cav.summon == nil || cav.summon.Facility != 0 {
		t.Fatalf("cavalier %v", result(cp, c, "c1"))
	}
	destroyBuilding(t, g, b, foundry)
	if cav.summon == nil || cav.actor.Kind != combat.KindSummon {
		t.Fatal("base summon ended by a building's destruction")
	}
	if ea.summon != nil {
		t.Fatal("the foundry's summon survived its destruction")
	}
}

// TestWarEndEndsSummon: the summon ends in the tick the war leaves Active,
// and no summon (or cap slot) is carried into the next war.
func TestWarEndEndsSummon(t *testing.T) {
	g, cp, s, a, c, _ := summonWar(t)
	capTo(g, 1)
	ea, ec := g.ents[a.ID], g.ents[c.ID]
	ea.actor.HP, ea.actor.Pw = 640, 35
	ea.econ.Held = 20
	sendSummon(g, s, a, "s1", "cavalier")
	if ea.summon == nil {
		t.Fatalf("summon %v", result(cp, a, "s1"))
	}
	w := g.lobby.war
	stepUntil(t, g, 30*620, func() bool { return w.Phase != war.Active })
	if ea.summon != nil || ea.actor.Kind != combat.KindInfantry || ea.actor.HP != 640 || ea.actor.Pw != 35 {
		t.Fatalf("at war end: summon %v %+v", ea.summon, ea.actor)
	}
	// through Resolution into the next war
	stepUntil(t, g, 30*30, func() bool { return g.lobby.war.Phase == war.Preparation })
	if ea.summon != nil {
		t.Fatal("summon during the next war's preparation")
	}
	toActive(t, g)
	if ea.summon != nil || ea.actor.Kind != combat.KindInfantry || ea.actor.HP != ea.actor.MaxHP || ea.actor.MaxHP != 1000 {
		t.Fatalf("next war start: summon %v %+v", ea.summon, ea.actor)
	}
	atBase(g, c)
	ec.econ.Held = 100
	sendSummon(g, s, c, "c1", "cavalier")
	if r := result(cp, c, "c1"); r["ok"] != true || ec.summon == nil {
		t.Fatalf("cap slot carried over: %v", r)
	}
}

// TestDisconnectEndsSummon (Review Focus 5).
func TestDisconnectEndsSummon(t *testing.T) {
	g, cp, s, a, c, _ := summonWar(t)
	capTo(g, 1)
	ea, ec := g.ents[a.ID], g.ents[c.ID]
	ac := ea.actor
	ac.HP, ac.Pw = 640, 35
	style, loadout := ac.Style, append([]string(nil), ac.Loadout...)
	tok := a.Token
	ea.econ.Held = 20
	sendSummon(g, s, a, "s1", "cavalier")
	if ea.summon == nil {
		t.Fatalf("summon %v", result(cp, a, "s1"))
	}
	g.updateSeat(ea)
	s.Leave(a)
	g.step()
	if !ea.offline || ea.summon != nil || ac.Kind != combat.KindInfantry || ac.HP != 640 || ac.Pw != 35 {
		t.Fatalf("after disconnect: offline %v summon %v %+v", ea.offline, ea.summon, ac)
	}
	atBase(g, c)
	ec.econ.Held = 100
	sendSummon(g, s, c, "c1", "cavalier")
	if r := result(cp, c, "c1"); r["ok"] != true || ec.summon == nil {
		t.Fatalf("slot not free at disconnect time: %v", r)
	}
	steps(g, 30*60)
	a2, w := joinAs(t, s, 0, "ranger", tok)
	if a2 == nil || a2.ID != a.ID || w["rejoin"] != true {
		t.Fatalf("rejoin %v", w)
	}
	g.step()
	if ea.offline || ea.summon != nil || ac.Kind != combat.KindInfantry || ac.HP != 640 || ac.Pw < 35 || ac.Style != style || // Pw regenerates while offline

		!slices.Equal(ac.Loadout, loadout) || w["style"] != "guardian" {
		t.Fatalf("after rejoin: %+v welcome %v", ac, w)
	}
	if !slices.Equal(a2.Loadout, loadout) || !slices.Equal(ea.seat.loadout, loadout) {
		t.Fatalf("loadout client %v seat %v want %v", a2.Loadout, ea.seat.loadout, loadout)
	}
}

// TestReplacedSessionEndsSummon: a rejoin that replaces a session the
// server still thinks is alive (goOffline never ran) also ends the summon
// (spec §5.1: a disconnect ends it).
func TestReplacedSessionEndsSummon(t *testing.T) {
	g, cp, s, a, c, _ := summonWar(t)
	capTo(g, 1)
	ea, ec := g.ents[a.ID], g.ents[c.ID]
	ac := ea.actor
	ac.HP, ac.Pw = 640, 35
	ea.econ.Held = 20
	sendSummon(g, s, a, "s1", "cavalier")
	if ea.summon == nil {
		t.Fatalf("summon %v", result(cp, a, "s1"))
	}
	g.updateSeat(ea)
	a2, w := joinAs(t, s, -1, "guardian", a.Token)
	if a2 == nil || a2.ID != a.ID || w["rejoin"] != true {
		t.Fatalf("takeover %v", w)
	}
	g.step()
	if ea.c != a2 || ea.offline {
		t.Fatal("takeover not bound")
	}
	if ea.summon != nil || ac.Kind != combat.KindInfantry || ac.HP != 640 {
		t.Fatalf("after takeover: summon %v %+v", ea.summon, ac)
	}
	if code, _ := a.conn.(*fakeConn).waitClosed(t); code != CloseReplaced {
		t.Fatalf("replaced session close code %d", code)
	}
	atBase(g, c)
	ec.econ.Held = 100
	sendSummon(g, s, c, "c1", "cavalier")
	if r := result(cp, c, "c1"); r["ok"] != true || ec.summon == nil {
		t.Fatalf("cap slot not freed by the takeover: %v", r)
	}
}
