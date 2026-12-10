package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"ryoiki/match"
	"ryoiki/war"
)

// standInFix is holdFix (Active) with a3 on team 0 beside a1 and the
// stand-ins the game asks for recorded (none started).
type standInFix struct {
	*ticketFix
	a, a3 *Client
	jobs  []string // the seat tokens asked for
}

func newStandInFix(t *testing.T) *standInFix {
	t.Helper()
	f, a := holdFix(t, war.Active)
	a3, w, _ := f.join(t, f.ticket("a3", 0), "", -1)
	if a3 == nil {
		t.Fatalf("a3: %v", w)
	}
	s := &standInFix{ticketFix: f, a: a, a3: a3}
	f.g.standIn = func(team int, style, token string) { s.jobs = append(s.jobs, token) }
	f.g.lobby.count = func() [2]int { return [2]int{5, 5} } // the war goes on
	f.g.step()
	return s
}

// testStandIn is a stand-in bot's session for the tests (no bot runs).
type testStandIn struct {
	fakeConn
	tok string
}

func (*testStandIn) devBot()             {}
func (s *testStandIn) seatToken() string { return s.tok }

// standIn joins a stand-in for the seat of token as Server.Join sees it.
func (s *standInFix) standIn(t *testing.T, token string) (*Client, *testStandIn) {
	t.Helper()
	sc := &testStandIn{tok: token}
	var st bytes.Buffer
	c := s.s.Join(sc, &st, []byte(`{"t":"join","name":"ボット太郎","style":"vanguard","loadout":[],"version":"`+s.s.cfg.Version+`"}`))
	if c != nil {
		t.Cleanup(c.Stop)
	}
	return c, sc
}

// team counts team's characters.
func team(g *Game, t uint8) int {
	n := 0
	for _, e := range g.order {
		if e.isPlayer() && e.actor.Team == t {
			n++
		}
	}
	return n
}

// TestStandInAfterGrace: a room's player offline within the grace keeps
// its character with no bot and comes back with its token; offline past
// seat_bot_grace_sec a stand-in plays the same character (name and BOT tag
// change, the team is told, the team's size stays); the player's fresh
// ticket takes it back and the bot's session is closed.
func TestStandInAfterGrace(t *testing.T) {
	s := newStandInFix(t)
	g := s.g
	if g.standGraceMs != 60_000 {
		t.Fatalf("grace %d ms (master seat_bot_grace_sec)", g.standGraceMs)
	}
	n0 := team(g, 0)
	s.s.Leave(s.a)
	g.step()
	e := g.ents[s.a.ID]
	e.discAtMs = g.nowMs - g.standGraceMs + 2000 // within the grace
	g.step()
	if len(s.jobs) != 0 {
		t.Fatalf("a stand-in within the grace: %v", s.jobs)
	}
	back, w, _ := s.join(t, "", s.a.Token, -1) // the reconnect within the grace
	if back == nil || back.ID != s.a.ID {
		t.Fatalf("reconnect: %v", w)
	}
	g.step()
	steps(g, 2)
	if len(s.jobs) != 0 || e.c != back || e.offline {
		t.Fatalf("after the reconnect: jobs %v", s.jobs)
	}

	s.s.Leave(back)
	g.step()
	e.discAtMs = g.nowMs - g.standGraceMs
	g.step()
	g.step()
	if len(s.jobs) != 1 {
		t.Fatalf("stand-ins asked %v", s.jobs)
	}
	bot, sc := s.standIn(t, s.jobs[0])
	if bot == nil || bot.ID != s.a.ID || bot.Team != 0 || !bot.Bot || bot.Style != "ranger" {
		t.Fatalf("stand-in %+v", bot)
	}
	g.step()
	if e.c != bot || e.offline || !e.bot || e.name != "ボット太郎" || team(g, 0) != n0 {
		t.Fatalf("stand-in bound: c %v bot %v name %q team %d/%d", e.c == bot, e.bot, e.name, team(g, 0), n0)
	}
	if m := s.cp.last(s.a3.ID, "seat"); m == nil || m["ev"] != "bot" || m["name"] != "名前a1" {
		t.Fatalf("team message %v", m)
	}
	if m := s.cp.last(s.a3.ID, "player"); m == nil {
		t.Fatal("no player message")
	}
	if pm := playerMsgOf(s, s.a.ID); pm["bot"] != true || pm["name"] != "ボット太郎" {
		t.Fatalf("player message %v", pm)
	}
	if g.seated(); !slices.Contains(g.seated(), "a1") {
		t.Fatalf("seated %v: the seat is still a1's", g.seated())
	}
	steps(g, 3)
	if len(s.jobs) != 1 {
		t.Fatalf("more stand-ins %v", s.jobs)
	}

	// a1 comes back with a fresh ticket: its character again, the bot leaves
	me, w2, _ := s.join(t, s.ticket("a1", 0), "", -1)
	if me == nil || me.ID != s.a.ID || w2["rejoin"] != true {
		t.Fatalf("back: %v", w2)
	}
	g.step()
	if e.c != me || e.bot || e.name != "名前a1" || team(g, 0) != n0 {
		t.Fatalf("taken back: bot %v name %q", e.bot, e.name)
	}
	if code, _ := sc.waitClosed(t); code != CloseReplaced {
		t.Fatalf("stand-in closed with %d", code)
	}
	if m := s.cp.last(s.a3.ID, "seat"); m == nil || m["ev"] != "back" || m["name"] != "名前a1" {
		t.Fatalf("team message %v", m)
	}
	s.s.Leave(bot) // the bot's session ends: nothing happens to a1
	steps(g, 2)
	if e.c != me || e.offline {
		t.Fatal("the bot's leave took a1 offline")
	}
}

