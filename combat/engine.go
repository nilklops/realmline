package combat

import (
	"container/heap"
	"fmt"
	"math"
	"sort"

	"ryoiki/data"
	"ryoiki/sim"
)

// EventKind classifies an output Event.
type EventKind uint8

const (
	EvHit        EventKind = iota // accepted hit (Amount may be 0); DoT ticks carry Status; a static arc carries Skill StaticArcSkill
	EvKill                        // Src = kill credit (0 if none), Dst = victim
	EvStatusOn                    // status applied or renewed on Dst (Status; Amount unused)
	EvStatusOff                   // status ended on Dst (expiry, snare break, static spent, chill turned to snare, replaced knockdown)
	EvReject                      // direct attack on an invulnerable target
	EvMove                        // server displacement of Src (dash): glue sets sim.Body X/Y/Z to Pos
	EvProjSpawn                   // projectile Proj fired by Src: Pos start, Vel velocity (m/s); arcs: To = landing point, Amount = flight ms
	EvProjEnd                     // projectile Proj ended at Pos; Dst = actor hit (0: wall, terrain, range or arc landing)
	EvChannelOn                   // Src started channelling Skill
	EvChannelOff                  // Src's channel of Skill ended (re-press, Pw, death, SetForm, StartUnsummon)
	EvUnsummoned                  // Src's unsummon wind-up finished: the server restores the infantry form
	EvSpawn                       // Src's spawn skill (Skill, data.Skill.Spawn) landed at ground point Pos: the server raises what it spawns (the cage)
	EvCastCancel                  // Src's cast of Skill was cut off before its (last) hit: Startup, or Active with hits to come (forced state, death, respawn, form change)
	EvHorseDown                   // M14: Dst's horse fell (its HorseHP reached 0; Src = who dealt the last damage, 0 for a DoT): the server throws the rider off
	EvHeal                        // Src's ally skill Skill healed Dst by Amount HP (the HP actually restored; 0 when already full; heal.go)
)

// TeamNeutral is the team of actors that belong to neither side (the
// cage's pillars): every actor of team 0 or 1 is their enemy, so hits from
// both sides land (src.Team != dst.Team) and enemiesOf lists them for both.
const TeamNeutral uint8 = 2

// Event is one combat outcome. Seq is the scheduling sequence number of the
// queue item that produced it; kills, ApplyHit and ApplyDoT take a fresh
// number. Tick returns events in processing order: direct calls between
// ticks in call order, then queue items in (at, seq) order, each followed
// by the EvKill it caused — so Seq is not monotonic within the slice.
type Event struct {
	Seq     uint64
	AtMs    int64
	Kind    EventKind
	Src     uint32
	Dst     uint32
	Skill   string
	Amount  int
	Status  string
	Refresh bool       // EvStatusOn: renewed an active status rather than starting it
	Proj    uint32     // projectile id (EvProjSpawn/EvProjEnd)
	Pos     [3]float64 // EvMove / EvProjSpawn / EvProjEnd / EvSpawn position (feet for EvMove, ground point for EvSpawn)
	Vel     [3]float64 // EvProjSpawn
	To      [3]float64 // EvProjSpawn of an arc: landing point
	Guarded bool       // EvHit: reduced by the target's front guard (Actor.FrontGuard)
	Horse   bool       // EvHit: the target's horse took Amount, not the rider (M14)
	// Absorbed: EvHit: the target's barrier (aegis, heal.go) took this much
	// of the hit before Amount reached its HP
	Absorbed int
}

// TargetFunc resolves who a cast's hit number `hit` (0-based) strikes at
// nowMs. Task 6 supplies geometry here; it must return a deterministic order.
type TargetFunc func(nowMs int64, caster *Actor, sk *data.Skill, hit int) []*Actor

// HitFunc is called after an accepted direct hit on a target that survived.
type HitFunc func(nowMs int64, src, dst *Actor, sk *data.Skill)

// SelfFunc applies a geometry "self" skill's hit number `hit` to its caster.
type SelfFunc func(nowMs int64, caster *Actor, sk *data.Skill, hit int)

