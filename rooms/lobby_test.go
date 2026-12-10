package rooms

import (
	"encoding/json"
	"errors"
	"slices"
	"testing"
	"time"
)

type fixture struct {
	t   *testing.T
	l   *Lobby
	now time.Time
}

func testModes() []ModeInfo {
	ms := []ModeInfo{
		{ID: "war_5", Per: 5, Maps: []MapInfo{{ID: "kirinuma_5", Name: "霧の渡し沼", Dir: "maps/kirinuma_5"}, {ID: "hoshimi_5", Name: "星見の高台", Dir: "maps/hoshimi_5"}}},
		{ID: "war_15", Per: 15, Maps: []MapInfo{{ID: "shoro_15", Name: "崩れ鐘楼の砦", Dir: "maps/shoro_15"}}},
		{ID: "war_50", Per: 50, Maps: []MapInfo{{ID: "homura_50", Name: "焔の大釜", Dir: "maps/homura_50"}}},
	}
	for i, sec := range []int{600, 1200, 1800} { // master max_duration_sec
		ms[i].Lengths, ms[i].DefaultMin, ms[i].PickMin = WarLengths(sec)
	}
	return ms
}

func newFixture(t *testing.T) *fixture {
	f := &fixture{t: t, now: time.Unix(1_800_000_000, 0)}
	f.l = NewLobby(Config{Modes: testModes(), Styles: []string{"guardian", "ranger"}, Clock: func() time.Time { return f.now }})
	return f
}

func (f *fixture) hello(name string) *Player {
	f.t.Helper()
	p := f.l.Hello("", name)
	f.l.Flush()
	return p
}

func (f *fixture) must(err error) {
	f.t.Helper()
	if err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) room(owner *Player, mode string) *Room {
	f.t.Helper()
	r, err := f.l.Create(owner.ID, "部屋", mode, "", true, 0)
	f.must(err)
	return r
}

// msgs returns the flushed messages for player id, as JSON maps.
func (f *fixture) msgs(id string) []map[string]any {
	var out []map[string]any
	for _, o := range f.l.Flush() {
		if o.To != id {
			continue
		}
		b, _ := json.Marshal(o.Msg)
		var m map[string]any
		json.Unmarshal(b, &m)
		out = append(out, m)
	}
	return out
}

func last(ms []map[string]any, t string) map[string]any {
	for i := len(ms) - 1; i >= 0; i-- {
		if ms[i]["t"] == t {
			return ms[i]
		}
	}
	return nil
}

func TestCreateJoinLeave(t *testing.T) {
	f := newFixture(t)
	a, b, c := f.hello("あ"), f.hello("い"), f.hello("う")
	r := f.room(a, "war_5")
	if r.Owner != a || a.Room != r || r.Map != "kirinuma_5" || !r.Fill || r.State != Waiting {
		t.Fatalf("created %v", r)
	}
	// the list reaches players outside rooms
	list := last(f.msgs(b.ID), "rooms")
	if rs := list["rooms"].([]any); len(rs) != 1 || rs[0].(map[string]any)["mapName"] != "霧の渡し沼" {
		t.Fatalf("list %v", list)
	}
	f.must(f.l.Join(b.ID, r.ID))
	f.must(f.l.Join(c.ID, r.ID))
	if r.Side[b] != 1 || r.Side[c] != 0 {
		t.Fatalf("sides: b %d c %d (want the side with fewer players)", r.Side[b], r.Side[c])
	}
	view := last(f.msgs(c.ID), "room")
	sides := view["sides"].([]any)
	if len(sides[0].(map[string]any)["players"].([]any)) != 2 || sides[0].(map[string]any)["bots"].(float64) != 3 || sides[1].(map[string]any)["bots"].(float64) != 4 {
		t.Fatalf("room view %v", view)
	}
	f.l.Leave(c.ID)
	if c.Room != nil || len(r.Members) != 2 {
		t.Fatalf("after leave: %v", r)
	}
	if err := f.l.Join(c.ID, 99); !errors.Is(err, ErrNoRoom) {
		t.Fatalf("join a missing room: %v", err)
	}
	// creating a room leaves the old one
	r2 := f.room(b, "war_15")
	if b.Room != r2 || len(r.Members) != 1 {
		t.Fatalf("b moved: %v / %v", r, r2)
	}
	f.l.Leave(a.ID)
	if f.l.Room(r.ID) != nil {
		t.Fatal("an empty room must close")
	}
}

