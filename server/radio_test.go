package main

import (
	"testing"

	"ryoiki/data"
	"ryoiki/war"
)

// radioMsgs is what id got of the radio messages.
func radioMsgs(cp *capture, id uint32) []map[string]any {
	var out []map[string]any
	for _, v := range cp.json[id] {
		if v["t"] == "radio" {
			out = append(out, v)
		}
	}
	return out
}

func TestRadioTeamOnly(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 100, 100)
	b := addTestClient(t, g, 0, "ranger", 140, 120)
	foe := addTestClient(t, g, 1, "vanguard", 101, 100) // right next to the sender
	cp.reset()
	s := NewServer(ServerConfig{Version: g.m.Version, Game: g})
	s.handleFrame(a, 1, []byte(`{"t":"radio","line":"gather","voice":"f1"}`))
	g.step()
	for _, id := range []uint32{a.ID, b.ID} {
		ms := radioMsgs(cp, id)
		if len(ms) != 1 {
			t.Fatalf("teammate %d got %v", id, cp.json[id])
		}
		m := ms[0]
		if m["from"] != float64(a.ID) || m["line"] != "gather" || m["voice"] != "f1" || m["x"] != 100.0 || m["z"] != 100.0 {
			t.Fatalf("radio %v", m)
		}
	}
	if n := len(radioMsgs(cp, foe.ID)); n != 0 {
		t.Fatalf("the enemy got %d radio lines", n)
	}
	// the enemy's own line never reaches team 0 either
	cp.reset()
	g.Radio(foe, "enemy", "m1")
	g.step()
	if len(radioMsgs(cp, foe.ID)) != 1 || len(radioMsgs(cp, a.ID)) != 0 || len(radioMsgs(cp, b.ID)) != 0 {
		t.Fatalf("enemy line: foe %v a %v b %v", radioMsgs(cp, foe.ID), radioMsgs(cp, a.ID), radioMsgs(cp, b.ID))
	}
	// a dead player may still call
	cp.reset()
	g.ents[b.ID].respawnAt = g.nowMs + 10000
	g.Radio(b, "help", "")
	g.step()
	if ms := radioMsgs(cp, a.ID); len(ms) != 1 || ms[0]["from"] != float64(b.ID) || ms[0]["voice"] != nil {
		t.Fatalf("dead call %v", ms)
	}
}

func TestRadioRejects(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 100, 100)
	b := addTestClient(t, g, 0, "ranger", 110, 100)
	cp.reset()
	g.Radio(a, "nope", "m1")
	g.Radio(a, "", "")
	g.step()
	if n := len(radioMsgs(cp, b.ID)); n != 0 {
		t.Fatalf("unknown lines relayed: %d", n)
	}
	// an unknown voice is dropped, the line still goes
	g.Radio(a, "ok", "zz")
	g.step()
	if ms := radioMsgs(cp, b.ID); len(ms) != 1 || ms[0]["voice"] != nil {
		t.Fatalf("bad voice %v", ms)
	}
}

func TestRadioRateLimit(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 100, 100)
	b := addTestClient(t, g, 0, "ranger", 110, 100)
	r := g.radio
	cp.reset()
	// spam every tick for 12 s: never two closer than min_gap_ms, never more than window_max per window_ms
	var got []int64
	for end := g.nowMs + 12000; g.nowMs < end; {
		g.Radio(a, "attack", "")
		g.step()
		if n := len(radioMsgs(cp, b.ID)); n > len(got) {
			got = append(got, g.nowMs)
		}
	}
	if len(got) < r.WindowMax {
		t.Fatalf("only %d lines", len(got))
	}
	for i := 1; i < len(got); i++ {
		if got[i]-got[i-1] < r.MinGapMs {
			t.Fatalf("lines %d ms apart", got[i]-got[i-1])
		}
	}
	for i := r.WindowMax; i < len(got); i++ {
		if got[i]-got[i-r.WindowMax] < r.WindowMs {
			t.Fatalf("%d lines within %d ms: %v", r.WindowMax+1, r.WindowMs, got)
		}
	}
	// each player has its own limit
	cp.reset()
	g.Radio(b, "ok", "")
	g.step()
	if len(radioMsgs(cp, a.ID)) != 1 {
		t.Fatal("b limited by a's lines")
	}
}

