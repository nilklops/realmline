package devbot

import (
	"fmt"
	"math"
	"slices"
	"sync"

	"ryoiki/botnav"
	"ryoiki/mapdata"
)

// Army tactics (M9): in the big modes (more than smallTeam players per
// team) a commander per team turns the front bots into a main army that
// gathers, marches, fights, falls back and pushes as one mass, with a few
// raiders on the side, while builders and carriers keep the economy going
// on the own half.
//
// The commander is the team's shot-caller (a voice channel): the bots of
// one process that play on the same team share an ArmyHub (Config.Army).
// Each bot reports what it is and where (its own snapshot self block) and
// the enemies it sees (its snapshots: within enemy_visible_m, which the
// team's radar shows the whole team anyway); the commander pools that and
// hands every member an order. Nothing comes from the server's state: a bot
// still only knows what its wire view tells it. Without a hub (Config.Army
// nil), the AIv1 bots or a 5v5 war, the bots play as before.
//
// Squads (by the bot's team-local slot, Index/2, so a run is reproducible):
//
//   - army: the front bots but the raiders. A few of them (armySummoner)
//     are the ones that go to the foundry or the gate to summon.
//   - raid: the last raidShare of the front slots. They harry the enemy's
//     crystal nodes on its half, and turn home when the base or a building
//     is threatened.
//   - builders and carriers keep their roles (brain.go).
//
// The army's plan is a state machine on an anchor point (the place the
// army forms on) moved along a navmesh route:
//
//   - gather: at the war's start (and on the way back from a regroup) the
//     army forms at the edge of its base on the chosen lane, until most of
//     it is there or gatherTicks passed.
//   - advance: the anchor walks the route toward the objective (first the
//     lane's middle, the map's centre on the centre lane, then the enemy
//     base) at advanceMps, but only while most of the living army keeps up
//     (cohesionShare within placeM of their places): an army that lost bodies waits for
//     the respawned ones. Enemy buildings near the anchor hold it while the
//     army knocks them down (razeM). An enemy main body in sight within
//     interceptM is marched at directly.
//   - engage: enough enemies near the anchor (engageNearM): the anchor
//     becomes the contact (the enemies' centroid) and the bots fight there
//     in their places of the line. The field is won once few enemies stay
//     near for wonTicks: the army advances again. Heavy losses, or being
//     clearly outmatched, start a fallback.
//   - fallback: the anchor jumps fallbackM back along the route home
//     (never behind the base edge; all the way to it when the army was
//     beaten twice without winning a field) and the bots break off (they
//     only hit back at enemies on top of them).
//   - regroup: the army holds the rally (fighting what comes) until most of
//     it is back (respawns included) or armyRegroup passed, then advances
//     again. Two fallbacks on one lane switch the lane (the one with the
//     fewest enemies seen lately).
//   - defend (a flag on advance): enemies at the own base or buildings while
//     the army is far: small threats send the raiders, big ones the army.
//   - closing (a flag): the enemy's war HP is low and the own well ahead
//     (the war messages show both). Every death costs a side the same war
//     HP, so the side ahead ends the war by trading: it falls back only
//     when routed and regroups sooner.
//
// Every decision is a function of the reports in a fixed order (members
// sorted by id, sightings by id), so a lockstep run is reproducible. The
// lane offsets and the snapping of points are expressed in the team's own
// frame (its base → enemy base axis), so on a rotate180 map the two
// commanders make the same plan turned round.
type ArmyHub struct {
	// Formation: the commanders split their armies into squads that fight
	// in formation (formation.go); set before the first bot joins.
	Formation bool
	// HoldLine (round 4, with Formation): the squads hold their line in
	// contact (formation.go: stances, frontage, slot discipline). On in
	// NewFormationHub; off reproduces round 2's squads.
	HoldLine bool
	// Same (bot-brain round): no per-war variety (wing.go): one wing on
	// the centre lane every war, as before the round (comparisons)
	Same bool

	mu   sync.Mutex
	cmds [2]*commander
}

// NewArmyHub makes a hub for the bots of one war (or one server: a new war
// resets the commanders).
func NewArmyHub() *ArmyHub { return &ArmyHub{} }

// NewFormationHub is NewArmyHub with squads in formation (formation.go).
func NewFormationHub() *ArmyHub { return &ArmyHub{Formation: true, HoldLine: true} }

type squad uint8

const (
	sqNone squad = iota // builders, carriers
	sqArmy
	sqRaid
)

type armyState uint8

const (
	stGather armyState = iota
	stAdvance
	stEngage
	stFallback
	stRegroup
)

func (s armyState) String() string {
	return [...]string{"gather", "advance", "engage", "fallback", "regroup"}[s]
}

// Commander heuristics (bot behaviour, not game rules).
const (
	cmdEvery        = 15    // ticks between commander updates
	sightFresh      = 60    // ticks a sighting counts as current
	sightKeep       = 300   // ticks a sighting is kept (lane choice)
	reportEvery     = 6     // ticks between a bot's sighting reports
	raidShare       = 0.1   // of the front bots
	raidHelpRatio   = 0.8   // a wing in contact under this own/enemy strength calls the raiders in
	armySummoner    = 8     // every this many army ranks (rank%armySummoner == armySummoner-1) may summon
	gatherTicks     = 600   // gather at most this long
	gatherShare     = 0.7   // of the living army at the rally ends the gather
	advanceMps      = 4.6   // anchor speed on the march
	placeM          = 20.0  // members this close to their places keep up
	cohesionShare   = 0.6   // share of the living army that must keep up
	cohesionWait    = 450   // after this long waiting, the anchor creeps on at half speed
	cohesionCreep   = 0.3   // until then at this share of advanceMps
	razeM           = 60.0  // enemy buildings this close to the anchor hold it
	engageNearM     = 60.0  // enemies this close to the anchor count for engaging
	interceptM      = 170.0 // an enemy main body this close is marched at
	passFrontShare  = 0.4   // past this share of the way, only an enemy body behind the wing is "passing"
	contactM        = 75.0  // enemies this close to the contact shape it
	strengthM       = 60.0  // force comparison within this of the contact
	wonTicks        = 180   // few enemies near the contact this long: the field is won
	wonM            = 45.0  // …within this of it
	contactMps      = 4.0   // the contact follows the enemies at most this fast (a beaten enemy that runs leaves the field)
	fallbackRatio   = 1.6   // enemy/own strength above this, with losses: fall back
	mainMemory      = 1350  // ticks a sighting of the enemy main body is remembered
	defendHold      = 300   // ticks without a threat before the army stands down
	engageSettle    = 450   // ticks into an engagement before the strength counts
	beatenTicks     = 90    // outmatched this long: fall back
	pressRatio      = 1.15  // own/enemy strength above this: the line presses past the enemies' centroid
	pressM          = 8.0   //
	pressEndRatio   = 0.95  // …and stops pressing under this
	pressStepM      = 2.0   // the press eases in and out this far per update
	facingDeadDeg   = 12.0  // engaged: the line turns toward the enemies only once this far off
	contactDeadM    = 0.75  // the contact follows the enemies' centroid in steps of at least this
	fallbackAlive   = 0.4   // living share of the army under this: fall back
	closeAlive      = 0.3   // closing: fall back only under this living share
	closeGauge      = 5000  // closing: the enemy war HP at or under this (display units)…
	closeLead       = 1.25  // …and the own at least this many times it
	fallbackM       = 110.0 // the rally is this far back along the route home
	armyRegroup     = 1350  // regroup at most this long
	regroupShare    = 0.75  // of the army back at the rally ends the regroup
	laneFails       = 2     // fallbacks on a lane before switching
	threatM         = 65.0  // enemies this close to an own building or the base threaten it
	armyThreat      = 0.3   // a threat of this share of the army calls the army home
	baseStopM       = 22.0  // the push stops this short of the enemy base centre
	laneOffset      = 0.3   // side lanes: this share of the map size off the centre line
	stallTicks      = 1350  // advancing this long with under stallM of progress: switch lanes
	stallM          = 25.0  //
	lineWidthPerBot = 1.5   // the army's line: this many metres per member (clamped)
)

