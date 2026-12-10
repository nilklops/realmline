package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"slices"
	"testing"
	"time"

	"ryoiki/match"
)

// ticketFix is a war server that takes tickets of match id "m1" signed by
// key.
type ticketFix struct {
	g   *Game
	cp  *capture
	s   *Server
	key ed25519.PrivateKey
}

func newTicketServer(t *testing.T, allowDirect bool) *ticketFix {
	t.Helper()
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	g, cp := newTestGame(t)
	s := NewServer(ServerConfig{Version: g.m.Version, Map: "twin_river_5", Mode: "war_5", Game: g,
		TicketPub: pub, AllowDirect: allowDirect, MatchID: "m1"})
	return &ticketFix{g: g, cp: cp, s: s, key: key}
}

// ticket signs a ticket for acct on team, valid one minute, for war 1.
func (f *ticketFix) ticket(acct string, team int, mut ...func(*match.TicketPayload)) string {
	p := match.TicketPayload{Acct: acct, Name: "名前" + acct, Style: "ranger", Loadout: nil,
		Mode: "war_5", Match: "m1.1", Team: team,
		Exp: time.Now().Add(time.Minute).Unix()}
	for _, m := range mut {
		m(&p)
	}
	return match.SignTicket(f.key, p)
}

// join sends a join (name "direct", style vanguard, team hint) carrying
// ticket tk ("" = none) and token ("" = none).
func (f *ticketFix) join(t *testing.T, tk, token string, team int) (*Client, map[string]any, *fakeConn) {
	t.Helper()
	extra := ""
	if tk != "" {
		extra += `,"ticket":"` + tk + `"`
	}
	if token != "" {
		extra += `,"token":"` + token + `"`
	}
	if team >= 0 {
		extra += fmt.Sprintf(`,"team":%d`, team)
	}
	var st bytes.Buffer
	cn := &fakeConn{}
	c := f.s.Join(cn, &st, []byte(`{"t":"join","name":"direct","style":"vanguard","loadout":[],"version":"`+f.s.cfg.Version+`"`+extra+`}`))
	if c == nil {
		return nil, readJSON(t, &st), cn
	}
	t.Cleanup(c.Stop)
	if err := c.q.Drain(&st); err != nil {
		t.Fatal(err)
	}
	return c, readJSON(t, &st), cn
}

func TestJoinWithTicket(t *testing.T) {
	f := newTicketServer(t, false)
	_, def, err := f.g.ResolveLoadout("ranger", nil, nil)
	if err != nil || len(def) < 2 {
		t.Fatalf("ranger default %v %v", def, err)
	}
	lo := def[:2]
	tk := f.ticket("a1", 1, func(p *match.TicketPayload) { p.Loadout = lo })
	// the join asks for team 0, style vanguard and name "direct": the ticket wins
	c, w, _ := f.join(t, tk, "", 0)
	if c == nil {
		t.Fatalf("ticket join refused: %v", w)
	}
	if c.Team != 1 || c.Style != "ranger" || !slices.Equal(c.Loadout, lo) || c.Name != "名前a1" || c.Acct != "a1" {
		t.Fatalf("client team %d style %q loadout %v name %q acct %q", c.Team, c.Style, c.Loadout, c.Name, c.Acct)
	}
	if w["t"] != "welcome" || w["team"] != float64(1) || w["style"] != "ranger" {
		t.Fatalf("welcome %v", w)
	}
	f.g.step()
	e := f.g.ents[c.ID]
	if e == nil || e.acct != "a1" {
		t.Fatalf("entity %+v", e)
	}
	pm := f.cp.last(c.ID, "player")
	if pm == nil || pm["bot"] != nil {
		t.Fatalf("player message %v", pm)
	}
	// the reconnect token flow is unchanged: same character, no ticket
	f.s.Leave(c)
	f.g.step()
	c2, w2, _ := f.join(t, "", c.Token, -1)
	if c2 == nil || c2.ID != c.ID || w2["rejoin"] != true || c2.Acct != "a1" {
		t.Fatalf("rejoin with token: %v", w2)
	}
}