func TestRadioAllow(t *testing.T) {
	r := &data.Radio{MinGapMs: 1500, WindowMs: 10000, WindowMax: 4}
	var ts []int64
	var ok bool
	for _, c := range []struct {
		at int64
		ok bool
	}{{0, true}, {1000, false}, {1500, true}, {3000, true}, {4500, true}, {6000, false}, {9999, false}, {10000, true}, {11500, true}} {
		ts, ok = radioAllow(ts, c.at, r)
		if ok != c.ok {
			t.Fatalf("at %d: %v, want %v (%v)", c.at, ok, c.ok, ts)
		}
	}
}

func TestRadioBotHelp(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 100, 100) // a human 10 m off: could come
	bot := addTestClient(t, g, 0, "ranger", 110, 100)
	foe := addTestClient(t, g, 1, "ranger", 112, 100)
	foe2 := addTestClient(t, g, 1, "vanguard", 110, 103)
	e := g.ents[bot.ID]
	e.bot = true
	cp.reset()
	g.step()
	if len(radioMsgs(cp, a.ID)) != 0 {
		t.Fatal("a healthy bot called")
	}
	e.actor.HP = e.actor.MaxHP / 5
	for range 30 * 20 { // 20 s
		g.step()
	}
	ms := radioMsgs(cp, a.ID)
	if len(ms) != 1 || ms[0]["line"] != "help" || ms[0]["from"] != float64(bot.ID) || len(radioMsgs(cp, foe.ID)) != 0 || len(radioMsgs(cp, foe2.ID)) != 0 {
		t.Fatalf("bot help %v (foe %v)", ms, radioMsgs(cp, foe.ID))
	}
}

// TestRadioBotHelpOnlyWhenItMatters: no call in a fight the team wins, nor
// with nobody (no human, no mender) near enough to come; a mender may come.
func TestRadioBotHelpOnlyWhenItMatters(t *testing.T) {
	// humanX: where the human stands (the bot at 110); foes: enemies by the bot; mender: the bot ally's style
	calls := func(humanX float64, foes int, mender bool) int {
		g, cp := newTestGame(t)
		a := addTestClient(t, g, 0, "vanguard", humanX, 100)
		bot := addTestClient(t, g, 0, "ranger", 110, 100)
		mate := addTestClient(t, g, 0, "vanguard", 111, 102)
		for i := range foes {
			addTestClient(t, g, 1, "ranger", 112, 98+float64(i)*2)
		}
		e, m := g.ents[bot.ID], g.ents[mate.ID]
		e.bot, m.bot = true, true
		if mender {
			m.style = "mender"
		}
		e.actor.HP = e.actor.MaxHP / 5
		cp.reset()
		for range 30 * 5 {
			g.step()
		}
		return len(radioMsgs(cp, a.ID))
	}
	if n := calls(100, 1, false); n != 0 {
		t.Fatalf("called in a won fight (3 v 1): %d", n)
	}
	if n := calls(100, 2, false); n != 0 {
		t.Fatalf("called in an even fight (2 allies v 2): %d", n)
	}
	if n := calls(100, 3, false); n != 1 {
		t.Fatalf("outnumbered with a human near: %d calls", n)
	}
	if n := calls(200, 3, false); n != 0 {
		t.Fatalf("called with nobody to come: %d", n)
	}
	if n := calls(200, 3, true); n != 1 {
		t.Fatalf("a mender near: %d calls", n)
	}
}

func TestBotHelpWorth(t *testing.T) {
	for _, c := range []struct {
		h, a, e int
		ok      bool
	}{{1, 0, 1, true}, {0, 0, 3, false}, {1, 2, 2, false}, {2, 1, 3, true}, {1, 0, 0, false}} {
		if got := botHelpWorth(c.h, c.a, c.e); got != c.ok {
			t.Errorf("botHelpWorth(%d,%d,%d) = %v", c.h, c.a, c.e, got)
		}
	}
}