func TestSideCaps(t *testing.T) {
	f := newFixture(t)
	ps := []*Player{}
	for range 10 {
		ps = append(ps, f.hello("p"))
	}
	r := f.room(ps[0], "war_5")
	for _, p := range ps[1:] {
		f.must(f.l.Join(p.ID, r.ID))
	}
	if n := r.Humans(); n != [2]int{5, 5} {
		t.Fatalf("humans %v", n)
	}
	extra := f.hello("x")
	if err := f.l.Join(extra.ID, r.ID); !errors.Is(err, ErrFull) {
		t.Fatalf("11th join: %v", err)
	}
	if err := f.l.SetSide(ps[0].ID, 1); !errors.Is(err, ErrSideFull) {
		t.Fatalf("move to a full side: %v", err)
	}
	f.l.Leave(ps[1].ID) // side B now has 4
	f.must(f.l.SetSide(ps[0].ID, 1))
	if r.Side[ps[0]] != 1 || r.Humans() != [2]int{4, 5} {
		t.Fatalf("after move %v", r)
	}
	if err := f.l.SetSide(ps[2].ID, 1); !errors.Is(err, ErrSideFull) {
		t.Fatalf("B is full again: %v", err)
	}
	// a smaller size is refused while a side holds more
	small := "war_5"
	big := "war_15"
	f.must(f.l.Set(ps[0].ID, Settings{Mode: &big}))
	if r.Map != "shoro_15" {
		t.Fatalf("map after size change %s", r.Map)
	}
	for range 7 {
		p := f.hello("y")
		f.must(f.l.Join(p.ID, r.ID))
	}
	if err := f.l.Set(ps[0].ID, Settings{Mode: &small}); !errors.Is(err, ErrTooMany) {
		t.Fatalf("shrink: %v", err)
	}
}

func TestOwnerTransfer(t *testing.T) {
	f := newFixture(t)
	a, b, c := f.hello("a"), f.hello("b"), f.hello("c")
	r := f.room(a, "war_5")
	f.must(f.l.Join(c.ID, r.ID)) // c joined before b
	f.must(f.l.Join(b.ID, r.ID))
	if err := f.l.Kick(b.ID, c.ID); !errors.Is(err, ErrNotOwner) {
		t.Fatalf("kick by a member: %v", err)
	}
	f.l.Leave(a.ID)
	if r.Owner != c {
		t.Fatalf("owner %s, want c (earliest joined)", r.Owner.Name)
	}
	// owner removed after a disconnect: the next one takes over
	f.l.Disconnect(c.ID)
	f.now = f.now.Add(DefaultGrace - time.Second)
	f.l.Tick()
	if r.Owner != c {
		t.Fatal("removed before the grace")
	}
	f.now = f.now.Add(2 * time.Second)
	f.l.Tick()
	if r.Owner != b || c.Room != nil {
		t.Fatalf("after grace: owner %s", r.Owner.Name)
	}
	// kick
	d := f.hello("d")
	f.must(f.l.Join(d.ID, r.ID))
	f.l.Flush()
	f.must(f.l.Kick(b.ID, d.ID))
	if d.Room != nil || len(r.Members) != 1 {
		t.Fatalf("kick: %v", r)
	}
	if e := last(f.msgs(d.ID), "error"); e == nil || e["code"] != "kicked" {
		t.Fatalf("kicked player told %v", e)
	}
}

