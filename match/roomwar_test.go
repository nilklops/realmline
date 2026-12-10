package match

import (
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"
)

// roomWorld is a world whose Config.WarOver calls are recorded.
func roomWorld(t *testing.T) (*world, *[]string) {
	var overs []string
	w := newWorldWith(t, func(c *Config) {
		c.WarOver = func(key string, winner int, ok bool) { overs = append(overs, fmt.Sprintf("%s %d %v", key, winner, ok)) }
	})
	return w, &overs
}

func roomEntries(teams map[string]int) []Entry {
	var out []Entry
	for _, a := range sortedKeys(teams) {
		out = append(out, Entry{Acct: a, Style: "guardian", Team: teams[a], Nation: NoNation})
	}
	return out
}

// TestStartWar: a room's players get tickets for the teams the room chose,
// on the room's map, and every other seat gets a fill bot; the result goes
// to the players and to WarOver once.
func TestStartWar(t *testing.T) {
	w, overs := roomWorld(t)
	for _, a := range []string{"a", "b", "c"} {
		w.setOnline(a, true)
	}
	key, err := w.s.StartWar("war_5", "maps/kirinuma_5", roomEntries(map[string]int{"a": 0, "b": 1, "c": 1}))
	if err != nil {
		t.Fatal(err)
	}
	id := w.matchID(0)
	if key != id+".1" {
		t.Fatalf("key %q, match %s", key, id)
	}
	if args := w.sp.procs[0].args; !slices.Contains(args, "maps/kirinuma_5") {
		t.Fatalf("args %q", args)
	}
	// a second start while they hold tickets is refused
	if _, err := w.s.StartWar("war_5", "maps/kirinuma_5", roomEntries(map[string]int{"a": 0})); !errors.Is(err, ErrInSortie) {
		t.Fatalf("second start: %v", err)
	}
	w.tick(time.Second)
	w.report(id, Report{Phase: "queue", Free: [2]int{5, 5}})
	w.tick(time.Second)
	for a, team := range map[string]int{"a": 0, "b": 1, "c": 1} {
		m, tp := w.sortieOf(a)
		if tp.Team != team || tp.Match != key || m["map"] != "kirinuma_5" {
			t.Fatalf("%s: ticket %+v sortie %v", a, tp, m)
		}
	}
	if want := []string{"8210 0 4", "8210 1 3"}; !slices.Equal(w.fills, want) {
		t.Fatalf("fills %q, want %q", w.fills, want)
	}
	w.report(id, Report{Phase: "active", Seated: []string{"a", "b", "c"}})
	if len(*overs) != 0 {
		t.Fatalf("over before the result: %q", *overs)
	}
	res := &Result{Winner: 1, Players: []PlayerResult{{Acct: "a", Team: 0, Kills: 1}, {Acct: "b", Team: 1, Kills: 2}, {Acct: "c", Team: 1}, {Acct: "", Team: 0, Bot: true}}}
	w.report(id, Report{Phase: "resolution", Seated: []string{"a", "b", "c"}, Result: res})
	w.report(id, Report{Phase: "resolution", Seated: []string{"a", "b", "c"}, Result: res})
	if want := []string{key + " 1 true"}; !slices.Equal(*overs, want) {
		t.Fatalf("overs %q, want %q", *overs, want)
	}
	if r := w.take("b", "result"); len(r) != 1 || r[0]["won"] != true {
		t.Fatalf("b result %v", r)
	}
	// the next war reuses the idle match on the same map
	w.report(id, Report{Phase: "queue", Free: [2]int{1, 2}, Bots: [2]int{4, 3}})
	key2, err := w.s.StartWar("war_5", "maps/kirinuma_5", roomEntries(map[string]int{"a": 1, "b": 0}))
	if err != nil || key2 != id+".2" || len(w.sp.procs) != 1 {
		t.Fatalf("second war %q %v (%d processes)", key2, err, len(w.sp.procs))
	}
}

// TestStartWarRefusals: bad teams, an overfull side, an unknown mode.
func TestStartWarRefusals(t *testing.T) {
	w, _ := roomWorld(t)
	six := map[string]int{}
	for i := range 6 {
		six[fmt.Sprint("p", i)] = 0
	}
	for name, c := range map[string]struct {
		mode string
		es   []Entry
		want error
	}{
		"overfull": {"war_5", roomEntries(six), ErrRoomWar},
		"bad team": {"war_5", []Entry{{Acct: "a", Team: 2}}, ErrRoomWar},
		"twice":    {"war_5", []Entry{{Acct: "a"}, {Acct: "a", Team: 1}}, ErrRoomWar},
		"empty":    {"war_5", nil, ErrRoomWar},
		"mode":     {"war_9", roomEntries(map[string]int{"a": 0}), ErrBadMode},
	} {
		if _, err := w.s.StartWar(c.mode, "", c.es); !errors.Is(err, c.want) {
			t.Errorf("%s: %v, want %v", name, err, c.want)
		}
	}
	if len(w.sp.procs) != 0 {
		t.Fatalf("%d processes started", len(w.sp.procs))
	}
}

