package rooms

import (
	"errors"
	"slices"
	"testing"
)

func TestWarLengths(t *testing.T) {
	for _, c := range []struct {
		sec       int
		want      []int
		def, pick int
	}{
		{600, []int{10}, 10, 10},
		{1200, []int{10, 15, 20}, 20, 15},
		{1500, []int{10, 15, 20, 25}, 25, 15},
		{1800, []int{10, 15, 20, 25, 30}, 30, 15},
		{2100, []int{10, 15, 20, 25, 35}, 35, 15},
		{0, nil, 0, 0},
	} {
		got, def, pick := WarLengths(c.sec)
		if !slices.Equal(got, c.want) || def != c.def || pick != c.pick {
			t.Errorf("WarLengths(%d) = %v %d %d, want %v %d %d", c.sec, got, def, pick, c.want, c.def, c.pick)
		}
	}
}

// TestRoomWarLength: a room is made with a 試合時間 of its mode (the mode's
// pick when none is given); the owner may change it while waiting and
// everyone sees it; a new size keeps a picked length when the size offers
// it, else takes the size's pick; the start
// asks for the war's length (0: the mode's own).
func TestRoomWarLength(t *testing.T) {
	f := newFixture(t)
	a, b, c := f.hello("あ"), f.hello("い"), f.hello("う")
	r := f.room(a, "war_50")
	if r.WarMin != 15 {
		t.Fatalf("new war_50 room: %d min, want 15", r.WarMin)
	}
	if l := last(f.msgs(c.ID), "rooms"); l["rooms"].([]any)[0].(map[string]any)["war"] != float64(15) {
		t.Fatalf("list %v", l)
	}
	if _, err := f.l.Create(c.ID, "x", "war_50", "", true, 12); !errors.Is(err, ErrBadWar) {
		t.Fatalf("12 min: %v", err)
	}
	if _, err := f.l.Create(c.ID, "x", "war_5", "", true, 15); !errors.Is(err, ErrBadWar) {
		t.Fatalf("15 min on a 10 min mode: %v", err)
	}
	r5, err := f.l.Create(c.ID, "x", "war_5", "", true, 0)
	if err != nil || r5.WarMin != 10 {
		t.Fatalf("war_5 room: %v %v", r5, err)
	}
	// a size change takes the new size's pick unless the owner picked a length
	f.must(f.l.Set(c.ID, Settings{Mode: ptr("war_50")}))
	if r5.WarMin != 15 {
		t.Fatalf("war_5 room (10 min by its pick) made war_50: %d min, want 15", r5.WarMin)
	}
	f.l.Leave(c.ID)
	f.must(f.l.Join(b.ID, r.ID))
	f.l.Flush()
	if err := f.l.Set(b.ID, Settings{War: ptr(25)}); !errors.Is(err, ErrNotOwner) {
		t.Fatalf("member set: %v", err)
	}
	if err := f.l.Set(a.ID, Settings{War: ptr(40)}); !errors.Is(err, ErrBadWar) {
		t.Fatalf("40 min: %v", err)
	}
	f.must(f.l.Set(a.ID, Settings{War: ptr(25)}))
	if v := last(f.msgs(b.ID), "room"); v["war"] != float64(25) {
		t.Fatalf("member's view %v", v)
	}
	// war_15 offers 25? no (its own length is 20): the size's pick
	f.must(f.l.Set(a.ID, Settings{Mode: ptr("war_15")}))
	if r.WarMin != 15 {
		t.Fatalf("after war_15: %d", r.WarMin)
	}
	f.must(f.l.Set(a.ID, Settings{War: ptr(10)}))
	f.must(f.l.Set(a.ID, Settings{Mode: ptr("war_50")}))
	if r.WarMin != 10 {
		t.Fatalf("10 min kept across sizes: %d", r.WarMin)
	}
	req, err := f.l.Start(a.ID)
	f.must(err)
	if req.WarSec != 600 {
		t.Fatalf("start war sec %d, want 600", req.WarSec)
	}
	if err := f.l.Set(a.ID, Settings{War: ptr(20)}); !errors.Is(err, ErrBusy) {
		t.Fatalf("set while starting: %v", err)
	}
	f.l.Started(req, "", errors.New("x"))
	f.must(f.l.Set(a.ID, Settings{War: ptr(30)}))
	req, err = f.l.Start(a.ID)
	f.must(err)
	if req.WarSec != 0 {
		t.Fatalf("the mode's own length: war sec %d, want 0", req.WarSec)
	}
}

func ptr[T any](v T) *T { return &v }

// TestServerWarLength: create and set carry 試合時間 (t "set", war), and the
// start passes the length on to the sortie.
func TestServerWarLength(t *testing.T) {
	l := NewLobby(Config{Modes: testModes(), Styles: []string{"guardian"}})
	fs := &fakeSortie{}
	s := NewServer(l, fs, "v1")
	fs.srv = s
	a := dial(t, s, map[string]any{"t": "hello", "name": "あ", "version": "v1"})
	a.wait("welcome", isT("welcome"))
	a.send(map[string]any{"t": "create", "name": "x", "mode": "war_50", "war": 20})
	a.wait("room 20 min", func(m map[string]any) bool { return m["t"] == "room" && m["war"] == float64(20) })
	a.send(map[string]any{"t": "set", "war": 7})
	if e := a.wait("refused", isT("error")); e["code"] != "set" {
		t.Fatalf("bad length: %v", e)
	}
	a.send(map[string]any{"t": "set", "war": 10})
	a.wait("room 10 min", func(m map[string]any) bool { return m["t"] == "room" && m["war"] == float64(10) })
	a.send(map[string]any{"t": "start"})
	a.wait("battle", func(m map[string]any) bool { return m["t"] == "room" && m["state"] == Battle })
	fs.mu.Lock()
	defer fs.mu.Unlock()
	if !slices.Equal(fs.warSecs, []int{600}) {
		t.Fatalf("war secs %v", fs.warSecs)
	}
}
