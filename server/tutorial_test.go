package main

import (
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"ryoiki/combat"
	"ryoiki/data"
	"ryoiki/mapdata"
	"ryoiki/sim"
	"ryoiki/war"
)

// tutRig is a tutorial match with one human (ranger) and recorded bot
// calls and exits.
type tutRig struct {
	g     *Game
	cp    *capture
	c     *Client
	seq   uint32
	mu    sync.Mutex
	fills [][2]int
	exits int
}

func newTutorial(t *testing.T) *tutRig {
	t.Helper()
	m, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	def := m.Maps["tutorial_1"]
	if def == nil || !def.Tutorial || def.Enabled || def.ModeID != "war_5" {
		t.Fatalf("tutorial map entry %+v", def)
	}
	r, err := m.Rules("war_5")
	if err != nil {
		t.Fatal(err)
	}
	p, err := m.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	mp, err := mapdata.Load("../maps/tutorial_1", def, p)
	if err != nil {
		t.Fatal(err)
	}
	pts, err := tutorialPoints("../maps/tutorial_1")
	if err != nil {
		t.Fatal(err)
	}
	g := NewGame(m, r, mp)
	g.MapID = "tutorial_1"
	cp := &capture{dgrams: map[uint32][][]byte{}, json: map[uint32][]map[string]any{}, keep: true, size: mp.World.Size}
	g.sendDgram = func(c *Client, b []byte) {}
	g.sendJSON = func(c *Client, p []byte) {
		var v map[string]any
		if err := json.Unmarshal(p, &v); err != nil {
			t.Fatalf("bad json %s: %v", p, err)
		}
		cp.json[c.ID] = append(cp.json[c.ID], v)
	}
	g.EnableTutorial(pts)
	rig := &tutRig{g: g, cp: cp}
	g.tut.exit = func(int) { rig.exits++ }
	g.tut.fill = func(team, n int) error {
		rig.mu.Lock()
		rig.fills = append(rig.fills, [2]int{team, n})
		rig.mu.Unlock()
		return nil
	}
	x, z := g.tut.at("start")
	rig.c = addTestClient(t, g, 0, "ranger", x, z)
	stepUntil(t, g, 60, func() bool { return g.tut.stepAt != 0 })
	return rig
}

func (r *tutRig) e() *entity { return r.g.ents[r.c.ID] }

func (r *tutRig) step() string { return r.g.tut.step().id }

// input applies one input record of the player (buttons, yaw) and a tick.
func (r *tutRig) input(btn uint16, yaw float32) {
	r.seq++
	r.c.pushInputs([]sim.InputRec{{Seq: r.seq, Buttons: btn, Yaw: yaw}})
	r.g.step()
}

func (r *tutRig) idle(n int) {
	for i := 0; i < n; i++ {
		r.input(0, r.e().body.Yaw)
	}
}

func (r *tutRig) placeAt(name string, dx, dz float64) {
	x, z := r.g.tut.at(name)
	place(r.g, r.c.ID, x+dx, z+dz)
}

// want waits up to n ticks (empty inputs) for the step id.
func (r *tutRig) want(t *testing.T, id string, n int) {
	t.Helper()
	for i := 0; i < n && r.step() != id; i++ {
		r.idle(1)
	}
	if r.step() != id {
		t.Fatalf("step %q, want %q (have %d, sub %q)", r.step(), id, r.g.tut.have, r.g.tut.sub)
	}
}

func (r *tutRig) lastTut() map[string]any { return r.cp.last(r.c.ID, "tut") }

func (r *tutRig) ev(ev combat.Event) {
	r.g.tutEvent(&ev)
	r.idle(1)
}

