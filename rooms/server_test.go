package rooms

import (
	"context"
	"encoding/json"
	"net"
	"sync"
	"testing"
	"time"

	"ryoiki/match"
	"ryoiki/netframe"
)

type fakeSortie struct {
	mu       sync.Mutex
	started  [][]match.Entry
	warSecs  []int // each start's war length (StartWarLen)
	srv      *Server
	released []string
	rejoins  []string
	gone     map[string]bool        // war keys RejoinWar refuses (ErrWarGone)
	holds    map[string]bool        // accounts holding a seat (StartWar refuses them: ErrInSortie)
	seats    map[string]match.Entry // the rejoin entries asked for, by account
	left     []string               // ReleaseSeat calls: "<war> <acct>"
}

func (f *fakeSortie) ReleaseSeat(key, acct string) {
	f.mu.Lock()
	f.left = append(f.left, key+" "+acct)
	f.mu.Unlock()
}

func (f *fakeSortie) RejoinWar(key string, e match.Entry) error {
	f.mu.Lock()
	f.rejoins = append(f.rejoins, key+" "+e.Acct)
	if f.seats == nil {
		f.seats = map[string]match.Entry{}
	}
	f.seats[e.Acct] = e
	gone := f.gone[key]
	f.mu.Unlock()
	if gone {
		return match.ErrWarGone
	}
	f.srv.Notify(e.Acct, map[string]any{"t": "sortie", "ticket": "fresh-" + e.Acct, "url": "/m/8310"})
	return nil
}

func (f *fakeSortie) ReleaseHolds(acct string) {
	f.mu.Lock()
	f.released = append(f.released, acct)
	delete(f.holds, acct)
	f.mu.Unlock()
}

func (f *fakeSortie) StartWar(mode, dir string, batch []match.Entry) (string, error) {
	return f.StartWarLen(mode, dir, 0, batch)
}

func (f *fakeSortie) StartWarLen(mode, dir string, warSec int, batch []match.Entry) (string, error) {
	f.mu.Lock()
	f.warSecs = append(f.warSecs, warSec)
	for _, e := range batch {
		if f.holds[e.Acct] {
			f.mu.Unlock()
			return "", match.ErrInSortie
		}
		if f.holds == nil {
			f.holds = map[string]bool{}
		}
	}
	for _, e := range batch {
		f.holds[e.Acct] = true // held until released (WarOver does not clear a real sortie's stale holds either)
	}
	f.started = append(f.started, batch)
	n := len(f.started)
	f.mu.Unlock()
	// a sortie's Notify may come from inside StartWar (its flush): it must not deadlock
	f.srv.Notify("nobody", map[string]any{"t": "queue"})
	return "m-1." + string(rune('0'+n)), nil
}

// client is one test session over a net.Pipe.
type client struct {
	t    *testing.T
	c    net.Conn
	msgs chan map[string]any
}

func dial(t *testing.T, s *Server, hello map[string]any) *client {
	t.Helper()
	a, b := net.Pipe()
	go s.Serve(context.Background(), "127.0.0.1", b, func(uint32, string) { b.Close() })
	cl := &client{t: t, c: a, msgs: make(chan map[string]any, 256)}
	go func() {
		for {
			_, p, err := netframe.ReadFrame(a)
			if err != nil {
				close(cl.msgs)
				return
			}
			var m map[string]any
			json.Unmarshal(p, &m)
			cl.msgs <- m
		}
	}()
	cl.send(hello)
	return cl
}

func (c *client) send(m map[string]any) {
	b, _ := json.Marshal(m)
	if err := netframe.WriteFrame(c.c, netframe.FrJSON, b); err != nil {
		c.t.Fatal(err)
	}
}

// wait returns the first message for which ok holds.
func (c *client) wait(what string, ok func(map[string]any) bool) map[string]any {
	c.t.Helper()
	tm := time.After(3 * time.Second)
	for {
		select {
		case m, open := <-c.msgs:
			if !open {
				c.t.Fatalf("closed waiting for %s", what)
			}
			if ok(m) {
				return m
			}
		case <-tm:
			c.t.Fatalf("timeout waiting for %s", what)
		}
	}
}

func isT(t string) func(map[string]any) bool {
	return func(m map[string]any) bool { return m["t"] == t }
}