// member is one bot's latest report.
type member struct {
	id      uint32
	slot    int
	role    Role
	kind    fightStyle
	style   string
	alive   bool
	summon  bool
	x, z    float64
	hp      float64
	engaged bool
	mode    fMode
	at      uint32
}

type sighting struct {
	x, z   float64
	hp     float64
	summon bool
	at     uint32
}

// order is a member's instruction from the commander (brain.ord).
type order struct {
	ok      bool
	sq      squad
	st      armyState
	front   [2]float64 // the army's line (the band forms behind it)
	u       [2]float64 // the army's facing
	lateral float64    // the member's place along the line
	leash   float64    // chase enemies at most this far from the place
	retreat bool       // break off: walk back, hit back only at enemies on top
	summon  bool       // this member may leave to summon
	raze    uint32     // enemy building to knock down when no enemy is in reach
	razeAt  [2]float64
	home    [2]float64 // raiders: where to go
	homeOK  bool
	// formations (formation.go): front is the squad's anchor and u its
	// facing; the member stands depth behind it in line
	form  bool
	line  fLine
	depth float64
	// round 4 (holdLine): the squad's frontage, left and right of the
	// anchor along its line; 0, 0 without the hold
	frontL, frontR float64
	hold           bool
	// wait: the wing's anchor stands for stragglers (advance, cohesion)
	wait bool
}

type lane struct {
	off  float64      // lateral offset in the team's frame (m)
	vias [][2]float64 // via points (mid, deep), on the playable area
}

type commander struct {
	team  int
	gauge [2]float64 // war HP of the two sides (the war messages)
	raze0 uint32     // the last building noted as razed (trace)
	epoch int64
	// variety (wing.go): a per-war random plan (lanes, wings); off in the
	// unit tests (one wing on the centre lane, as before)
	vary    bool
	rng     uint64
	laneW   []float64 // the war's lane preferences
	wantW   int       // wings the plan wants
	shareW  [maxWings]float64
	splitAt uint32 // the last split or merge
	planR   [3]float64
	dealt   int // wings dealt last (trace)
	// menderAt: when a healer last changed squads (wing.go menders)
	menderAt map[uint32]uint32
	mp       *mapdata.Map
	perTeam  int
	baseR    float64
	own, en  [2]float64 // base centres
	q        *botnav.Query
	qErr     bool
	navOff   bool // tests: straight routes, no navmesh

	members []*member // sorted by id
	byID    map[uint32]*member
	seen    map[uint32]*sighting
	seenIDs []uint32
	blds    []building

	now, nextAt uint32
	t0          uint32 // the first update (the war's start, near enough)
	ready       bool

	// roster
	rosterN int
	rank    map[uint32]int // army rank (0..) by id
	raidK   map[uint32]int // raider number by id
	armyN   int

	// formations (formation.go)
	formation bool
	holdLine  bool // round 4: squads hold their line in contact (ArmyHub.HoldLine)
	squads    []squadState
	sqOf      map[uint32]int   // squad by id
	slotOf    map[uint32]fslot // slot by id
	sstat     SlotStats        // slot keeping in contact (ArmyHub.SlotStats)

	// plan: the lanes, and the wings (wing.go) that march and fight on
	// them; wings[0] always exists
	lanes []lane
	wings []*wing
	// shared sensing (every wing reads it)
	threat     [2]float64
	threatN    int
	mainAt     [2]float64 // the enemy main body (largest cluster of fresh sightings)
	mainN      int
	mainLast   [2]float64 // where a main body of mainLastN was seen last
	mainLastN  int
	mainSeenAt uint32
	closing    bool // well ahead and the enemy low: trade freely to finish the war
	defender   int  // the wing that answers a threat at home
	// enemy deaths (kill messages, once per death)
	enDeaths int
	killSeen map[uint32]uint32

	trace []string // state changes (Trace), at most traceMax
	cst   CmdStats
}

// CmdStats count a commander's changes of plan over a war (measurements):
// state changes, lane switches, squad objective changes and members moved
// between squads or objectives; Lanes counts the lanes chosen (first and
// switches) by lane index.
type CmdStats struct {
	States, LaneSw, ObjSw, Moves int
	Lanes                        [8]int
	// AnchorRev, SquadRev: reversals of the army anchor and of the squad
	// anchors between commander updates in contact (moves of at least
	// 0.3 m), and ContactUpd the updates in contact
	AnchorRev, SquadRev, ContactUpd int
	// Joins: a wing marched to another wing's fight (wing.go joinTarget)
	Joins         int
	lastA, lastAD [2]float64
	lastS, lastSD [16][2]float64
}

// CmdStats is team's commander's plan changes this war.
func (h *ArmyHub) CmdStats(team int) CmdStats {
	h.mu.Lock()
	defer h.mu.Unlock()
	if c := h.cmds[team]; c != nil {
		return c.cst
	}
	return CmdStats{}
}

func (c *commander) note(l string) {
	if len(c.trace) < traceMax {
		c.trace = append(c.trace, fmt.Sprintf("%5.0fs   %s", float64(c.now-c.t0)/30, l))
	}
}

const traceMax = 400

// Trace lists team's commander state changes of the current war (tests
// and logs).
func (h *ArmyHub) Trace(team int) []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	if c := h.cmds[team]; c != nil {
		return append([]string(nil), c.trace...)
	}
	return nil
}

// SlotStats sums, over the commander updates, the living members of the
// squads in contact (an enemy seen within squadSenseM of the squad's
// anchor) and how many of them stood within 3 m and 8 m of their slots;
// Far counts those more than joinFarM off (walking back from a respawn).
type SlotStats struct {
	Contact, In3, In8, Far int
	// squad updates in contact, and those with the slots pulled in to a
	// narrow frontage (fitFrontage: a bridge, a gate, a choke)
	Squads, Narrow int
	// the members 8 m to joinFarM off their slots, by what they were doing
	// (fMode) and by their line (fLine)
	OutBy   [fmCount]int
	OutLine [5]int
}

