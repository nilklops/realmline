package main

import (
	"encoding/json"
	"fmt"
	"log"
	"math"
	"os"
	"path/filepath"
	"strings"

	"ryoiki/combat"
	"ryoiki/sim"
	"ryoiki/war"
)

// The tutorial director.
//
// A match server whose map's master entry says tutorial runs it
// (Game.EnableTutorial). One human plays it. The director lives on the game
// goroutine:
//   - warStep calls tutWarHook right after it reads the phase: the first
//     human's arrival starts the war at once (War.ForceActive, held: no clock,
//     no territory drain), so startWar runs as for any war;
//   - step calls tutTick after warStep: the current step's scripted actions
//     and its completion check, the safety HP floor, the C→S ops, the `tut`
//     message;
//   - applyInput (tutInput), handleEvents (tutEvent) and runRequest
//     (tutBuilt, tutItem) report what the player did.
//
// Scripted actors are entities without a session (like the practice
// dummies): training dummies, or infantry of a style whose casts the
// director makes. They belong to a step or a chapter and are removed when it
// ends. The final fight uses the match's own fill bots (botFiller), started
// by the director; the sortie's fill call is answered without bots
// (botFiller.hold).

// tutorialBotDifficulty is the skill level of the final fight's bots
// (devbot Config.Difficulty, 0..1) unless -dev-bot-difficulty sets one.
const tutorialBotDifficulty = 0.35

// tutGoneMs: a tutorial whose player is away this long ends (a reload within it rejoins).
const tutGoneMs = 90_000

// tutStep is one step of a chapter.
type tutStep struct {
	id     string
	text   string
	need   int    // > 1: the counter shown (have / need)
	target string // a point of tutorial.json to walk to ("" none)
	radius float64
	hide   bool // the target is not drawn (the front step: read the minimap)
	enter  func(g *Game, t *tutorial, now int64)
	tick   func(g *Game, t *tutorial, now int64) bool // true: done
}

type tutChapter struct {
	title string
	start string // the point the player is moved to when the chapter starts far from it
	steps []tutStep
}

// tutCast is a scripted cast whose landing the director watches (dodge,
// barrage): dodged when the window ends without a hit on the player.
type tutCast struct {
	src   uint32
	skill string
	until int64
	hit   bool
}

type tutOp struct {
	id uint32 // the sender's client ID: only the tutorial's player is heard
	op string
	ch int
}

// tutMsg is S→C `tut`.
type tutMsg struct {
	T       string      `json:"t"`
	Ch      int         `json:"ch"` // 1-based chapter
	Chs     []string    `json:"chs"`
	Step    string      `json:"step"`
	Idx     int         `json:"idx"` // 0-based step in the chapter
	N       int         `json:"n"`   // steps in the chapter
	Text    string      `json:"text"`
	Sub     string      `json:"sub,omitempty"`
	Count   *[2]int     `json:"count,omitempty"`
	Target  *[3]float64 `json:"target,omitempty"`
	Show    bool        `json:"show,omitempty"`
	Cleared string      `json:"cleared,omitempty"` // the step just completed (the panel's できた)
	Done    bool        `json:"done,omitempty"`    // the tutorial is complete
	Quit    bool        `json:"quit,omitempty"`    // the player left it
}

type tutorial struct {
	pts      map[string][][2]float64
	chapters []tutChapter

	player  *entity
	started bool
	ch, idx int
	stepAt  int64
	cleared string

	// the step's state
	have      int
	seen      map[string]bool
	yawSum    float64
	lastYaw   float32
	haveYaw   bool
	jumped    bool
	pwLow     bool
	minedAt   int
	built     bool
	usedItem  bool
	nextCast  int64
	watch     []tutCast
	sub       string
	stepActs  []*entity
	chActs    []*entity
	chActsFor int // the chapter chActs belong to (-1 none)
	roles     map[string]*entity

	final struct {
		on      bool
		botsReq bool
		won     bool
	}
	done, quit bool
	ending     bool  // Resolution reached (the end message went out)
	exitAt     int64 // lobby-linked: the process exits then (the pool drops it)
	exited     bool
	goneAt     int64 // when the player was last seen leaving (0: here)
	exit       func(code int)
	fill       func(team, n int) error // the final fight's bots (botFiller.fill); nil: none
	ops        []tutOp                 // under Game.mu
	sent       string
}