func TestServerFlow(t *testing.T) {
	l := NewLobby(Config{Modes: testModes(), Styles: []string{"guardian"}})
	fs := &fakeSortie{}
	s := NewServer(l, fs, "v1")
	fs.srv = s

	bad := dial(t, s, map[string]any{"t": "hello", "name": "x", "version": "old"})
	if e := bad.wait("version error", isT("error")); e["code"] != "version" {
		t.Fatalf("old version: %v", e)
	}

	a := dial(t, s, map[string]any{"t": "hello", "name": "あ", "version": "v1"})
	wa := a.wait("welcome", isT("welcome"))
	b := dial(t, s, map[string]any{"t": "hello", "name": "い", "version": "v1"})
	wb := b.wait("welcome", isT("welcome"))
	a.send(map[string]any{"t": "create", "name": "テスト", "mode": "war_5", "map": "hoshimi_5"})
	room := a.wait("room", func(m map[string]any) bool { return m["t"] == "room" && m["id"] != float64(0) })
	if room["mapName"] != "星見の高台" || room["owner"] != wa["id"] {
		t.Fatalf("room %v", room)
	}
	list := b.wait("list with the room", func(m map[string]any) bool { return m["t"] == "rooms" && len(m["rooms"].([]any)) == 1 })
	rid := list["rooms"].([]any)[0].(map[string]any)["id"]
	b.send(map[string]any{"t": "join", "room": rid})
	b.wait("b in the room", func(m map[string]any) bool { return m["t"] == "room" && m["id"] == rid })
	b.send(map[string]any{"t": "start"})
	if e := b.wait("start refused", isT("error")); e["code"] != "start" {
		t.Fatalf("member start: %v", e)
	}
	a.send(map[string]any{"t": "start"})
	a.wait("battle", func(m map[string]any) bool { return m["t"] == "room" && m["state"] == Battle })
	fs.mu.Lock()
	bTeam := -1
	for _, e := range fs.started[0] {
		if e.Acct == wb["id"] {
			bTeam = e.Team
		}
	}
	if len(fs.started) != 1 || len(fs.started[0]) != 2 || bTeam != 1 {
		t.Fatalf("started %+v", fs.started)
	}
	fs.mu.Unlock()
	s.Notify(wb["id"].(string), map[string]any{"t": "sortie", "ticket": "TB", "url": "/m/8310"})
	if m := b.wait("sortie", isT("sortie")); m["ticket"] != "TB" {
		t.Fatalf("sortie %v", m)
	}
	// b reloads: a new session with its token replaces the old one and gets the battle back
	b2 := dial(t, s, map[string]any{"t": "hello", "token": wb["token"], "version": "v1"})
	if w := b2.wait("welcome", isT("welcome")); w["id"] != wb["id"] {
		t.Fatalf("rejoin as %v", w)
	}
	if r := b2.wait("room", isT("room")); r["battle"] == nil {
		t.Fatalf("room on reload %v", r)
	}
	s.WarOver("m-1.1", 0, true)
	r := a.wait("back to waiting", func(m map[string]any) bool { return m["t"] == "room" && m["state"] == Waiting })
	if r["last"] != OutcomeLine(0, true) {
		t.Fatalf("room after battle %v", r)
	}
	a.send(map[string]any{"t": "start"})
	a.wait("second battle", func(m map[string]any) bool { return m["t"] == "room" && m["state"] == Battle })
}

// TestServerRejoinAndStaleHold: a member back after a reload or a closed
// tab asks for 「戦いに戻る」 (t rejoin) and gets a fresh ticket for its
// side; one not sent into the battle gets nothing; a war the sortie no
// longer runs ends for the room. A player who left a room during its
// battle and starts another room is never refused for the stale hold.
func TestServerRejoinAndStaleHold(t *testing.T) {
	l := NewLobby(Config{Modes: testModes(), Styles: []string{"guardian"}})
	fs := &fakeSortie{gone: map[string]bool{}}
	s := NewServer(l, fs, "v1")
	fs.srv = s
	a := dial(t, s, map[string]any{"t": "hello", "name": "あ", "version": "v1"})
	wa := a.wait("welcome", isT("welcome"))
	aid := wa["id"].(string)
	a.send(map[string]any{"t": "create", "mode": "war_5"})
	a.wait("room", func(m map[string]any) bool { return m["t"] == "room" && m["id"] != float64(0) })
	a.send(map[string]any{"t": "start"})
	a.wait("battle", func(m map[string]any) bool { return m["t"] == "room" && m["state"] == Battle })

	// the page is gone before the ticket came (a reload right after 開始) and comes back in a new tab
	a.c.Close()
	a2 := dial(t, s, map[string]any{"t": "hello", "token": wa["token"], "version": "v1"})
	if r := a2.wait("room", isT("room")); r["state"] != Battle || r["rejoin"] != true {
		t.Fatalf("room on return %v", r)
	}
	a2.send(map[string]any{"t": "rejoin"})
	if m := a2.wait("fresh ticket", isT("sortie")); m["ticket"] != "fresh-"+aid {
		t.Fatalf("sortie %v", m)
	}
	fs.mu.Lock()
	if e := fs.seats[aid]; e.Team != 0 || e.Style != "guardian" || len(fs.rejoins) != 1 || fs.rejoins[0] != "m-1.1 "+aid {
		t.Fatalf("rejoins %q entry %+v", fs.rejoins, e)
	}
	fs.mu.Unlock()

	// a late joiner (not in the battle) cannot ask for a ticket
	b := dial(t, s, map[string]any{"t": "hello", "name": "い", "version": "v1"})
	b.wait("welcome", isT("welcome"))
	b.send(map[string]any{"t": "join", "room": 1})
	b.wait("b in the room", func(m map[string]any) bool { return m["t"] == "room" && m["id"] == float64(1) })
	b.send(map[string]any{"t": "rejoin"})
	b.send(map[string]any{"t": "chat", "text": "x"})
	b.wait("chat", isT("chat"))
	fs.mu.Lock()
	if len(fs.rejoins) != 1 {
		t.Fatalf("late joiner's rejoin went out: %q", fs.rejoins)
	}
	fs.mu.Unlock()

	// a leaves the room during its battle and starts a new one: its stale hold is released first
	a2.send(map[string]any{"t": "leave"})
	a2.wait("out", func(m map[string]any) bool { return m["t"] == "room" && m["id"] == float64(0) })
	a2.send(map[string]any{"t": "create", "mode": "war_5"})
	a2.wait("room 2", func(m map[string]any) bool { return m["t"] == "room" && m["id"] == float64(2) })
	a2.send(map[string]any{"t": "start"})
	a2.wait("battle 2", func(m map[string]any) bool { return m["t"] == "room" && m["id"] == float64(2) && m["state"] == Battle })
	fs.mu.Lock()
	if len(fs.started) != 2 || len(fs.released) < 2 || fs.released[len(fs.released)-1] != aid {
		t.Fatalf("started %d released %q", len(fs.started), fs.released)
	}
	fs.gone["m-1.2"] = true
	fs.mu.Unlock()

	// the war is gone without a WarOver: 戦いに戻る ends it for the room, which can start again
	a2.send(map[string]any{"t": "rejoin"})
	if e := a2.wait("refused", isT("error")); e["code"] != "rejoin" {
		t.Fatalf("rejoin a gone war: %v", e)
	}
	a2.wait("waiting", func(m map[string]any) bool { return m["t"] == "room" && m["state"] == Waiting })
	a2.send(map[string]any{"t": "start"})
	a2.wait("battle 3", func(m map[string]any) bool { return m["t"] == "room" && m["state"] == Battle })
}

