package main

import (
	"encoding/json"
	"fmt"
	"log"
	"math"
	"os"
	"path/filepath"

	"ryoiki/combat"
	"ryoiki/war"
)

// The practice range director.
//
// A match server whose map's master entry says range runs it
// (Game.EnableRange). One human plays it: any style at any time (range
// loadouts: every crafted skill, no build-point budget), training dummies
// from the map's range.json, a damage meter and a few helpers. Like the
// tutorial it lives on the game goroutine: the human's arrival starts the
// war at once, held (no clock, no territory), and nobody else ever joins
// (the botFiller holds the sortie's fill call). Leaving ends the war with a
// short Resolution; the client skips the result screen.

const (
	rangeDummyHP      = 30000 // every dummy's HP pool
	rangeRegenMs      = 5000  // a dummy is back to full this long after its last damage
	rangeMeterMs      = 10000 // the DPS window
	rangeCastExtraMs  = 3000  // a cast's target window: startup + active + land + this
	rangeWalkPauseMs  = 600   // the walker stands this long at each end
	rangeSendEveryMs  = 250   // the range message at most this often
	rangeGoneMs       = tutGoneMs
	rangeResolutionMs = 500
)

// rangeDummySpec is one dummy of range.json.
type rangeDummySpec struct {
	Name  string      `json:"name"`
	Kind  string      `json:"kind"` // stand, walk, brace
	Group string      `json:"group,omitempty"`
	At    [2]float64  `json:"at"`
	To    *[2]float64 `json:"to,omitempty"` // walk: the other end
	Speed float64     `json:"speed,omitempty"`
	Face  *[2]float64 `json:"face,omitempty"` // the point it faces (default: west)
	HP    int         `json:"hp,omitempty"`
}

// rangeSpec is maps/<id>/range.json.
type rangeSpec struct {
	Start   [2]float64       `json:"start"`
	Dummies []rangeDummySpec `json:"dummies"`
}

// loadRangeSpec reads and checks maps/<id>/range.json.
func loadRangeSpec(mapDir string) (*rangeSpec, error) {
	b, err := os.ReadFile(filepath.Join(mapDir, "range.json"))
	if err != nil {
		return nil, err
	}
	var s rangeSpec
	if err := json.Unmarshal(b, &s); err != nil {
		return nil, fmt.Errorf("range.json: %w", err)
	}
	if len(s.Dummies) == 0 {
		return nil, fmt.Errorf("range.json: no dummies")
	}
	for i, d := range s.Dummies {
		switch d.Kind {
		case "stand", "brace":
		case "walk":
			if d.To == nil || d.Speed <= 0 {
				return nil, fmt.Errorf("range.json: dummy %d (%s): a walker needs to and speed", i, d.Name)
			}
		default:
			return nil, fmt.Errorf("range.json: dummy %d (%s): unknown kind %q", i, d.Name, d.Kind)
		}
	}
	return &s, nil
}

// patrol is where a walker from a to b and back at speed m/s (pausing
// pauseMs at each end) is t ms after it set off, and the way it faces.
func patrol(a, b [2]float64, speed float64, pauseMs, t int64) (x, z, fx, fz float64) {
	dx, dz := b[0]-a[0], b[1]-a[1]
	l := math.Hypot(dx, dz)
	if l == 0 || speed <= 0 {
		return a[0], a[1], 1, 0
	}
	ux, uz := dx/l, dz/l
	leg := int64(l / speed * 1000)
	cycle := 2 * (leg + pauseMs)
	u := t % cycle
	if u < 0 {
		u += cycle
	}
	switch {
	case u < leg: // a → b
		f := float64(u) / float64(leg)
		return a[0] + dx*f, a[1] + dz*f, ux, uz
	case u < leg+pauseMs: // at b
		return b[0], b[1], ux, uz
	case u < 2*leg+pauseMs: // b → a
		f := float64(u-leg-pauseMs) / float64(leg)
		return b[0] - dx*f, b[1] - dz*f, -ux, -uz
	default: // at a
		return a[0], a[1], -ux, -uz
	}
}