// tutorialPoints reads maps/<id>/tutorial.json.
func tutorialPoints(mapDir string) (map[string][][2]float64, error) {
	b, err := os.ReadFile(filepath.Join(mapDir, "tutorial.json"))
	if err != nil {
		return nil, err
	}
	var raw struct {
		Points map[string]json.RawMessage `json:"points"`
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		return nil, fmt.Errorf("tutorial.json: %w", err)
	}
	out := map[string][][2]float64{}
	for k, v := range raw.Points {
		var one [2]float64
		if json.Unmarshal(v, &one) == nil {
			out[k] = [][2]float64{one}
			continue
		}
		var many [][2]float64
		if err := json.Unmarshal(v, &many); err != nil {
			return nil, fmt.Errorf("tutorial.json point %q: %w", k, err)
		}
		out[k] = many
	}
	for _, ch := range tutorialScript() {
		for _, need := range append([]string{ch.start}, stepPoints(ch)...) {
			if len(out[need]) == 0 {
				return nil, fmt.Errorf("tutorial.json: no point %q", need)
			}
		}
	}
	return out, nil
}

func stepPoints(ch tutChapter) []string {
	var out []string
	for _, s := range ch.steps {
		if s.target != "" {
			out = append(out, s.target)
		}
	}
	return out
}

// EnableTutorial turns the director on (call before Run): pts are the map's
// tutorial points. The war starts when the first human joins.
func (g *Game) EnableTutorial(pts map[string][][2]float64) {
	g.tut = &tutorial{pts: pts, chapters: tutorialScript(), chActsFor: -1, exit: os.Exit}
	g.mu.Lock()
	g.lobby.pubLocked = false
	g.mu.Unlock()
}

// tutorialOp queues a C→S `tut` op (session goroutine).
func (g *Game) tutorialOp(id uint32, op string, ch int) {
	if g.tut == nil {
		return
	}
	g.mu.Lock()
	if len(g.tut.ops) < 8 {
		g.tut.ops = append(g.tut.ops, tutOp{id, op, ch})
	}
	g.mu.Unlock()
}

func (t *tutorial) at(name string) (x, z float64) {
	p := t.pts[name][0]
	return p[0], p[1]
}

func (t *tutorial) step() *tutStep { return &t.chapters[t.ch].steps[t.idx] }

// human reports a joined human's character (not a bot, not scripted).
func human(e *entity) bool { return e.c != nil && !e.c.Bot && e.isPlayer() }

// tutWarHook (warStep, after it read the phase): the tutorial's war starts
// when the human is on the field.
// The C→S ops run here too, so a quit's end of the war is a phase change
// warStep sees (the result, the lobby report).
func (g *Game) tutWarHook(now int64) {
	t := g.tut
	w := g.lobby.war
	if t == nil || w == nil {
		return
	}
	g.mu.Lock()
	ops := t.ops
	t.ops = nil
	g.mu.Unlock()
	if !t.started && t.player != nil && w.Phase == war.Queue {
		t.started = true
		w.ForceActive(now)
		w.Hold, w.NoTerritory = true, true
		log.Printf("tutorial: %s starts", t.player.name)
		return
	}
	if t.stepAt == 0 {
		return
	}
	for _, o := range ops {
		g.tutApply(o, now)
	}
}

// tutJoined: a character joined (applyJoinsLeaves) or came back (rebind).
func (g *Game) tutJoined(e *entity) {
	t := g.tut
	if t == nil || !human(e) {
		return
	}
	if t.player == nil {
		t.player = e
	}
	if t.player == e {
		t.sent = "" // the state goes out again at the end of the tick
	}
}

// tutInput sees the player's input record before it is applied.
func (g *Game) tutInput(e *entity, r *sim.InputRec) {
	t := g.tut
	if t == nil || e != t.player {
		return
	}
	if r.Buttons&sim.BtnJump != 0 && e.body.PrevButtons&sim.BtnJump == 0 && e.body.OnGround {
		t.jumped = true
	}
	if t.haveYaw {
		d := float64(r.Yaw - t.lastYaw)
		d = math.Mod(d+3*math.Pi, 2*math.Pi) - math.Pi
		t.yawSum += math.Abs(d)
	}
	t.lastYaw, t.haveYaw = r.Yaw, true
}

// tutEvent sees every combat event of the tick.
func (g *Game) tutEvent(ev *combat.Event) {
	t := g.tut
	if t == nil || t.player == nil || !t.started || t.done {
		return
	}
	p := t.player.id
	st := t.step()
	switch ev.Kind {
	case combat.EvHit:
		for i := range t.watch {
			if t.watch[i].src == ev.Src && ev.Dst == p && ev.Skill == t.watch[i].skill {
				t.watch[i].hit = true
			}
		}
		switch st.id {
		case "aim":
			if ev.Src == p && t.isRole(ev.Dst, "dummy") && strings.HasPrefix(ev.Skill, "basic_") {
				t.have++
			}
		case "skills":
			if ev.Src == p && t.isRole(ev.Dst, "dummy") && !strings.HasPrefix(ev.Skill, "basic_") && !t.seen[ev.Skill] {
				t.seen[ev.Skill] = true
				t.have++
			}
		case "wall":
			if a, gd := t.roles["archer"], t.roles["guardian"]; a != nil && gd != nil && ev.Src == a.id && ev.Dst == gd.id && t.behindGuard() {
				t.have++
			}
		}
	case combat.EvStatusOn:
		if st.id == "status" && ev.Status == "snare" && ev.Src == p && t.isRole(ev.Dst, "dummy") {
			t.have = 1
		}
	case combat.EvKill:
		if (st.id == "mark" && t.roles["marked"] != nil && ev.Dst == t.roles["marked"].id) ||
			(st.id == "gauge" && t.roles["scout"] != nil && ev.Dst == t.roles["scout"].id) {
			t.have = 1
		}
	}
}