// Engine is the server-authoritative combat core. It is not safe for
// concurrent use: the server tick goroutine owns it.
//
// Everything time-based (state ends, cast hits, scheduled hits, Pw regen)
// is an item in one priority queue ordered by (at, seq); Tick(nowMs) runs
// every item with at <= nowMs in that order, so same-tick outcomes never
// depend on map iteration.
//
// Server glue contract: each server tick first calls Tick(now) and only then
// applies that tick's inputs (Cast, StartStep, ...) with the same now, so
// items due at now are resolved before new actions start.
type Engine struct {
	m      *data.Master
	cfg    *data.Config
	actors map[uint32]*Actor
	q      itemQueue
	seq    uint64
	gen    uint64 // engine-wide generation counter (see Actor.stateGen)
	nowMs  int64
	out    []Event
	params *sim.Params // movement rules (dash); nil if master data cannot build them
	projs  []*projectile
	projID uint32
	// boxOwner maps a collision box ID to the actor whose hit volume it is
	// (Actor.Boxes of registered actors; see building.go).
	boxOwner map[uint32]uint32

	// World is the static collision geometry used for line of sight,
	// projectiles and dashes. nil = open flat ground at y=0 (no blocking).
	World *sim.World

	// Targeter, when set, overrides the built-in geometry (skill.go) for
	// cast hits. Tests only; leave nil in the server.
	Targeter TargetFunc
	// OnHit runs after each accepted direct hit on a living target.
	// Extension point for Task 6 statuses (stealth break, snare break, ...).
	OnHit HitFunc
	// OnSelf runs after the built-in handling (effects on the caster) of
	// each hit of a geometry "self" cast.
	OnSelf SelfFunc
	// OnGround runs when a ground cast lands (after its hits), with the
	// point (the PvE layer wears pillars down with it).
	OnGround func(nowMs int64, src *Actor, sk *data.Skill, pos [3]float64)
	// OnMech runs when a hit of a PvE mechanic geometry resolves (towers:
	// soaked per tower; sequence: hit = the mark; tether: the PvE layer
	// starts the chain).
	OnMech func(nowMs int64, src *Actor, sk *data.Skill, hit int, soaked []bool)
	// SummonSkills are the summon skills by ID (data.Rules.SummonSkills),
	// looked up after the master skills by SkillDef. nil = none.
	SummonSkills map[string]*data.Skill

	// War pace (M16, tuning war_pace), set by the server for war modes
	// only; zero values keep the master behaviour (PvE runs, tests).
	// InfantryTakenMul scales the direct skill damage and DoT an infantry
	// actor takes from infantry or summons (not tower shots; buildings and
	// summons take damage as before). PwRegenAmount, when > 0, replaces
	// config pw_regen_amount.
	InfantryTakenMul float64
	PwRegenAmount    int
	// AreaShareCap (tuning war_pace.area_share_cap, wars only): one hit of a
	// skill over more than this many infantry shares its power (shareFor).
	AreaShareCap int
	// IceSnaredMul (tuning mass_war.ice_snared_mul, wars only; 0 = off):
	// an ice spell's direct hit on a snared target is scaled by it (iceMul).
	IceSnaredMul float64
}

type itemKind uint8

const (
	itStateEnd  itemKind = iota // actor's timed state ends (gen = stateGen)
	itCastHit                   // hit number idx of the actor's cast (gen = castGen)
	itHit                       // detached direct hit src -> dst (projectiles, tests)
	itRegen                     // Pw regen opportunity for actor (gen = regenGen)
	itStatusEnd                 // status `status` of actor ends (gen = StatusInst.gen)
	itDot                       // DoT tick of status `status` (gen = StatusInst.dotGen)
	itChannel                   // channel tick of the actor (gen = channelInst.gen)
	itPush                      // a knockback slice of actor (gen = Actor.pushGen): yaw f, distance g
	itLand                      // a barrage hit (data.Skill.LandMs) of actor's ground skill falls at pos
	itZone                      // a later tick idx of actor's ally ground zone (data.Skill.ZoneTicks) at pos
)

type item struct {
	at     int64
	seq    uint64
	kind   itemKind
	actor  uint32 // owner: state/cast/regen actor, or hit source
	dst    uint32
	gen    uint64
	idx    int
	skill  *data.Skill
	status string
	f, g   float64 // itPush: yaw, distance
	pos    vec3    // itLand: the ground point
}

type itemQueue []*item

func (q itemQueue) Len() int { return len(q) }
func (q itemQueue) Less(i, j int) bool {
	if q[i].at != q[j].at {
		return q[i].at < q[j].at
	}
	return q[i].seq < q[j].seq
}
func (q itemQueue) Swap(i, j int) { q[i], q[j] = q[j], q[i] }
func (q *itemQueue) Push(x any)   { *q = append(*q, x.(*item)) }
func (q *itemQueue) Pop() any {
	old := *q
	it := old[len(old)-1]
	*q = old[:len(old)-1]
	return it
}

// NewEngine builds an engine over the master data (rules from m.Config).
// It panics if the master cannot build the sim movement parameters (dashes
// move through sim.Step and must never fall back to unchecked movement);
// data.Load'ed masters always can.
func NewEngine(m *data.Master) *Engine {
	e := &Engine{m: m, cfg: &m.Config, actors: map[uint32]*Actor{}, boxOwner: map[uint32]uint32{}}
	p, err := m.SimParams()
	if err != nil {
		panic(fmt.Sprintf("combat.NewEngine: %v", err))
	}
	e.params = p
	return e
}

// SkillDef returns the skill with the ID: a master skill, else a summon
// skill (SummonSkills), else nil.
func (e *Engine) SkillDef(id string) *data.Skill {
	if sk := e.m.Skills[id]; sk != nil {
		return sk
	}
	return e.SummonSkills[id]
}

// Actor returns the actor with the id, or nil.
func (e *Engine) Actor(id uint32) *Actor { return e.actors[id] }