func TestJoinWithoutTicketRefused(t *testing.T) {
	f := newTicketServer(t, false)
	cases := map[string]string{
		"none":    "",
		"garbage": "abc.def",
		"expired": f.ticket("a1", 0, func(p *match.TicketPayload) { p.Exp = time.Now().Add(-2 * time.Second).Unix() }),
		"match":   f.ticket("a1", 0, func(p *match.TicketPayload) { p.Match = "m2.1" }),
		"prefix":  f.ticket("a1", 0, func(p *match.TicketPayload) { p.Match = "m1" }),
		"mode":    f.ticket("a1", 0, func(p *match.TicketPayload) { p.Mode = "war_15" }),
		"team":    f.ticket("a1", 0, func(p *match.TicketPayload) { p.Team = 2 }),
		"no acct": f.ticket("", 0),
		"other key": func() string {
			_, k2, _ := ed25519.GenerateKey(rand.Reader)
			return match.SignTicket(k2, match.TicketPayload{Acct: "a1", Mode: "war_5", Match: "m1.1", Style: "ranger", Exp: time.Now().Add(time.Minute).Unix()})
		}(),
	}
	for name, tk := range cases {
		c, m, cn := f.join(t, tk, "", -1)
		if c != nil || m["t"] != "error" || m["code"] != "ticket" {
			t.Fatalf("%s: got %v", name, m)
		}
		if msg, _ := m["msg"].(string); msg == "" {
			t.Fatalf("%s: no message", name)
		}
		if code, _ := cn.waitClosed(t); code != CloseTicket {
			t.Fatalf("%s: close code %d", name, code)
		}
	}
	if f.s.NumClients() != 0 {
		t.Fatal("refused joins registered")
	}
	// a bad loadout in a good ticket is a loadout error
	c, m, _ := f.join(t, f.ticket("a2", 0, func(p *match.TicketPayload) { p.Loadout = []string{"no_such_skill"} }), "", -1)
	if c != nil || m["code"] != "loadout" {
		t.Fatalf("bad ticket loadout: %v", m)
	}
}

func TestAllowDirect(t *testing.T) {
	f := newTicketServer(t, true)
	c, w, _ := f.join(t, "", "", 0)
	if c == nil || c.Acct != "" || c.Name != "direct" || c.Style != "vanguard" || c.Team != 0 {
		t.Fatalf("direct join with -allow-direct: %v", w)
	}
	// a ticket still applies when given, and a bad one is still refused
	c, w, _ = f.join(t, f.ticket("a1", 1), "", 0)
	if c == nil || c.Acct != "a1" || c.Team != 1 || c.Style != "ranger" {
		t.Fatalf("ticket join with -allow-direct: %v", w)
	}
	if c, m, _ := f.join(t, "x.y", "", 0); c != nil || m["code"] != "ticket" {
		t.Fatalf("bad ticket with -allow-direct: %v", m)
	}
}

func TestTicketReuseRefused(t *testing.T) {
	f := newTicketServer(t, false)
	tk := f.ticket("a1", 0)
	c, w, _ := f.join(t, tk, "", -1)
	if c == nil {
		t.Fatalf("first use refused: %v", w)
	}
	if c2, m, _ := f.join(t, tk, "", -1); c2 != nil || m["code"] != "ticket" {
		t.Fatalf("second use: %v", m)
	}
	// a fresh ticket of the same (acct, match) is used up too
	if c2, m, _ := f.join(t, f.ticket("a1", 0), "", -1); c2 != nil || m["code"] != "ticket" {
		t.Fatalf("same acct and match: %v", m)
	}
	// the next war of this process is another match
	if c2, m, _ := f.join(t, f.ticket("a1", 0, func(p *match.TicketPayload) { p.Match = "m1.2" }), "", -1); c2 == nil {
		t.Fatalf("next war: %v", m)
	}
	// a ticket refused for a full team is not used up
	for i := 0; i < 5; i++ {
		if c, m, _ := f.join(t, f.ticket(fmt.Sprintf("b%d", i), 1), "", -1); c == nil {
			t.Fatalf("fill team 1: %v", m)
		}
	}
	tk = f.ticket("late", 1)
	if c, m, _ := f.join(t, tk, "", -1); c != nil || m["code"] != "full" {
		t.Fatalf("full team: %v", m)
	}
	f.s.Leave(clientsOfTeam(f.s, 1)[0])
	f.g.step()
	expireOffline(f.g) // the reserve of the leaver ends
	if c, m, _ := f.join(t, tk, "", -1); c == nil {
		t.Fatalf("ticket refused once for full, then: %v", m)
	}
}