func TestOwnerOnlyStart(t *testing.T) {
	f := newFixture(t)
	a, b := f.hello("a"), f.hello("b")
	r := f.room(a, "war_5")
	f.must(f.l.Join(b.ID, r.ID))
	if _, err := f.l.Start(b.ID); !errors.Is(err, ErrNotOwner) {
		t.Fatalf("member start: %v", err)
	}
	req, err := f.l.Start(a.ID)
	f.must(err)
	if req.Mode != "war_5" || req.MapDir != "maps/kirinuma_5" || req.Teams[a.ID] != 0 || req.Teams[b.ID] != 1 || req.Styles[a.ID] != "guardian" {
		t.Fatalf("req %+v", req)
	}
	if _, err := f.l.Start(a.ID); !errors.Is(err, ErrBusy) {
		t.Fatalf("double start: %v", err)
	}
	// a refused start lets the room wait again and tells the owner
	f.l.Flush()
	f.l.Started(req, "", errors.New("ports"))
	if r.State != Waiting {
		t.Fatal(r.State)
	}
	if e := last(f.msgs(a.ID), "error"); e == nil || e["code"] != "start" {
		t.Fatalf("owner told %v", e)
	}
	// settings are owner-only too
	fill := false
	if err := f.l.Set(b.ID, Settings{Fill: &fill}); !errors.Is(err, ErrNotOwner) {
		t.Fatalf("member set: %v", err)
	}
}

func TestBotFill(t *testing.T) {
	f := newFixture(t)
	a, b, c := f.hello("a"), f.hello("b"), f.hello("c")
	r := f.room(a, "war_50")
	f.must(f.l.Join(b.ID, r.ID))
	f.must(f.l.Join(c.ID, r.ID))
	if got := f.l.bots(r); got != [2]int{48, 49} {
		t.Fatalf("bots shown %v", got)
	}
	f.l.Disconnect(c.ID) // offline members are not sent: their seat is a bot
	req, err := f.l.Start(a.ID)
	f.must(err)
	if len(req.Teams) != 2 {
		t.Fatalf("teams %v", req.Teams)
	}
	f.l.Started(req, "8310-1-x.1", nil)
	if r.State != Battle || r.Bots != [2]int{49, 49} {
		t.Fatalf("battle %v bots %v", r.State, r.Bots)
	}
	if l := f.l.List(a)[0]; l.Bots != [2]int{49, 49} || l.Humans != [2]int{1, 1} || l.State != Battle { // the battle's players (c waits)
		t.Fatalf("list %+v", l)
	}
	// fill off: both sides must be full
	f.l.WarOver("8310-1-x.1", 0, true)
	off, five := false, "war_5"
	f.must(f.l.Set(a.ID, Settings{Fill: &off, Mode: &five}))
	if got := f.l.bots(r); got != [2]int{} {
		t.Fatalf("bots with fill off %v", got)
	}
	if _, err := f.l.Start(a.ID); !errors.Is(err, ErrNeedFull) {
		t.Fatalf("start with fill off: %v", err)
	}
}

func TestReturnAfterBattle(t *testing.T) {
	f := newFixture(t)
	a, b := f.hello("a"), f.hello("b")
	r := f.room(a, "war_5")
	f.must(f.l.Join(b.ID, r.ID))
	f.must(f.l.SetSide(b.ID, 0))
	f.must(f.l.SetSide(a.ID, 1))
	req, _ := f.l.Start(a.ID)
	f.l.Started(req, "m.1", nil)
	f.l.Sortie(b.ID, json.RawMessage(`{"t":"sortie","ticket":"T"}`))
	if err := f.l.SetSide(b.ID, 1); !errors.Is(err, ErrBusy) {
		t.Fatalf("side change in battle: %v", err)
	}
	late := f.hello("late")
	f.must(f.l.Join(late.ID, r.ID))
	if v := f.l.RoomView(r, late); v.Battle != nil || !v.Sides[r.Side[late]].Players[len(v.Sides[r.Side[late]].Players)-1].Wait {
		t.Fatalf("late joiner view %+v", v)
	}
	f.l.WarOver("other.1", 0, true) // another room's battle
	if r.State != Battle {
		t.Fatal("ended by another war")
	}
	f.l.Flush()
	f.l.WarOver("m.1", 1, true)
	if r.State != Waiting || r.Side[a] != 1 || r.Side[b] != 0 || b.Sortie != nil || r.Last != "前の戦い: 陣営B の勝利" {
		t.Fatalf("after battle %v last %q", r, r.Last)
	}
	if v := last(f.msgs(b.ID), "room"); v["state"] != Waiting || v["battle"] != nil {
		t.Fatalf("b's room after battle %v", v)
	}
	// ready to start again, the late joiner included
	req2, err := f.l.Start(a.ID)
	f.must(err)
	if len(req2.Teams) != 3 {
		t.Fatalf("second battle teams %v", req2.Teams)
	}
}