// TestWarOverDeadMatch: a room war whose match dies before a result ends
// with WarOver not ok.
func TestWarOverDeadMatch(t *testing.T) {
	w, overs := roomWorld(t)
	w.setOnline("a", true)
	key, err := w.s.StartWar("war_5", "", roomEntries(map[string]int{"a": 0}))
	if err != nil {
		t.Fatal(err)
	}
	id := w.matchID(0)
	w.report(id, Report{Phase: "queue", Free: [2]int{5, 5}})
	w.tick(time.Second)
	w.sortieOf("a")
	w.sp.procs[0].exited = true
	w.tick(time.Second)
	if want := []string{key + " -1 false"}; !slices.Equal(*overs, want) {
		t.Fatalf("overs %q, want %q", *overs, want)
	}
}

// TestWarOverNobodyCame: every ticket expired unused: the war ends not ok.
func TestWarOverNobodyCame(t *testing.T) {
	w, overs := roomWorld(t)
	w.setOnline("a", true)
	key, _ := w.s.StartWar("war_5", "", roomEntries(map[string]int{"a": 0}))
	id := w.matchID(0)
	w.report(id, Report{Phase: "queue", Free: [2]int{5, 5}})
	w.tick(time.Second)
	w.sortieOf("a")
	w.live(id, 63*time.Second, Report{Phase: "queue", Free: [2]int{5, 5}})
	if !slices.Contains(*overs, key+" -1 false") {
		t.Fatalf("overs %q", *overs)
	}
}

// TestRejoinWar: a room's player back after a reload or a closed tab gets a
// fresh ticket for its seat, past the first ticket's TTL; one whose first
// ticket went unused (the seat given to a bot) is held again; a war that is
// over is ErrWarGone.
func TestRejoinWar(t *testing.T) {
	w, _ := roomWorld(t)
	w.setOnline("a", true)
	w.setOnline("b", true)
	key, err := w.s.StartWar("war_5", "", roomEntries(map[string]int{"a": 0, "b": 1}))
	if err != nil {
		t.Fatal(err)
	}
	id := w.matchID(0)
	// before the tickets go out (a reload right after 開始): the batch's ticket comes on its own
	if err := w.s.RejoinWar(key, Entry{Acct: "a", Team: 0, Nation: NoNation}); err != nil {
		t.Fatal(err)
	}
	w.report(id, Report{Phase: "queue", Free: [2]int{5, 5}})
	w.tick(time.Second)
	w.sortieOf("a")
	w.sortieOf("b")
	// a is seated; b's ticket expires unused (away), the lobby gives its seat to a bot
	w.live(id, 70*time.Second, Report{Phase: "preparation", Seated: []string{"a"}})
	w.take("a", "sortie")
	for _, acct := range []string{"a", "b"} {
		if err := w.s.RejoinWar(key, Entry{Acct: acct, Style: "guardian", Team: map[string]int{"a": 0, "b": 1}[acct], Nation: NoNation}); err != nil {
			t.Fatalf("%s: %v", acct, err)
		}
		_, tp := w.sortieOf(acct)
		if tp.Match != key || tp.Team != map[string]int{"a": 0, "b": 1}[acct] || tp.Exp != w.now.Add(60*time.Second).Unix() {
			t.Fatalf("%s: fresh ticket %+v", acct, tp)
		}
	}
	// b holds a seat again (a second start of b is refused until it is released)
	if _, err := w.s.StartWar("war_5", "", roomEntries(map[string]int{"b": 0})); !errors.Is(err, ErrInSortie) {
		t.Fatalf("b's seat: %v", err)
	}
	if err := w.s.RejoinWar("nope.1", Entry{Acct: "a", Nation: NoNation}); !errors.Is(err, ErrWarGone) {
		t.Fatalf("unknown war: %v", err)
	}
	res := &Result{Winner: 0, Players: []PlayerResult{{Acct: "a", Team: 0}, {Acct: "b", Team: 1}}}
	w.report(id, Report{Phase: "resolution", Seated: []string{"a", "b"}, Result: res})
	if err := w.s.RejoinWar(key, Entry{Acct: "a", Nation: NoNation}); !errors.Is(err, ErrWarGone) {
		t.Fatalf("war over: %v", err)
	}
}

// TestReleaseHolds: a player who left a room during its battle (still
// seated there) can start another room's war once its stale hold is
// released.
func TestReleaseHolds(t *testing.T) {
	w, _ := roomWorld(t)
	w.setOnline("a", true)
	if _, err := w.s.StartWar("war_5", "", roomEntries(map[string]int{"a": 0})); err != nil {
		t.Fatal(err)
	}
	id := w.matchID(0)
	w.report(id, Report{Phase: "queue", Free: [2]int{5, 5}})
	w.tick(time.Second)
	w.sortieOf("a")
	w.report(id, Report{Phase: "active", Seated: []string{"a"}})
	if _, err := w.s.StartWar("war_5", "", roomEntries(map[string]int{"a": 1})); !errors.Is(err, ErrInSortie) {
		t.Fatalf("held: %v", err)
	}
	w.s.ReleaseHolds("a")
	w.s.ReleaseHolds("nobody")
	if _, err := w.s.StartWar("war_5", "", roomEntries(map[string]int{"a": 1})); err != nil {
		t.Fatalf("after release: %v", err)
	}
	// the old match still reports a seated: it stays released
	w.report(id, Report{Phase: "active", Seated: []string{"a"}})
}