// tutBuilt / tutItem: an accepted request of the player.
func (g *Game) tutBuilt(e *entity, typ string) {
	if t := g.tut; t != nil && e == t.player && typ == "territory_tower" {
		t.built = true
	}
}

func (g *Game) tutItem(e *entity) {
	if t := g.tut; t != nil && e == t.player {
		t.usedItem = true
	}
}

func (t *tutorial) isRole(id uint32, role string) bool {
	for k, e := range t.roles {
		if e.id == id && (k == role || strings.HasPrefix(k, role+":")) {
			return true
		}
	}
	return false
}

// behindGuard: the player stands within 6 m of the guardian, on its back side.
func (t *tutorial) behindGuard() bool {
	gd, p := t.roles["guardian"], t.player
	if gd == nil || p == nil {
		return false
	}
	dx, dz := p.actor.X-gd.actor.X, p.actor.Z-gd.actor.Z
	if math.Hypot(dx, dz) > 6 {
		return false
	}
	fx, fz := -math.Sin(gd.actor.Yaw), -math.Cos(gd.actor.Yaw) // facing (three.js yaw)
	return dx*fx+dz*fz < -0.5
}

// tutTick: once per tick after warStep.
func (g *Game) tutTick(now int64) {
	t := g.tut
	if t == nil {
		return
	}
	w := g.lobby.war
	if t.exitAt > 0 && now >= t.exitAt {
		log.Printf("tutorial: over; the match exits")
		t.exitAt, t.exited = 0, true
		t.exit(0)
		return
	}
	if !t.started || t.player == nil || w == nil {
		return
	}
	// a player gone for good (the tab closed): the tutorial ends, so its held war does not run on forever
	if t.player.online() && g.ents[t.player.id] == t.player {
		t.goneAt = 0
	} else if t.goneAt == 0 {
		t.goneAt = now
	} else if !t.done && now-t.goneAt > tutGoneMs {
		log.Printf("tutorial: the player left")
		t.goneAt = now // once per tutGoneMs at most; the war hook ends it next tick
		g.mu.Lock()
		t.ops = append(t.ops, tutOp{id: t.player.id, op: "quit"})
		g.mu.Unlock()
	}
	if w.Phase == war.Queue && t.ending {
		// Resolution is over: a lobby-linked match ends here (the next tutorial gets a fresh process)
		if g.link != nil && t.exitAt == 0 && !t.exited {
			t.exitAt = now + 300 // the Queue report and war message go out first; the pool must not reuse this process
		}
		return
	}
	if w.Phase == war.Active && t.stepAt == 0 && !t.done {
		g.tutEnter(now)
	}
	if w.Phase == war.Resolution && !t.ending {
		t.ending = true
		if !t.quit {
			t.final.won = w.Result.Winner == 0
			t.cleared = "final"
			t.done = true
		}
		g.tutClear()
	}
	if !t.done && w.Phase == war.Active {
		g.tutSafety()
		if st := t.step(); st.tick != nil && st.tick(g, t, now) {
			g.tutNext(now)
		}
	}
	g.tutSend()
}

// tutSafety: before the final fight the player cannot fall.
func (g *Game) tutSafety() {
	t := g.tut
	a := t.player.actor
	if t.final.on || a.Dead {
		return
	}
	if floor := a.MaxHP / 4; a.HP < floor {
		a.HP = floor
	}
}

// tutApply runs one C→S op.
func (g *Game) tutApply(o tutOp, now int64) {
	t := g.tut
	w := g.lobby.war
	if t.player == nil || o.id != t.player.id {
		return
	}
	switch o.op {
	case "skip":
		if !t.done && w.Phase == war.Active && !t.final.on {
			log.Printf("tutorial: step %s skipped", t.step().id)
			g.tutNext(now)
		}
	case "goto":
		if t.done || w.Phase != war.Active || o.ch < 1 || o.ch > len(t.chapters) || t.final.on {
			return
		}
		g.tutClear()
		t.ch, t.idx = o.ch-1, 0
		t.cleared = ""
		g.tutEnter(now)
	case "quit":
		if t.done {
			return
		}
		log.Printf("tutorial: quit at %s", t.step().id)
		t.quit, t.done = true, true
		g.tutClear()
		if w.Phase == war.Active {
			w.Finish(now, war.Result{Winner: -1, Reason: "quit"})
			w.PhaseUntilMs = now + 1500
		}
	}
}