// rangeMeter is the damage meter (pure): the player's damage on the dummies.
type rangeMeter struct {
	total, hits int
	first       int64 // the first hit's time (0: none yet)
	recent      []rangeDmg
	cast        struct {
		skill string
		until int64
		seen  map[uint32]bool
	}
	last        string // the last cast's skill
	lastTargets int
	best        int
}

type rangeDmg struct {
	at     int64
	amount int
}

// Reset clears the meter.
func (m *rangeMeter) Reset() { *m = rangeMeter{} }

// Cast: the player cast skill at now; its hits until now+windowMs count as
// its targets.
func (m *rangeMeter) Cast(now int64, skill string, windowMs int64) {
	m.cast.skill, m.cast.until, m.cast.seen = skill, now+windowMs, map[uint32]bool{}
	m.last, m.lastTargets = skill, 0
}

// Hit: amount of damage on dummy dst by skill at now; tick: a status tick
// (damage, not a hit).
func (m *rangeMeter) Hit(now int64, dst uint32, amount int, skill string, tick bool) {
	if amount < 0 {
		amount = 0
	}
	if m.first == 0 {
		m.first = now
	}
	m.total += amount
	if !tick {
		m.hits++
	}
	m.recent = append(m.recent, rangeDmg{now, amount})
	if !tick && m.cast.seen != nil && skill == m.cast.skill && now <= m.cast.until && !m.cast.seen[dst] {
		m.cast.seen[dst] = true
		m.lastTargets = len(m.cast.seen)
		m.best = max(m.best, m.lastTargets)
	}
}

// DPS is the damage of the last rangeMeterMs over that window (over the time
// since the first hit when that is shorter, at least a second).
func (m *rangeMeter) DPS(now int64) float64 {
	k := 0
	for k < len(m.recent) && m.recent[k].at <= now-rangeMeterMs {
		k++
	}
	m.recent = m.recent[k:]
	if m.first == 0 {
		return 0
	}
	sum := 0
	for _, d := range m.recent {
		sum += d.amount
	}
	span := min(int64(rangeMeterMs), max(now-m.first, 1000))
	return float64(sum) * 1000 / float64(span)
}

type rangeDummy struct {
	spec    rangeDummySpec
	e       *entity
	lastHit int64
	walkT0  int64
}

type rangeOp struct {
	id uint32
	op string
	on bool
}

// rangeMsg is S→C `range`.
type rangeMsg struct {
	T     string        `json:"t"`
	Style string        `json:"style"`
	Pw    bool          `json:"pw"`
	Meter rangeMeterMsg `json:"meter"`
	Quit  bool          `json:"quit,omitempty"`
}

type rangeMeterMsg struct {
	Total   int    `json:"total"`
	DPS     int    `json:"dps"`
	Hits    int    `json:"hits"`
	Last    string `json:"last,omitempty"`
	Targets int    `json:"targets"`
	Best    int    `json:"best"`
}

type practiceRange struct {
	spec    *rangeSpec
	player  *entity
	started bool
	dummies []*rangeDummy
	pw      bool // Pw kept full
	meter   rangeMeter

	quit   bool
	ending bool
	exitAt int64
	exited bool
	goneAt int64
	exit   func(code int)
	ops    []rangeOp // under Game.mu
	sent   string
	sentAt int64
}

// EnableRange turns the range director on (call before Run).
func (g *Game) EnableRange(spec *rangeSpec) {
	g.rng = &practiceRange{spec: spec, exit: os.Exit}
	g.mu.Lock()
	g.lobby.pubLocked = false
	g.mu.Unlock()
}

// rangeOp queues a C→S `range` op (session goroutine).
func (g *Game) rangeOp(id uint32, op string, on bool) {
	if g.rng == nil {
		return
	}
	g.mu.Lock()
	if len(g.rng.ops) < 8 {
		g.rng.ops = append(g.rng.ops, rangeOp{id, op, on})
	}
	g.mu.Unlock()
}

