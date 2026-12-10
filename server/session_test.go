package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"ryoiki/match"
	"ryoiki/netframe"
	"ryoiki/sim"
)

type fakeConn struct {
	mu     sync.Mutex
	dgrams [][]byte
	closed bool
	code   uint32
	msg    string
}

func (f *fakeConn) SendDatagram(b []byte) error {
	f.mu.Lock()
	f.dgrams = append(f.dgrams, append([]byte(nil), b...))
	f.mu.Unlock()
	return nil
}

func (f *fakeConn) Close(code uint32, msg string) {
	f.mu.Lock()
	f.closed, f.code, f.msg = true, code, msg
	f.mu.Unlock()
}

// waitClosed polls until Close reached f (rejects and kicks close asynchronously).
func (f *fakeConn) waitClosed(t *testing.T) (uint32, string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		f.mu.Lock()
		closed, code, msg := f.closed, f.code, f.msg
		f.mu.Unlock()
		if closed {
			return code, msg
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("conn not closed")
	return 0, ""
}

func (f *fakeConn) isClosed() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.closed
}

// closeBuffer is a stream that records when it is finished (FIN).
type closeBuffer struct {
	bytes.Buffer
	finished bool
}

func (b *closeBuffer) Close() error { b.finished = true; return nil }

func TestMain(m *testing.M) {
	rejectGrace = 20 * time.Millisecond
	os.Exit(m.Run())
}

func testServer() *Server {
	return NewServer(ServerConfig{Version: "0.1.0", Map: "vale", Mode: "war_5"})
}