// Actors returns every registered actor (living or dead) sorted by ID.
func (e *Engine) Actors() []*Actor {
	out := make([]*Actor, 0, len(e.actors))
	for _, a := range e.actors {
		out = append(out, a)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func (e *Engine) nextSeq() uint64 {
	e.seq++
	return e.seq
}

func (e *Engine) nextGen() uint64 {
	e.gen++
	return e.gen
}

func (e *Engine) push(it *item) uint64 {
	it.seq = e.nextSeq()
	heap.Push(&e.q, it)
	return it.seq
}

func (e *Engine) emit(ev Event) { e.out = append(e.out, ev) }

// Add registers an actor at the engine's current time. A fresh actor
// (HP 0, not Dead) starts at full HP and Pw; MaxHP/MaxPw default to the
// style's values, else config base_hp_infantry / base_pw. Infantry and
// dummies get a Pw regen schedule anchored at the current server time.
func (e *Engine) Add(a *Actor) {
	if a.Statuses == nil {
		a.Statuses = map[string]*StatusInst{}
	}
	if a.MaxHP == 0 {
		a.MaxHP = e.cfg.BaseHPInfantry
		if a.Style != nil && a.Style.HP > 0 {
			a.MaxHP = a.Style.HP
		}
	}
	if a.MaxPw == 0 && a.Kind != KindBuilding {
		a.MaxPw = e.cfg.BasePW
		if a.Style != nil && a.Style.PW > 0 {
			a.MaxPw = a.Style.PW
		}
	}
	if a.HP == 0 && !a.Dead {
		a.HP, a.Pw = a.MaxHP, a.MaxPw
	}
	if old := e.actors[a.ID]; old != nil {
		e.dropBoxes(old)
	}
	e.actors[a.ID] = a
	e.addBoxes(a)
	// Re-adding (same pointer or a replacement with the same ID) invalidates
	// every queued item of the previous registration.
	a.stateGen, a.castGen, a.regenGen = e.nextGen(), e.nextGen(), e.nextGen()
	// A channel's tick chain belongs to the previous registration.
	a.channel = nil
	if a.State.Attacking() { // a cast cannot survive re-registration
		a.cast = nil
		a.State, a.StateUntilMs = Idle, 0
	}
	if a.State.timed() {
		e.push(&item{at: a.StateUntilMs, kind: itStateEnd, actor: a.ID, gen: a.stateGen})
	}
	if a.Kind != KindBuilding {
		step := e.regenStep()
		e.push(&item{at: (e.nowMs/step + 1) * step, kind: itRegen, actor: a.ID, gen: a.regenGen})
	}
}

// Remove unregisters the actor and drops all its pending items (its state
// ends, cast hits, regen, and scheduled hits from or on it).
func (e *Engine) Remove(id uint32) {
	a := e.actors[id]
	if a == nil {
		return
	}
	delete(e.actors, id)
	e.dropBoxes(a)
	a.stateGen, a.castGen, a.regenGen = e.nextGen(), e.nextGen(), e.nextGen()
	a.cast = nil
	a.channel = nil
	kept := e.q[:0]
	for _, it := range e.q {
		if it.actor != id && !(it.kind == itHit && it.dst == id) {
			kept = append(kept, it)
		}
	}
	for i := len(kept); i < len(e.q); i++ {
		e.q[i] = nil
	}
	e.q = kept
	heap.Init(&e.q)
}

// Tick runs every queued item with at <= nowMs in (at, seq) order, then
// moves every projectile in flight up to nowMs (sweeping the segment it
// covered this tick), and returns the events produced since the previous
// Tick (including those of direct calls made between ticks).
//
// The glue copies each actor's sim.Body position (X/Y/Z, feet) into the
// Actor before calling Tick.
func (e *Engine) Tick(nowMs int64) []Event {
	if nowMs > e.nowMs {
		e.nowMs = nowMs
	}
	for len(e.q) > 0 && e.q[0].at <= nowMs {
		it := heap.Pop(&e.q).(*item)
		e.run(it)
	}
	e.advanceProjectiles(nowMs)
	out := e.out
	e.out = nil
	return out
}

func (e *Engine) run(it *item) {
	switch it.kind {
	case itStateEnd:
		a := e.actors[it.actor]
		if a == nil || a.stateGen != it.gen {
			return
		}
		e.stateEnd(a, it.at)
	case itCastHit:
		a := e.actors[it.actor]
		if a == nil || a.Dead || a.castGen != it.gen {
			return
		}
		if it.skill.Geometry == "self" {
			if it.skill.Prime {
				a.primeUntil = it.at + int64(e.m.Tuning.MassWar.PrimeMs)
			}
			e.applyEffects(it.at, a, a, it.skill)
			if e.OnSelf != nil {
				e.OnSelf(it.at, a, it.skill, it.idx)
			}
			return
		}
		if e.Targeter == nil {
			e.castHit(it.at, it.seq, a, it.skill, it.idx)
		} else {
			for _, t := range e.Targeter(it.at, a, it.skill, it.idx) {
				e.applyHit(it.at, it.seq, a, t, it.skill)
			}
		}
		if it.idx == 0 && it.skill.ChannelTickMs > 0 && !a.Dead {
			e.startChannel(it.at, a, it.skill)
		}
	case itHit:
		src, dst := e.actors[it.actor], e.actors[it.dst]
		if src == nil || dst == nil {
			return
		}
		e.applyHit(it.at, it.seq, src, dst, it.skill)
	case itRegen:
		a := e.actors[it.actor]
		if a == nil || a.regenGen != it.gen {
			return
		}
		e.regen(a, it.at)
		e.push(&item{at: it.at + e.regenStep(), kind: itRegen, actor: a.ID, gen: it.gen})
	case itStatusEnd:
		e.statusEndItem(it)
	case itDot:
		e.dotItem(it)
	case itChannel:
		e.channelItem(it)
	case itPush:
		e.pushItem(it)
	case itLand:
		e.landItem(it)
	case itZone:
		e.zoneItem(it)
	}
}

// --- Pw regen -------------------------------------------------------------

// regenStep is the spacing of regen opportunities: gcd(interval, crouch).
func (e *Engine) regenStep() int64 {
	a, b := int64(e.cfg.PWRegenIntervalMS), int64(e.cfg.PWRegenCrouchMS)
	for b != 0 {
		a, b = b, a%b
	}
	return a
}

// regen handles one opportunity at server time `at`. Regen is on one global
// server-time grid (anchor 0): standing actors regen at multiples of
// pw_regen_interval_ms, crouching ones (sampled at the opportunity) at
// multiples of pw_regen_crouch_ms. An
// opportunity that falls in Startup/Active/Recovery, or while a channel
// runs, is skipped, not postponed, so attacking never resets the cycle.
func (e *Engine) regen(a *Actor, at int64) {
	if a.Dead || a.channel != nil || (e.cfg.PWRegenSkipDuringAttack && a.State.Attacking()) {
		return
	}
	t := at
	due := t%int64(e.cfg.PWRegenIntervalMS) == 0 || (a.Crouch && t%int64(e.cfg.PWRegenCrouchMS) == 0)
	if !due {
		return
	}
	n := e.cfg.PWRegenAmount
	if e.PwRegenAmount > 0 {
		n = e.PwRegenAmount
	}
	a.Pw = min(a.MaxPw, a.Pw+n)
}

// --- state machine --------------------------------------------------------

// setState enters s; timed states schedule their end at `until`.
func (e *Engine) setState(a *Actor, s State, until int64) {
	a.State = s
	a.stateGen = e.nextGen()
	a.StateUntilMs = 0
	if s.timed() {
		a.StateUntilMs = until
		e.push(&item{at: until, kind: itStateEnd, actor: a.ID, gen: a.stateGen})
	}
}

func (e *Engine) stateEnd(a *Actor, at int64) {
	switch a.State {
	case Startup:
		e.enterActive(a, at)
	case Active:
		e.setState(a, Recovery, at+int64(a.cast.skill.RecoveryMs))
	case Recovery:
		a.cast = nil
		e.setState(a, Idle, 0)
	case Unsummon:
		e.setState(a, Idle, 0)
		e.emit(Event{Seq: e.nextSeq(), AtMs: at, Kind: EvUnsummoned, Src: a.ID})
	default:
		e.setState(a, Idle, 0)
	}
}

// enterActive schedules the cast's hits (hit i at at+i*hit_interval_ms) and
// the end of the last Active window ((n-1)*interval + active_ms). A
// barrage's first Active hit schedules all its landings (castHit, barrage).
func (e *Engine) enterActive(a *Actor, at int64) {
	sk := a.cast.skill
	n := max(1, sk.HitCount)
	iv := int64(sk.HitIntervalMs)
	for i := 0; i < n; i++ {
		e.push(&item{at: at + int64(i)*iv, kind: itCastHit, actor: a.ID, gen: a.castGen, idx: i, skill: sk})
	}
	e.setState(a, Active, at+int64(n-1)*iv+int64(sk.ActiveMs))
}

func (e *Engine) cancelCast(now int64, a *Actor) {
	if a.cast != nil {
		if a.State == Startup || (a.State == Active && a.cast.skill.HitCount > 1 && a.cast.skill.LandMs == 0) {
			e.emit(Event{Seq: e.nextSeq(), AtMs: now, Kind: EvCastCancel, Src: a.ID, Skill: a.cast.skill.ID})
		}
		a.cast = nil
		a.castGen = e.nextGen()
	}
}

// castSkill starts a validated skill at nowMs: the actor must be alive, Idle, not disarmed
// (a basic attack still goes) and hold pw_cost. Pw is spent now and never refunded; respawn
// invulnerability ends at once. Returns false (nothing spent) otherwise.
// Required-buff checks and geometry/aim validation are Task 6.
func (e *Engine) castSkill(nowMs int64, a *Actor, sk *data.Skill) bool {
	if a.Dead || a.State != Idle || (a.status("disarm", nowMs) != nil && !basicAttack(sk)) {
		return false
	}
	if p := e.primedSkill(nowMs, a, sk); p != sk {
		if a.Pw < p.PwCost {
			return false
		}
		a.primeUntil = 0 // the primer is spent on this spell
		sk = p
	}
	if a.Pw < sk.PwCost {
		return false
	}
	a.Pw -= sk.PwCost
	if a.InvulnUntilMs > nowMs {
		a.InvulnUntilMs = nowMs
	}
	a.castGen = e.nextGen()
	a.cast = &castInst{skill: sk}
	// GDD §5.6: starting any action (every cast, self buffs included)
	// breaks stealth, except the skill that grants stealth itself. The
	// first damaging hit of the cast that breaks it marks its target.
	a.stealthStrike = false
	if a.status("stealth", nowMs) != nil && !grants(sk, "stealth") {
		e.endStatus(nowMs, a, "stealth")
		a.stealthStrike = true
	}
	e.setState(a, Startup, nowMs+int64(sk.StartupMs))
	return true
}

// StartStep puts an Idle actor into Step for the whole step
// (startup+invincible+recovery). Movement and StepMs come from package sim;
// the i-frames are decided from Actor.StepMs.
func (e *Engine) StartStep(nowMs int64, a *Actor) bool {
	if a.Dead || a.State != Idle {
		return false
	}
	e.setState(a, Step, nowMs+int64(e.m.StepTotalMS()))
	return true
}

// StartUnsummon starts the unsummon wind-up of a living summon that is Idle
// or jumping: it stops any cast and channel and enters Unsummon for config
// summon_cancel_ms. When it ends, Tick emits EvUnsummoned{Src: a.ID} and the
// actor is Idle (the server restores the infantry form). Death or SetForm
// first makes the pending end a no-op. Returns false (nothing changes)
// otherwise.
func (e *Engine) StartUnsummon(nowMs int64, a *Actor) bool {
	if a.Dead || a.Kind != KindSummon || (a.State != Idle && a.State != Jump) {
		return false
	}
	e.cancelCast(nowMs, a)
	e.stopChannel(nowMs, a)
	e.setState(a, Unsummon, nowMs+int64(e.cfg.SummonCancelMS))
	return true
}

// ForceState applies a forced state (Hitstun, Stun or Down) for durMs. It
// cancels the actor's cast (Startup: no Pw refund; Active: unfired hits are
// dropped). A normal Hitstun never overrides Stun or Down. Nothing
// overrides the Unsummon wind-up (the status itself still applies).
func (e *Engine) ForceState(nowMs int64, a *Actor, s State, durMs int) {
	if a.Dead || !s.incapacitated() || s == Dead || a.State == Unsummon {
		return
	}
	if s == Hitstun && (a.State == Stun || a.State == Down) {
		return
	}
	e.cancelCast(nowMs, a)
	e.setState(a, s, nowMs+int64(durMs))
}

// Respawn restores the actor at full HP/Pw with respawn invulnerability
// (config respawn_invulnerability_ms) and no statuses.
func (e *Engine) Respawn(nowMs int64, a *Actor) {
	e.cancelCast(nowMs, a)
	a.Dead = false
	a.HP, a.Pw = a.MaxHP, a.MaxPw
	a.Statuses = map[string]*StatusInst{}
	a.immune = nil
	a.LastAttacker = 0
	a.hitSeen = false
	a.stealthStrike = false
	a.primeUntil = 0
	a.heals = nil
	a.StepMs = 0
	a.InvulnUntilMs = nowMs + int64(e.cfg.RespawnInvulnerabilityMS)
	a.pushGen, a.PushUntilMs = e.nextGen(), 0
	e.setState(a, Idle, 0)
}

// SetForm swaps the actor's body to f (a summon form, or the stored
// infantry form when it returns) at nowMs. It cancels any cast, ends a
// channel (EvChannelOff), removes
// every status (EvStatusOff for each, in ID order, without starting
// immunity) and clears all immunities. A living actor becomes Idle; a dead
// one stays Dead at HP 0 and takes the other values (Respawn then uses the
// new MaxHP/MaxPw). The position is unchanged.
func (e *Engine) SetForm(nowMs int64, a *Actor, f Form) {
	e.cancelCast(nowMs, a)
	e.stopChannel(nowMs, a)
	a.primeUntil = 0
	ids := make([]string, 0, len(a.Statuses))
	for id := range a.Statuses {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		st := a.Statuses[id]
		delete(a.Statuses, id)
		e.emit(Event{Seq: e.nextSeq(), AtMs: nowMs, Kind: EvStatusOff, Src: st.Src, Dst: a.ID, Status: id})
	}
	a.immune = nil
	a.Kind, a.Summon, a.Style = f.Kind, f.Summon, f.Style
	a.Loadout = append([]string(nil), f.Loadout...)
	a.MaxHP, a.Pw, a.MaxPw = f.MaxHP, f.Pw, f.MaxPw
	a.HitRadius, a.HitHeight, a.SpeedMul = f.HitRadius, f.HitHeight, f.SpeedMul
	if a.Dead {
		a.HP = 0
		return
	}
	a.HP = f.HP
	e.setState(a, Idle, 0)
}

// --- hits -----------------------------------------------------------------

// ScheduleHit queues a direct hit from src on dst at atMs (fires on the
// first Tick with nowMs >= atMs) and returns its Seq. It is not tied to the
// caster's state, like a projectile already in flight. An unknown skill ID
// is an error and queues nothing.
func (e *Engine) ScheduleHit(atMs int64, src, dst uint32, skillID string) (uint64, error) {
	sk := e.SkillDef(skillID)
	if sk == nil {
		return 0, fmt.Errorf("combat: unknown skill %q", skillID)
	}
	return e.push(&item{at: atMs, kind: itHit, actor: src, dst: dst, skill: sk}), nil
}

// invulnerable reports respawn invulnerability, Down, or step i-frames:
// State == Step and StepMs in [step_startup_ms, +step_invincible_ms) (the
// tuned startup, Master.StepStartupMS) — the same window as
// sim.Body.StepInvincible.
func (e *Engine) invulnerable(a *Actor, nowMs int64) bool {
	if nowMs < a.InvulnUntilMs || a.State == Down {
		return true
	}
	lo := float32(e.m.StepStartupMS())
	return a.State == Step && a.StepMs >= lo && a.StepMs < lo+float32(e.cfg.StepInvincibleMS)
}

// ApplyHit applies one direct hit at nowMs. It returns the event and true
// when there is something to report: EvHit (accepted) or EvReject
// (invulnerable target). It returns false with no event for a dead or
// missing target, the attacker itself (self effects go through OnSelf), a
// friendly target (friendly_fire false) and a hit inside
// the target's damage_overlap_ms window. Every event (and a resulting
// EvKill) is also queued for the next Tick's result.
func (e *Engine) ApplyHit(nowMs int64, src, dst *Actor, sk *data.Skill) (Event, bool) {
	return e.applyHit(nowMs, e.nextSeq(), src, dst, sk)
}

func (e *Engine) applyHit(now int64, seq uint64, src, dst *Actor, sk *data.Skill) (Event, bool) {
	if sk == nil {
		return Event{}, false
	}
	return e.hit(now, seq, src, dst, sk, 0, "")
}

// ApplyTowerHit applies a defence tower shot (GDD §4.3): a direct hit of a
// fixed amount (config guard_tower_damage) that is subject to the overlap
// window and invulnerability and gives kill credit, but causes no hitstun,
// does not break snare, does not set off static and applies no status.
func (e *Engine) ApplyTowerHit(nowMs int64, tower, dst *Actor, amount int) (Event, bool) {
	return e.hit(nowMs, e.nextSeq(), tower, dst, nil, max(0, amount), "")
}

// StaticArcSkill tags the EvHit of a 痺れ (static) arc (Event.Skill; it
// has no SkillDef).
const StaticArcSkill = "static_arc"

// hit is one direct hit: a skill hit (sk != nil) or a fixed hit (sk == nil:
// a tower shot or a static arc, fixed damage; tag is its Event.Skill).
func (e *Engine) hit(now int64, seq uint64, src, dst *Actor, sk *data.Skill, fixed int, tag string) (Event, bool) {
	if src == nil || dst == nil || dst.Dead || src.ID == dst.ID {
		return Event{}, false
	}
	if !e.cfg.FriendlyFire && src.Team == dst.Team {
		return Event{}, false
	}
	ev := Event{Seq: seq, AtMs: now, Src: src.ID, Dst: dst.ID, Skill: tag}
	if sk != nil {
		ev.Skill = sk.ID
	}
	if e.invulnerable(dst, now) {
		ev.Kind = EvReject
		e.emit(ev)
		return ev, true
	}
	if dst.hitSeen && now-dst.LastHitMs < int64(e.cfg.DamageOverlapMS) {
		return Event{}, false
	}
	dst.hitSeen, dst.LastHitMs = true, now

	ev.Kind = EvHit
	if sk != nil {
		atk, _ := src.atkDef(now)
		_, def := dst.atkDef(now)
		aff := 1.0
		if src.Kind == KindInfantry && dst.Kind == KindInfantry {
			if v, ok := e.m.Affinity[[2]string{src.familyID(), dst.familyID()}]; ok {
				aff = v
			}
		}
		mul, ok := sk.TargetMultipliers[dst.Kind.targetKey()]
		if !ok {
			mul = 1
		}
		ev.Amount = Damage(sk.Power, atk, def, aff, mul)
		if f := scaleOf(src.DmgOut) * scaleOf(dst.DmgIn) * e.paceMul(src, dst) * e.massMul(now, src, dst) * e.iceMul(now, sk, dst); f != 1 && ev.Amount > 0 {
			ev.Amount = max(1, int(math.Floor(float64(ev.Amount)*f+0.5)))
		}
	} else {
		ev.Amount = fixed
	}
	// (a barrage, land_ms > 0, falls from above: no shield stops or softens it)
	if mw := e.m.Tuning.MassWar; ev.Amount > 0 && (sk == nil || sk.LandMs == 0) && dst.status("brace", now) != nil && inFront(dst, src.X, src.Z, mw.BraceHalfDeg) {
		// 盾構え: bolts and lines from the front stop at the shield; other blows are softened
		if sk != nil && (sk.Geometry == "projectile" || sk.Geometry == "line") {
			ev.Amount = 0
		} else {
			ev.Amount = max(1, int(math.Floor(float64(ev.Amount)*mw.BraceMul+0.5)))
		}
		ev.Guarded = true
	}
	// 加護 (aegis): the barrier takes the final amount first; a hit it
	// takes whole does not stagger
	shielded := false
	if ev.Amount > 0 {
		left, took := e.absorb(now, dst, ev.Amount)
		ev.Amount, ev.Absorbed = left, took
		shielded = took > 0 && left == 0
	}
	down := false
	if ev.Amount > 0 {
		ev.Horse, down = dst.takeDamage(ev.Amount)
		dst.LastAttacker = src.ID
	}
	e.emit(ev)
	if down {
		e.emit(Event{Seq: e.nextSeq(), AtMs: now, Kind: EvHorseDown, Src: src.ID, Dst: dst.ID})
	}
	// 影: the first damaging hit of the cast that broke the attacker's
	// stealth marks the target (印), and only that one.
	strike := sk != nil && ev.Amount > 0 && src.stealthStrike
	if strike {
		src.stealthStrike = false
	}
	// 痺れ: a damaging skill hit sets off the target's static (it arcs even
	// when the hit kills); the arcs are fixed hits and never set off more.
	if sk != nil && ev.Amount > 0 && dst.status("static", now) != nil {
		e.endStatus(now, dst, "static")
		e.staticArc(now, src, dst, ev.Amount)
	}
	if dst.HP <= 0 {
		e.kill(now, dst)
		return ev, true
	}
	// GDD §5.5/§5.6: an accepted hit breaks stealth; positive damage from a
	// melee skill breaks snare (bolts, spells, tower shots and DoT do not).
	if dst.Statuses["stealth"] != nil {
		e.endStatus(now, dst, "stealth")
	}
	if sk == nil {
		return ev, true
	}
	if ev.Amount > 0 && melee(sk) && dst.Statuses["snare"] != nil {
		e.endStatus(now, dst, "snare")
	}
	if strike {
		e.applyStatus(now, src.ID, dst, "mark", 0)
	}
	// Summons never take normal hitstun (as if they always had poise).
	// A hit the shield took (front guard) does not stagger.
	// A hit the horse took (M14) does not stagger the rider either.
	if dst.Kind != KindBuilding && dst.Kind != KindSummon && !dst.NoHitstun && !ev.Guarded && !ev.Horse && !shielded && sk.Power > 0 && dst.status("poise", now) == nil {
		e.ForceState(now, dst, Hitstun, e.cfg.NormalHitstunMS)
	}
	e.applyEffects(now, src, dst, sk)
	if sk.PushM > 0 && dst.Kind != KindBuilding && !dst.Dead {
		e.knockback(now, src, dst, sk)
	}
	if e.OnHit != nil {
		e.OnHit(now, src, dst, sk)
	}
	return ev, true
}

// staticArc: a 痺れ (static) on dst went off under a hit of amount from
// src. Up to mass_war.static_arc_n living allies of dst (src's enemies; not
// buildings) within static_arc_m of it, nearest first (ID breaks a tie),
// take static_arc_mul of amount as a fixed hit tagged StaticArcSkill.
func (e *Engine) staticArc(now int64, src, dst *Actor, amount int) {
	mw := e.m.Tuning.MassWar
	n := int(math.Floor(float64(amount)*mw.StaticArcMul + 0.5))
	if n <= 0 || mw.StaticArcN <= 0 {
		return
	}
	type near struct {
		a *Actor
		d float64
	}
	var ns []near
	for _, a := range e.actors {
		if a == dst || a == src || a.Dead || a.Team != dst.Team || a.Team == src.Team || a.Kind == KindBuilding {
			continue
		}
		if d := math.Hypot(a.X-dst.X, a.Z-dst.Z); d <= mw.StaticArcM {
			ns = append(ns, near{a, d})
		}
	}
	sort.Slice(ns, func(i, j int) bool {
		if ns[i].d != ns[j].d {
			return ns[i].d < ns[j].d
		}
		return ns[i].a.ID < ns[j].a.ID
	})
	for i := 0; i < len(ns) && i < mw.StaticArcN; i++ {
		e.hit(now, e.nextSeq(), src, ns[i].a, nil, n, StaticArcSkill)
	}
}

// ApplyDoT applies a damage-over-time tick: it ignores and does not start
// the overlap window, gives no kill credit and causes no hitstun. With
// dot_can_kill false it stops at HP 1. Returns false for a dead target or a
// non-positive amount.
func (e *Engine) ApplyDoT(nowMs int64, src uint32, dst *Actor, amount int, status string) (Event, bool) {
	if dst == nil || dst.Dead || amount <= 0 {
		return Event{}, false
	}
	if f := e.paceMul(e.actors[src], dst); f != 1 {
		amount = max(1, int(math.Floor(float64(amount)*f+0.5)))
	}
	if !e.cfg.DotCanKill && !dst.riding() {
		amount = max(0, min(amount, dst.HP-1))
	}
	horse, down := dst.takeDamage(amount)
	ev := Event{Seq: e.nextSeq(), AtMs: nowMs, Kind: EvHit, Src: src, Dst: dst.ID, Amount: amount, Status: status, Horse: horse}
	e.emit(ev)
	if down {
		e.emit(Event{Seq: e.nextSeq(), AtMs: nowMs, Kind: EvHorseDown, Dst: dst.ID})
	}
	if dst.HP <= 0 {
		e.kill(nowMs, dst)
	}
	return ev, true
}

// massMul is the mass-war statuses' damage scale of a skill hit: the
// target's 印 (mark: ×(1+magnitude), whoever hits it) and the attacker's 昂り
// (rally: ×(1+magnitude) for its holder, any kind (a PvE boss's enrage);
// ×(1+magnitude/2) for an infantry ally of an infantry holder within
// rally_aura_m; the strongest one counts).
func (e *Engine) massMul(now int64, src, dst *Actor) float64 {
	f := 1.0
	if st := dst.status("mark", now); st != nil {
		f *= 1 + st.Magnitude
	}
	best := 0.0
	if st := src.status("rally", now); st != nil {
		best = st.Magnitude
	}
	if r := e.m.Tuning.MassWar.RallyAuraM; r > 0 && src.Kind == KindInfantry {
		for _, a := range e.actors {
			if a == src || a.Team != src.Team || a.Dead || a.Kind != KindInfantry {
				continue
			}
			if st := a.status("rally", now); st != nil && st.Magnitude/2 > best && math.Hypot(a.X-src.X, a.Z-src.Z) <= r {
				best = st.Magnitude / 2
			}
		}
	}
	return f * (1 + best)
}

// iceMul is the war-only bonus of an ice spell (Skill.Element "ice") on a
// target under 縛り (snare): IceSnaredMul, else 1. The snare that the hit's
// own 冷え turns into comes after the damage, so it does not count for
// that hit.
func (e *Engine) iceMul(now int64, sk *data.Skill, dst *Actor) float64 {
	if e.IceSnaredMul <= 0 || sk == nil || sk.Element != data.ElemIce || dst.status("snare", now) == nil {
		return 1
	}
	return e.IceSnaredMul
}

// paceMul is the war pace damage scale (InfantryTakenMul) for src
// hitting dst: an infantry target hit by infantry or a summon; else 1.
// A nil src (an unknown DoT source) counts as infantry.
func (e *Engine) paceMul(src, dst *Actor) float64 {
	if e.InfantryTakenMul == 0 || dst.Kind != KindInfantry {
		return 1
	}
	if src != nil && src.Kind != KindInfantry && src.Kind != KindSummon {
		return 1
	}
	return e.InfantryTakenMul
}

// scaleOf is a damage scale field's value (0 counts as 1).
func scaleOf(v float64) float64 {
	if v == 0 {
		return 1
	}
	return v
}

// inFront: (x, z) lies within halfDeg of a's facing (horizontal).
func inFront(a *Actor, x, z, halfDeg float64) bool {
	dx, dz := x-a.X, z-a.Z
	d := math.Hypot(dx, dz)
	if d < 1e-6 {
		return true
	}
	fx, fz := forwardXZ(a.Yaw)
	c := math.Max(-1, math.Min(1, (dx*fx+dz*fz)/d))
	return math.Acos(c) <= halfDeg*math.Pi/180+geomEps
}

// Kill kills a (an exploding PvE mob): no kill credit.
func (e *Engine) Kill(nowMs int64, a *Actor) {
	if a == nil || a.Dead {
		return
	}
	a.LastAttacker = 0
	e.kill(nowMs, a)
}

// kill credits the last accepted enemy direct damage (GDD §7.1).
func (e *Engine) kill(now int64, a *Actor) {
	a.HP = 0
	a.Dead = true
	a.StepMs = 0
	e.cancelCast(now, a)
	e.stopChannel(now, a)
	a.Statuses = map[string]*StatusInst{}
	a.immune = nil
	a.heals = nil
	a.pushGen, a.PushUntilMs = e.nextGen(), 0
	e.setState(a, Dead, 0)
	e.emit(Event{Seq: e.nextSeq(), AtMs: now, Kind: EvKill, Src: a.LastAttacker, Dst: a.ID})
}
