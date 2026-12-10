package main

import (
	"slices"
	"testing"

	"ryoiki/sim"
)

// holder sends one record per tick with the given buttons and slot.
type holder struct {
	g   *Game
	c   *Client
	seq uint32
}

func (h *holder) tick(btn uint16, slot uint8, n int) {
	for i := 0; i < n; i++ {
		h.seq++
		h.c.pushInputs([]sim.InputRec{{Seq: h.seq, Buttons: btn, Slot: slot}})
		h.g.step()
	}
}

func castsOf(cp *capture, id uint32, skill string) int {
	n := 0
	for _, m := range cp.msgs(id, "cast") {
		if m["id"] == float64(id) && m["skill"] == skill {
			n++
		}
	}
	return n
}

// TestHoldRepeatsAtRhythm: a held button casts the slot again each time
// the previous cast's startup+active+recovery is over; a one-tick press
// casts once.
func TestHoldRepeatsAtRhythm(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	h := &holder{g: g, c: a}
	slot := slotOf(a, "basic_melee")
	sk := g.m.Skills["basic_melee"]
	cycle := sk.StartupMs + sk.ActiveMs + sk.RecoveryMs
	cp.reset()
	h.tick(sim.BtnCast, slot, 1)
	h.tick(0, 0, 90)
	if n := castsOf(cp, a.ID, "basic_melee"); n != 1 {
		t.Fatalf("a press cast %d times", n)
	}
	cp.reset()
	h.tick(sim.BtnCast, slot, 90) // 3 s held
	want := 3000/cycle + 1
	if n := castsOf(cp, a.ID, "basic_melee"); n < want-1 || n > want {
		t.Fatalf("held 3 s: %d casts, want ~%d (cycle %d ms)", n, want, cycle)
	}
	if n := cp.count(a.ID, "castFail"); n != 0 {
		t.Fatalf("castFail while holding: %v", cp.msgs(a.ID, "castFail"))
	}
	// letting go stops it
	h.tick(0, 0, 1)
	cp.reset()
	h.tick(0, 0, 60)
	if n := castsOf(cp, a.ID, "basic_melee"); n != 0 {
		t.Fatalf("released: %d casts", n)
	}
}

// TestHoldNoCastFailSpam: only the press reports a refusal; the hold then
// casts as soon as it can (here: once Pw is back).
func TestHoldNoCastFailSpam(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	e := g.ents[a.ID]
	h := &holder{g: g, c: a}
	slot := slotOf(a, "heavy_cleave")
	cost := g.m.Skills["heavy_cleave"].PwCost
	e.actor.Pw = 0
	cp.reset()
	h.tick(sim.BtnCast, slot, 1)
	if f := cp.last(a.ID, "castFail"); f == nil || f["reason"] != "no_pw" {
		t.Fatalf("press: %v", f)
	}
	e.actor.Pw = 0
	h.tick(sim.BtnCast, slot, 30)
	if n := cp.count(a.ID, "castFail"); n != 1 {
		t.Fatalf("%d castFails while holding", n)
	}
	e.actor.Pw = cost
	h.tick(sim.BtnCast, slot, 5)
	if n := castsOf(cp, a.ID, "heavy_cleave"); n != 1 || cp.count(a.ID, "castFail") != 1 {
		t.Fatalf("Pw back: casts %d fails %d", n, cp.count(a.ID, "castFail"))
	}
}

// TestHoldSlotSwitch: switching slot while holding makes the next repeat
// the new slot's skill.
func TestHoldSlotSwitch(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	g.ents[a.ID].actor.Pw = 100
	h := &holder{g: g, c: a}
	s1, s2 := slotOf(a, "basic_melee"), slotOf(a, "axe_strike")
	cp.reset()
	h.tick(sim.BtnCast, s1, 1)
	h.tick(sim.BtnCast, s2, 40)
	if castsOf(cp, a.ID, "basic_melee") != 1 || castsOf(cp, a.ID, "axe_strike") < 1 {
		t.Fatalf("casts %v", cp.msgs(a.ID, "cast"))
	}
}