func TestReconnect(t *testing.T) {
	f := newFixture(t)
	a, b := f.hello("a"), f.hello("b")
	r := f.room(a, "war_5")
	f.must(f.l.Join(b.ID, r.ID))
	f.must(f.l.SetStyle(b.ID, "ranger"))
	req, _ := f.l.Start(a.ID)
	f.l.Started(req, "m.1", nil)
	f.l.Sortie(b.ID, json.RawMessage(`{"t":"sortie","ticket":"T"}`))
	f.l.Flush()
	f.l.Disconnect(b.ID)
	f.now = f.now.Add(10 * time.Minute) // a long battle: kept while it runs
	f.l.Tick()
	if b.Room != r {
		t.Fatal("removed during the battle")
	}
	// a reload: the same token is the same player, side and the battle to rejoin
	p := f.l.Hello(b.Token, "")
	ms := f.msgs(b.ID)
	if p != b || !b.Online || r.Side[b] != 1 {
		t.Fatalf("hello came back as %+v", p)
	}
	if w := last(ms, "welcome"); w["id"] != b.ID || w["style"] != "ranger" {
		t.Fatalf("welcome %v", w)
	}
	v := last(ms, "room")
	if bt, _ := v["battle"].(map[string]any); bt == nil || bt["ticket"] != "T" {
		t.Fatalf("room on reconnect %v", v)
	}
	// the list shows the rejoin too
	if l := f.l.List(b); !l[0].Rejoin {
		t.Fatalf("list %+v", l)
	}
	// an unknown token is a new player
	if q := f.l.Hello("nope", "c"); q == b || q.Token == b.Token {
		t.Fatal("unknown token reused a player")
	}
	// after the battle an offline member stays BattleGrace, then goes
	f.l.Disconnect(b.ID)
	f.l.WarOver("m.1", -1, true)
	f.now = f.now.Add(DefaultBattle - time.Second)
	f.l.Tick()
	if b.Room != r {
		t.Fatal("removed before the battle grace")
	}
	f.now = f.now.Add(2 * time.Second)
	f.l.Tick()
	if b.Room != nil {
		t.Fatal("kept after the battle grace")
	}
}

func TestChatAndNames(t *testing.T) {
	f := newFixture(t)
	a := f.hello("  とても長い名前でございますのでございます  ")
	if n := []rune(a.Name); len(n) != MaxNameRunes {
		t.Fatalf("name %q", a.Name)
	}
	if err := f.l.Chat(a.ID, "hi"); !errors.Is(err, ErrNotIn) {
		t.Fatalf("chat outside a room: %v", err)
	}
	f.room(a, "war_5")
	f.l.Flush()
	f.must(f.l.Chat(a.ID, "よろしく\x00"))
	if c := last(f.msgs(a.ID), "chat"); c["text"] != "よろしく" {
		t.Fatalf("chat %v", c)
	}
	if err := f.l.Chat(a.ID, "again"); !errors.Is(err, ErrTooFast) {
		t.Fatalf("flood: %v", err)
	}
	f.l.Rename(a.ID, " 新しい名前 ")
	if a.Name != "新しい名前" {
		t.Fatalf("rename %q", a.Name)
	}
	if err := f.l.SetStyle(a.ID, "nope"); !errors.Is(err, ErrBadStyle) {
		t.Fatalf("style: %v", err)
	}
}