func playerMsgOf(s *standInFix, id uint32) map[string]any {
	for i := len(s.cp.json[s.a3.ID]) - 1; i >= 0; i-- {
		if m := s.cp.json[s.a3.ID][i]; m["t"] == "player" && m["id"] == float64(id) {
			return m
		}
	}
	return nil
}

// TestStandInRelease: the lobby's release (the player left the war, or went
// to another room): the player's session is closed, a stand-in is asked
// for at once, the seat is no longer the account's (not seated, its
// tickets and old token refused), and the team keeps its size.
func TestStandInRelease(t *testing.T) {
	s := newStandInFix(t)
	g := s.g
	n0 := team(g, 0)
	if !g.ReleaseAcct("a1") || g.ReleaseAcct("nobody") {
		t.Fatal("release")
	}
	if code, _ := s.a.conn.(*fakeConn).waitClosed(t); code != CloseLeft {
		t.Fatalf("closed with %d", code)
	}
	s.s.Leave(s.a)
	g.step()
	g.step()
	if len(s.jobs) != 1 {
		t.Fatalf("stand-ins %v", s.jobs)
	}
	if slices.Contains(g.seated(), "a1") {
		t.Fatalf("seated %v", g.seated())
	}
	if c, _, _ := s.join(t, "", s.a.Token, -1); c != nil {
		t.Fatal("the old token took the released seat back")
	}
	if c, m, _ := s.join(t, s.ticket("a1", 0), "", -1); c != nil || m["code"] != "ticket" {
		t.Fatalf("a1's ticket: %v", m)
	}
	bot, sc := s.standIn(t, s.jobs[0])
	if bot == nil || bot.ID != s.a.ID {
		t.Fatal("stand-in refused")
	}
	g.step()
	if e := g.ents[s.a.ID]; e.c != bot || !e.bot || team(g, 0) != n0 {
		t.Fatalf("after release team %d/%d", team(g, 0), n0)
	}
	// its session ends while the war runs: another takes over at once
	s.s.Leave(bot)
	g.step()
	g.step()
	if len(s.jobs) != 2 || team(g, 0) != n0 {
		t.Fatalf("stand-ins %v team %d", s.jobs, team(g, 0))
	}
	_ = sc
	if c, _ := s.standIn(t, s.jobs[0]); c != nil {
		t.Fatal("a stale seat token bound a stand-in")
	}
	bot2, _ := s.standIn(t, s.jobs[1])
	if bot2 == nil {
		t.Fatal("second stand-in refused")
	}
	g.step()
	// after the war the stand-in's character leaves with it
	g.endLobbyWar()
	s.s.Leave(bot2)
	steps(g, 3)
	if g.ents[s.a.ID] != nil {
		t.Fatal("the stand-in's character stayed after the war")
	}
}

// TestStandInRequiresHoldSeats: an ordinary lobby match never asks for
// stand-ins (its seats end with the reconnect reserve).
func TestStandInRequiresHoldSeats(t *testing.T) {
	s := newStandInFix(t)
	g := s.g
	g.HoldSeats = false
	s.s.Leave(s.a)
	g.step()
	g.ents[s.a.ID].discAtMs = g.nowMs - g.standGraceMs
	steps(g, 2)
	if len(s.jobs) != 0 {
		t.Fatalf("stand-ins %v", s.jobs)
	}
}

// TestStandInRealBot: the release endpoint (loopback + lobby secret) and a
// real in-process stand-in bot (botFiller.standIn) taking a1's character;
// dropAll (the war's end) stops it.
func TestStandInRealBot(t *testing.T) {
	f, a := holdFix(t, war.Active)
	g := f.g
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	fl := newBotFiller(f.s, botFixture(t))
	t.Cleanup(fl.stop)
	g.standIn = fl.standIn
	h := releaseHandler(g, "s3cret")
	post := func(remote, secret, body string) int {
		r := httptest.NewRequest(http.MethodPost, "/internal/release", strings.NewReader(body))
		r.RemoteAddr = remote
		if secret != "" {
			r.Header.Set(match.SecretHeader, secret)
		}
		rw := httptest.NewRecorder()
		h.ServeHTTP(rw, r)
		return rw.Code
	}
	if c := post("10.1.2.3:5000", "s3cret", `{"acct":"a1"}`); c != http.StatusForbidden {
		t.Fatalf("non-loopback: %d", c)
	}
	if c := post("127.0.0.1:5000", "", `{"acct":"a1"}`); c != http.StatusForbidden {
		t.Fatalf("no secret: %d", c)
	}
	if c := post("127.0.0.1:5000", "s3cret", `{}`); c != http.StatusBadRequest {
		t.Fatalf("no acct: %d", c)
	}
	if c := post("127.0.0.1:5000", "s3cret", `{"acct":"a1"}`); c != http.StatusNoContent {
		t.Fatalf("release: %d", c)
	}
	f.s.Leave(a)
	e := g.ents[a.ID]
	deadline := time.Now().Add(5 * time.Second)
	for !(e.c != nil && e.c.standIn && !e.offline) {
		if time.Now().After(deadline) {
			t.Fatal("no stand-in bound")
		}
		g.step()
		time.Sleep(5 * time.Millisecond)
	}
	if !e.bot || e.actor.Team != 0 || e.style != "ranger" || e.name == "名前a1" {
		t.Fatalf("stand-in: bot %v team %d style %q name %q", e.bot, e.actor.Team, e.style, e.name)
	}
	fl.dropAll()
	deadline = time.Now().Add(5 * time.Second)
	for !e.offline {
		if time.Now().After(deadline) {
			t.Fatal("the stand-in did not stop")
		}
		g.step()
		time.Sleep(5 * time.Millisecond)
	}
}