// TestRoomTicketWhileAway: a room's player whose page is reloading when the
// tickets go out keeps its seat (no bot takes it); the room keeps the
// ticket for it.
func TestRoomTicketWhileAway(t *testing.T) {
	w, _ := roomWorld(t)
	w.setOnline("a", true)
	key, err := w.s.StartWar("war_5", "", roomEntries(map[string]int{"a": 0}))
	if err != nil {
		t.Fatal(err)
	}
	id := w.matchID(0)
	w.setOnline("a", false)
	w.report(id, Report{Phase: "queue", Free: [2]int{5, 5}})
	w.tick(time.Second)
	if want := []string{"8210 0 4", "8210 1 5"}; !slices.Equal(w.takeFills(), want) {
		t.Fatalf("fills: a's seat went to a bot")
	}
	w.setOnline("a", true)
	if err := w.s.RejoinWar(key, Entry{Acct: "a", Team: 0, Nation: NoNation}); err != nil {
		t.Fatal(err)
	}
	if _, tp := w.sortieOf("a"); tp.Match != key {
		t.Fatalf("ticket %+v", tp)
	}
}

// TestReleaseSeat: a room's player who leaves its war for good: a seated
// one is told to the match (POST /internal/release, again until it
// answers) and asks for no fill bot (the match's stand-in takes the body);
// one whose ticket was never used gets a fill bot on its team; its seat no
// longer blocks a start, and a released account is never refilled by the
// report that drops it.
func TestReleaseSeat(t *testing.T) {
	w, _ := roomWorld(t)
	for _, a := range []string{"a", "b", "c"} {
		w.setOnline(a, true)
	}
	key, err := w.s.StartWar("war_5", "", roomEntries(map[string]int{"a": 0, "b": 0, "c": 1}))
	if err != nil {
		t.Fatal(err)
	}
	id := w.matchID(0)
	w.tick(time.Second)
	w.report(id, Report{Phase: "queue", Free: [2]int{5, 5}})
	w.tick(time.Second)
	w.takeFills()
	w.report(id, Report{Phase: "active", Seated: []string{"a", "c"}})

	w.mu.Lock()
	w.relErr = errors.New("down")
	w.mu.Unlock()
	w.s.ReleaseSeat(key, "a") // seated: the match's stand-in plays on
	w.s.ReleaseSeat(key, "b") // its ticket never used: a fill bot
	w.s.ReleaseSeat("other.1", "c")
	w.tick(time.Second)
	if f := w.takeFills(); !slices.Equal(f, []string{"8210 0 4"}) {
		t.Fatalf("fills %q", f)
	}
	w.mu.Lock()
	w.relErr = nil
	w.mu.Unlock()
	w.tick(time.Second) // tried again
	w.tick(time.Second) // and not after it went through
	w.mu.Lock()
	rels := slices.Clone(w.rels)
	w.mu.Unlock()
	if !slices.Equal(rels, []string{"8210 a", "8210 b", "8210 a", "8210 b"}) {
		t.Fatalf("releases %q", rels)
	}
	// the match still lists a as seated until it handles the release: no refill
	w.report(id, Report{Phase: "active", Seated: []string{"a", "c"}})
	w.report(id, Report{Phase: "active", Seated: []string{"c"}})
	w.tick(time.Second)
	if f := w.takeFills(); len(f) != 0 {
		t.Fatalf("fills after the report %q", f)
	}
	// a and b may start another room's war at once
	if _, err := w.s.StartWar("war_5", "", roomEntries(map[string]int{"a": 0, "b": 1})); err != nil {
		t.Fatalf("start after release: %v", err)
	}
}

// TestStartWarLen: a room's 試合時間 reaches its match process as -war-sec.
func TestStartWarLen(t *testing.T) {
	w, _ := roomWorld(t)
	w.setOnline("a", true)
	if _, err := w.s.StartWarLen("war_5", "maps/kirinuma_5", -1, roomEntries(map[string]int{"a": 0})); !errors.Is(err, ErrRoomWar) {
		t.Fatalf("negative length: %v", err)
	}
	if _, err := w.s.StartWarLen("war_5", "maps/kirinuma_5", 300, roomEntries(map[string]int{"a": 0})); err != nil {
		t.Fatal(err)
	}
	args := w.sp.procs[0].args
	if i := slices.Index(args, "-war-sec"); i < 0 || args[i+1] != "300" {
		t.Fatalf("args %q", args)
	}
}