// rangeWarHook (warStep, after it read the phase): the war starts when the
// human is on the field; the ops run here (a quit is a phase change warStep sees).
func (g *Game) rangeWarHook(now int64) {
	r := g.rng
	w := g.lobby.war
	if r == nil || w == nil {
		return
	}
	g.mu.Lock()
	ops := r.ops
	r.ops = nil
	g.mu.Unlock()
	if !r.started && r.player != nil && w.Phase == war.Queue {
		r.started = true
		w.ForceActive(now)
		w.Hold, w.NoTerritory = true, true
		g.rangePlace(now)
		log.Printf("range: %s starts", r.player.name)
		return
	}
	for _, o := range ops {
		g.rangeApply(o, now)
	}
}

// rangeJoined: a character joined or came back.
func (g *Game) rangeJoined(e *entity) {
	r := g.rng
	if r == nil || !human(e) {
		return
	}
	if r.player == nil {
		r.player = e
	}
	if r.player == e {
		r.sent = ""
	}
}

// rangeCast: the player's cast of skill was accepted.
func (g *Game) rangeCast(e *entity, skill string, now int64) {
	r := g.rng
	if r == nil || e != r.player {
		return
	}
	win := int64(rangeCastExtraMs)
	if sk := g.eng.SkillDef(skill); sk != nil {
		win += int64(sk.StartupMs + sk.ActiveMs + sk.LandMs + sk.HitCount*sk.HitIntervalMs)
	}
	r.meter.Cast(now, skill, win)
}

// rangeEvent sees every combat event of the tick.
func (g *Game) rangeEvent(ev *combat.Event, now int64) {
	r := g.rng
	if r == nil || r.player == nil || ev.Kind != combat.EvHit {
		return
	}
	d := r.dummy(ev.Dst)
	if d == nil {
		return
	}
	d.lastHit = now
	if ev.Src == r.player.id {
		r.meter.Hit(now, ev.Dst, ev.Amount, ev.Skill, ev.Status != "")
	}
}

func (r *practiceRange) dummy(id uint32) *rangeDummy {
	for _, d := range r.dummies {
		if d.e.id == id {
			return d
		}
	}
	return nil
}

// rangeTick: once per tick after warStep.
func (g *Game) rangeTick(now int64) {
	r := g.rng
	if r == nil {
		return
	}
	w := g.lobby.war
	if r.exitAt > 0 && now >= r.exitAt {
		log.Printf("range: over; the match exits")
		r.exitAt, r.exited = 0, true
		r.exit(0)
		return
	}
	if !r.started || r.player == nil || w == nil {
		return
	}
	if r.player.online() && g.ents[r.player.id] == r.player {
		r.goneAt = 0
	} else if r.goneAt == 0 {
		r.goneAt = now
	} else if !r.quit && now-r.goneAt > rangeGoneMs {
		log.Printf("range: the player left")
		r.goneAt = now
		g.mu.Lock()
		r.ops = append(r.ops, rangeOp{id: r.player.id, op: "quit"})
		g.mu.Unlock()
	}
	if w.Phase == war.Queue && r.ending {
		if g.link != nil && r.exitAt == 0 && !r.exited {
			r.exitAt = now + 300
		}
		return
	}
	if w.Phase == war.Resolution && !r.ending {
		r.ending = true
		g.rangeClear()
	}
	if w.Phase != war.Active {
		g.rangeSend(now)
		return
	}
	g.rangeDummies(now)
	if a := r.player.actor; r.pw && !a.Dead {
		a.Pw = a.MaxPw
	}
	g.rangeSend(now)
}

// rangeDummies: the walker walks, the brace dummy keeps its stance, a dummy
// left alone for rangeRegenMs is full again.
func (g *Game) rangeDummies(now int64) {
	for _, d := range g.rng.dummies {
		a := d.e.actor
		if a.Dead {
			continue
		}
		switch d.spec.Kind {
		case "walk":
			x, z, fx, fz := patrol(d.spec.At, *d.spec.To, d.spec.Speed, rangeWalkPauseMs, now-d.walkT0)
			g.placeBody(d.e, x, z, fx, fz)
		case "brace":
			if a.Status("brace", now) == nil {
				g.eng.ApplyStatus(now, a, "brace", 0)
			}
		}
		if a.HP < a.MaxHP && now-d.lastHit >= rangeRegenMs {
			a.HP = a.MaxHP
		}
	}
}