func readJSON(t *testing.T, b *bytes.Buffer) map[string]any {
	t.Helper()
	ty, p, err := netframe.ReadFrame(b)
	if err != nil || ty != netframe.FrJSON {
		t.Fatalf("frame: t=%d err=%v", ty, err)
	}
	var m map[string]any
	if err := json.Unmarshal(p, &m); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestJoinVersionMismatch(t *testing.T) {
	s := testServer()
	cn := &fakeConn{}
	var stream closeBuffer
	long := strings.Repeat("9", 100)
	c := s.Join(cn, &stream, []byte(`{"t":"join","name":"a","style":"guardian","loadout":[],"version":"`+long+`"}`))
	if c != nil {
		t.Fatal("client created on version mismatch")
	}
	m := readJSON(t, &stream.Buffer)
	if m["t"] != "error" || m["code"] != "version" {
		t.Fatalf("got %v", m)
	}
	msg, _ := m["msg"].(string)
	if !strings.Contains(msg, strings.Repeat("9", maxVersionEcho)+" ") || strings.Contains(msg, strings.Repeat("9", maxVersionEcho+1)) {
		t.Fatalf("version not truncated in msg: %q", msg)
	}
	if !stream.finished {
		t.Fatal("stream not finished before close")
	}
	code, reason := cn.waitClosed(t)
	if code != CloseVersion || reason != msg {
		t.Fatalf("close %d %q, want %d with the error msg", code, reason, CloseVersion)
	}
	if s.NumClients() != 0 {
		t.Fatal("client registered")
	}
}

func TestJoinBadJSON(t *testing.T) {
	s := testServer()
	cn := &fakeConn{}
	var stream bytes.Buffer
	if s.Join(cn, &stream, []byte(`{"t":"hello"}`)) != nil {
		t.Fatal("bad join accepted")
	}
	if code, _ := cn.waitClosed(t); code != CloseBadJoin {
		t.Fatalf("close code %d", code)
	}
	if m := readJSON(t, &stream); m["t"] != "error" || m["code"] != "bad_join" {
		t.Fatalf("got %v", m)
	}
}

func TestJoinWelcome(t *testing.T) {
	s := testServer()
	cn := &fakeConn{}
	var stream bytes.Buffer
	c := s.Join(cn, &stream, []byte(`{"t":"join","name":"あいうえおかきくけこさしすせそたちつ","style":"guardian","loadout":[],"version":"0.1.0","team":1}`))
	if c == nil {
		t.Fatal("join rejected")
	}
	defer s.Leave(c)
	if cn.isClosed() {
		t.Fatal("conn closed")
	}
	if err := c.q.Drain(&stream); err != nil {
		t.Fatal(err)
	}
	m := readJSON(t, &stream)
	if m["t"] != "welcome" {
		t.Fatalf("got %v", m)
	}
	if id, _ := m["id"].(float64); id == 0 || uint32(id) != c.ID {
		t.Fatalf("id %v (client %d)", m["id"], c.ID)
	}
	if m["team"] != float64(1) || m["version"] != "0.1.0" || m["map"] != "vale" || m["mode"] != "war_5" {
		t.Fatalf("welcome fields %v", m)
	}
	if tok, _ := m["token"].(string); len(tok) != 32 {
		t.Fatalf("token %q", tok)
	}
	if len([]rune(c.Name)) != 16 {
		t.Fatalf("name not truncated: %q", c.Name)
	}
	if s.NumClients() != 1 {
		t.Fatal("not registered")
	}
	// A second join gets a different id and token.
	c2 := s.Join(&fakeConn{}, &bytes.Buffer{}, []byte(`{"t":"join","name":"","style":"guardian","loadout":[],"version":"0.1.0"}`))
	if c2 == nil || c2.ID == c.ID || c2.Token == c.Token || c2.Name == "" {
		t.Fatalf("second join %+v", c2)
	}
	s.Leave(c2)
}

func TestTakeInputs(t *testing.T) {
	c := NewClient(&fakeConn{}, "p")
	defer c.Stop()
	for i := 0; i < 100; i++ {
		c.pushInputs([]sim.InputRec{{Seq: uint32(i)}})
	}
	got := c.TakeInputs(nil)
	if len(got) != maxQueuedInputs || got[0].Seq != 100-maxQueuedInputs || got[len(got)-1].Seq != 99 {
		t.Fatalf("got %d inputs, first %d", len(got), got[0].Seq)
	}
	if len(c.TakeInputs(nil)) != 0 {
		t.Fatal("inputs not cleared")
	}
}

func TestSendFrameOverflowCloses(t *testing.T) {
	cn := &fakeConn{}
	c := newClientCap(cn, "p", 2)
	defer c.Stop()
	if !c.SendFrame(netframe.FrJSON, nil) || !c.SendFrame(netframe.FrJSON, nil) {
		t.Fatal("early fail")
	}
	if c.SendFrame(netframe.FrJSON, nil) {
		t.Fatal("overflow accepted")
	}
	if !c.Kicked() {
		t.Fatal("not kicked")
	}
	if code, _ := cn.waitClosed(t); code != CloseSlow {
		t.Fatalf("close code %d, want CloseSlow", code)
	}
}

func TestInfoCORS(t *testing.T) {
	rec := httptest.NewRecorder()
	infoHandler("abc=", "4500", "", "ws").ServeHTTP(rec, httptest.NewRequest("GET", "/info", nil))
	if rec.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Fatal("no CORS header")
	}
	var m map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatal(err)
	}
	if m["hash"] != "abc=" || m["port"] != "4500" || m["path"] != "/play" || m["host"] != "" || m["transport"] != "ws" {
		t.Fatalf("info %v", m)
	}
}

// testFillConn is a lobby fill bot's session (fillBotConn) for Join tests.
type testFillConn struct {
	*fakeConn
	team int
}

func (testFillConn) devBot()         {}
func (f testFillConn) fillTeam() int { return f.team }

// joinRaw sends one join payload; it returns the client (nil when refused)
// and the first frame (welcome or error).
func joinRaw(t *testing.T, s *Server, cn Conn, payload string) (*Client, map[string]any) {
	t.Helper()
	var st bytes.Buffer
	c := s.Join(cn, &st, []byte(payload))
	if c == nil {
		return nil, readJSON(t, &st)
	}
	t.Cleanup(func() { s.Leave(c) })
	if err := c.q.Drain(&st); err != nil {
		t.Fatal(err)
	}
	return c, readJSON(t, &st)
}