// SlotStats is team's slot keeping in contact this war (measurements).
func (h *ArmyHub) SlotStats(team int) SlotStats {
	h.mu.Lock()
	defer h.mu.Unlock()
	if c := h.cmds[team]; c != nil {
		return c.sstat
	}
	return SlotStats{}
}

// hub access ------------------------------------------------------------

// commanderFor is b's team's commander, reset for a new war (epoch: the
// Active phase's end time, the same in every bot's war message).
func (h *ArmyHub) commanderFor(b *Bot) *commander {
	c := h.cmds[b.team]
	if c == nil || c.epoch != b.phaseUntilMs || c.mp != b.mp {
		c = newCommander(b.team, b.mp, b.bases, b.rules.Mode.PlayersPerTeam, b.rules.Mode.BaseRadiusM)
		c.formation = h.Formation
		c.holdLine = h.Formation && h.HoldLine
		c.epoch = b.phaseUntilMs
		c.vary = !h.Same
		c.rng = uint64(b.phaseUntilMs)*0x9E3779B97F4A7C15 ^ b.cfg.Seed*0xD1B54A32D192ED03 ^ uint64(b.team+1)*0x632BE59BD9B4E019
		h.cmds[b.team] = c
	}
	return c
}

func newCommander(team int, mp *mapdata.Map, bases [2][2]float64, perTeam int, baseR float64) *commander {
	c := &commander{team: team, mp: mp, perTeam: perTeam, baseR: baseR, own: bases[team], en: bases[1-team],
		byID: map[uint32]*member{}, sqOf: map[uint32]int{}, slotOf: map[uint32]fslot{}, seen: map[uint32]*sighting{}, rank: map[uint32]int{}, raidK: map[uint32]int{}, killSeen: map[uint32]uint32{}, menderAt: map[uint32]uint32{}}
	c.wings = []*wing{{commander: c, active: true}}
	return c
}

// armyTick reports the bot to its commander, runs the commander when due
// and takes the bot's order (br.ord). Only for AIv2 bots of a big mode
// with a hub, in Active.
func (br *brain) armyTick() {
	b := br.b
	br.ord.ok = false
	h := b.cfg.Army
	if h == nil || !br.v2 || b.rules.Mode.PlayersPerTeam <= smallTeam || b.team < 0 || b.team > 1 || b.mp == nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	c := h.commanderFor(b)
	m := c.byID[b.id]
	if m == nil {
		m = &member{id: b.id, slot: b.cfg.Index / 2, role: b.stats.Role, kind: br.kind, style: b.style}
		c.byID[b.id] = m
		i, _ := slices.BinarySearchFunc(c.members, b.id, func(x *member, id uint32) int { return int(int64(x.id) - int64(id)) })
		c.members = slices.Insert(c.members, i, m)
	}
	alive := !b.dead()
	if m.alive && !alive {
		if _, ok := c.rank[m.id]; ok {
			c.wingOf(m.id).deaths++
		}
	}
	m.alive = alive
	m.summon = b.summon != ""
	m.x, m.z, m.at, m.mode = b.pos[0], b.pos[2], b.snapTick, br.fmode
	m.hp = 1
	if b.maxHP > 0 {
		m.hp = float64(b.hp) / float64(b.maxHP)
	}
	if m.alive && (b.snapTick+uint32(m.slot))%reportEvery == 0 {
		es := b.enemies()
		m.engaged = len(es) > 0 && b.dist(es[0].x, es[0].z) <= 20
		for _, e := range es {
			s := c.seen[e.id]
			if s == nil {
				s = &sighting{}
				c.seen[e.id] = s
			}
			s.x, s.z, s.hp, s.summon, s.at = e.x, e.z, float64(e.hp)/float64(max(1, e.maxHP)), e.kind == KindSummon || e.summon != "", b.snapTick
		}
	}
	if !c.ready || b.snapTick >= c.nextAt {
		c.blds = append(c.blds[:0], b.blds...)
		c.gauge = b.gauge
		c.update(b.snapTick)
	}
	br.ord = c.orderFor(m)
}

