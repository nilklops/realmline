package main

import (
	"testing"

	"ryoiki/combat"
)

// TestHitPausesSprintRegen: damage (not a 0 hit, not a hit on the horse)
// pauses the stamina regen for tuning sprint.hit_regen_delay_ms, and the
// owner's snapshot body carries it (prediction restarts from it).
func TestHitPausesSprintRegen(t *testing.T) {
	g, _ := newTestGame(t)
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	v := addTestClient(t, g, 1, "vanguard", 121.5, 60)
	toActive(t, g)
	e := g.ents[v.ID]
	e.body.StaminaUsed = 40
	g.handleEvents([]combat.Event{{Kind: combat.EvHit, Src: a.ID, Dst: v.ID, Amount: 0, Skill: "basic_melee"}}, g.nowMs)
	if e.body.StaminaWaitMs != 0 {
		t.Fatalf("a 0 hit paused the regen: %v", e.body.StaminaWaitMs)
	}
	g.handleEvents([]combat.Event{{Kind: combat.EvHit, Src: a.ID, Dst: v.ID, Amount: 30, Horse: true, Skill: "basic_melee"}}, g.nowMs)
	if e.body.StaminaWaitMs != 0 {
		t.Fatalf("a hit on the horse paused the regen: %v", e.body.StaminaWaitMs)
	}
	g.handleEvents([]combat.Event{{Kind: combat.EvHit, Src: a.ID, Dst: v.ID, Amount: 30, Skill: "basic_melee"}}, g.nowMs)
	if want := float32(g.m.Tuning.Sprint.HitRegenDelayMs); e.body.StaminaWaitMs != want || g.params.StaminaHitDelayMs != want {
		t.Fatalf("wait %v want %v", e.body.StaminaWaitMs, want)
	}
	if s := g.selfState(e); s.Body[16] != e.body.StaminaWaitMs || s.Body[15] != 40 {
		t.Fatalf("self body %v", s.Body)
	}
}