// tutNext: the current step is complete; the next one starts.
func (g *Game) tutNext(now int64) {
	t := g.tut
	t.cleared = t.step().id
	g.tutClearStep()
	t.idx++
	if t.idx >= len(t.chapters[t.ch].steps) {
		t.idx = 0
		t.ch++
		if t.ch >= len(t.chapters) { // never: the final step ends with the war
			t.ch, t.idx, t.done = len(t.chapters)-1, len(t.chapters[len(t.chapters)-1].steps)-1, true
			return
		}
	}
	g.tutEnter(now)
}

// tutEnter starts the current step (and its chapter's things).
func (g *Game) tutEnter(now int64) {
	t := g.tut
	t.stepAt = now
	t.have, t.seen, t.yawSum, t.haveYaw, t.jumped, t.pwLow, t.built, t.usedItem = 0, map[string]bool{}, 0, false, false, false, false, false
	t.watch, t.sub, t.nextCast = nil, "", now+1500
	t.minedAt = t.player.mined
	if t.roles == nil {
		t.roles = map[string]*entity{}
	}
	ch := &t.chapters[t.ch]
	if t.chActsFor != t.ch {
		g.tutClear()
		t.chActsFor = t.ch
		if t.idx == 0 {
			if x, z := t.at(ch.start); math.Hypot(t.player.actor.X-x, t.player.actor.Z-z) > 15 {
				g.tutMove(t.player, x, z, now)
			}
		}
	}
	if st := t.step(); st.enter != nil {
		st.enter(g, t, now)
	}
	log.Printf("tutorial: %d-%d %s", t.ch+1, t.idx+1, t.step().id)
}

// tutMove puts e at (x, z) on the ground, facing the map's middle line (east
// for team A), on foot.
func (g *Game) tutMove(e *entity, x, z float64, now int64) {
	g.horseOff(e, now, "action")
	g.endSummon(now, e, nil)
	fx := 1.0
	if e.actor.Team == 1 {
		fx = -1
	}
	g.placeBody(e, x, z, fx, 0)
	g.broadcast(spawnMsg{T: "spawn", ID: e.id, Pos: [3]float64{e.actor.X, e.actor.Y, e.actor.Z}})
}

// tutSpawn places a scripted actor: kind infantry (a style, a loadout the
// director casts) or a training dummy; facing (fx, fz); hp > 0 sets its HP.
func (g *Game) tutSpawn(role, name string, team int, dummy bool, style string, loadout []string, x, z, fx, fz float64, hp int, chapter bool) *entity {
	t := g.tut
	g.nextDummyID++
	e := &entity{id: g.nextDummyID, name: name, style: style, homeX: x, homeZ: z}
	kind := combat.KindInfantry
	if dummy {
		kind, e.style = combat.KindDummy, ""
	}
	e.actor = &combat.Actor{ID: e.id, Team: uint8(team), Kind: kind, Loadout: loadout}
	if !dummy {
		e.actor.Style = g.m.Styles[style]
	}
	if hp > 0 {
		e.actor.MaxHP, e.actor.HP = hp, hp
	}
	g.placeBody(e, x, z, fx, fz)
	g.insert(e)
	g.eng.Add(e.actor)
	g.broadcast(g.playerMsg(e))
	t.roles[role] = e
	if chapter {
		t.chActs = append(t.chActs, e)
	} else {
		t.stepActs = append(t.stepActs, e)
	}
	return e
}

func (g *Game) tutRemove(e *entity) {
	if g.ents[e.id] != e {
		return
	}
	g.remove(e)
	g.broadcast(leftMsg{T: "left", ID: e.id})
}

// tutClearStep removes the step's actors; tutClear the chapter's too.
func (g *Game) tutClearStep() {
	t := g.tut
	for _, e := range t.stepActs {
		g.tutRemove(e)
		for k, r := range t.roles {
			if r == e {
				delete(t.roles, k)
			}
		}
	}
	t.stepActs, t.watch = nil, nil
}

func (g *Game) tutClear() {
	t := g.tut
	g.tutClearStep()
	for _, e := range t.chActs {
		g.tutRemove(e)
	}
	t.chActs, t.chActsFor = nil, -1
	t.roles = map[string]*entity{}
}

// face is the yaw-free facing of a at b (unit dx, dz).
func face(ax, az, bx, bz float64) (float64, float64) {
	dx, dz := bx-ax, bz-az
	l := math.Hypot(dx, dz)
	if l == 0 {
		return 1, 0
	}
	return dx / l, dz / l
}