// armyKill books a kill message of an enemy player (dst) with the
// commander: every bot of the side gets the same message, so a death
// counts once (a player cannot die again within killDedup ticks).
func (br *brain) armyKill(dst uint32) {
	b := br.b
	h := b.cfg.Army
	if h == nil || !br.v2 || b.team < 0 || b.team > 1 {
		return
	}
	if t, ok := br.teamOf(dst); !ok || t == b.team {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	c := h.cmds[b.team]
	if c == nil || c.epoch != b.phaseUntilMs {
		return
	}
	if at, ok := c.killSeen[dst]; ok && b.snapTick-at < killDedup {
		return
	}
	c.killSeen[dst] = b.snapTick
	c.enDeaths++
	delete(c.seen, dst)
}

// killDedup: ticks within which a second kill message of a player is the
// same death (respawning takes longer).
const killDedup = 300

// the commander ---------------------------------------------------------

// frame: u from the own base toward the enemy base, v to its left (the
// team's own frame: rotate180 turns both round with the team).
func (c *commander) frame() (u, v [2]float64) {
	return unit(c.en[0]-c.own[0], c.en[1]-c.own[1]), unit(-(c.en[1] - c.own[1]), c.en[0]-c.own[0])
}

func unit(x, z float64) [2]float64 {
	l := math.Hypot(x, z)
	if l < 1e-9 {
		return [2]float64{1, 0}
	}
	return [2]float64{x / l, z / l}
}

func dist2D(a, b [2]float64) float64 { return math.Hypot(a[0]-b[0], a[1]-b[1]) }

// update runs the commander (every cmdEvery ticks).
func (c *commander) update(now uint32) {
	c.now, c.nextAt = now, now+cmdEvery
	c.prune()
	c.roster()
	if !c.ready {
		c.ready = true
		c.init()
	}
	c.senseEnemy()
	c.senseThreat()
	c.senseClosing()
	c.assign()
	for _, w := range c.wings {
		if !w.active {
			continue
		}
		if w.st == stEngage {
			w.enemyAt = now
		} else if n, _, _ := c.enemyNear(w.anchor, idleM); n > 0 {
			w.enemyAt = now
		}
		w.step()
		if w.st == stEngage {
			cs := &c.cst
			cs.ContactUpd++
			d := sub(w.anchor, w.lastA)
			if math.Hypot(d[0], d[1]) >= 0.3 {
				if dot(d, w.lastAD) < 0 {
					cs.AnchorRev++
				}
				w.lastAD = d
			}
			w.lastA = w.anchor
		}
		if c.formation {
			w.updateSquads()
			w.countSlots()
			if c.now%450 == 0 {
				i3, i8, al := w.slotSpread()
				c.note(fmt.Sprintf("wing %d slots %v: within 3 m %d, 8 m %d, alive %d", w.id, w.st, i3, i8, al))
			}
		}
	}
}

// senseClosing: every death costs both sides the same war HP, so the side
// well ahead finishes the war by trading; it keeps pressing (only a rout
// makes it fall back).
func (c *commander) senseClosing() {
	own, en := c.gauge[c.team], c.gauge[1-c.team]
	closing := own > 0 && en > 0 && en <= closeGauge && own >= closeLead*en
	if closing == c.closing {
		return
	}
	c.closing = closing
	c.note(fmt.Sprintf("closing %v: war HP %.0f / %.0f", closing, own, en))
	if !closing {
		return
	}
	for _, w := range c.wings {
		if w.active && w.st == stAdvance && !w.defend && !w.intercept {
			w.objective = 1 // straight at the enemy base
			w.setRoute(w.anchor, nil, c.enStop())
		}
	}
}

func (c *commander) init() {
	c.t0 = c.now
	if c.navOff {
		c.qErr = true
	} else if v, err := botnav.For(c.mp, 0).Version(nil); err == nil {
		c.q = v.NewQuery()
	} else {
		c.qErr = true
	}
	c.lanes = c.makeLanes()
	c.plan()
	w := c.wings[0]
	w.lane = c.pickLane(-1)
	w.start()
	c.dealWings()
}

// start puts wing w at the war's start: gathering at the edge of the own
// base on its lane.
func (c *wing) start() {
	c.active = true
	c.enemyAt = c.now
	c.drawIntercept()
	c.cst.Lanes[min(c.lane, 7)]++
	c.u, _ = c.frame()
	c.enter(stGather)
	c.setRoute(c.own, c.lanes[c.lane].vias, c.en)
	c.anchor = c.alongRoute(c.own, math.Min(c.baseR+18, 0.3*dist2D(c.own, c.en)))
	c.progAt, c.progPos = c.now, c.anchor
}

func (c *wing) enter(s armyState) {
	if len(c.trace) < traceMax {
		alive, _, _ := c.armyAlive(c.anchor, 0)
		c.trace = append(c.trace, fmt.Sprintf("%5.0fs w%d %s lane %d obj %d at (%.0f,%.0f) alive %d/%d enemy main %d fails %d defend %v",
			float64(c.now-c.t0)/30, c.id, s, c.lane, c.objective, c.anchor[0], c.anchor[1], alive, c.armyN, c.mainN, c.fails, c.defend))
	}
	c.st, c.stAt = s, c.now
	c.join = 0
	c.cst.States++
	c.waitSince, c.quietSince, c.beatenSince = 0, 0, 0
}

// prune drops stale sightings and lists the rest in id order.
func (c *commander) prune() {
	c.seenIDs = c.seenIDs[:0]
	for id, at := range c.killSeen {
		if c.now-at > killDedup {
			delete(c.killSeen, id)
		}
	}
	for id, s := range c.seen {
		if c.now-s.at > sightKeep {
			delete(c.seen, id)
			continue
		}
		c.seenIDs = append(c.seenIDs, id)
	}
	slices.Sort(c.seenIDs)
}

func (c *commander) fresh(s *sighting) bool { return c.now-s.at <= sightFresh }

// roster gives the front members their squads: by slot, the last raidShare
// raid, the rest form the army (ranks by slot).
func (c *commander) roster() {
	if len(c.members) == c.rosterN {
		return
	}
	c.rosterN = len(c.members)
	var front []*member
	for _, m := range c.members {
		if m.role == RoleFront {
			front = append(front, m)
		}
	}
	slices.SortFunc(front, func(a, b *member) int { return a.slot - b.slot })
	nRaid := 0
	if len(front) >= 6 {
		nRaid = max(1, int(math.Round(raidShare*float64(len(front)))))
	}
	clear(c.rank)
	clear(c.raidK)
	for i, m := range front {
		if i >= len(front)-nRaid {
			c.raidK[m.id] = i - (len(front) - nRaid)
		} else {
			c.rank[m.id] = i
		}
	}
	c.armyN = len(front) - nRaid
	if c.formation {
		c.buildSquads()
	}
	if c.ready {
		c.dealWings()
	}
}

// armyAlive counts the living army members, and those within r of p.
func (c *wing) armyAlive(p [2]float64, r float64) (alive, near int, strength float64) {
	for _, m := range c.members {
		if !c.has(m) || !m.alive {
			continue
		}
		alive++
		if math.Hypot(m.x-p[0], m.z-p[1]) <= r {
			near++
			s := m.hp
			if m.summon {
				s *= summonWeight
			}
			strength += s
		}
	}
	return alive, near, strength
}

// ownNear counts the living army members of every wing within r of p
// and their strength.
func (c *commander) ownNear(p [2]float64, r float64) (near int, strength float64) {
	for _, m := range c.members {
		if _, ok := c.rank[m.id]; !ok || !m.alive || math.Hypot(m.x-p[0], m.z-p[1]) > r {
			continue
		}
		near++
		s := m.hp
		if m.summon {
			s *= summonWeight
		}
		strength += s
	}
	return near, strength
}

// enemyNear counts the fresh sightings within r of p, their strength and
// centroid.
func (c *commander) enemyNear(p [2]float64, r float64) (n int, strength float64, at [2]float64) {
	var sx, sz float64
	for _, id := range c.seenIDs {
		s := c.seen[id]
		if !c.fresh(s) || math.Hypot(s.x-p[0], s.z-p[1]) > r {
			continue
		}
		n++
		w := s.hp
		if s.summon {
			w *= summonWeight
		}
		strength += w
		sx, sz = sx+s.x, sz+s.z
	}
	if n > 0 {
		at = [2]float64{sx / float64(n), sz / float64(n)}
	}
	return n, strength, at
}

// senseEnemy finds the enemy main body: the largest group of fresh
// sightings (single linkage over 30 m).
func (c *commander) senseEnemy() {
	var pts [][2]float64
	for _, id := range c.seenIDs {
		if s := c.seen[id]; c.fresh(s) {
			pts = append(pts, [2]float64{s.x, s.z})
		}
	}
	c.mainN = 0
	if len(pts) == 0 {
		return
	}
	parent := make([]int, len(pts))
	for i := range parent {
		parent[i] = i
	}
	var find func(int) int
	find = func(i int) int {
		for parent[i] != i {
			parent[i] = parent[parent[i]]
			i = parent[i]
		}
		return i
	}
	for i := range pts {
		for j := i + 1; j < len(pts); j++ {
			if dist2D(pts[i], pts[j]) <= 30 {
				if a, b := find(i), find(j); a != b {
					parent[a] = b
				}
			}
		}
	}
	count := make([]int, len(pts))
	sum := make([][2]float64, len(pts))
	for i, p := range pts {
		r := find(i)
		count[r]++
		sum[r][0] += p[0]
		sum[r][1] += p[1]
	}
	best := -1
	for i := range pts { // the first root reached wins ties (sightings in id order)
		if count[i] > 0 && (best < 0 || count[i] > count[best]) {
			best = i
		}
	}
	c.mainN = count[best]
	c.mainAt = [2]float64{sum[best][0] / float64(count[best]), sum[best][1] / float64(count[best])}
	if c.mainN >= 3 {
		c.mainLast, c.mainLastN, c.mainSeenAt = c.mainAt, c.mainN, c.now
	}
}

// senseThreat finds enemies at the own base or an own completed building.
func (c *commander) senseThreat() {
	c.threatN = 0
	sites := [][2]float64{c.own}
	for _, x := range c.blds {
		if x.Team == c.team && x.Done {
			sites = append(sites, [2]float64{x.X, x.Z})
		}
	}
	for _, p := range sites {
		if n, _, at := c.enemyNear(p, threatM); n > c.threatN {
			c.threatN, c.threat = n, at
		}
	}
}

// step is the state machine (see the type comment).
func (c *wing) step() {
	alive, _, _ := c.armyAlive(c.anchor, 0)
	nA := max(1, c.armyN)
	engageN := max(2, nA/7)
	// a threat at home big enough calls the army back (unless it fights);
	// it stands down once nothing threatened for defendHold
	if c.threatN >= max(4, int(armyThreat*float64(c.commander.armyN))) && c.defender == c.id {
		c.threatAt = c.now
		if c.st != stEngage && c.st != stFallback && dist2D(c.anchor, c.threat) > 140 && (!c.defend || c.now-c.routeAt >= 300) {
			if !c.defend {
				c.enter(stAdvance)
				c.note(fmt.Sprintf("defend: %d enemies at (%.0f,%.0f)", c.threatN, c.threat[0], c.threat[1]))
			}
			c.st = stAdvance
			c.defend, c.intercept = true, false
			c.setRoute(c.anchor, nil, c.threat)
		}
	} else if c.defend && c.now-c.threatAt > defendHold {
		c.defend = false
		c.objective = 0
		if c.st == stAdvance {
			c.setRoute(c.anchor, c.viasAhead(), c.enStop())
		}
	}
	switch c.st {
	case stGather:
		near, _ := c.inPlace()
		if n, _, _ := c.enemyNear(c.anchor, engageNearM); n >= engageN {
			c.engage()
			return
		}
		if (alive > 0 && float64(near) >= gatherShare*float64(alive)) || c.now-c.stAt >= gatherTicks {
			c.enter(stAdvance)
		}
	case stAdvance:
		if n, _, _ := c.enemyNear(c.anchor, engageNearM); n >= engageN {
			c.engage()
			return
		}
		// the enemy main body seen lately near us, or beside or behind us
		// on our side of the map (passing on another lane): march at it
		known := c.mainLastN >= max(3, nA/4) && c.now-c.mainSeenAt <= mainMemory
		close := known && dist2D(c.mainLast, c.anchor) <= interceptM*c.reach() && !c.leaveIntercept()
		// beside counts only while the wing is still in its own half: a
		// wing about to cross (a far bridge) is not pulled back to a fight
		// in the middle that is level with it (bot-flow round)
		margin := 30.0
		if c.pastFront() {
			margin = -20
		}
		passing := known && c.depth(c.mainLast) < c.depth(c.anchor)+margin && c.depth(c.mainLast) < 0.6*dist2D(c.own, c.en)
		if o := c.joinTarget(); o != nil {
			// another wing has fought a while and nothing came this way:
			// march to its fight, on its flank (wing.go joinTarget)
			if c.join != o.id+1 || c.now-c.routeAt >= 90 {
				if c.join != o.id+1 {
					c.note(fmt.Sprintf("join wing %d's fight at (%.0f,%.0f)", o.id, o.contact[0], o.contact[1]))
					c.cst.Joins++
				}
				c.join, c.intercept = o.id+1, true
				c.setRoute(c.anchor, nil, c.flankOf(o))
			}
		} else if c.join != 0 {
			c.join, c.intercept = 0, false
			c.setRoute(c.anchor, c.viasAhead(), c.enStop())
		} else if !c.defend && (close || passing) {
			if !c.intercept || c.now-c.routeAt >= 90 {
				if !c.intercept {
					c.note(fmt.Sprintf("intercept: %d enemies at (%.0f,%.0f)", c.mainLastN, c.mainLast[0], c.mainLast[1]))
				}
				c.intercept = true
				c.setRoute(c.anchor, nil, c.mainLast)
			}
			if c.routeK >= len(c.route) && c.now-c.mainSeenAt > sightFresh {
				c.mainLastN = 0 // nothing where they were seen: forget them
			}
		} else if c.intercept {
			c.intercept = false
			c.setRoute(c.anchor, c.viasAhead(), c.enStop())
		}
		c.raze = 0
		if x := c.razeTarget(); x != nil && c.join == 0 {
			if c.raze0 != x.ID {
				c.raze0 = x.ID
				c.note(fmt.Sprintf("raze %d at (%.0f,%.0f)", x.ID, x.X, x.Z))
			}
			c.raze, c.razeAt = x.ID, [2]float64{x.X, x.Z}
			return // hold here while the building comes down
		}
		near, _ := c.inPlace()
		speed := advanceMps
		if alive > 0 && float64(near) < cohesionShare*float64(alive) {
			if c.waitSince == 0 {
				c.waitSince = c.now
			}
			if c.now-c.waitSince < cohesionWait {
				// bot-flow round: the anchor creeps on rather than stops
				// (the army regroups on the move; a dead stop of the whole
				// line read as bots stopped part-way)
				speed *= cohesionCreep
			} else {
				speed /= 2
			}
		} else {
			c.waitSince = 0
		}
		if speed > 0 {
			c.moveAnchor(speed * cmdEvery / 30)
		}
		if c.now%450 == 0 {
			c.note(fmt.Sprintf("advance: at (%.0f,%.0f) route %d/%d in place %d/%d wait %v spread %v", c.anchor[0], c.anchor[1], c.routeK, len(c.route), near, alive, c.waitSince > 0, c.spread(c.anchor)))
		}
		if c.routeK >= len(c.route) && !c.intercept && !c.defend && c.objective == 0 {
			c.objective = 1
			c.setRoute(c.anchor, nil, c.enStop())
		}
		if dist2D(c.anchor, c.progPos) >= stallM {
			c.progAt, c.progPos = c.now, c.anchor
		} else if c.now-c.progAt > stallTicks && c.objective == 0 && !c.intercept && !c.defend {
			c.switchLane()
			c.progAt, c.progPos = c.now, c.anchor
		}
	case stEngage:
		c.raze = 0
		n, _, at := c.enemyNear(c.contact, contactM)
		if n > 0 {
			d := [2]float64{(at[0] - c.contact[0]) * 0.5, (at[1] - c.contact[1]) * 0.5}
			if l, lim := math.Hypot(d[0], d[1]), contactMps*cmdEvery/30; l > lim {
				d = [2]float64{d[0] * lim / l, d[1] * lim / l}
			}
			if math.Hypot(d[0], d[1]) >= contactDeadM { // small shifts of the enemies' centroid leave the line where it is
				c.contact[0] += d[0]
				c.contact[1] += d[1]
			}
		}
		// the two sides' strength around the middle of the two masses
		mid := c.contact
		if ac, ok := c.armyCentroid(c.contact, 100); ok {
			mid = [2]float64{(ac[0] + c.contact[0]) / 2, (ac[1] + c.contact[1]) / 2}
		}
		// (every wing's members count: wings fighting side by side are
		// one force, and a wing alone does not fall back from a fight it
		// wins together with another)
		near, ownS := c.ownNear(mid, strengthM)
		_, enS, _ := c.enemyNear(mid, strengthM)
		// the facing: from the own army toward the enemies (turned only
		// once it is facingDeadDeg off: no swaying of the whole line)
		if ac, ok := c.armyCentroid(c.contact, contactM+20); ok && n > 0 && dist2D(at, ac) > 2 {
			d := unit(at[0]-ac[0], at[1]-ac[1])
			if dot(d, c.u) < math.Cos(facingDeadDeg*math.Pi/180) {
				c.u = unit(c.u[0]*0.7+d[0]*0.3, c.u[1]*0.7+d[1]*0.3)
			}
		}
		c.ratio = ownS / math.Max(enS, 0.5)
		// press into a weaker enemy: the line goes past its centroid; the
		// press starts above pressRatio and ends under pressEndRatio, and
		// the line eases into it (pressStepM per update)
		switch {
		case !c.pressing && c.ratio >= pressRatio:
			c.pressing = true
		case c.pressing && c.ratio < pressEndRatio:
			c.pressing = false
		}
		want := 0.0
		if c.pressing {
			want = pressM
		}
		c.pressOff += math.Max(-pressStepM, math.Min(pressStepM, want-c.pressOff))
		c.anchor = [2]float64{c.contact[0] + c.u[0]*c.pressOff, c.contact[1] + c.u[1]*c.pressOff}
		if c.now%450 == 0 {
			c.note(fmt.Sprintf("engaged: enemies %d (%.1f) own near %d (%.1f) alive %d/%d ratio %.2f losses %d/%d spread %v", n, enS, near, ownS, alive, nA, c.ratio, c.deaths-c.deaths0, c.enDeaths-c.enDeaths0, c.spread(c.contact)))
		}
		// beaten: few left, or clearly outmatched at the contact once the
		// army had time to come up
		lost, killed := c.deaths-c.deaths0, c.enDeaths-c.enDeaths0
		beaten := float64(alive) < fallbackAlive*float64(nA) ||
			(lost-killed >= max(3, nA/6) && c.ratio < 1) ||
			(c.ratio < 1/fallbackRatio && c.now-c.stAt >= engageSettle)
		if c.closing {
			beaten = float64(alive) < closeAlive*float64(nA)
		}
		if beaten {
			if c.beatenSince == 0 {
				c.beatenSince = c.now
			}
			if c.now-c.beatenSince >= beatenTicks {
				c.fallback()
				return
			}
		} else {
			c.beatenSince = 0
		}
		if nq, _, _ := c.enemyNear(c.contact, wonM); nq <= max(1, nA/10) {
			if c.quietSince == 0 {
				c.quietSince = c.now
			}
			if c.now-c.quietSince >= wonTicks {
				c.note(fmt.Sprintf("won the field at (%.0f,%.0f) losses %d/%d", c.contact[0], c.contact[1], c.deaths-c.deaths0, c.enDeaths-c.enDeaths0))
				c.fails = 0 // the field is won: the lane holds
				c.enter(stAdvance)
				c.intercept = false
				if c.defend {
					c.setRoute(c.anchor, nil, c.threat)
				} else {
					c.setRoute(c.anchor, c.viasAhead(), c.enStop())
				}
				c.progAt, c.progPos = c.now, c.anchor
			}
		} else {
			c.quietSince = 0
		}
	case stFallback:
		_, near, _ := c.armyAlive(c.anchor, 40)
		if (alive > 0 && float64(near) >= 0.5*float64(alive)) || c.now-c.stAt > 600 {
			c.enter(stRegroup)
		}
	case stRegroup:
		// enemies at the rally: take them on once enough of the army is
		// back (until then the members hold their places and fight there)
		if n, _, _ := c.enemyNear(c.anchor, engageNearM); n >= engageN {
			if _, near, _ := c.armyAlive(c.anchor, 45); float64(near) >= 0.6*float64(alive) {
				c.engage()
				return
			}
		}
		_, near, _ := c.armyAlive(c.anchor, 45)
		t := c.now - c.stAt
		if float64(near) >= regroupShare*float64(nA) || (c.closing && t > armyRegroup/4 && float64(alive) >= 0.5*float64(nA)) || (t > armyRegroup/2 && float64(alive) >= 0.6*float64(nA)) || t > armyRegroup {
			if c.fails >= laneFails {
				c.switchLane()
			}
			c.enter(stAdvance)
			c.objective = 0
			c.setRoute(c.anchor, c.viasAhead(), c.enStop())
			if c.closing {
				c.objective = 1
				c.setRoute(c.anchor, nil, c.enStop())
			}
			c.progAt, c.progPos = c.now, c.anchor
		}
	}
}

func (c *wing) engage() {
	n, _, at := c.enemyNear(c.anchor, engageNearM)
	c.enter(stEngage)
	c.fought = true
	c.deaths0, c.enDeaths0 = c.deaths, c.enDeaths
	c.raze = 0
	c.pressing, c.pressOff = false, 0
	if n > 0 {
		c.contact = at
	} else {
		c.contact = c.anchor
	}
}

func (c *wing) fallback() {
	c.fails++
	c.enter(stFallback)
	c.intercept = false
	home := c.alongRoute(c.own, math.Min(c.baseR+18, 0.3*dist2D(c.own, c.en)))
	c.setRoute(c.anchor, nil, home)
	rally := c.alongRoute(c.anchor, fallbackM)
	// never behind the home rally; beaten again before winning a field: all
	// the way home, to come back whole (the respawned with it). With wings
	// (bot-pace round) a wing beaten twice still rallies fallbackM back
	// (and switches lanes at the regroup); only one beaten again at that
	// rally goes all the way home: on a wide map the walk home and back
	// kept a wing out of the war for a minute or more.
	u, _ := c.frame()
	homeAt := laneFails
	if c.vary {
		homeAt = laneFails + 1
	}
	if c.fails >= homeAt || dot(sub(rally, c.own), u) < dot(sub(home, c.own), u) {
		rally = home
	}
	c.anchor = rally
	c.u, _ = c.frame()
}

// switchLane picks the lane with the fewest enemies seen lately near its
// vias (fallbacks on the current one count against it).
func (c *wing) switchLane() {
	if len(c.lanes) < 2 {
		c.fails = 0
		return
	}
	best, bestS := c.lane, math.Inf(1)
	for k, l := range c.lanes {
		if k == c.lane {
			continue
		}
		s := 0.0
		for _, v := range l.vias {
			for _, id := range c.seenIDs {
				if sv := c.seen[id]; dist2D([2]float64{sv.x, sv.z}, v) < 80 {
					s++
				}
			}
		}
		s += 0.1 * float64(k) // ties: the lane order (team frame)
		if c.vary {
			// a lane another wing marches costs more (the wings spread),
			// and the war's own preferences and a little chance decide
			// between lanes alike
			for _, o := range c.wings {
				if o.active && o != c && o.lane == k {
					s += 3
				}
			}
			s += 1.5*c.random() - c.laneW[k]
		}
		if s < bestS {
			best, bestS = k, s
		}
	}
	c.lane, c.fails = best, 0
	c.cst.LaneSw++
	c.cst.Lanes[min(best, 7)]++
	if c.st == stAdvance {
		c.objective = 0
		c.setRoute(c.anchor, c.viasAhead(), c.enStop())
	}
}

// viasAhead are the current lane's vias still ahead of the anchor.
func (c *wing) viasAhead() [][2]float64 {
	u, _ := c.frame()
	var out [][2]float64
	for _, v := range c.lanes[c.lane].vias {
		if dot(sub(v, c.anchor), u) > 15 {
			out = append(out, v)
		}
	}
	return out
}

// enStop is where a push stops: baseStopM short of the enemy base, toward
// the own side.
func (c *commander) enStop() [2]float64 {
	u, _ := c.frame()
	return c.snap([2]float64{c.en[0] - u[0]*baseStopM, c.en[1] - u[1]*baseStopM}, 40)
}

// razeTarget is the completed enemy building nearest the anchor within razeM.
func (c *wing) razeTarget() *building {
	var best *building
	bd := razeM
	for i := range c.blds {
		x := &c.blds[i]
		if x.Team == c.team || x.Team > 1 || !x.Done {
			continue
		}
		if d := dist2D(c.anchor, [2]float64{x.X, x.Z}); d < bd {
			best, bd = x, d
		}
	}
	return best
}

func (c *wing) armyCentroid(p [2]float64, r float64) ([2]float64, bool) {
	var sx, sz float64
	n := 0
	for _, m := range c.members {
		if !c.has(m) || !m.alive || math.Hypot(m.x-p[0], m.z-p[1]) > r {
			continue
		}
		sx, sz = sx+m.x, sz+m.z
		n++
	}
	if n == 0 {
		return [2]float64{}, false
	}
	return [2]float64{sx / float64(n), sz / float64(n)}, true
}

// routes ----------------------------------------------------------------

// setRoute plans the anchor's route from `from` through vias to `to`.
func (c *wing) setRoute(from [2]float64, vias [][2]float64, to [2]float64) {
	c.routeAt = c.now
	c.route = c.route[:0]
	pts := append(append([][2]float64{}, vias...), to)
	at := from
	for _, p := range pts {
		c.route = append(c.route, c.path(at, p)...)
		at = p
	}
	c.routeK = 0
	if len(c.route) > 0 && dist2D(c.route[0], from) < 0.5 {
		c.routeK = 1
	}
}

// path is the navmesh corner path from a to b (without a), or just b.
func (c *commander) path(a, b [2]float64) [][2]float64 {
	if c.q != nil {
		pts, _, ok := c.q.Path([3]float64{a[0], c.groundY(a), a[1]}, [3]float64{b[0], c.groundY(b), b[1]})
		if ok && len(pts) > 0 {
			out := make([][2]float64, 0, len(pts))
			for i, p := range pts {
				if i == 0 && len(pts) > 1 {
					continue
				}
				out = append(out, [2]float64{float64(p[0]), float64(p[2])})
			}
			return out
		}
	}
	return [][2]float64{b}
}

func (c *commander) groundY(p [2]float64) float64 {
	h := float64(c.mp.World.HeightAt(float32(p[0]), float32(p[1])))
	for k := range c.mp.Props {
		if pr := &c.mp.Props[k]; pr.Kind == "bridge" && p[0] >= float64(pr.Min[0]) && p[0] <= float64(pr.Max[0]) && p[1] >= float64(pr.Min[2]) && p[1] <= float64(pr.Max[2]) {
			h = math.Max(h, float64(pr.Max[1]))
		}
	}
	return h
}

// moveAnchor moves the anchor d metres along the route.
func (c *wing) moveAnchor(d float64) {
	for d > 0 && c.routeK < len(c.route) {
		p := c.route[c.routeK]
		l := dist2D(c.anchor, p)
		if l <= d {
			c.anchor, d = p, d-l
			c.routeK++
			continue
		}
		c.anchor[0] += (p[0] - c.anchor[0]) * d / l
		c.anchor[1] += (p[1] - c.anchor[1]) * d / l
		d = 0
	}
	// the facing: toward a point 25 m further along the route
	ahead := c.lookAhead(25)
	if dist2D(ahead, c.anchor) > 3 {
		d := unit(ahead[0]-c.anchor[0], ahead[1]-c.anchor[1])
		c.u = unit(c.u[0]*0.6+d[0]*0.4, c.u[1]*0.6+d[1]*0.4)
	}
}

func (c *wing) lookAhead(d float64) [2]float64 {
	at := c.anchor
	for k := c.routeK; k < len(c.route) && d > 0; k++ {
		l := dist2D(at, c.route[k])
		if l >= d {
			return [2]float64{at[0] + (c.route[k][0]-at[0])*d/l, at[1] + (c.route[k][1]-at[1])*d/l}
		}
		at, d = c.route[k], d-l
	}
	return at
}

// alongRoute is the point d metres along the current route from `from`
// (its end if shorter).
func (c *wing) alongRoute(from [2]float64, d float64) [2]float64 {
	at := from
	for k := c.routeK; k < len(c.route) && d > 0; k++ {
		l := dist2D(at, c.route[k])
		if l >= d {
			return [2]float64{at[0] + (c.route[k][0]-at[0])*d/l, at[1] + (c.route[k][1]-at[1])*d/l}
		}
		at, d = c.route[k], d-l
	}
	return at
}

// makeLanes: the centre lane (through the map's centre) first, then one on
// each side (laneOffset of the map size off the centre line, in the team's
// frame), each with a via in the middle and one on the enemy's side.
func (c *commander) makeLanes() []lane {
	u, v := c.frame()
	mid := [2]float64{(c.own[0] + c.en[0]) / 2, (c.own[1] + c.en[1]) / 2}
	L := dist2D(c.own, c.en)
	var out []lane
	offs := []float64{0, laneOffset * c.mp.Size, -laneOffset * c.mp.Size}
	if c.vary {
		// bot-brain round: two lanes between the centre and the sides
		offs = append(offs, laneOffset/2*c.mp.Size, -laneOffset/2*c.mp.Size)
	}
	for _, off := range offs {
		var vias [][2]float64
		for _, depth := range []float64{0, 0.2 * L} {
			p := [2]float64{mid[0] + u[0]*depth + v[0]*off, mid[1] + u[1]*depth + v[1]*off}
			if off == 0 && depth > 0 {
				continue // the centre lane: the centre itself
			}
			p[0] = math.Max(8, math.Min(c.mp.Size-8, p[0]))
			p[1] = math.Max(8, math.Min(c.mp.Size-8, p[1]))
			vias = append(vias, c.snap(p, 60))
		}
		out = append(out, lane{off: off, vias: vias})
	}
	return out
}

// snap moves p to the nearest playable cell within r (p itself when it is
// playable). Ties are broken in the team's frame, so both commanders of a
// rotate180 map snap to twin cells.
func (c *commander) snap(p [2]float64, r float64) [2]float64 {
	mp := c.mp
	if len(mp.Masks.Playable) == 0 {
		return p
	}
	i0, j0 := mp.GridOf(p[0], p[1])
	if mp.Masks.Playable.Has(i0, j0) {
		return p
	}
	u, v := c.frame()
	k := int(math.Ceil(r / mp.Cell))
	best, out := math.Inf(1), p
	var bestKey [2]float64
	for j := j0 - k; j <= j0+k; j++ {
		for i := i0 - k; i <= i0+k; i++ {
			if !mp.Masks.Playable.Has(i, j) {
				continue
			}
			q := [2]float64{(float64(i) + 0.5) * mp.Cell, (float64(j) + 0.5) * mp.Cell}
			d := dist2D(p, q)
			if d > r {
				continue
			}
			key := [2]float64{dot(sub(q, p), u), dot(sub(q, p), v)}
			if d < best-1e-9 || (math.Abs(d-best) <= 1e-9 && (key[0] < bestKey[0] || key[0] == bestKey[0] && key[1] < bestKey[1])) {
				best, out, bestKey = d, q, key
			}
		}
	}
	return out
}

// depth is how far p lies from the own base toward the enemy base.
func (c *commander) depth(p [2]float64) float64 {
	u, _ := c.frame()
	return dot(sub(p, c.own), u)
}

func sub(a, b [2]float64) [2]float64 { return [2]float64{a[0] - b[0], a[1] - b[1]} }
func dot(a, b [2]float64) float64    { return a[0]*b[0] + a[1]*b[1] }

// orders ----------------------------------------------------------------

// orderFor is m's order now.
func (c *commander) orderFor(m *member) order {
	if !c.ready {
		return order{}
	}
	if k, ok := c.raidK[m.id]; ok {
		return c.raidOrder(k)
	}
	r, ok := c.rank[m.id]
	if !ok {
		return order{}
	}
	return c.wingOf(m.id).order(m, r)
}

// order is the order of member m (army rank r) of wing c.
func (c *wing) order(m *member, r int) order {
	o := order{ok: true, sq: sqArmy, st: c.st, front: c.anchor, u: c.u, raze: c.raze, razeAt: c.razeAt}
	o.wait = c.st == stAdvance && c.waitSince != 0 && c.now-c.waitSince < cohesionWait
	o.summon = r%armySummoner == armySummoner-1
	width := c.lineWidth()
	leash := 14.0
	switch c.st {
	case stEngage:
		leash = 30
	case stFallback:
		o.retreat = true
		leash = 0
	case stAdvance:
		if c.intercept || c.defend {
			leash = 22
		}
	}
	o.lateral = c.lateralOf(r, width)
	o.leash = leash
	if c.formation {
		c.formOrder(m, &o)
	}
	return o
}

// spread counts the living army by distance from p (debug): <20, <40,
// <60, <120, farther; and the engaged ones.
func (c *wing) spread(p [2]float64) [6]int {
	var out [6]int
	for _, m := range c.members {
		if !c.has(m) || !m.alive {
			continue
		}
		d := math.Hypot(m.x-p[0], m.z-p[1])
		switch {
		case d < 20:
			out[0]++
		case d < 40:
			out[1]++
		case d < 60:
			out[2]++
		case d < 120:
			out[3]++
		default:
			out[4]++
		}
		if m.engaged {
			out[5]++
		}
	}
	return out
}

// lineWidth is the army's line width now.
func (c *wing) lineWidth() float64 {
	if c.st == stEngage {
		return math.Max(14, math.Min(56, 1.8*float64(c.armyN)))
	}
	return math.Max(12, math.Min(48, lineWidthPerBot*float64(c.armyN)))
}

// lateralOf is rank r's place along a line of width w (ranks by slot: the
// styles cycle with the slots, so melee and casters both span the line).
func (c *wing) lateralOf(r int, w float64) float64 {
	n := max(1, c.armyN)
	return ((float64(r)+0.5)/float64(n) - 0.5) * w
}

// inPlace counts the living army members within placeM of their places
// (the anchor moved back by their style's mean depth and sideways by
// their rank), and the living ones.
func (c *wing) inPlace() (in, alive int) {
	w := c.lineWidth()
	for _, m := range c.members {
		r, ok := c.rank[m.id]
		if !ok || !m.alive || !c.has(m) {
			continue
		}
		alive++
		p := c.placeOf(m, r, w)
		if math.Hypot(m.x-p[0], m.z-p[1]) <= placeM {
			in++
		}
	}
	return in, alive
}

// raidOrder: raider k harries an enemy crystal node (they take the enemy
// half's nodes in turn, a new one every 3 minutes), or defends a threat.
func (c *commander) raidOrder(k int) order {
	w := c.mainWing()
	o := order{ok: true, sq: sqRaid, st: w.st, u: w.u, leash: 25}
	if c.threatN >= 2 {
		o.home, o.homeOK, o.front = c.threat, true, c.threat
		return o
	}
	if c.vary {
		// bot-brain round: a wing losing its fight calls the raiders in
		// (the nearest such wing to the raider's node turn)
		for _, x := range c.wings {
			if x.active && x.st == stEngage && x.ratio < raidHelpRatio && c.now-x.stAt > 150 {
				o.home, o.homeOK, o.front = x.contact, true, x.contact
				return o
			}
		}
	}
	var nodes [][2]float64
	for _, n := range c.mp.Crystals {
		p := [2]float64{n.X, n.Z}
		if dist2D(p, c.en)+10 < dist2D(p, c.own) {
			nodes = append(nodes, p)
		}
	}
	if len(nodes) == 0 {
		return order{}
	}
	// nodes in the team's frame order (lateral, then depth): symmetric
	u, v := c.frame()
	slices.SortFunc(nodes, func(a, b [2]float64) int {
		ka, kb := dot(sub(a, c.own), v), dot(sub(b, c.own), v)
		if ka != kb {
			if ka < kb {
				return -1
			}
			return 1
		}
		da, db := dot(sub(a, c.own), u), dot(sub(b, c.own), u)
		switch {
		case da < db:
			return -1
		case da > db:
			return 1
		}
		return 0
	})
	turn := int(c.now / 5400)
	o.home, o.homeOK = nodes[(k+turn)%len(nodes)], true
	o.front = o.home
	return o
}
