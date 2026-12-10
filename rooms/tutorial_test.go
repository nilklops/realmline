package rooms

import (
	"errors"
	"testing"
	"time"
)

func newTutFixture(t *testing.T) *fixture {
	f := &fixture{t: t, now: time.Unix(1_800_000_000, 0)}
	f.l = NewLobby(Config{Modes: testModes(), Styles: []string{"guardian", "ranger"}, Clock: func() time.Time { return f.now },
		Tutorial: &TutorialInfo{Mode: "war_5", Dir: "maps/tutorial_1", Style: "ranger"}})
	return f
}

func TestTutorialRequest(t *testing.T) {
	f := newTutFixture(t)
	a := f.l.Hello("", "あ")
	if w := last(f.msgs(a.ID), "welcome"); w == nil || w["tutorial"] != true {
		t.Fatalf("welcome %v", w)
	}
	tut, e, err := f.l.TutorialReq(a.ID)
	if err != nil || tut.Dir != "maps/tutorial_1" || e.Acct != a.ID || e.Team != 0 || e.Style != "ranger" {
		t.Fatalf("req %+v %+v %v", tut, e, err)
	}
	if _, _, err := f.l.TutorialReq(a.ID); !errors.Is(err, ErrTutBusy) {
		t.Fatalf("second request while starting: %v", err)
	}
	f.l.TutorialStarted(a.ID, "m1.1", nil)
	if a.Tut != "m1.1" {
		t.Fatalf("tut %q", a.Tut)
	}
	f.l.WarOver("m1.1", 0, true)
	if a.Tut != "" {
		t.Fatal("tutorial not over")
	}
	// a failed start is told and can be tried again
	f.l.TutorialReq(a.ID)
	f.l.TutorialStarted(a.ID, "", errors.New("no ports"))
	if m := last(f.msgs(a.ID), "error"); m == nil || m["code"] != "tutorial" || a.Tut != "" {
		t.Fatalf("failed start: %v %q", m, a.Tut)
	}
	// not from inside a room
	f.room(a, "war_5")
	if _, _, err := f.l.TutorialReq(a.ID); !errors.Is(err, ErrTutInRoom) {
		t.Fatalf("in a room: %v", err)
	}
	// a lobby without a tutorial
	g := newFixture(t)
	b := g.l.Hello("", "い")
	if w := last(g.msgs(b.ID), "welcome"); w["tutorial"] != nil {
		t.Fatalf("welcome offers a tutorial: %v", w)
	}
	if _, _, err := g.l.TutorialReq(b.ID); !errors.Is(err, ErrNoTut) {
		t.Fatalf("no tutorial: %v", err)
	}
}

// TestServerTutorial: 「チュートリアル」 starts a one-player war of the
// tutorial's mode on its map (stale holds released first); the ticket comes
// back as for a battle.
func TestServerTutorial(t *testing.T) {
	l := NewLobby(Config{Modes: testModes(), Styles: []string{"guardian", "ranger"}, Tutorial: &TutorialInfo{Mode: "war_5", Dir: "maps/tutorial_1", Style: "ranger"}})
	fs := &fakeSortie{}
	s := NewServer(l, fs, "v1")
	fs.srv = s
	a := dial(t, s, map[string]any{"t": "hello", "name": "あ", "version": "v1"})
	wa := a.wait("welcome", isT("welcome"))
	if wa["tutorial"] != true {
		t.Fatalf("welcome %v", wa)
	}
	id := wa["id"].(string)
	fs.mu.Lock()
	fs.holds = map[string]bool{id: true} // a stale hold from an earlier battle
	fs.mu.Unlock()
	a.send(map[string]any{"t": "tutorial"})
	deadline := time.Now().Add(3 * time.Second)
	for {
		fs.mu.Lock()
		n := len(fs.started)
		fs.mu.Unlock()
		if n == 1 || time.Now().After(deadline) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	fs.mu.Lock()
	if len(fs.started) != 1 || len(fs.started[0]) != 1 || fs.started[0][0].Acct != id || fs.started[0][0].Style != "ranger" || fs.started[0][0].Team != 0 {
		t.Fatalf("started %+v", fs.started)
	}
	fs.mu.Unlock()
	s.Notify(id, map[string]any{"t": "sortie", "ticket": "TT", "url": "/m/8310"})
	if m := a.wait("sortie", isT("sortie")); m["ticket"] != "TT" {
		t.Fatalf("sortie %v", m)
	}
	s.WarOver("m-1.1", 0, true)
	s.mu.Lock()
	tut := l.Player(id).Tut
	s.mu.Unlock()
	if tut != "" {
		t.Fatalf("tutorial key after its end: %q", tut)
	}
	// from inside a room: refused
	a.send(map[string]any{"t": "create", "name": "部屋", "mode": "war_5", "map": "hoshimi_5"})
	a.wait("room", func(m map[string]any) bool { return m["t"] == "room" && m["id"] != float64(0) })
	a.send(map[string]any{"t": "tutorial"})
	if e := a.wait("refused", isT("error")); e["code"] != "tutorial" {
		t.Fatalf("tutorial in a room: %v", e)
	}
}