// clientsOfTeam lists the joined clients of team, ascending ID.
func clientsOfTeam(s *Server, team int) []*Client {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []*Client
	for _, c := range s.clients {
		if c.Team == team {
			out = append(out, c)
		}
	}
	slices.SortFunc(out, func(a, b *Client) int { return int(a.ID) - int(b.ID) })
	return out
}

// expireOffline ends the reconnect reserve of every offline character now.
func expireOffline(g *Game) {
	for _, e := range g.order {
		if e.offline {
			e.discAtMs = g.nowMs - g.reserveMs
		}
	}
	g.step()
}

func TestNoTicketPubUnchanged(t *testing.T) {
	_, _, s := newWarServer(t)
	// a ticket field without -ticket-pub is ignored: an ordinary direct join
	var st bytes.Buffer
	c := s.Join(&fakeConn{}, &st, []byte(`{"t":"join","name":"p","style":"vanguard","loadout":[],"version":"`+s.cfg.Version+`","team":1,"ticket":"x.y"}`))
	if c == nil {
		t.Fatalf("refused: %s", st.String())
	}
	t.Cleanup(c.Stop)
	if c.Team != 1 || c.Acct != "" || c.Style != "vanguard" || c.Name != "p" {
		t.Fatalf("client %+v", c)
	}
	o, err := parseOptions(nil)
	if err != nil || o.ticketPub != "" || o.allowDirect || o.lobbyURL != "" {
		t.Fatalf("defaults %+v %v", o, err)
	}
	pub, _, _ := ed25519.GenerateKey(rand.Reader)
	b64 := base64.StdEncoding.EncodeToString(pub)
	o, err = parseOptions([]string{"-ticket-pub", b64, "-allow-direct", "-lobby-url", "http://127.0.0.1:8200/internal/match/8210-3"})
	if err != nil || o.ticketPub != b64 || !o.allowDirect || o.lobbyURL == "" {
		t.Fatalf("flags %+v %v", o, err)
	}
	k, err := parseTicketPub(b64)
	if err != nil || !bytes.Equal(k, pub) {
		t.Fatalf("parseTicketPub %v", err)
	}
	if _, err := parseTicketPub("AAAA"); err == nil {
		t.Fatal("short key accepted")
	}
	if id, err := matchIDOf("http://127.0.0.1:8200/internal/match/8210-3"); err != nil || id != "8210-3" {
		t.Fatalf("match id %q %v", id, err)
	}
	if _, err := matchIDOf("http://127.0.0.1:8200/"); err == nil {
		t.Fatal("url without an id accepted")
	}
}

// TestTicketNation: the ticket's nation rides in the player message and
// survives a rejoin; a direct join of a war shows its team's nation.
func TestTicketNation(t *testing.T) {
	f := newTicketServer(t, true)
	tk := f.ticket("m1", 1, func(p *match.TicketPayload) { p.Nation = 0 })
	c, w, _ := f.join(t, tk, "", -1)
	if c == nil {
		t.Fatalf("refused %v", w)
	}
	f.g.step()
	pm := f.cp.last(c.ID, "player")
	if pm["nation"] != 0.0 || pm["team"] != 1.0 {
		t.Fatalf("player %v", pm)
	}
	f.s.Leave(c)
	f.g.step()
	c2, _, _ := f.join(t, "", c.Token, -1)
	if c2 == nil || c2.Nation != 0 {
		t.Fatalf("rejoin lost the nation: %+v", c2)
	}
	d, _, _ := f.join(t, "", "", 1)
	f.g.step()
	if pm := f.cp.last(d.ID, "player"); pm["nation"] != 1.0 {
		t.Fatalf("direct join player %v", pm)
	}
}