// TestRoomViewHidesEnemyStyles: a member sees its own side's styles (its
// team composition) and only the other side's names and count, never their
// styles — in the message every member gets.
func TestRoomViewHidesEnemyStyles(t *testing.T) {
	f := newFixture(t)
	a, b, c := f.hello("あ"), f.hello("い"), f.hello("う")
	r := f.room(a, "war_5")
	f.must(f.l.Join(b.ID, r.ID)) // side 1
	f.must(f.l.Join(c.ID, r.ID)) // side 0
	f.must(f.l.SetStyle(a.ID, "ranger"))
	f.must(f.l.SetStyle(b.ID, "ranger"))
	f.l.Flush()
	f.must(f.l.SetStyle(c.ID, "guardian"))
	for _, p := range []*Player{a, b, c} {
		view := last(f.msgs(p.ID), "room")
		if view == nil {
			f.l.touch(r)
			view = last(f.msgs(p.ID), "room")
		}
		mine := r.Side[p]
		sides := view["sides"].([]any)
		for t := range 2 {
			players := sides[t].(map[string]any)["players"].([]any)
			if len(players) == 0 {
				continue
			}
			for _, q := range players {
				st, has := q.(map[string]any)["style"]
				if t == mine && (!has || st == "") {
					t2 := q.(map[string]any)["name"]
					f.t.Fatalf("%s: own side member %v without a style", p.Name, t2)
				}
				if t != mine && has {
					f.t.Fatalf("%s: the other side's member %v carries style %v", p.Name, q.(map[string]any)["name"], st)
				}
			}
		}
	}
}

// TestLeaveWarSeats: a member leaving its battle (「戦場を離れる」), leaving
// the room, being kicked or going to another room gives its seat to a bot
// once; the room shows the battle's seats as players + bots = per; one
// that left cannot ask for 「戦いに戻る」.
func TestLeaveWarSeats(t *testing.T) {
	f := newFixture(t)
	a, b, c, d := f.hello("a"), f.hello("b"), f.hello("c"), f.hello("d")
	r := f.room(a, "war_5")
	for _, p := range []*Player{b, c, d} {
		f.must(f.l.Join(p.ID, r.ID))
	}
	req, err := f.l.Start(a.ID)
	f.must(err)
	f.l.Started(req, "m.1", nil)
	f.l.Sortie(a.ID, json.RawMessage(`{"t":"sortie","ticket":"T"}`))
	if got := f.l.bots(r); got != [2]int{3, 3} {
		t.Fatalf("bots %v", got)
	}
	f.must(f.l.LeaveWar(a.ID))
	f.must(f.l.LeaveWar(a.ID)) // twice: one seat
	if _, _, ok := f.l.RejoinReq(a.ID); ok || a.Sortie != nil || a.Room != r {
		t.Fatalf("a after leaving its battle: rejoin %v room %v", ok, a.Room)
	}
	if v := f.l.RoomView(r, a); v.Rejoin || v.Battle != nil {
		t.Fatalf("a's view %+v", v)
	}
	other, err := f.l.Create(b.ID, "別", "war_5", "", true, 0) // b goes to another room
	f.must(err)
	f.l.Kick(a.ID, c.ID)
	f.l.Leave(d.ID)
	f.l.Leave(d.ID)
	got := f.l.TakeLeft()
	want := []LeftSeat{{"m.1", a.ID}, {"m.1", b.ID}, {"m.1", c.ID}, {"m.1", d.ID}}
	if len(got) != len(want) {
		t.Fatalf("left %v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("left %v", got)
		}
	}
	if len(f.l.TakeLeft()) != 0 {
		t.Fatal("left twice")
	}
	if b.Room != other || slices.Contains(r.Members, b) || len(r.Members) != 1 {
		t.Fatalf("b in %v, room %v", b.Room, r)
	}
	if got := f.l.bots(r); got != [2]int{5, 5} {
		t.Fatalf("bots after all left %v", got)
	}
	// after the war nobody's seat is given up any more
	f.l.WarOver("m.1", 0, true)
	f.l.Leave(a.ID)
	if left := f.l.TakeLeft(); len(left) != 0 {
		t.Fatalf("left after the war %v", left)
	}
}