func TestRadioBucket(t *testing.T) {
	r := &data.Radio{TeamPerSec: 1, TeamBurst: 3, TeamBotReserve: 1}
	var b radioBucket
	// full at first: 3 human lines, then none until a second refills one
	for i := range 3 {
		if !b.can(1000, r, false) {
			t.Fatalf("line %d refused", i)
		}
		b.take(r)
	}
	if b.can(1000, r, false) || b.can(1500, r, false) || !b.can(2000, r, false) {
		t.Fatal("refill")
	}
	// a bot needs the reserve on top: 1 token is not enough, 2 are
	if b.can(2000, r, true) || !b.can(3000, r, true) {
		t.Fatalf("bot reserve (%v)", b.tokens)
	}
	if !(&radioBucket{}).can(0, &data.Radio{}, true) {
		t.Fatal("no budget configured must not block")
	}
}

// TestRadioTeamBudget: 20 humans and 20 bots of one team spam for 20 s:
// the team relays about one line a second (plus the burst), the humans'
// lines first.
func TestRadioTeamBudget(t *testing.T) {
	g, cp := newTestGame(t)
	var humans, bots []*Client
	for i := range 20 {
		humans = append(humans, addTestClient(t, g, 0, "vanguard", 100+float64(i), 100))
		b := addTestClient(t, g, 0, "ranger", 100+float64(i), 104)
		g.ents[b.ID].bot = true
		bots = append(bots, b)
	}
	cp.reset()
	before := g.radioDropped
	for range 30 * 20 {
		for _, c := range humans {
			g.Radio(c, "attack", "")
		}
		for _, c := range bots {
			g.Radio(c, "help", "")
		}
		g.step()
	}
	ms := radioMsgs(cp, humans[0].ID)
	if n := len(ms); n > 20+3 || n < 18 {
		t.Fatalf("%d lines relayed in 20 s", n)
	}
	nb := 0
	for _, m := range ms {
		if m["line"] == "help" {
			nb++
		}
	}
	if nb > 2 {
		t.Fatalf("%d bot lines got through while humans were talking", nb)
	}
	if g.radioDropped == before {
		t.Fatal("nothing dropped")
	}
}

// TestRadioInPrep: the radio works before the war too (the 出撃準備 screen is
// open in Queue and Preparation): team only, the same rate limit.
func TestRadioInPrep(t *testing.T) {
	g, cp, s := newWarServer(t)
	a, _ := joinAs(t, s, 0, "vanguard", "")
	b, _ := joinAs(t, s, 0, "ranger", "")
	foe, _ := joinAs(t, s, 1, "vanguard", "")
	if a == nil || b == nil || foe == nil {
		t.Fatal("join")
	}
	check := func(phase war.Phase) {
		t.Helper()
		if g.lobby.war.Phase != phase {
			t.Fatalf("phase %v, want %v", g.lobby.war.Phase, phase)
		}
		for range 30 * 3 { // past min_gap and the window of the earlier phase's lines
			g.step()
		}
		cp.reset()
		frame(s, a, `{"t":"radio","line":"gather","voice":"m1"}`)
		frame(s, a, `{"t":"radio","line":"attack","voice":"m1"}`) // within min_gap: dropped
		g.step()
		for _, id := range []uint32{a.ID, b.ID} {
			if ms := radioMsgs(cp, id); len(ms) != 1 || ms[0]["line"] != "gather" {
				t.Fatalf("%v: teammate %d got %v", phase, id, ms)
			}
		}
		if n := len(radioMsgs(cp, foe.ID)); n != 0 {
			t.Fatalf("%v: the enemy got %d lines", phase, n)
		}
	}
	check(war.Queue)
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	stepUntil(t, g, 3, func() bool { return g.lobby.war.Phase == war.Preparation })
	check(war.Preparation)
}