// TestHoldSkipsSelfSkills: a buff (guard/resolve) is cast once per press.
func TestHoldSkipsSelfSkills(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	g.ents[a.ID].actor.Pw = 100
	h := &holder{g: g, c: a}
	cp.reset()
	h.tick(sim.BtnCast, slotOf(a, "resolve"), 90)
	if n := castsOf(cp, a.ID, "resolve"); n != 1 {
		t.Fatalf("held resolve cast %d times", n)
	}
}

// TestHoldDoesNotEndChannel: holding the channel's button never ends the
// channel (only a new press does), and never recasts it.
func TestHoldDoesNotEndChannel(t *testing.T) {
	g, cp, s, a, _, _ := summonWar(t)
	gate := builtFor(t, g, cp, s, a, "spirit_gate")
	e := g.ents[a.ID]
	nearBox(g, a, gate.Box, 2)
	e.econ.Held = 40
	sendSummon(g, s, a, "s1", "war_spirit")
	if e.summon == nil {
		t.Fatalf("summon %v", result(cp, a, "s1"))
	}
	e.actor.Pw = e.actor.MaxPw
	slot := uint8(slices.Index(e.actor.Loadout, "dark_aura"))
	cp.reset()
	h := &holder{g: g, c: a}
	h.tick(0, 0, 1)
	h.tick(sim.BtnCast, slot, 60)
	if ms := cp.msgs(a.ID, "channel"); len(ms) != 1 || ms[0]["on"] != true {
		t.Fatalf("channel msgs while held: %v", ms)
	}
	if n := castsOf(cp, a.ID, "dark_aura"); n != 1 {
		t.Fatalf("dark_aura cast %d times", n)
	}
	h.tick(0, 0, 1)
	h.tick(sim.BtnCast, slot, 1) // the re-press ends it
	steps(g, 2)
	if ms := cp.msgs(a.ID, "channel"); len(ms) != 2 || ms[1]["on"] != false {
		t.Fatalf("re-press: %v", ms)
	}
}

// TestHoldWhileMounted: holding the button on the horse gets off once and
// casts nothing until a new press (no flapping, one castFail).
func TestHoldWhileMounted(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	r := &rider{g: g, c: a}
	r.mountUp(t)
	e := r.e()
	cp.reset()
	slot := slotOf(a, "basic_melee")
	for i := 0; i < 90; i++ {
		r.press(sim.BtnCast, slot)
		if e.body.Mounted {
			t.Fatalf("tick %d: still mounted", i)
		}
	}
	if n := castsOf(cp, a.ID, "basic_melee"); n != 0 {
		t.Fatalf("held off the horse: %d casts", n)
	}
	if n := cp.count(a.ID, "castFail"); n != 1 || cp.last(a.ID, "castFail")["reason"] != "mounted" {
		t.Fatalf("castFails %v", cp.msgs(a.ID, "castFail"))
	}
	if lastHorseEv(cp, a.ID, a.ID) != "off:self" {
		t.Fatalf("horse evs %v", horseEvs(cp, a.ID, a.ID))
	}
	r.press(0, 0)
	r.press(sim.BtnCast, slot)
	r.hold(sim.BtnCast, 30)
	if n := castsOf(cp, a.ID, "basic_melee"); n < 1 {
		t.Fatalf("a new press after the lock: %d casts", n)
	}
}

// TestHoldDuringMountCast: a hold (armed by a press refused for Pw) does
// not cast during the mount cast, even once Pw is back.
func TestHoldDuringMountCast(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	r := &rider{g: g, c: a}
	e := r.e()
	slot := slotOf(a, "heavy_cleave")
	e.actor.Pw = 0
	cp.reset()
	r.press(sim.BtnCast, slot)
	e.actor.Pw = 0
	r.press(sim.BtnCast|sim.BtnMount, slot)
	if !e.horse.casting() {
		t.Fatalf("no mount cast: %v", horseEvs(cp, a.ID, a.ID))
	}
	e.actor.Pw = 100
	for i := 0; i < 10; i++ {
		r.press(sim.BtnCast, slot)
	}
	if n := castsOf(cp, a.ID, "heavy_cleave"); n != 0 || !e.horse.casting() {
		t.Fatalf("cast during the mount cast: %d (casting %v)", n, e.horse.casting())
	}
}