// TestJoinWithTicketOwnsWeapons: the ticket's weapons are the owned set the
// match checks the loadout against, and welcome tells the client.
func TestJoinWithTicketOwnsWeapons(t *testing.T) {
	f := newTicketServer(t, false)
	pyro := func(ws ...string) func(*match.TicketPayload) {
		return func(p *match.TicketPayload) {
			p.Style, p.Loadout, p.Weapons = "pyromancer", []string{"basic_magic", "frostfire_bolt"}, ws
		}
	}
	c, w, _ := f.join(t, f.ticket("a1", 0, pyro("frostfire_staff")), "", -1)
	if c == nil || w["t"] != "welcome" {
		t.Fatalf("owned weapon refused: %v", w)
	}
	if fmt.Sprint(w["weapons"]) != "[frostfire_staff]" || !c.Weapons["frostfire_staff"] {
		t.Fatalf("welcome weapons %v, client %v", w["weapons"], c.Weapons)
	}
	if c, m, _ := f.join(t, f.ticket("a2", 1, pyro()), "", -1); c != nil || m["code"] != "loadout" {
		t.Fatalf("no weapon on the ticket: %v", m)
	}
}

// TestDirectJoinCraftedOnlyWithDevFlag: a ticketless join owns nothing
// unless -dev-crafted; a lobby fill bot never owns a crafted weapon.
func TestDirectJoinCraftedOnlyWithDevFlag(t *testing.T) {
	g, _ := newTestGame(t)
	join := `{"t":"join","name":"p","style":"pyromancer","loadout":["basic_magic","frostfire_bolt"],"version":"` + g.m.Version + `"}`
	s := NewServer(ServerConfig{Version: g.m.Version, Map: "twin_river_5", Mode: "war_5", Game: g})
	if c, m := joinRaw(t, s, &fakeConn{}, join); c != nil || m["code"] != "loadout" {
		t.Fatalf("crafted skill without the flag: %v", m)
	}
	dev := NewServer(ServerConfig{Version: g.m.Version, Map: "twin_river_5", Mode: "war_5", Game: g, DevCrafted: true})
	c, w := joinRaw(t, dev, &fakeConn{}, join)
	if c == nil {
		t.Fatalf("crafted skill with -dev-crafted: %v", w)
	}
	if ws, _ := w["weapons"].([]any); len(ws) != len(g.m.WeaponIDs()) {
		t.Fatalf("welcome weapons %v, want all %v", w["weapons"], g.m.WeaponIDs())
	}
	if c, m := joinRaw(t, dev, testFillConn{&fakeConn{}, 1}, join); c != nil || m["code"] != "loadout" {
		t.Fatalf("fill bot with a crafted skill: %v", m)
	}
}

func TestDevCraftedFlags(t *testing.T) {
	o, err := parseOptions(nil)
	if err != nil || o.devCrafted || o.devBotCrafted != "none" {
		t.Fatalf("defaults: %+v %v", o, err)
	}
	for _, v := range []string{"none", "all", "even"} {
		if o, err := parseOptions([]string{"-dev-crafted", "-dev-bot-crafted", v}); err != nil || !o.devCrafted || o.devBotCrafted != v {
			t.Fatalf("-dev-bot-crafted %s: %+v %v", v, o, err)
		}
	}
	if _, err := parseOptions([]string{"-dev-bot-crafted", "odd"}); !errors.Is(err, errOption) {
		t.Fatalf("-dev-bot-crafted odd: %v", err)
	}
	// crafted dev bots own nothing without -dev-crafted: refused at the flags
	if _, err := parseOptions([]string{"-dev-bot-crafted", "all"}); !errors.Is(err, errOption) {
		t.Fatalf("-dev-bot-crafted all without -dev-crafted: %v", err)
	}
}
