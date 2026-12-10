package main

import (
	"testing"

	"ryoiki/combat"
	"ryoiki/sim"
)

// castSlot makes c cast skill on the next tick (a fresh rising edge).
func castSlot(g *Game, c *Client, seq uint32, skill string) {
	c.pushInputs([]sim.InputRec{
		{Seq: seq, Buttons: 0},
		{Seq: seq + 1, Buttons: sim.BtnCast, Slot: slotOf(c, skill)},
	})
	g.step()
}

// stealthed gives c's character stealth without a cast (and a settled tick).
func stealthed(g *Game, c *Client) {
	g.eng.ApplyStatus(g.nowMs, g.ents[c.ID].actor, "stealth", 0)
	g.step()
}

// snapEntity returns the last snapshot entry of id in viewer's snapshots.
func snapEntity(t *testing.T, cp *capture, viewer, id uint32) *sim.SnapEntity {
	t.Helper()
	var out *sim.SnapEntity
	for _, b := range cp.dgrams[viewer] {
		s, err := sim.DecodeSnapshot(b, cp.size)
		if err != nil {
			t.Fatal(err)
		}
		for i := range s.Entities {
			if s.Entities[i].ID == id {
				e := s.Entities[i]
				out = &e
			}
		}
	}
	return out
}

func TestStealthSnapshotCulling(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "infiltrator", 120, 60)
	atEdge := addTestClient(t, g, 1, "vanguard", 124.6, 60) // 4.6 m (Task 42: ambush reaches 3.6 m)
	past := addTestClient(t, g, 1, "vanguard", 120, 64.61)  // 4.61 m
	ally := addTestClient(t, g, 0, "vanguard", 120, 120)    // 60 m ally
	castSlot(g, a, 1, "hide")
	steps(g, 30) // hide: 400 ms startup
	ea := g.ents[a.ID].actor
	if ea.Status("stealth", g.nowMs) == nil {
		t.Fatal("hide did not stealth")
	}
	if g.m.Tuning.StealthRevealM != 4.6 {
		t.Fatalf("stealth_reveal_m %v", g.m.Tuning.StealthRevealM)
	}
	cp.reset()
	steps(g, 12)
	e := snapEntity(t, cp, atEdge.ID, a.ID)
	if e == nil {
		t.Fatal("enemy at 4.6 m does not see the stealthed actor")
	}
	if e.StatusBits&g.statusBit["stealth"] == 0 {
		t.Fatalf("stealth bit missing: %#x", e.StatusBits)
	}
	if n := appearances(t, cp, past.ID, a.ID); n != 0 {
		t.Fatalf("enemy at 4.61 m got the stealthed actor %d times", n)
	}
	if appearances(t, cp, ally.ID, a.ID) == 0 {
		t.Fatal("ally at 60 m does not see the stealthed actor")
	}
}

// poisoned has a stealthed infiltrator at (120,60) take poison ticks with
// enemies at 4.5 m / 4.61 m and an ally at 60 m watching.
func TestStealthEventCulling(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "infiltrator", 120, 60)
	near := addTestClient(t, g, 1, "vanguard", 124.5, 60)
	far := addTestClient(t, g, 1, "vanguard", 120, 64.61)
	ally := addTestClient(t, g, 0, "vanguard", 120, 120)
	stealthed(g, a)
	ea := g.ents[a.ID].actor
	g.eng.ApplyStatus(g.nowMs, ea, "poison", 5) // no source: one point only
	cp.reset()
	steps(g, 30*8) // poison ticks every 3 s
	if ea.Status("stealth", g.nowMs) == nil {
		t.Fatal("poison ended stealth")
	}
	for _, typ := range []string{"hit", "status"} {
		if cp.count(near.ID, typ) == 0 || cp.count(ally.ID, typ) == 0 {
			t.Fatalf("%s: near %d ally %d, want some", typ, cp.count(near.ID, typ), cp.count(ally.ID, typ))
		}
		if n := cp.count(far.ID, typ); n != 0 {
			t.Fatalf("%s leaked to the enemy at 4.61 m: %d", typ, n)
		}
	}
}

func TestStealthOnAnnouncedToOldAudience(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "infiltrator", 120, 60)
	far := addTestClient(t, g, 1, "vanguard", 120, 100) // 40 m enemy
	cp.reset()
	castSlot(g, a, 1, "hide")
	steps(g, 30)
	var on bool
	for _, m := range cp.msgs(far.ID, "status") {
		if m["id"] == float64(a.ID) && m["status"] == "stealth" && m["on"] == true {
			on = true
		}
	}
	if !on {
		t.Fatalf("enemy at 40 m did not hear stealth on: %v", cp.msgs(far.ID, "status"))
	}
}

