package main

import (
	"errors"
	"fmt"
	"slices"
	"testing"

	"github.com/quic-go/webtransport-go"

	"ryoiki/match"
	"ryoiki/netframe"
	"ryoiki/war"
)

// warN makes a ticket of war n of match m1.
func warN(n int) func(*match.TicketPayload) {
	return func(p *match.TicketPayload) { p.Match = "m1." + string(rune('0'+n)) }
}

// bye is what the client does when it leaves the match on purpose.
func bye(f *ticketFix, c *Client) {
	f.s.handleFrame(c, netframe.FrJSON, []byte(`{"t":"bye"}`))
	f.s.Leave(c)
}

// TestTicketByeBeforeWarReleasesSeat (I1): a ticket holder that says bye in
// Queue or Preparation gives its seat up at once (no 90 s reserve), so the
// lobby may let it queue again and fill its seat with a bot.
func TestTicketByeBeforeWarReleasesSeat(t *testing.T) {
	for _, phase := range []war.Phase{war.Queue, war.Preparation} {
		f := newTicketServer(t, false)
		g := f.g
		a, w, _ := f.join(t, f.ticket("a1", 0), "", -1)
		b, w2, _ := f.join(t, f.ticket("a2", 1), "", -1)
		if a == nil || b == nil {
			t.Fatalf("joins %v %v", w, w2)
		}
		g.step()
		if phase == war.Preparation {
			g.lobby.count = func() [2]int { return [2]int{5, 5} }
			g.step()
			g.lobby.count = nil
		}
		if g.lobby.war.Phase != phase {
			t.Fatalf("phase %v", g.lobby.war.Phase)
		}
		bye(f, a)
		f.s.Leave(b) // lost connection: keeps the reserve
		steps(g, 2)
		if got := g.seated(); !slices.Equal(got, []string{"a2"}) {
			t.Fatalf("%v: seated %v, want [a2] (a1 said bye)", phase, got)
		}
		if hc := g.headCount(); hc != [2]int{0, 1} {
			t.Fatalf("%v: head count %v, want a1's seat free", phase, hc)
		}
	}
}

// TestTicketByeDuringWarKeepsReserve: during Active a bye is no reason to
// give the seat up (the war counts on it; the reserve rules apply).
func TestTicketByeDuringWarKeepsReserve(t *testing.T) {
	f := newTicketServer(t, false)
	g := f.g
	a, _, _ := f.join(t, f.ticket("a1", 0), "", -1)
	g.step()
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	toActive(t, g)
	bye(f, a)
	steps(g, 2)
	if got := g.seated(); !slices.Equal(got, []string{"a1"}) {
		t.Fatalf("seated %v during the war", got)
	}
}

// TestTicketLeaveInResolutionReleasesSeat (I1): once the war is decided a
// ticket holder's seat is given up as soon as its session ends.
func TestTicketLeaveInResolutionReleasesSeat(t *testing.T) {
	f := newTicketServer(t, false)
	g := f.g
	a, _, _ := f.join(t, f.ticket("a1", 0), "", -1)
	g.step()
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	toActive(t, g)
	wr := g.lobby.war
	wr.Gauge[0] = 1
	wr.AddDeath(0)
	stepUntil(t, g, 5, func() bool { return wr.Phase == war.Resolution })
	f.s.Leave(a)
	steps(g, 2)
	if hc := g.headCount(); hc != [2]int{} {
		t.Fatalf("head count %v in Resolution after the leave", hc)
	}
}

// TestCalledOffWarEndsLobbyWar (I1): Preparation → Queue (cancelled_short)
// ends the lobby war like Resolution → Queue: nobody is seated, the fill
// bots leave, offline ticket seats are freed and the war's tickets are
// refused from then on.
func TestCalledOffWarEndsLobbyWar(t *testing.T) {
	f := newTicketServer(t, false)
	g := f.g
	ended := 0
	g.onWarEnd = func() { ended++ }
	a, _, _ := f.join(t, f.ticket("a1", 0), "", -1)
	b, _, _ := f.join(t, f.ticket("a2", 1), "", -1)
	g.step()
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	g.step()
	g.lobby.count = nil
	wr := g.lobby.war
	if wr.Phase != war.Preparation {
		t.Fatalf("phase %v", wr.Phase)
	}
	f.s.Leave(b) // offline, within its reserve
	g.step()
	wr.PhaseUntilMs = g.nowMs // preparation ends short
	g.step()
	if wr.Phase != war.Queue || wr.Notice != war.NoticeCancelled {
		t.Fatalf("phase %v notice %q", wr.Phase, wr.Notice)
	}
	if ended != 1 {
		t.Fatalf("onWarEnd ran %d times, want 1", ended)
	}
	if got := g.seated(); len(got) != 0 {
		t.Fatalf("seated %v after the war was called off", got)
	}
	g.step()
	if hc := g.headCount(); hc != [2]int{1, 0} {
		t.Fatalf("head count %v, want a2's offline seat freed (a1 still online)", hc)
	}
	_ = a
	if c, m, _ := f.join(t, f.ticket("a3", 1), "", -1); c != nil || m["code"] != "ticket" {
		t.Fatalf("ticket of the called-off war: %v", m)
	}
}

