package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"ryoiki/match"
	"ryoiki/war"
)

// The sortie lifecycle end to end, in one process: the lobby's Sortie (real
// queues, tickets, pool bookkeeping and report handler over HTTP) and a
// match server (real Game, Server, lobby link and fill bots) that the
// pool's fake spawner builds on the spot. Time is the lobby's fake clock;
// one test second is one lobby tick and hz game steps.

type e2eProc struct{}

func (e2eProc) Pid() int     { return 1 }
func (e2eProc) Kill() error  { return nil }
func (e2eProc) Exited() bool { return false }

type e2eMatch struct {
	id     string
	g      *Game
	s      *Server
	link   *lobbyLink
	filler *botFiller
}

type e2e struct {
	t       *testing.T
	now     time.Time
	lobby   *match.Sortie
	key     ed25519.PrivateKey
	matches []*e2eMatch
	fillErr error

	mu      sync.Mutex
	online  map[string]bool
	tickets map[string]string   // acct → the last ticket it got
	weapons map[string][]string // acct → the weapons the lobby says it owns
}

func (x *e2e) clock() time.Time { return x.now }

// Spawn builds the match server the lobby asked for (match.Spawner).
func (x *e2e) Spawn(bin string, args []string) (match.Process, error) {
	t := x.t
	var url, secret string
	for i, a := range args {
		switch a {
		case "-lobby-url":
			url = args[i+1]
		case "-lobby-secret":
			secret = args[i+1]
		}
	}
	id, err := matchIDOf(url)
	if err != nil {
		t.Fatal(err)
	}
	g, _ := newTestGame(t)
	s := NewServer(ServerConfig{Version: g.m.Version, Map: "twin_river_5", Mode: "war_5", Game: g,
		TicketPub: x.key.Public().(ed25519.PublicKey), MatchID: id, Clock: x.clock})
	m := &e2eMatch{id: id, g: g, s: s, link: newLobbyLink(url), filler: newBotFiller(s, botFixture(t))}
	m.link.secret, m.filler.secret = secret, secret
	g.link = m.link
	g.onWarEnd = m.filler.dropAll
	t.Cleanup(m.filler.stop)
	x.matches = append(x.matches, m)
	return e2eProc{}, nil
}

