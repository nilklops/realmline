package main

import (
	"slices"
	"testing"

	"ryoiki/war"
)

// Battle rooms (-hold-seats): a player who reloads or closes the tab, at
// any moment of the war, comes back to its own seat with a fresh ticket of
// its account, however long it was away; a seat already given up gets a
// place back on its side, over the cap.

// holdFix is a ticket server with HoldSeats, a1 (team 0) and a2 (team 1)
// joined, in phase (Queue, Preparation or Active).
func holdFix(t *testing.T, phase war.Phase) (*ticketFix, *Client) {
	t.Helper()
	f := newTicketServer(t, false)
	f.g.HoldSeats = true
	a, w, _ := f.join(t, f.ticket("a1", 0), "", -1)
	b, w2, _ := f.join(t, f.ticket("a2", 1), "", -1)
	if a == nil || b == nil {
		t.Fatalf("joins %v %v", w, w2)
	}
	g := f.g
	g.step()
	switch phase {
	case war.Preparation:
		g.lobby.count = func() [2]int { return [2]int{5, 5} }
		g.step()
		g.lobby.count = nil
	case war.Active:
		g.lobby.count = func() [2]int { return [2]int{5, 5} }
		toActive(t, g)
	}
	if g.lobby.war.Phase != phase {
		t.Fatalf("phase %v, want %v", g.lobby.war.Phase, phase)
	}
	return f, a
}

// TestHoldSeatsReloadAnyMoment: the page's close looks like a bye (a reload
// closes the session with code 0); in Queue, Preparation and Active the
// seat stays, past the 90 s reserve, and a fresh ticket of a1 (the reconnect
// token lost with the tab) takes the same character back.
func TestHoldSeatsReloadAnyMoment(t *testing.T) {
	for _, phase := range []war.Phase{war.Queue, war.Preparation, war.Active} {
		f, a := holdFix(t, phase)
		g := f.g
		bye(f, a)
		steps(g, 2)
		expireOffline(g) // far past the reconnect reserve
		steps(g, 2)
		if got := g.seated(); !slices.Equal(got, []string{"a1", "a2"}) {
			t.Fatalf("%v: seated %v after a1's reload", phase, got)
		}
		if g.ents[a.ID] == nil {
			t.Fatalf("%v: a1's character removed", phase)
		}
		c, w, _ := f.join(t, f.ticket("a1", 0), "", -1)
		if c == nil || c.ID != a.ID || c.Team != 0 || w["rejoin"] != true {
			t.Fatalf("%v: fresh ticket back: %v", phase, w)
		}
		g.step()
		if e := g.ents[a.ID]; e == nil || e.offline || e.c != c {
			t.Fatalf("%v: not rebound", phase)
		}
		// the same ticket again (a second tab) takes the character over; another account's ticket never does
		c2, w2, _ := f.join(t, f.ticket("a1", 0), "", -1)
		if c2 == nil || c2.ID != a.ID {
			t.Fatalf("%v: takeover %v", phase, w2)
		}
		c3, _, _ := f.join(t, f.ticket("x9", 0), "", -1)
		if c3 != nil && c3.ID == a.ID {
			t.Fatalf("%v: another account took a1's seat", phase)
		}
	}
}

// TestHoldSeatsGivenUpComesBack: a seat given up (Resolution's release
// aside, an older server or a dropped seat) is no dead end: the used
// ticket's account joins afresh on its side even when bots filled it.
func TestHoldSeatsGivenUpComesBack(t *testing.T) {
	f, a := holdFix(t, war.Active)
	g := f.g
	for i := range 4 { // team 0 full
		if c, m, _ := f.join(t, f.ticket(string(rune('p'+i)), 0), "", -1); c == nil {
			t.Fatalf("fill: %v", m)
		}
	}
	f.s.Leave(a)
	g.step()
	g.mu.Lock()
	delete(g.seats, g.ents[a.ID].seat.token) // the seat dropped
	g.mu.Unlock()
	expireOffline(g)
	if g.ents[a.ID] != nil {
		t.Fatal("a1 still on the field")
	}
	c, w, _ := f.join(t, f.ticket("a1", 0), "", -1)
	if c == nil || c.Team != 0 || c.Acct != "a1" {
		t.Fatalf("back over the cap: %v", w)
	}
	// without HoldSeats the same is refused (the lobby's rule)
	g.HoldSeats = false
	f.s.Leave(c)
	g.step()
	expireOffline(g)
	if c, m, _ := f.join(t, f.ticket("a1", 0), "", -1); c != nil || m["code"] != "ticket" {
		t.Fatalf("lobby match: %v", m)
	}
}

// TestHoldSeatsWarOverReleases: once the war is back in Queue the held
// seats go, and the war's tickets are refused (endLobbyWar).
func TestHoldSeatsWarOverReleases(t *testing.T) {
	f, a := holdFix(t, war.Active)
	g := f.g
	f.s.Leave(a)
	g.step()
	g.endLobbyWar()
	g.step()
	if g.ents[a.ID] != nil || slices.Contains(g.seated(), "a1") {
		t.Fatalf("a1 kept after the war: seated %v", g.seated())
	}
	if c, m, _ := f.join(t, f.ticket("a1", 0), "", -1); c != nil || m["code"] != "ticket" {
		t.Fatalf("ended war's ticket: %v", m)
	}
}