// rangePlace spawns every dummy of the spec.
func (g *Game) rangePlace(now int64) {
	r := g.rng
	for _, s := range r.spec.Dummies {
		fx, fz := -1.0, 0.0
		if s.Face != nil {
			fx, fz = face(s.At[0], s.At[1], s.Face[0], s.Face[1])
		}
		if s.Kind == "walk" {
			fx, fz = face(s.At[0], s.At[1], s.To[0], s.To[1])
		}
		hp := s.HP
		if hp <= 0 {
			hp = rangeDummyHP
		}
		g.nextDummyID++
		e := &entity{id: g.nextDummyID, name: s.Name, homeX: s.At[0], homeZ: s.At[1]}
		if s.Kind == "brace" {
			e.style = "dummy_shield" // the client's shield-board variant of the dummy
		}
		e.actor = &combat.Actor{ID: e.id, Team: 1, Kind: combat.KindDummy, MaxHP: hp, HP: hp}
		g.placeBody(e, s.At[0], s.At[1], fx, fz)
		g.insert(e)
		g.eng.Add(e.actor)
		g.broadcast(g.playerMsg(e))
		r.dummies = append(r.dummies, &rangeDummy{spec: s, e: e, walkT0: now})
	}
}

// rangeClear removes every dummy.
func (g *Game) rangeClear() {
	for _, d := range g.rng.dummies {
		if g.ents[d.e.id] == d.e {
			g.remove(d.e)
			g.broadcast(leftMsg{T: "left", ID: d.e.id})
		}
	}
	g.rng.dummies = nil
}

// rangeApply runs one C→S op.
func (g *Game) rangeApply(o rangeOp, now int64) {
	r := g.rng
	w := g.lobby.war
	if r.player == nil || o.id != r.player.id || r.quit {
		return
	}
	switch o.op {
	case "pw":
		r.pw = o.on
	case "reset":
		if w.Phase == war.Active {
			g.rangeClear()
			g.rangePlace(now)
		}
	case "meter":
		r.meter.Reset()
	case "quit":
		log.Printf("range: quit")
		r.quit = true
		if w.Phase == war.Active {
			w.Finish(now, war.Result{Winner: -1, Reason: "range"})
			w.PhaseUntilMs = now + rangeResolutionMs
		}
	}
	r.sent = "" // the answer goes out at once
}

// rangeSend sends the `range` message when it changed (the meter at most
// every rangeSendEveryMs).
func (g *Game) rangeSend(now int64) {
	r := g.rng
	p := r.player
	if p == nil || !p.online() {
		return
	}
	if r.sent != "" && now-r.sentAt < rangeSendEveryMs {
		return
	}
	m := rangeMsg{T: "range", Style: p.style, Pw: r.pw, Quit: r.quit,
		Meter: rangeMeterMsg{Total: r.meter.total, DPS: int(math.Round(r.meter.DPS(now))), Hits: r.meter.hits,
			Last: r.meter.last, Targets: r.meter.lastTargets, Best: r.meter.best}}
	b := string(mustJSON(m))
	if b == r.sent {
		return
	}
	r.sent, r.sentAt = b, now
	g.send(p, m)
}

// rangeLoadout validates a loadout of the range: as ResolveLoadout, but every
// crafted weapon counts as owned and there is no build-point budget (empty
// skills: the style's default set).
func (g *Game) rangeLoadout(style string, skills []string) (string, []string, error) {
	owned := combat.AllOwned(g.m)
	if len(skills) == 0 {
		skills = g.m.Loadouts[style]
		if len(skills) > g.m.Config.SkillSlots {
			skills = skills[:g.m.Config.SkillSlots]
		}
	}
	if err := combat.ValidateLoadoutBudget(g.m, style, skills, owned, combat.NoBudget); err != nil {
		return "", nil, err
	}
	return style, append([]string(nil), skills...), nil
}