// TestLobbyQueueWatchCallsOff (C1 watchdog): a lobby war that waits in Queue
// too long (its missing players were never replaced) is called off, so its
// players go back to the lobby instead of waiting for ever.
func TestLobbyQueueWatchCallsOff(t *testing.T) {
	f := newTicketServer(t, false)
	g := f.g
	g.lobbyQueueMaxMs = 1000
	a, _, _ := f.join(t, f.ticket("a1", 0), "", -1)
	steps(g, int(g.hz)/2)
	if g.lobby.war.Notice != "" || len(g.seated()) != 1 {
		t.Fatal("called off early")
	}
	f.cp.reset()
	steps(g, int(g.hz))
	var notice any
	for _, m := range f.cp.json[a.ID] {
		if m["t"] == "war" {
			notice = m["notice"]
		}
	}
	if notice != war.NoticeCancelled {
		t.Fatalf("war notice %v, want %s", notice, war.NoticeCancelled)
	}
	if got := g.seated(); len(got) != 0 {
		t.Fatalf("seated %v", got)
	}
	// the next war's joiners do not see the old notice
	c, _, _ := f.join(t, f.ticket("b1", 0, warN(2)), "", -1)
	if c == nil {
		t.Fatal("war 2 ticket refused")
	}
	g.step()
	for _, m := range f.cp.json[c.ID] {
		if m["t"] == "war" && m["notice"] != nil {
			t.Fatalf("war 2 joiner got %v", m)
		}
	}
}

// TestUsedTicketsPruned (M4): the single-use set forgets the tickets of
// ended wars (they are refused as ended anyway).
func TestUsedTicketsPruned(t *testing.T) {
	f := newTicketServer(t, false)
	g := f.g
	f.join(t, f.ticket("a1", 0), "", -1)
	f.join(t, f.ticket("a2", 1), "", -1)
	g.step()
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	g.step()
	g.lobby.count = nil
	g.lobby.war.PhaseUntilMs = g.nowMs
	g.step() // called off: war 1 ended
	f.join(t, f.ticket("b1", 0, warN(2)), "", -1)
	f.s.mu.Lock()
	n := len(f.s.used)
	f.s.mu.Unlock()
	if n != 1 {
		t.Fatalf("%d used tickets kept, want only war 2's", n)
	}
}

func TestCleanClose(t *testing.T) {
	if !cleanClose(&webtransport.SessionError{Remote: true, ErrorCode: 0, Message: "bye"}) {
		t.Fatal("client bye not clean")
	}
	for _, err := range []error{
		&webtransport.SessionError{Remote: false, ErrorCode: 0},
		&webtransport.SessionError{Remote: true, ErrorCode: 1},
		errors.New("timeout"),
	} {
		if cleanClose(err) {
			t.Fatalf("%v taken for a bye", err)
		}
	}
}

// TestRejoinKeepsWeapons (Review Focus 5): a ticket holder that reconnects
// within the reserve keeps the ticket's owned weapons, so a Preparation
// loadout change to another crafted skill is still accepted.
func TestRejoinKeepsWeapons(t *testing.T) {
	f := newTicketServer(t, false)
	g := f.g
	a, w, _ := f.join(t, f.ticket("a1", 0, func(p *match.TicketPayload) {
		p.Style, p.Loadout, p.Weapons = "pyromancer", []string{"basic_magic", "frostfire_bolt"}, []string{"frostfire_staff"}
	}), "", -1)
	if a == nil {
		t.Fatalf("join: %v", w)
	}
	g.step()
	f.s.Leave(a) // lost connection: the seat is reserved
	g.step()
	b, w, _ := f.join(t, "", w["token"].(string), -1)
	if b == nil || w["rejoin"] != true {
		t.Fatalf("rejoin: %v", w)
	}
	if fmt.Sprint(w["weapons"]) != "[frostfire_staff]" {
		t.Fatalf("rejoin welcome weapons %v", w["weapons"])
	}
	g.step()
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	g.step()
	if g.lobby.war.Phase != war.Preparation {
		t.Fatalf("phase %v", g.lobby.war.Phase)
	}
	f.cp.reset()
	f.s.handleFrame(b, netframe.FrJSON, []byte(`{"t":"loadout","style":"pyromancer","skills":["basic_magic","focus","frostfire_cage"]}`))
	g.step()
	if e := f.cp.msgs(b.ID, "error"); len(e) != 0 {
		t.Fatalf("loadout refused after the rejoin: %v", e)
	}
	if ack := f.cp.msgs(b.ID, "loadout"); len(ack) != 1 || fmt.Sprint(ack[0]["skills"]) != "[basic_magic focus frostfire_cage]" {
		t.Fatalf("loadout ack %v", ack)
	}
}