// tutCastAt makes scripted actor e cast skill at actor dst (its feet for a
// ground skill, its chest for a shot). Pw is topped up first.
func (g *Game) tutCastAt(e *entity, skill string, dst *combat.Actor, now int64) bool {
	a := e.actor
	if a.Dead || dst == nil || dst.Dead {
		return false
	}
	a.Pw = a.MaxPw
	dx, dy, dz := dst.X-a.X, (dst.Y+1.0)-(a.Y+g.m.Tuning.CastOriginH), dst.Z-a.Z
	yaw := math.Atan2(-dx, -dz)
	aim := combat.Aim{Yaw: yaw, Pitch: math.Atan2(dy, math.Hypot(dx, dz)), GX: dst.X, GZ: dst.Z}
	e.body.Yaw = float32(yaw)
	a.Yaw = yaw
	return g.cast(e, skill, aim, now, 0, 0)
}

// tutSend sends the `tut` message when it changed.
func (g *Game) tutSend() {
	t := g.tut
	p := t.player
	if p == nil || !p.online() {
		return
	}
	m := tutMsg{T: "tut", Ch: t.ch + 1, Idx: t.idx, N: len(t.chapters[t.ch].steps), Cleared: t.cleared, Done: t.done && !t.quit, Quit: t.quit}
	for _, c := range t.chapters {
		m.Chs = append(m.Chs, c.title)
	}
	st := t.step()
	m.Step, m.Text, m.Sub = st.id, st.text, t.sub
	if t.done && !t.quit {
		m.Step, m.Text = "end", "チュートリアル完了です。おつかれさまでした！"
		if !t.final.won {
			m.Text = "チュートリアルはここまでです。もう一度ためすときは、ロビーの「チュートリアル」から始められます。"
		}
		m.Sub = ""
	}
	if st.need > 1 && !t.done {
		m.Count = &[2]int{min(t.have, st.need), st.need}
	}
	if st.target != "" && !t.done {
		x, z := t.at(st.target)
		y := float64(surfaceY(g.mp.World, float32(x), float32(z)))
		m.Target, m.Show = &[3]float64{x, y, z}, !st.hide
	}
	b := mustJSON(m)
	if string(b) == t.sent {
		return
	}
	t.sent = string(b)
	g.send(p, m)
}

// near: the player is within r (horizontal) of point name.
func (t *tutorial) near(name string, r float64) bool {
	x, z := t.at(name)
	a := t.player.actor
	return !a.Dead && math.Hypot(a.X-x, a.Z-z) <= r
}

// watchDodges updates the dodge watches; returns the dodges completed now.
func (t *tutorial) watchDodges(now int64) int {
	n := 0
	keep := t.watch[:0]
	for _, c := range t.watch {
		if now < c.until {
			keep = append(keep, c)
			continue
		}
		if !c.hit {
			n++
		}
	}
	t.watch = keep
	return n
}

// castWindow is how long a cast of skill takes to land, plus a margin.
func (g *Game) castWindow(skill string) int64 {
	sk := g.eng.SkillDef(skill)
	if sk == nil {
		return 1000
	}
	return int64(sk.StartupMs+sk.ActiveMs+sk.LandMs) + 400
}

// --- the script ------------------------------------------------------------

func reach(name string, r float64) func(*Game, *tutorial, int64) bool {
	return func(g *Game, t *tutorial, now int64) bool { return t.near(name, r) }
}

// scripted casts every period ms at the player from role, within rng m;
// done after need dodges.
func dodges(role, skill string, period int64, need int) func(*Game, *tutorial, int64) bool {
	return func(g *Game, t *tutorial, now int64) bool {
		t.have += t.watchDodges(now)
		if t.have >= need {
			return true
		}
		src := t.roles[role]
		if src == nil || now < t.nextCast || len(t.watch) > 0 {
			return false
		}
		t.nextCast = now + period
		sk := g.eng.SkillDef(skill)
		a, p := src.actor, t.player.actor
		if sk == nil || math.Hypot(a.X-p.X, a.Z-p.Z) > sk.RangeM-0.5 {
			t.sub = "敵から遠すぎます。光の近くに戻りましょう。"
			return false
		}
		t.sub = ""
		if g.tutCastAt(src, skill, p, now) {
			t.watch = append(t.watch, tutCast{src: src.id, skill: skill, until: now + g.castWindow(skill)})
		}
		return false
	}
}