func newE2E(t *testing.T) *e2e {
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	x := &e2e{t: t, now: time.Now().Truncate(time.Second), key: key, online: map[string]bool{}, tickets: map[string]string{}}
	var lobby *match.Sortie
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { lobby.Handler().ServeHTTP(w, r) }))
	t.Cleanup(srv.Close)
	pool := match.NewPool(match.PoolConfig{
		Spawner: x, Bin: "bin/server",
		HTTPPorts: match.PortRange{Lo: 8231, Hi: 8239}, UDPPorts: match.PortRange{Lo: 4631, Hi: 4639},
		TicketPub: match.PublicKeyB64(key), LobbyURL: srv.URL + "/internal/match/", PublicHost: "127.0.0.1",
		FetchInfo: func(int) (match.Info, error) { return match.Info{Hash: "H", Port: "4631", Path: "/play"}, nil },
		Fill: func(port int, secret string, team, n int) error {
			if x.fillErr != nil {
				return x.fillErr
			}
			if m := x.match(port); m.filler.secret == secret {
				return m.filler.fill(team, n)
			}
			return errors.New("bad secret")
		},
		Clock: x.clock,
	})
	lobby, err = match.New(match.Config{
		Heads: map[string]int{"war_5": 10}, TicketTTL: 20 * time.Second,
		Key: key, Pool: pool, Clock: x.clock,
		Notify: func(acct string, v any) bool {
			x.mu.Lock()
			defer x.mu.Unlock()
			if !x.online[acct] {
				return false
			}
			b, _ := json.Marshal(v)
			var m map[string]any
			json.Unmarshal(b, &m)
			if m["t"] == "sortie" {
				x.tickets[acct] = m["ticket"].(string)
			}
			return true
		},
		Look: func(acct, style string) string { return "n-" + acct },
		Weapons: func(acct string) []string {
			x.mu.Lock()
			defer x.mu.Unlock()
			return x.weapons[acct]
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	x.lobby = lobby
	return x
}

func (x *e2e) match(port int) *e2eMatch {
	for _, m := range x.matches {
		if strings.HasPrefix(m.id, strconv.Itoa(port)+"-") {
			return m
		}
	}
	x.t.Fatalf("no match on %d", port)
	return nil
}

// enter: a room starts a war_5 war of accts (teams 0, 1, 0, ...) as
// vanguards; the rest of each team is filled with bots.
func (x *e2e) enter(accts ...string) {
	var b []match.Entry
	for i, a := range accts {
		b = append(b, match.Entry{Acct: a, Style: "vanguard", Team: i % 2})
	}
	x.start(b...)
}

// start: a room starts a war_5 war of the entries.
func (x *e2e) start(b ...match.Entry) {
	x.mu.Lock()
	for _, e := range b {
		x.online[e.Acct] = true
	}
	x.mu.Unlock()
	if _, err := x.lobby.StartWar("war_5", "../maps/twin_river_5", b); err != nil {
		x.t.Fatalf("start war: %v", err)
	}
}

// ticket takes acct's ticket and takes it out of the lobby (it leaves for
// the match).
func (x *e2e) ticket(acct string) string {
	x.mu.Lock()
	tk := x.tickets[acct]
	delete(x.tickets, acct)
	x.online[acct] = false
	x.mu.Unlock()
	if tk == "" {
		x.t.Fatalf("%s has no ticket", acct)
	}
	return tk
}

// arrive joins m with acct's ticket.
func (x *e2e) arrive(m *e2eMatch, acct string) *Client {
	x.t.Helper()
	var st bytes.Buffer
	c := m.s.Join(&fakeConn{}, &st, []byte(`{"t":"join","name":"x","style":"vanguard","loadout":[],"version":"`+m.s.cfg.Version+`","ticket":"`+x.ticket(acct)+`"}`))
	if c == nil {
		x.t.Fatalf("%s refused: %s", acct, st.String())
	}
	x.t.Cleanup(c.Stop)
	return c
}

// sec runs one second: hz game steps of every match, their reports, one
// lobby tick.
func (x *e2e) sec(n int) {
	for ; n > 0; n-- {
		x.now = x.now.Add(time.Second)
		for _, m := range x.matches {
			steps(m.g, int(m.g.hz))
			m.link.flush(context.Background())
		}
		x.lobby.Tick(x.now)
	}
}

func (x *e2e) phase(m *e2eMatch) war.Phase { return m.g.lobby.war.Phase }

// TestSortieLifecycle (C1, I1, I2): a batch whose ticket holder never
// arrives, or leaves before the war, still starts with a fill bot; a war
// called off ends cleanly, the lobby lets everyone queue again and reuses
// the process for the next batch.
func TestSortieLifecycle(t *testing.T) {
	t.Run("never arrives", func(t *testing.T) {
		x := newE2E(t)
		x.enter("a", "b") // a: team 0, b: team 1; 4+4 fill bots
		x.sec(7)
		if len(x.matches) != 1 {
			t.Fatalf("%d matches", len(x.matches))
		}
		m := x.matches[0]
		x.arrive(m, "a")
		x.ticket("b") // b's tab never loads the match
		x.sec(3)
		if x.phase(m) != war.Queue || m.g.headCount() != [2]int{5, 4} {
			t.Fatalf("before exp: %v %v", x.phase(m), m.g.headCount())
		}
		x.sec(20) // b's ticket expires: a bot takes b's seat
		if m.g.headCount() != [2]int{5, 5} || x.phase(m) != war.Preparation {
			t.Fatalf("after exp: phase %v head count %v, want Preparation with 5+5", x.phase(m), m.g.headCount())
		}
	})

	t.Run("leaves before the war", func(t *testing.T) {
		x := newE2E(t)
		x.enter("a", "b")
		x.sec(7)
		m := x.matches[0]
		x.arrive(m, "a")
		b := x.arrive(m, "b")
		x.sec(2)
		if x.phase(m) != war.Preparation {
			t.Fatalf("phase %v", x.phase(m))
		}
		m.s.handleFrame(b, 1, []byte(`{"t":"bye"}`)) // b goes back to the lobby
		m.s.Leave(b)
		x.sec(3)
		if m.g.headCount() != [2]int{5, 5} || m.g.botsOn(1) != 5 {
			t.Fatalf("head count %v, %d bots on team 1, want b replaced", m.g.headCount(), m.g.botsOn(1))
		}
		m.g.lobby.war.PhaseUntilMs = m.g.nowMs
		x.sec(1)
		if x.phase(m) != war.Active {
			t.Fatalf("phase %v, want the war started", x.phase(m))
		}
	})

	t.Run("owned weapon", func(t *testing.T) {
		x := newE2E(t)
		x.weapons = map[string][]string{"a": {"thunder_bow"}} // the lobby granted it
		lo := []string{"basic_bow", "thunder_arrow"}
		x.start(match.Entry{Acct: "a", Style: "ranger", Loadout: lo, Team: 0},
			match.Entry{Acct: "b", Style: "ranger", Loadout: lo, Team: 1}) // b owns nothing
		x.sec(7)
		m := x.matches[0]
		x.mu.Lock()
		tk := x.tickets["a"]
		x.mu.Unlock()
		tp, err := match.VerifyTicket(x.key.Public().(ed25519.PublicKey), tk, x.now)
		if err != nil || !slices.Equal(tp.Weapons, []string{"thunder_bow"}) {
			t.Fatalf("a's ticket weapons %v (%v)", tp.Weapons, err)
		}
		a := x.arrive(m, "a")
		if !slices.Contains(a.Loadout, "thunder_arrow") || !a.Weapons["thunder_bow"] {
			t.Fatalf("a joined with %v owning %v", a.Loadout, a.Weapons)
		}
		var st bytes.Buffer
		if c := m.s.Join(&fakeConn{}, &st, []byte(`{"t":"join","name":"x","version":"`+m.s.cfg.Version+`","ticket":"`+x.ticket("b")+`"}`)); c != nil {
			c.Stop()
			t.Fatal("b joined with thunder_arrow without the bow")
		}
	})

	t.Run("called off", func(t *testing.T) {
		x := newE2E(t)
		x.enter("a", "b")
		x.sec(7)
		m := x.matches[0]
		a := x.arrive(m, "a")
		b := x.arrive(m, "b")
		x.sec(2)
		x.fillErr = errors.New("down") // the lobby cannot replace b
		m.s.handleFrame(b, 1, []byte(`{"t":"bye"}`))
		m.s.Leave(b)
		x.sec(2)
		m.g.lobby.war.PhaseUntilMs = m.g.nowMs // preparation ends a player short
		x.sec(1)
		if x.phase(m) != war.Queue || m.g.lobby.war.Notice != war.NoticeCancelled {
			t.Fatalf("phase %v notice %q", x.phase(m), m.g.lobby.war.Notice)
		}
		m.s.handleFrame(a, 1, []byte(`{"t":"bye"}`)) // the client goes back on cancelled_short
		m.s.Leave(a)
		x.fillErr = nil
		x.sec(3)
		if hc := m.g.headCount(); hc != [2]int{} {
			t.Fatalf("head count %v after the war was called off", hc)
		}
		x.enter("a", "b") // nobody is held "in sortie": the room starts again
		x.sec(7)
		if len(x.matches) != 1 {
			t.Fatalf("%d matches, want the idle one reused", len(x.matches))
		}
		x.arrive(m, "a")
		x.arrive(m, "b")
		x.sec(2)
		if x.phase(m) != war.Preparation {
			t.Fatalf("second war: phase %v head count %v", x.phase(m), m.g.headCount())
		}
	})
}

// botsOn counts team's online lobby fill bots.
func (g *Game) botsOn(team int) int {
	n := 0
	for _, e := range g.order {
		if e.c != nil && e.c.dropOnLeave && !e.offline && int(e.actor.Team) == team {
			n++
		}
	}
	return n
}