// TestServerLeaveWar: 「戦場を離れる」 (t leavewar) gives the seat to a bot
// (the sortie's ReleaseSeat) and clears 「戦いに戻る」; the member waits in
// the room. Another member going to another room mid-battle gives its seat
// up too, and is in that room only.
func TestServerLeaveWar(t *testing.T) {
	l := NewLobby(Config{Modes: testModes(), Styles: []string{"guardian"}})
	fs := &fakeSortie{}
	s := NewServer(l, fs, "v1")
	fs.srv = s
	a := dial(t, s, map[string]any{"t": "hello", "name": "あ", "version": "v1"})
	aid := a.wait("welcome", isT("welcome"))["id"].(string)
	b := dial(t, s, map[string]any{"t": "hello", "name": "い", "version": "v1"})
	bid := b.wait("welcome", isT("welcome"))["id"].(string)
	a.send(map[string]any{"t": "create", "mode": "war_5"})
	a.wait("room", func(m map[string]any) bool { return m["t"] == "room" && m["id"] == float64(1) })
	b.send(map[string]any{"t": "join", "room": 1})
	b.wait("b in", func(m map[string]any) bool { return m["t"] == "room" && m["id"] == float64(1) })
	a.send(map[string]any{"t": "start"})
	a.wait("battle", func(m map[string]any) bool { return m["t"] == "room" && m["state"] == Battle && m["rejoin"] == true })

	a.send(map[string]any{"t": "leavewar"})
	r := a.wait("waiting member", func(m map[string]any) bool { return m["t"] == "room" && m["state"] == Battle && m["rejoin"] == nil })
	if r["id"] != float64(1) || r["sides"].([]any)[0].(map[string]any)["bots"] != float64(5) {
		t.Fatalf("room after leavewar %v", r)
	}
	a.send(map[string]any{"t": "rejoin"}) // no 戦いに戻る any more
	a.send(map[string]any{"t": "chat", "text": "x"})
	a.wait("chat", isT("chat"))

	c := dial(t, s, map[string]any{"t": "hello", "name": "う", "version": "v1"})
	c.wait("welcome", isT("welcome"))
	c.send(map[string]any{"t": "create", "mode": "war_5"})
	c.wait("room 2", func(m map[string]any) bool { return m["t"] == "room" && m["id"] == float64(2) })
	b.send(map[string]any{"t": "join", "room": 2})
	b.wait("b in room 2", func(m map[string]any) bool { return m["t"] == "room" && m["id"] == float64(2) })
	fs.mu.Lock()
	defer fs.mu.Unlock()
	if len(fs.rejoins) != 0 || len(fs.left) != 2 || fs.left[0] != "m-1.1 "+aid || fs.left[1] != "m-1.1 "+bid {
		t.Fatalf("rejoins %q left %q", fs.rejoins, fs.left)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if r1 := l.Room(1); len(r1.Members) != 1 || l.Player(bid).Room != l.Room(2) || l.List(nil)[0].Bots != [2]int{5, 5} || l.List(nil)[0].Humans != [2]int{} {
		t.Fatalf("rooms %v / %v list %+v", r1, l.Room(2), l.List(nil))
	}
}