func TestTutorialStartsHeldWar(t *testing.T) {
	r := newTutorial(t)
	w := r.g.lobby.war
	if w.Phase != war.Active || !w.Hold || !w.NoTerritory {
		t.Fatalf("war %v hold %v noTerr %v", w.Phase, w.Hold, w.NoTerritory)
	}
	m := r.lastTut()
	if m == nil || m["step"] != "move" || m["ch"].(float64) != 1 || len(m["chs"].([]any)) != 5 || m["target"] == nil || m["show"] != true {
		t.Fatalf("first tut message %v", m)
	}
	if !strings.Contains(m["text"].(string), "光の柱") {
		t.Fatalf("text %q", m["text"])
	}
	// the held war never times out and the territory never drains
	r.idle(30 * 20)
	if w.Phase != war.Active || w.Gauge != [2]int64{w.Full(), w.Full()} {
		t.Fatalf("held war after 20 s: %v %v", w.Phase, w.Gauge)
	}
	if r.g.ents[r.c.ID].actor.Team != 0 {
		t.Fatal("the player is not on team A")
	}
}

// Every step, completed the way the player completes it (body states, real
// requests and scripted casts) or from synthetic combat events, to the win.
func TestTutorialEveryStep(t *testing.T) {
	r := newTutorial(t)
	g, tt := r.g, r.g.tut
	p := r.e()

	// --- chapter 1
	r.placeAt("move", 0, 0)
	r.want(t, "look", 3)
	if r.lastTut()["cleared"] != "move" {
		t.Fatalf("cleared %v", r.lastTut()["cleared"])
	}
	for i := 0; i < 25 && r.step() == "look"; i++ {
		r.input(0, float32(math.Mod(0.3*float64(i), 2*math.Pi)-math.Pi))
	}
	r.want(t, "jump", 1)
	r.input(sim.BtnJump, p.body.Yaw)
	r.want(t, "hop", 10)
	r.placeAt("hop", 0, 0)
	r.want(t, "step", 2)
	r.input(sim.BtnStepL, p.body.Yaw)
	r.want(t, "crouch", 3)
	for i := 0; i < 30 && r.step() == "crouch"; i++ { // held (a step in progress first ends)
		r.input(sim.BtnCrouch, p.body.Yaw)
	}
	r.want(t, "plateau", 1)
	r.placeAt("plateau", 0, 0)
	r.want(t, "bridge", 2)
	r.placeAt("bridge", 0, 0)
	r.want(t, "aim", 2)

	// --- chapter 2: two training dummies for the whole chapter
	d0, d1 := tt.roles["dummy:0"], tt.roles["dummy:1"]
	if d0 == nil || d1 == nil || d0.actor.Kind != combat.KindDummy || d0.actor.Team != 1 {
		t.Fatalf("dummies %v", tt.roles)
	}
	r.ev(combat.Event{Kind: combat.EvHit, Src: p.id, Dst: d0.id, Skill: "basic_bow", Amount: 50})
	if r.step() != "aim" || r.lastTut()["count"].([]any)[0].(float64) != 1 {
		t.Fatalf("after one basic hit: %s %v", r.step(), r.lastTut()["count"])
	}
	r.ev(combat.Event{Kind: combat.EvHit, Src: p.id, Dst: d1.id, Skill: "basic_bow", Amount: 50})
	r.want(t, "skills", 1)
	for _, sk := range []string{"arrow_arc", "arrow_arc", "fire_arrow", "basic_bow"} {
		r.ev(combat.Event{Kind: combat.EvHit, Src: p.id, Dst: d0.id, Skill: sk, Amount: 50})
	}
	if r.step() != "skills" || tt.have != 2 {
		t.Fatalf("2 different skills: %s %d", r.step(), tt.have)
	}
	r.ev(combat.Event{Kind: combat.EvHit, Src: p.id, Dst: d1.id, Skill: "slow_arrow", Amount: 50})
	r.want(t, "pw", 1)
	p.actor.Pw = p.actor.MaxPw / 4
	r.idle(1)
	if !tt.pwLow || r.lastTut()["sub"] == nil {
		t.Fatalf("pw low: %v %v", tt.pwLow, r.lastTut())
	}
	p.actor.Pw = p.actor.MaxPw
	r.want(t, "dodge", 2)

	// dodge: a cast that hits does not count; two that miss do
	caster := tt.roles["caster"]
	if caster == nil || caster.actor.Team != 1 || caster.style != "stormcaller" {
		t.Fatalf("caster %v", caster)
	}
	r.placeAt("yard", 0, 0)
	stepUntil(t, g, 30*5, func() bool { return len(tt.watch) > 0 })
	r.ev(combat.Event{Kind: combat.EvHit, Src: caster.id, Dst: p.id, Skill: "thunder_push", Amount: 10})
	stepUntil(t, g, 30*3, func() bool { return len(tt.watch) == 0 })
	if tt.have != 0 {
		t.Fatalf("a hit counted as a dodge: %d", tt.have)
	}
	side := 1.0
	for i := 0; i < 30*20 && r.step() == "dodge"; i++ {
		if len(tt.watch) > 0 && tt.watch[0].until-g.nowMs > 600 && !tt.watch[0].hit {
			// the warning is up: walk out of it
			r.placeAt("yard", 0, 7*side)
			side = -side
			for len(tt.watch) > 0 {
				r.idle(1)
			}
			continue
		}
		r.idle(1)
	}
	r.want(t, "status", 1)
	r.ev(combat.Event{Kind: combat.EvStatusOn, Status: "snare", Src: p.id, Dst: d1.id})

	// --- chapter 3: moved to the field; the dummies are gone
	r.want(t, "wall", 1)
	if g.ents[d0.id] != nil || g.ents[caster.id] != nil {
		t.Fatal("chapter 2's actors are still on the field")
	}
	if x, z := tt.at("field"); math.Hypot(p.actor.X-x, p.actor.Z-z) > 1 {
		t.Fatalf("not moved to the field: %.1f %.1f", p.actor.X, p.actor.Z)
	}
	// the wall, for real: the archer shoots at us, the braced guardian in between stops the arrows
	r.placeAt("behind", 0, 0)
	for i := 0; i < 30*15 && r.step() == "wall"; i++ {
		r.idle(1)
	}
	r.want(t, "barrage", 1)
	// the barrage, for real: step out of each circle while it is up
	spots := [][2]float64{{0, 0}, {8, -12}}
	k := 0
	for i := 0; i < 30*25 && r.step() == "barrage"; i++ {
		if len(tt.watch) > 0 {
			k = 1 - k
			r.placeAt("behind", spots[k][0], spots[k][1])
			for len(tt.watch) > 0 {
				r.idle(1)
			}
			continue
		}
		r.idle(1)
	}
	r.want(t, "mark", 1)
	marked := tt.roles["marked"]
	r.idle(2)
	if marked == nil || marked.actor.Status("mark", g.nowMs) == nil || tt.roles["soldier:0"].actor.Status("mark", g.nowMs) != nil {
		t.Fatal("the marked enemy has no 印 (or the others have)")
	}
	r.ev(combat.Event{Kind: combat.EvKill, Src: tt.roles["soldier:0"].id, Dst: tt.roles["soldier:0"].id})
	if r.step() != "mark" {
		t.Fatal("killing an unmarked enemy completed the mark step")
	}
	r.ev(combat.Event{Kind: combat.EvKill, Src: p.id, Dst: marked.id})
	r.want(t, "front", 1)
	if m := r.lastTut(); m["show"] == true || m["target"] == nil {
		t.Fatalf("the front step draws its target: %v", m)
	}
	if len(tt.stepActs) != 4 {
		t.Fatalf("front: %d actors, want 4", len(tt.stepActs))
	}
	r.placeAt("front", 0, 0)
	r.want(t, "gauge", 2)

	// --- chapter 4: back home
	if x, z := tt.at("home"); math.Hypot(p.actor.X-x, p.actor.Z-z) > 1 {
		t.Fatalf("not moved home: %.1f %.1f", p.actor.X, p.actor.Z)
	}
	scout := tt.roles["scout"]
	w := g.lobby.war
	// the kill as the tick's events carry it: the scout's death drains the enemy gauge (handleEvents)
	g.handleEvents([]combat.Event{{Kind: combat.EvKill, Src: p.id, Dst: scout.id}}, g.nowMs)
	r.idle(1)
	r.want(t, "mine", 1)
	r.placeAt("vein", 0, 2)
	p.mined += 2
	r.want(t, "build", 2)
	if p.econ.Held < 45 {
		t.Fatalf("practice crystals: %d", p.econ.Held)
	}
	tx, tz := tt.at("tower")
	r.placeAt("tower", -3, 0)
	g.Request(request{c: r.c, kind: "build", req: "b1", typ: "territory_tower", x: tx, z: tz})
	r.want(t, "horse", 3)
	if w.Gauge[1] >= w.Full() {
		t.Fatalf("the scout's death did not drain the enemy gauge: %v", w.Gauge)
	}
	// the horse, for real: the mount cast, then ride to the light
	r.input(sim.BtnMount, p.body.Yaw)
	for i := 0; i < 30*4 && !p.body.Mounted; i++ {
		r.idle(1)
	}
	if !p.body.Mounted {
		t.Fatal("not mounted")
	}
	r.placeAt("ride", 0, 0)
	r.want(t, "summon", 2)
	r.placeAt("summon", 0, 0)
	p.body.Dismount()
	p.actor.Mounted = false
	r.idle(10)
	g.Request(request{c: r.c, kind: "summon", req: "s1", item: "cavalier"})
	r.want(t, "unsummon", 3)
	g.Request(request{c: r.c, kind: "unsummon", req: "s2"})
	r.want(t, "item", 30*6)
	if p.actor.HP*100 > p.actor.MaxHP*46 {
		t.Fatalf("the item step did not lower HP: %d/%d", p.actor.HP, p.actor.MaxHP)
	}
	r.idle(30)
	g.Request(request{c: r.c, kind: "item", seq: 1, item: "bread"})
	r.want(t, "final", 3)

	// --- chapter 5: the final fight
	if w.Hold || !w.NoTerritory || w.Gauge[1] != w.DeathMilli()*9/2 || w.Gauge[0] != w.Full() {
		t.Fatalf("final war: hold %v gauges %v", w.Hold, w.Gauge)
	}
	if len(tt.stepActs)+len(tt.chActs) != 0 {
		t.Fatal("scripted actors in the final fight")
	}
	for end := time.Now().Add(3 * time.Second); ; time.Sleep(5 * time.Millisecond) { // the bots are asked for off the game goroutine
		r.mu.Lock()
		n := len(r.fills)
		r.mu.Unlock()
		if n == 2 || time.Now().After(end) {
			break
		}
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.fills[0] != [2]int{1, 5} || r.fills[1] != [2]int{0, 4} {
		t.Fatalf("bots asked for %v", r.fills)
	}
	for i := 0; i < 5; i++ {
		w.AddDeath(1)
	}
	stepUntil(t, g, 5, func() bool { return w.Phase == war.Resolution })
	r.idle(1)
	if w.Result.Winner != 0 || !tt.done || !tt.final.won {
		t.Fatalf("end: %+v done %v won %v", w.Result, tt.done, tt.final.won)
	}
	if m := r.lastTut(); m["done"] != true || m["step"] != "end" || m["cleared"] != "final" {
		t.Fatalf("end message %v", m)
	}
	// Resolution ends: without a lobby nothing exits
	stepUntil(t, g, 30*20, func() bool { return w.Phase == war.Queue })
	r.idle(90)
	if r.exits != 0 {
		t.Fatal("a direct tutorial exited")
	}
}

func TestTutorialSkipGotoQuit(t *testing.T) {
	r := newTutorial(t)
	g := r.g
	s := NewServer(ServerConfig{Version: g.m.Version, Map: "tutorial_1", Mode: "war_5", Game: g})
	// another client's op is not heard
	other := NewClient(&fakeConn{}, "x")
	t.Cleanup(other.Stop)
	other.ID = r.c.ID + 999
	frame(s, other, `{"t":"tut","op":"skip"}`)
	r.idle(2)
	if r.step() != "move" {
		t.Fatalf("another client skipped: %s", r.step())
	}
	frame(s, r.c, `{"t":"tut","op":"skip"}`)
	r.want(t, "look", 2)
	frame(s, r.c, `{"t":"tut","op":"goto","ch":3}`)
	r.want(t, "wall", 2)
	if g.tut.roles["guardian"] == nil || g.tut.roles["archer"] == nil {
		t.Fatal("goto 3: no guardian and archer")
	}
	frame(s, r.c, `{"t":"tut","op":"goto","ch":9}`)
	r.idle(2)
	if r.step() != "wall" {
		t.Fatal("goto a chapter that does not exist")
	}
	frame(s, r.c, `{"t":"tut","op":"goto","ch":2}`)
	r.want(t, "aim", 2)
	if g.tut.roles["guardian"] != nil || g.tut.roles["dummy:0"] == nil {
		t.Fatal("goto 2 kept chapter 3's actors or has no dummies")
	}
	frame(s, r.c, `{"t":"tut","op":"quit"}`)
	r.idle(2)
	w := g.lobby.war
	if w.Phase != war.Resolution || w.Result.Reason != "quit" || !g.tut.quit {
		t.Fatalf("quit: %v %+v", w.Phase, w.Result)
	}
	if m := r.lastTut(); m["quit"] != true || m["done"] == true {
		t.Fatalf("quit message %v", m)
	}
	if wm := r.cp.last(r.c.ID, "war"); wm == nil || wm["phase"] != "resolution" {
		t.Fatalf("no resolution war message after quit: %v", wm)
	}
	if len(g.tut.chActs)+len(g.tut.stepActs) != 0 {
		t.Fatal("scripted actors left after quit")
	}
	stepUntil(t, g, 30*3, func() bool { return w.Phase == war.Queue })
	// a lobby-linked tutorial match exits once its war is over
	g.link = newLobbyLink("http://127.0.0.1:1/internal/match/m1")
	r.idle(30 * 3)
	if r.exits != 1 {
		t.Fatalf("exits %d", r.exits)
	}
}

// The lobby's fill call to a tutorial match starts no bots (the director
// does, for the final fight).
func TestTutorialFillHold(t *testing.T) {
	g, _ := newTestGame(t)
	s := NewServer(ServerConfig{Version: g.m.Version, Map: "twin_river_5", Mode: "war_5", Game: g})
	f := newBotFiller(s, &botData{})
	f.hold = true
	req := httptest.NewRequest(http.MethodPost, "/internal/fill", strings.NewReader(`{"team":1,"n":5}`))
	req.RemoteAddr = "127.0.0.1:5000"
	rec := httptest.NewRecorder()
	f.handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent || len(f.bots[1]) != 0 {
		t.Fatalf("hold fill: %d, %d bots", rec.Code, len(f.bots[1]))
	}
}

// A player gone for good ends the tutorial (its held war would run on forever).
func TestTutorialPlayerGone(t *testing.T) {
	r := newTutorial(t)
	g := r.g
	g.RemoveClient(r.c)
	stepUntil(t, g, 30*(tutGoneMs/1000+5), func() bool { return g.lobby.war.Phase == war.Resolution })
	if !g.tut.quit || g.lobby.war.Result.Reason != "quit" {
		t.Fatalf("gone: quit %v %+v", g.tut.quit, g.lobby.war.Result)
	}
}