func tutorialScript() []tutChapter {
	return []tutChapter{
		{title: "基本の動き", start: "start", steps: []tutStep{
			{id: "move", text: "W・A・S・D で歩きます。光の柱まで歩きましょう。", target: "move", radius: 3, tick: reach("move", 3)},
			{id: "look", text: "マウスで、まわりを見わたせます（画面をクリックすると、マウスで見回せます。Esc で戻ります）。ぐるりと見回してみましょう。",
				tick: func(g *Game, t *tutorial, now int64) bool { return t.yawSum >= 1.5*math.Pi }},
			{id: "jump", text: "Space でジャンプします。一度とんでみましょう。",
				tick: func(g *Game, t *tutorial, now int64) bool { return t.jumped && !t.player.body.OnGround }},
			{id: "hop", text: "腰までの段（1.25 m まで）は、歩いてぶつかるだけで自動で乗れます。段の上の光まで歩きましょう。", target: "hop", radius: 3,
				tick: func(g *Game, t *tutorial, now int64) bool {
					x, z := t.at("hop")
					return t.near("hop", 3) && float64(t.player.body.Y) >= float64(g.mp.World.HeightAt(float32(x), float32(z)))-0.4
				}},
			{id: "step", text: "Q か E で、横へすばやく跳びます（ステップ）。敵の技をよけるときに使います。",
				tick: func(g *Game, t *tutorial, now int64) bool { return t.player.body.Stepping() }},
			{id: "crouch", text: "C を押している間、しゃがみます。しゃがんでみましょう。",
				tick: func(g *Game, t *tutorial, now int64) bool { return t.player.body.Crouch }},
			{id: "plateau", text: "高い台地には、崖ではなく坂から上ります。坂を上って、台地の上の光まで行きましょう。", target: "plateau", radius: 3.5,
				tick: func(g *Game, t *tutorial, now int64) bool {
					x, z := t.at("plateau")
					return t.near("plateau", 3.5) && float64(t.player.body.Y) >= float64(g.mp.World.HeightAt(float32(x), float32(z)))-0.6
				}},
			{id: "bridge", text: "谷には橋がかかっています。Shift を押している間は、全力で走れます（スタミナを使います）。橋を渡って、向こう岸の光まで行きましょう。", target: "bridge", radius: 3.5, tick: reach("bridge", 3.5)},
		}},
		{title: "戦い方", start: "yard", steps: []tutStep{
			{id: "aim", text: "画面の真ん中の印が狙いです。的に合わせて、左クリックで通常攻撃（1）を 2 回当てましょう。", need: 2,
				enter: func(g *Game, t *tutorial, now int64) {
					for i, p := range t.pts["dummies"] {
						fx, fz := face(p[0], p[1], t.pts["yard"][0][0], t.pts["yard"][0][1])
						g.tutSpawn(fmt.Sprintf("dummy:%d", i), "的", 1, true, "", nil, p[0], p[1], fx, fz, 0, true)
					}
				},
				tick: func(g *Game, t *tutorial, now int64) bool { return t.have >= 2 }},
			{id: "skills", text: "2〜8 のキーで技を選び、左クリックで出します。ちがう技を 3 つ、的に当てましょう。", need: 3,
				tick: func(g *Game, t *tutorial, now int64) bool { return t.have >= 3 }},
			{id: "pw", text: "技を出すと、下の青いゲージ（Pw）が減ります。続けて技を出して、Pw を半分より下まで使いましょう。",
				tick: func(g *Game, t *tutorial, now int64) bool {
					a := t.player.actor
					if !t.pwLow && a.Pw*2 < a.MaxPw {
						t.pwLow = true
						log.Printf("tutorial: pw down to %d/%d", a.Pw, a.MaxPw)
						t.sub = "Pw は時間で戻ります。8 割まで戻るのを待ちましょう。"
					}
					if t.pwLow && a.Pw*10 >= a.MaxPw*8 {
						log.Printf("tutorial: pw back to %d/%d", a.Pw, a.MaxPw)
						return true
					}
					return false
				}},
			{id: "dodge", text: "敵の技が来る場所には、赤い印が出ます。印が出たら、歩くか Q・E で外へよけましょう。", need: 2,
				enter: func(g *Game, t *tutorial, now int64) {
					x, z := t.at("caster")
					fx, fz := face(x, z, t.pts["yard"][0][0], t.pts["yard"][0][1])
					e := g.tutSpawn("caster", "敵の雷術士", 1, false, "stormcaller", []string{"thunder_push"}, x, z, fx, fz, 0, false)
					e.actor.DmgOut, e.actor.DmgIn = 0.2, 0.05
				},
				tick: dodges("caster", "thunder_push", 3500, 2)},
			{id: "status", text: "技には「状態」がつくものがあります。崩れ＝少し動けない。縛り＝その場から動けない。冷え＝3 つで縛り。印＝味方の攻撃が強くなる。絡め矢（6）を的に当てて、縛りをつけましょう。",
				tick: func(g *Game, t *tutorial, now int64) bool { return t.have >= 1 }},
		}},
		{title: "大軍の中で", start: "field", steps: []tutStep{
			{id: "wall", text: "盾衛士の「盾構え」は、正面から来る矢や弾を止めます。味方の盾衛士のうしろに立って、敵の矢をやりすごしましょう。", need: 3,
				target: "behind", radius: 2,
				enter: func(g *Game, t *tutorial, now int64) {
					gx, gz := t.at("guardian")
					ax, az := t.at("archer")
					fx, fz := face(gx, gz, ax, az)
					gd := g.tutSpawn("guardian", "味方の盾衛士", 0, false, "guardian", []string{"guard_stance"}, gx, gz, fx, fz, 0, false)
					gd.actor.DmgIn = 0.05
					ar := g.tutSpawn("archer", "敵の弓兵", 1, false, "ranger", []string{"basic_bow"}, ax, az, -fx, -fz, 0, false)
					ar.actor.DmgOut, ar.actor.DmgIn = 0.2, 0.05
				},
				tick: func(g *Game, t *tutorial, now int64) bool {
					gd, ar := t.roles["guardian"], t.roles["archer"]
					if gd == nil || ar == nil {
						return false
					}
					if gd.actor.Status("brace", now) == nil && gd.actor.State == combat.Idle {
						gd.actor.Pw = gd.actor.MaxPw
						g.cast(gd, "guard_stance", combat.Aim{Yaw: gd.actor.Yaw}, now, 0, 0)
					}
					if now >= t.nextCast {
						t.nextCast = now + 1400
						g.tutCastAt(ar, "basic_bow", t.player.actor, now)
					}
					if t.behindGuard() {
						t.sub = ""
					} else {
						t.sub = "盾衛士のすぐうしろ（光のところ）に立ちましょう。"
					}
					return t.have >= 3
				}},
			{id: "barrage", text: "大きな赤い円は「砲撃」です。少し遅れて上から落ちます。盾では止まりません。円の外へ走ってにげましょう。", need: 2,
				enter: func(g *Game, t *tutorial, now int64) {
					x, z := t.at("barrager")
					fx, fz := face(x, z, t.pts["field"][0][0], t.pts["field"][0][1])
					e := g.tutSpawn("barrager", "敵の火術士", 1, false, "pyromancer", []string{"fire_burst"}, x, z, fx, fz, 0, false)
					e.actor.DmgOut, e.actor.DmgIn = 0.2, 0.05
				},
				tick: dodges("barrager", "fire_burst", 4500, 2)},
			{id: "mark", text: "頭の上に「印」のついた敵は、みんなで狙う目標です。印のついた敵を倒しましょう（遠矢（8）でも印をつけられます）。",
				enter: func(g *Game, t *tutorial, now int64) {
					fx, fz := face(0, 0, -1, 0)
					for i, p := range t.pts["marked"] {
						role := fmt.Sprintf("soldier:%d", i)
						if i == 1 {
							role = "marked"
						}
						e := g.tutSpawn(role, "敵の兵", 1, false, "vanguard", nil, p[0], p[1], fx, fz, 900, false)
						e.actor.DmgOut = 0.01
					}
				},
				tick: func(g *Game, t *tutorial, now int64) bool {
					if m := t.roles["marked"]; m != nil && !m.actor.Dead && m.actor.Status("mark", now) == nil {
						g.eng.ApplyStatus(now, m.actor, "mark", 0)
					}
					return t.have >= 1
				}},
			{id: "front", text: "ミニマップ（M で大きく）の交差した剣は、いま戦いが起きている場所です。剣のしるしへ向かいましょう。",
				target: "front", radius: 12, hide: true,
				enter: func(g *Game, t *tutorial, now int64) {
					al, en := t.pts["front_allies"], t.pts["front_enemies"]
					for i := range al {
						fx, fz := face(al[i][0], al[i][1], en[i][0], en[i][1])
						a := g.tutSpawn(fmt.Sprintf("ally:%d", i), "味方の弓兵", 0, false, "ranger", []string{"basic_bow"}, al[i][0], al[i][1], fx, fz, 0, false)
						b := g.tutSpawn(fmt.Sprintf("foe:%d", i), "敵の兵", 1, false, "pyromancer", []string{"basic_magic"}, en[i][0], en[i][1], -fx, -fz, 0, false)
						a.actor.DmgIn, b.actor.DmgIn, b.actor.DmgOut = 0.02, 0.02, 0.02
					}
				},
				tick: func(g *Game, t *tutorial, now int64) bool {
					if now >= t.nextCast {
						t.nextCast = now + 1200
						for i := 0; i < 2; i++ {
							a, b := t.roles[fmt.Sprintf("ally:%d", i)], t.roles[fmt.Sprintf("foe:%d", i)]
							if a != nil && b != nil {
								g.tutCastAt(a, "basic_bow", b.actor, now)
								g.tutCastAt(b, "basic_magic", a.actor, now)
								a.actor.HP, b.actor.HP = a.actor.MaxHP, b.actor.MaxHP
							}
						}
					}
					return t.near("front", 12)
				}},
		}},
		{title: "戦争の勝ち方", start: "home", steps: []tutStep{
			{id: "gauge", text: "画面の上の 2 本のゲージは、両軍の「戦力」です。先に 0 になった方が負けです。敵が倒れると、敵の戦力が減ります。敵の斥候を倒しましょう。",
				enter: func(g *Game, t *tutorial, now int64) {
					x, z := t.at("scout")
					e := g.tutSpawn("scout", "敵の斥候", 1, false, "infiltrator", nil, x, z, -1, 0, 700, false)
					e.actor.DmgOut = 0.01
				},
				tick: func(g *Game, t *tutorial, now int64) bool { return t.have >= 1 }},
			{id: "mine", text: "結晶の鉱脈のそばで X を押すと、しゃがんで結晶を掘ります。結晶を 2 つ掘りましょう。", need: 2, target: "vein", radius: 4,
				tick: func(g *Game, t *tutorial, now int64) bool {
					t.have = t.player.mined - t.minedAt
					return t.have >= 2
				}},
			{id: "build", text: "結晶で建物を建てます。B で建築を開き、1 の「領域塔」を選んで、光の近くに置きましょう。建つと自軍の領地（地面の色）が広がり、敵の戦力が時間で減ります。",
				target: "tower", radius: 6,
				enter: func(g *Game, t *tutorial, now int64) {
					if p := t.player.econ; p != nil && p.Held < 45 {
						p.Held = 45 // practice crystals for the tower and the summon
					}
				},
				tick: func(g *Game, t *tutorial, now int64) bool { return t.built }},
			{id: "horse", text: "R で馬を呼びます。乗ったら W で走ります。馬に乗って、光まで行きましょう（降りるときも R）。", target: "ride", radius: 5,
				tick: func(g *Game, t *tutorial, now int64) bool { return t.player.body.Mounted && t.near("ride", 5) }},
			{id: "summon", text: "本拠地の近くで T を押すと、結晶で「召喚」できます。T で霊騎兵を呼びましょう。", target: "summon", radius: 20,
				enter: func(g *Game, t *tutorial, now int64) {
					if p := t.player.econ; p != nil && p.Held < 30 {
						p.Held = 30
					}
				},
				tick: func(g *Game, t *tutorial, now int64) bool { return t.player.summon != nil }},
			{id: "unsummon", text: "もう一度 T を押すと、召喚が解けます。もとの姿に戻りましょう。",
				tick: func(g *Game, t *tutorial, now int64) bool { return t.player.summon == nil }},
			{id: "item", text: "F で HP、G で Pw の回復品を使います。HP が減っています。F で回復しましょう。",
				enter: func(g *Game, t *tutorial, now int64) {
					if a := t.player.actor; !a.Dead && a.HP*100 > a.MaxHP*45 {
						a.HP = a.MaxHP * 45 / 100
					}
				},
				tick: func(g *Game, t *tutorial, now int64) bool { return t.usedItem }},
		}},
		{title: "しあげの戦い", start: "final", steps: []tutStep{
			{id: "final", text: "仲間 4 人と、敵 5 人の戦いです。敵の戦力ゲージを 0 にすれば勝ちです。仲間といっしょに戦いましょう。",
				enter: func(g *Game, t *tutorial, now int64) { g.tutFinal(now) },
				tick: func(g *Game, t *tutorial, now int64) bool {
					for _, e := range g.order {
						if e.c != nil && e.c.Bot && e.actor.Team == 1 {
							e.actor.DmgOut, e.actor.DmgIn = 0.5, 1.5
						}
					}
					return false // the war's end finishes it (tutTick)
				}},
		}},
	}
}

// tutFinal starts the final fight: no scripted actors, the gauges set (ours
// full, theirs 4.5 deaths), the clock running for 8 minutes, the bots in.
func (g *Game) tutFinal(now int64) {
	t := g.tut
	w := g.lobby.war
	g.tutClear()
	t.final.on = true
	w.Hold = false
	w.PhaseUntilMs = now + 8*60*1000
	w.SetGauge(0, w.Full())
	w.SetGauge(1, w.DeathMilli()*9/2)
	a := t.player.actor
	if !a.Dead {
		a.HP, a.Pw = a.MaxHP, a.MaxPw
	}
	g.broadcastWar()
	if t.fill != nil && !t.final.botsReq {
		t.final.botsReq = true
		fill := t.fill
		go func() {
			for _, j := range [][2]int{{1, 5}, {0, 4}} {
				if err := fill(j[0], j[1]); err != nil {
					log.Printf("tutorial: bots of team %d: %v", j[0], err)
				}
			}
		}()
	}
}