func TestStealthEndsVisible(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "infiltrator", 120, 60)
	far := addTestClient(t, g, 1, "vanguard", 120, 90) // 30 m
	castSlot(g, a, 1, "hide")
	steps(g, 30)
	ea := g.ents[a.ID].actor
	if ea.Status("stealth", g.nowMs) == nil {
		t.Fatal("not stealthed")
	}
	ea.Pw = ea.MaxPw
	cp.reset()
	castSlot(g, a, 10, "ambush")
	if ea.Status("stealth", g.nowMs) != nil {
		t.Fatal("ambush kept stealth")
	}
	steps(g, 12)
	var cast bool
	for _, m := range cp.msgs(far.ID, "cast") {
		if m["id"] == float64(a.ID) && m["skill"] == "ambush" {
			cast = true
		}
	}
	if !cast {
		t.Fatal("ambush cast not sent to the enemy at 30 m")
	}
	if appearances(t, cp, far.ID, a.ID) == 0 {
		t.Fatal("unstealthed actor not in the enemy's snapshots")
	}
}

func TestStealthRespawnVisible(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "infiltrator", 120, 60)
	far := addTestClient(t, g, 1, "vanguard", 120, 90)
	stealthed(g, a)
	ea := g.ents[a.ID].actor
	g.eng.ApplyTowerHit(g.nowMs, g.ents[far.ID].actor, ea, 100000)
	g.step()
	if !ea.Dead {
		t.Fatal("not dead")
	}
	steps(g, 30*16)
	if ea.Dead {
		t.Fatal("not respawned")
	}
	if ea.Status("stealth", g.nowMs) != nil {
		t.Fatal("stealth survived death")
	}
	place(g, far.ID, ea.X, ea.Z+30) // the respawn point is elsewhere
	cp.reset()
	steps(g, 12)
	if appearances(t, cp, far.ID, a.ID) == 0 {
		t.Fatal("respawned actor hidden from the enemy at 30 m")
	}
}

func TestStealthSurvivesRejoin(t *testing.T) {
	g, cp, s := newWarServer(t)
	c, w := joinAs(t, s, 0, "infiltrator", "")
	tok, _ := w["token"].(string)
	obs, _ := joinAs(t, s, 1, "vanguard", "")
	g.step()
	place(g, c.ID, 120, 60)
	place(g, obs.ID, 120, 90)
	stealthed(g, c)
	e := g.ents[c.ID]
	s.Leave(c)
	steps(g, 30*30)
	c2, w2 := joinAs(t, s, 0, "infiltrator", tok)
	if c2 == nil || c2.ID != c.ID || w2["rejoin"] != true {
		t.Fatalf("rejoin %v", w2)
	}
	g.step()
	if e.actor.Status("stealth", g.nowMs) == nil {
		t.Fatal("stealth lost over the rejoin")
	}
	cp.reset()
	steps(g, 12)
	if n := appearances(t, cp, obs.ID, c.ID); n != 0 {
		t.Fatalf("rejoined stealthed actor visible to the enemy at 30 m: %d", n)
	}
	var self *sim.SnapSelf
	for _, b := range cp.dgrams[c.ID] {
		sn, err := sim.DecodeSnapshot(b, cp.size)
		if err != nil {
			t.Fatal(err)
		}
		s := sn.Self
		self = &s
	}
	if self == nil || self.StatusBits&g.statusBit["stealth"] == 0 {
		t.Fatalf("own state lacks the stealth bit: %+v", self)
	}
}

// TestStealthDoTFromHiddenSource: A poisons B, then hides and walks off.
// B and B's far ally still hear A's damage (ids only); no snapshot of A
// reaches B.
func TestStealthDoTFromHiddenSource(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "infiltrator", 120, 60)
	b := addTestClient(t, g, 1, "vanguard", 121, 60)
	bAlly := addTestClient(t, g, 1, "vanguard", 120, 140) // 80 m from A
	stealthed(g, a)
	place(g, a.ID, 120, 100) // 40 m from B
	cp.reset()
	g.handleEvents([]combat.Event{
		{Kind: combat.EvHit, Src: a.ID, Dst: b.ID, Amount: 3, Status: "poison"},
		{Kind: combat.EvReject, Src: a.ID, Dst: b.ID, Skill: "basic_melee"},
	}, g.nowMs)
	g.flush()
	for _, c := range []*Client{b, bAlly} {
		if n := cp.count(c.ID, "hit"); n != 2 {
			t.Fatalf("client %d got %d hits, want 2", c.ID, n)
		}
	}
	steps(g, 12)
	if n := appearances(t, cp, b.ID, a.ID); n != 0 {
		t.Fatalf("hidden source in B's snapshots: %d", n)
	}
}

func TestStealthRefreshNotAnnouncedToOldAudience(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "infiltrator", 120, 60)
	far := addTestClient(t, g, 1, "vanguard", 120, 100) // 40 m enemy
	near := addTestClient(t, g, 1, "vanguard", 120, 63) // 3 m enemy
	castSlot(g, a, 1, "hide")
	steps(g, 30)
	if !isStealthed(g, a) {
		t.Fatal("hide did not start stealth")
	}
	cp.reset()
	g.eng.ApplyStatus(g.nowMs, g.ents[a.ID].actor, "stealth", 0) // refresh, as a re-cast does
	steps(g, 30)
	if n := len(cp.msgs(far.ID, "status")); n != 0 {
		t.Fatalf("enemy at 40 m got %d status messages on a stealth refresh", n)
	}
	if n := len(cp.msgs(near.ID, "status")); n == 0 {
		t.Fatal("enemy at 3 m got no status message on a stealth refresh")
	}
}
