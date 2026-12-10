package rooms

import (
	"errors"
	"testing"
	"time"
)

// TestRangeRequest: 「練習場」 asks for a solo war on the range's map with the
// player's lobby style; one solo start at a time; not from a room.
func TestRangeRequest(t *testing.T) {
	f := &fixture{t: t, now: time.Unix(1_800_000_000, 0)}
	f.l = NewLobby(Config{Modes: testModes(), Styles: []string{"guardian", "ranger"}, Clock: func() time.Time { return f.now },
		Tutorial: &TutorialInfo{Mode: "war_5", Dir: "maps/tutorial_1", Style: "ranger"},
		Range:    &TutorialInfo{Mode: "war_5", Dir: "maps/range_1"}})
	a := f.l.Hello("", "あ")
	if w := last(f.msgs(a.ID), "welcome"); w == nil || w["range"] != true || w["tutorial"] != true {
		t.Fatalf("welcome %v", w)
	}
	a.Style = "ranger"
	rng, e, err := f.l.RangeReq(a.ID)
	if err != nil || rng.Dir != "maps/range_1" || e.Acct != a.ID || e.Team != 0 || e.Style != "ranger" {
		t.Fatalf("req %+v %+v %v", rng, e, err)
	}
	if _, _, err := f.l.RangeReq(a.ID); !errors.Is(err, ErrRngBusy) {
		t.Fatalf("second request while starting: %v", err)
	}
	if _, _, err := f.l.TutorialReq(a.ID); !errors.Is(err, ErrTutBusy) {
		t.Fatalf("a tutorial while the range starts: %v", err)
	}
	f.l.RangeStarted(a.ID, "m1.2", nil)
	if a.Tut != "m1.2" {
		t.Fatalf("key %q", a.Tut)
	}
	f.l.WarOver("m1.2", -1, true)
	if a.Tut != "" {
		t.Fatal("range not over")
	}
	f.l.RangeReq(a.ID)
	f.l.RangeStarted(a.ID, "", errors.New("no ports"))
	if m := last(f.msgs(a.ID), "error"); m == nil || m["code"] != "range" || a.Tut != "" {
		t.Fatalf("failed start: %v %q", m, a.Tut)
	}
	f.room(a, "war_5")
	if _, _, err := f.l.RangeReq(a.ID); !errors.Is(err, ErrRngInRoom) {
		t.Fatalf("in a room: %v", err)
	}
	g := newFixture(t)
	b := g.l.Hello("", "い")
	if w := last(g.msgs(b.ID), "welcome"); w["range"] != nil {
		t.Fatalf("welcome offers a range: %v", w)
	}
	if _, _, err := g.l.RangeReq(b.ID); !errors.Is(err, ErrNoRange) {
		t.Fatalf("no range: %v", err)
	}
}

// TestServerRange: the range command starts a one-player war on its map.
func TestServerRange(t *testing.T) {
	l := NewLobby(Config{Modes: testModes(), Styles: []string{"guardian", "ranger"}, Range: &TutorialInfo{Mode: "war_5", Dir: "maps/range_1"}})
	fs := &fakeSortie{}
	s := NewServer(l, fs, "v1")
	fs.srv = s
	a := dial(t, s, map[string]any{"t": "hello", "name": "あ", "version": "v1"})
	wa := a.wait("welcome", isT("welcome"))
	id := wa["id"].(string)
	a.send(map[string]any{"t": "range"})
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
	defer fs.mu.Unlock()
	if len(fs.started) != 1 || len(fs.started[0]) != 1 || fs.started[0][0].Acct != id || fs.started[0][0].Team != 0 {
		t.Fatalf("started %+v", fs.started)
	}
}
