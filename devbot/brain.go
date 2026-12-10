package devbot

import (
	"math"
	"sort"

	"ryoiki/data"
	"ryoiki/mapdata"
	"ryoiki/sim"
)

// The brain decides one input record per tick from the bot's wire view.
//
// Every role: accepts every trade offer it gets; outside Active it stands
// still; dead, it sends empty inputs; an enemy within reach is fought
// (melee or a projectile, picked from the loadout by range and Pw).
//
//   - front: fights at the side's shared front, spread along it, with a
//     weighted mix of skills (battle.go).
//   - builder: mines at its base node until it holds the territory tower
//     cost (or takes it from the warehouse), picks a buildable,
//     own-exclusive cell at the edge of its side's territory (from the
//     territory message) toward the enemy, walks there and sends build.
//     Refused spots are not tried again.
//   - carrier: mines at the base node; hands a few crystals to a crouching
//     (mining) ally next to it, and takes the rest to the warehouse.
//
// Summons (summon.go, spec §5.6): the team's first builder adds a siege
// foundry once two territory towers stand, the second a spirit gate; front
// bots become a siege beast or a war spirit at those, a carrier a
// cavalier at the base when an enemy summon is in sight; carriers and
// builders with nothing left to build hand crystals to front bots. While
// summoned a bot follows the summon's own behaviour and unsummons under
// 30 % HP.
type brain struct {
	b  *Bot
	v2 bool // AIv2: team tactics (tactics.go)

	ticks    int
	inTick   bool         // inside tick(): per-tick memos (sideN) hold
	last     sim.InputRec // the last thought input (think throttle: quiet)
	lastAt   int          // and its tick
	quietHP  int          // HP at the last quiet check
	sideN    int          // sideSummons' count of summoned allies, at tick sideNAt
	sideNAt  int
	nav      nav
	yaw      float32
	castHeld bool
	castWait int

	// riding (ride.go)
	mountBtn            bool // the mount key was down last tick
	mountTry            int  // tick of the last mount press
	hurtAt, castAt      int  // ticks of the last HP loss and cast press
	lastHP, lastHorseHP int
	rideBlock           int        // ticks rideGovern held a riding bot at a stop
	rideW               *sim.World // rideWorld's world, for boxGen rideWGen
	rideWGen            int

	// mining
	nodeSpot [2]float64
	haveSpot bool

	// builder
	site      [2]float64
	siteType  string // building type the site was chosen for
	haveSite  bool
	bad       map[[2]int]bool // refused build cells
	buildReq  string
	reqWait   int
	towerCost int
	siteCheck int             // tick of the next check that the site is still free
	capped    bool            // the team's tower cap was reached: carry instead
	giveUp    map[string]bool // summon buildings refused for good (cap)

	// carrier / warehouse
	whReq     string
	tradeWait int

	// summons (summon.go)
	sumReq     string         // pending summon / unsummon request
	sumWait    int            // ticks before the next summon attempt
	channel    bool           // own channel running (channel messages)
	given      map[uint32]int // crystals handed to each front ally since its last summon or death
	giveReq    string         // the last trade to a front ally (a refusal takes it off given)
	giveTo     uint32
	giveN      int
	noTargetAt int // tick a cavalier last saw an enemy summon
	// the last sighting of an enemy summon (snapshots): tick and place
	enemySeenAt  int
	enemySeenPos [2]float64

	// front fighting (battle.go)
	kind      fightStyle
	frontAt   [2]float64 // the side's front estimate
	haveFront bool
	frontSeen int        // tick enemies last shaped the front
	lateral   float64    // place in the band: sideways offset
	depth     float64    // and depth behind the front
	bandAt    int        // tick to redraw the place
	goal      [2]float64 // the walking goal (walkGoal)
	haveGoal  bool
	target    uint32 // current target (0 = none)
	targetAt  int    // tick to choose again
	recent    [3]string
	recentK   int
	castPause int // extra ticks before the next press
	// a run's target that takes no damage for long (perched out of reach
	// from here): the bot walks under it (pve.go stalled)
	stallID      uint32
	stallHP      int
	stallFrom    int
	plan         string // the paid skill Pw is saved for (drawPlan)
	primedUntil  int    // tick until which a pressed primer (呼び水) waits for a spell with an element
	planCost     int
	planAt       int // tick to draw another plan
	strafeBtn    uint16
	strafeAt     int
	dodgeAt      int
	retreatUntil int
	wardBuf      []ward // the healer's allies (mender.go), reused
	retreatCool  int

	// AIv2 (tactics.go)
	dangers      [8]danger // enemy area skills about to land
	relNotice    [8]int    // tick the bot notices one is out
	relSkip      [8]bool   // and leaves it to the others
	flankAt      int       // shield bearers: redraw flankNo then
	flankNo      bool      // a human ignores shields for now
	dangerK      int
	hitBy        [8]hitter // the latest enemies that hit the bot
	hitByK       int
	regroupUntil int
	regroupCool  int

	// army (army.go): the commander's order this tick, and the bot's own
	// small offset from its place in the line
	ord    order
	latJit float64
	fmode  fMode // what armyBattle did last (SlotStats.OutBy)
	// dives (formation.go diveAct): the target, until when, the next disarm
	diveID              uint32
	diveUntil, disarmAt int

	// human play (human.go)
	human     bool    // AIv2 with human reaction times and mistakes
	skill     float64 // 0 (poor) .. 1 (good), per bot
	holdOff   float64 // ranged: offset to rangedHold, redrawn with the band
	closeAt   int     // tick a melee enemy came close (0 = none)
	closeWait int     // ticks before the bot reacts to it

	unstickUntil int    // nav.go: a stuck bot stands until then near its goal
	lookID       uint32 // the enemy watched while holding (battle.go lookAt)
	lookUntil    int

	lodEvery int     // think every this many ticks (quiet)
	lodD     float64 // the nearest visible enemy at the last thought
	tr       traits  // personality (personality.go)
	ping     ping    // the radio call answered (ping.go)

	// target switch reaction (tactics.go chooseTarget2): the target the
	// bot turns to once pendAt is reached
	pendID uint32
	pendAt int

	// measurements (behave.go)
	bh         behave
	bhPrevYawD float64
	flow       flowState // flow.go
	idle       idleState // steer.go
	sprinting  bool      // holding Shift (sprint.go)
}

// Behaviour constants (bot heuristics, not game rules: the rules come from
// master/tuning).
const (
	engageM       = 40.0 // summons (war spirit, cavalier): chase visible enemies this close
	defendM       = 4.0  // builders/carriers fight back within this
	castGapTicks  = 6    // ticks between two cast presses
	reqTimeout    = 90   // ticks to wait for a reqResult
	carryAt       = 6    // carrier: start handing over at this many crystals
	tradeN        = 3    // crystals per offer
	tradeGap      = 150  // ticks between offers
	edgeProbeM    = 5.0  // a build cell is "at the edge" if a cell this far is not own-exclusive
	foundryInnerM = 8.0  // a siege foundry keeps this far inside the own territory
)

func (br *brain) init(b *Bot) {
	br.b = b
	br.bad = map[[2]int]bool{}
	br.giveUp, br.given = map[string]bool{}, map[uint32]int{}
	br.enemySeenAt = -sightMemory
	br.kind = fightStyleOf(b.style)
	// (a hash of the index, not b.rand: the 5v5 bots' draws stay as they were)
	br.latJit = (float64(uint32(b.cfg.Index)*2654435761%1000)/500 - 1) * 1.5
	br.tr = traitsOf(b.cfg.Index, b.cfg.Seed)
	if st, ok := b.rules.Building("territory_tower"); ok {
		br.towerCost = st.Cost
	}
}

func (br *brain) phaseChanged(phase string) {
	br.nav.reset()
	br.haveFront, br.haveGoal, br.target, br.retreatUntil, br.regroupUntil = false, false, 0, 0, 0
	br.haveSite, br.buildReq, br.whReq, br.sumReq = false, "", "", ""
	if phase == "active" {
		br.capped = false
		clear(br.bad)
		clear(br.giveUp)
		clear(br.given)
	}
}

func (br *brain) reqResult(op, req string, ok bool, code string) {
	switch {
	case op == "build" && req == br.buildReq:
		br.buildReq = ""
		switch {
		case ok:
			br.haveSite = false
		case code == "cap" && br.siteType != "territory_tower":
			br.giveUp[br.siteType], br.haveSite = true, false
		case code == "cap":
			br.capped, br.haveSite = true, false
		case code == "rule" || code == "mask" || code == "slope" || code == "occupied":
			br.bad[br.cellKey(br.site)] = true
			br.haveSite = false
		}
		// range, funds, busy, dead, phase: keep the site, walk/mine and retry
	case op == "warehouse" && req == br.whReq:
		br.whReq = ""
	case op == "trade" && req == br.giveReq:
		if !ok {
			br.given[br.giveTo] -= br.giveN
		}
		br.giveReq = ""
	case (op == "summon" || op == "unsummon") && req == br.sumReq:
		br.sumReq = ""
		switch {
		case !ok && code == "cap":
			br.sumWait = summonCapRetry
		case !ok:
			br.sumWait = summonRetry
		}
	}
}

func (br *brain) cellKey(p [2]float64) [2]int {
	i, j := br.b.mp.GridOf(p[0], p[1])
	return [2]int{i / 2, j / 2}
}

func (br *brain) tick() sim.InputRec {
	b := br.b
	br.ticks++
	br.inTick = true
	defer func() { br.inTick = false }()
	if br.castWait > 0 {
		br.castWait--
	}
	if br.tradeWait > 0 {
		br.tradeWait--
	}
	if br.sumWait > 0 {
		br.sumWait--
	}
	if br.reqWait > 0 {
		if br.reqWait--; br.reqWait == 0 {
			br.buildReq, br.whReq, br.sumReq = "", "", "" // no answer: try again
		}
	}
	for _, o := range b.offers {
		b.send(map[string]any{"t": "tradeAccept", "req": o.req, "from": o.from})
	}
	b.offers = b.offers[:0]

	in := sim.InputRec{Yaw: br.yaw}
	if b.haveSelf && b.phase == "active" {
		br.armyTick()
	} else {
		br.ord.ok = false
	}
	if !b.haveSelf || b.dead() {
		br.nav.reset()
		br.nav.air = false // a respawn is no fall
		br.castHeld = false
		br.haveGoal, br.target, br.retreatUntil, br.regroupUntil = false, 0, 0, 0
		return in
	}
	if b.phase != "active" {
		return in
	}
	br.noteFall()
	b.stats.ActiveTicks++
	if br.quiet() {
		// a quiet tick (think throttle): the last input again, released
		// cast; the timers above still run
		in = br.last
		in.Buttons &^= sim.BtnCast
		br.castHeld = false
		br.quietWalk(&in)
		br.quietIdle(&in)
		return in
	}
	b.stats.Thinks++
	if e := br.enemySummon(); e != nil {
		br.enemySeenAt, br.enemySeenPos = br.ticks, [2]float64{e.x, e.z}
	}
	press := false
	switch {
	case b.summon != "":
		press = br.summoned(&in)
	case b.stats.Role == RoleFront:
		press = br.front(&in)
	case b.stats.Role == RoleBuilder:
		press = br.builder(&in)
	default:
		press = br.carrier(&in)
	}
	br.rideTick(&in, &press)
	if !b.mounted {
		br.moveGuard(&in)
	}
	// a cast is a rising edge: one tick pressed, then released
	if press && !br.castHeld {
		in.Buttons |= sim.BtnCast
		br.castHeld = true
		br.castWait = castGapTicks + br.castPause
		br.castPause = 0
	} else {
		in.Buttons &^= sim.BtnCast
		br.castHeld = false
	}
	br.yaw = in.Yaw
	br.last, br.lastAt = in, br.ticks
	br.lodSet()
	return in
}

// Think throttle (think-rate LOD, bot-brain round): the brain decides
// every lodEvery-th tick and repeats its last input in between (walking,
// mining, building; a path walk keeps aiming at its corner). How often it
// thinks depends on what is near, decided at each thought:
//
//   - every tick with a visible enemy within lodNearM, hurt lately, an
//     enemy area skill on its way, a mender, mounted, summoned, airborne or
//     in PvE, its HP dropped since the last tick, or its last input held
//     any button besides walking and crouching (a cast, jump, step or
//     mount press must not repeat);
//   - every 2nd tick (15 Hz) with an enemy within quietEnemyM, a human
//     player within lodHumanM (what people see moves smoothly) or a radio
//     call answered;
//   - every 3rd tick (10 Hz) with an enemy within lodMidM;
//   - else every lodFarEvery-th tick (5 Hz).
//
// The ticks are staggered by the bot index. Between two thoughts the
// nearest enemy can come at most lodCloseMps closer: when that could bring
// one within the next band the bot thinks at once (an enemy that appears
// closer, from stealth or round a corner, is seen at the next thought: a
// reaction time).
const (
	quietEnemyM = 50.0
	quietHurt   = 45 // ticks since the last HP loss
	lodNearM    = 25.0
	lodMidM     = 90.0
	lodHumanM   = 60.0
	lodFarEvery = 6
	lodCloseMps = 15.0
)

// quiet reports whether this tick may repeat the last input.
func (br *brain) quiet() bool {
	b := br.b
	hurt := b.hp < br.quietHP
	br.quietHP = b.hp
	every := max(1, br.lodEvery)
	if br.ticks-br.lastAt >= every || (br.ticks+b.cfg.Index)%every == 0 {
		return false // a thinking turn
	}
	const hold = sim.BtnFwd | sim.BtnBack | sim.BtnLeft | sim.BtnRight | sim.BtnCrouch // held, not edge, buttons
	if hurt || b.style == MenderStyle || b.summon != "" || b.mounted || !b.onGround || br.castHeld || br.last.Buttons&^hold != 0 {
		return false
	}
	if br.hurtAt > 0 && br.ticks-br.hurtAt < quietHurt {
		return false
	}
	for i := range br.dangers {
		if br.dangers[i].at >= br.ticks {
			return false
		}
	}
	// the nearest enemy at the last thought, as close as it could be now
	near := br.lodD - lodCloseMps/30*float64(br.ticks-br.lastAt)
	switch {
	case every >= 3 && near <= quietEnemyM, every >= 2 && near <= lodNearM:
		return false
	}
	return true
}

// lodSet picks the think rate at a thought (see quiet).
func (br *brain) lodSet() {
	b := br.b
	br.lodD = math.Inf(1)
	if es := b.enemies(); len(es) > 0 {
		br.lodD = b.dist(es[0].x, es[0].z)
	}
	human := false
	for id := range b.humans {
		if e := b.ents[id]; e != nil && e.state != StateDead && b.dist(e.x, e.z) <= lodHumanM {
			human = true
			break
		}
	}
	switch {
	case br.lodD <= lodNearM:
		br.lodEvery = 1
	case br.lodD <= quietEnemyM || human || br.pingNow() != nil:
		br.lodEvery = 2
	case br.lodD <= lodMidM:
		br.lodEvery = 3
	default:
		br.lodEvery = lodFarEvery
	}
}

// quietWalk re-aims a repeated path walk at its corner (the walk of the
// last thought, as walkTo set it), so the body keeps to the path between
// thoughts.
func (br *brain) quietWalk(in *sim.InputRec) {
	b, n := br.b, &br.nav
	const walk = sim.BtnFwd | sim.BtnBack | sim.BtnLeft | sim.BtnRight
	if n.walkTick != br.lastAt || n.cornerTick != br.lastAt || in.Buttons&walk != sim.BtnFwd || in.Yaw != n.walkYaw {
		return
	}
	if math.Hypot(n.corner[0]-b.pos[0], n.corner[1]-b.pos[2]) > 0.5 {
		in.Yaw = yawTo(n.corner[0]-b.pos[0], n.corner[1]-b.pos[2])
	}
}

// --- fighting --------------------------------------------------------------

// fight aims at e and returns whether to press cast this tick; it walks
// toward e while out of reach.
func (br *brain) fight(e *entity, in *sim.InputRec) bool { return br.fightWith(e, in, nil) }

// fightWith is fight with the skills allow accepts (nil = all).
func (br *brain) fightWith(e *entity, in *sim.InputRec, allow func(*data.Skill) bool) bool {
	b := br.b
	d := b.dist(e.x, e.z)
	in.Yaw = yawTo(e.x-b.pos[0], e.z-b.pos[2])
	in.GX, in.GZ = float32(e.x), float32(e.z)
	slot, sk := br.pickSkill(d, allow)
	if sk != nil && (sk.Geometry == "projectile" || sk.Geometry == "line") {
		dy := (e.y + 1.0) - (b.pos[1] + b.m.Tuning.CastOriginH)
		in.Pitch = float32(math.Atan2(dy, math.Max(d, 0.1)))
	}
	if d > 2.0 {
		if d < 15 {
			in.Buttons |= sim.BtnFwd
			br.nav.reset()
		} else {
			br.walkTo([2]float64{e.x, e.z}, 2, in)
			br.faceWalking(in, yawTo(e.x-b.pos[0], e.z-b.pos[2]))
		}
	}
	if sk == nil || !br.canPress() {
		return false
	}
	in.Slot = uint8(slot)
	return true
}

// canPress: a cast press now would start a skill (gap since the last
// press, Idle or jumping).
func (br *brain) canPress() bool {
	return br.castWait == 0 && !br.castHeld && (br.b.state == StateIdle || br.b.state == StateJump)
}

// pickSkill chooses the strongest affordable skill of the current bar
// (loadoutNow: the infantry loadout, or the summon's skills while
// summoned) whose reach covers d metres (cone/circle in melee, line and
// projectile at range, arc out to its range), among those allow accepts
// (nil = all).
func (br *brain) pickSkill(d float64, allow func(*data.Skill) bool) (int, *data.Skill) {
	b := br.b
	best, bestSlot := (*data.Skill)(nil), -1
	for i, id := range b.loadoutNow() {
		sk := b.skillDef(id)
		if sk == nil || !sk.Enabled || sk.PwCost > b.pw || sk.RequiredEffect != "" || (allow != nil && !allow(sk)) {
			continue
		}
		reach := 0.0
		switch sk.Geometry {
		case "cone":
			reach = sk.RangeM - 0.5
		case "circle":
			reach = sk.RadiusOrHalfWidthM - 0.5
		case "line":
			reach = sk.RangeM - 0.5
		case "arc":
			reach = sk.RangeM - 3
		case "projectile":
			if d < 4 { // melee range: keep Pw for the swings
				continue
			}
			reach = sk.RangeM - 2
		default:
			continue
		}
		if d > reach {
			continue
		}
		if best == nil || sk.Power*max(1, sk.HitCount) > best.Power*max(1, best.HitCount) {
			best, bestSlot = sk, i
		}
	}
	return bestSlot, best
}

// threat is the nearest visible enemy within r metres, or nil.
func (br *brain) threat(r float64) *entity {
	es := br.b.enemies()
	if len(es) > 0 && br.b.dist(es[0].x, es[0].z) <= r {
		return es[0]
	}
	return nil
}

// --- roles -----------------------------------------------------------------

func (br *brain) front(in *sim.InputRec) bool {
	if id := br.frontSummon(); id != "" {
		if e := br.threat(summonDefendM); e != nil {
			return br.fight(e, in)
		}
		if br.goSummon(id, in) {
			return false
		}
	}
	return br.battle(in)
}

// advance walks toward the enemy base, stopping short of its spawn (each
// bot on its own lane of the front line).
func (br *brain) advance(in *sim.InputRec) {
	b := br.b
	eb, ob := b.bases[1-b.team], b.bases[b.team]
	dx, dz := ob[0]-eb[0], ob[1]-eb[1]
	l := math.Max(1, math.Hypot(dx, dz))
	side := (float64(b.cfg.Index%3) - 1) * 12 // spread the front line a little
	goal := [2]float64{eb[0] + dx/l*20 - dz/l*side, eb[1] + dz/l*20 + dx/l*side}
	br.walkTo(goal, 4, in)
}

func (br *brain) builder(in *sim.InputRec) bool {
	b := br.b
	if e := br.threat(defendM); e != nil {
		return br.fight(e, in)
	}
	typ := br.nextBuild()
	if typ == "" {
		return br.carry(in, false)
	}
	cost := br.towerCost
	if st, ok := b.rules.Building(typ); ok {
		cost = st.Cost
	}
	if br.haveSite && br.siteType != typ {
		br.haveSite = false
	}
	if b.held >= cost {
		if !br.haveSite && !br.chooseSite(typ) {
			return br.carry(in, false) // nowhere to build now: help the team instead
		}
		cr := float64(b.m.Config.ConstructionRangeM)
		check := br.ticks >= br.siteCheck
		if check {
			br.siteCheck = br.ticks + 30
		}
		if check && !br.footprintOK(br.site[0], br.site[1], b.m.Tuning.Footprints[typ], math.Inf(1)) {
			// another building went up on it meanwhile (two builders
			// chose one site): choose again
			br.bad[br.cellKey(br.site)] = true
			br.haveSite = false
			return false
		}
		at := br.walkTo(br.site, math.Min(2.5, cr-1), in)
		if n := &br.nav; !at && n.mv == mvNavWait && n.mvTick == br.ticks && n.w != nil && n.w.Partial() && br.ticks-n.waitFrom > 60 {
			// the route ends short of the site and stays so: build from
			// here when in range, else the site is given up
			if b.dist(br.site[0], br.site[1]) <= cr-0.5 {
				at = true
			} else {
				br.bad[br.cellKey(br.site)] = true
				br.haveSite = false
				return false
			}
		}
		if at {
			in.Yaw = yawTo(br.site[0]-b.pos[0], br.site[1]-b.pos[2])
			if br.buildReq == "" && b.onGround {
				br.buildReq = b.nextReq("build")
				br.reqWait = reqTimeout
				b.send(map[string]any{"t": "build", "req": br.buildReq, "type": typ, "x": br.site[0], "z": br.site[1], "rot": 0})
			}
		}
		return false
	}
	// short of funds: take them from the warehouse when it has enough
	if need := cost - b.held; b.warehouse >= need {
		if br.atWarehouse(in) && br.whReq == "" {
			br.whReq = b.nextReq("wh")
			br.reqWait = reqTimeout
			b.send(map[string]any{"t": "warehouse", "req": br.whReq, "n": need, "deposit": false})
		}
		return false
	}
	br.mine(in)
	return false
}

func (br *brain) carrier(in *sim.InputRec) bool {
	if br.carrierSummon() {
		if e := br.threat(defendM); e != nil {
			return br.fight(e, in)
		}
		if br.goSummon("cavalier", in) {
			return false
		}
	}
	if br.scoutEnemySummon(in) {
		return false
	}
	return br.carry(in, true)
}

// carry mines and takes crystals to the warehouse; with trade it also
// hands some to a mining ally first (builders that cannot build only
// deposit, so two of them never pass crystals back and forth).
func (br *brain) carry(in *sim.InputRec, trade bool) bool {
	b := br.b
	if e := br.threat(defendM); e != nil {
		return br.fight(e, in)
	}
	if br.giveFront(in) {
		return false
	}
	if b.held >= carryAt {
		// hand some to a mining ally right here
		if trade && br.tradeWait == 0 {
			if a := br.miningAlly(); a != nil {
				br.tradeWait = tradeGap
				b.send(map[string]any{"t": "trade", "req": b.nextReq("trade"), "to": a.id, "n": min(tradeN, b.held)})
			}
		}
		if b.held >= 2*carryAt {
			if br.atWarehouse(in) && br.whReq == "" {
				br.whReq = b.nextReq("wh")
				br.reqWait = reqTimeout
				b.send(map[string]any{"t": "warehouse", "req": br.whReq, "n": b.held, "deposit": true})
			}
			return false
		}
	}
	br.mine(in)
	return false
}

// miningAlly is a crouching ally within trade range (3D), or nil.
func (br *brain) miningAlly() *entity {
	b := br.b
	r := float64(b.m.Config.TradeRangeM) - 0.5
	var best *entity
	for _, e := range b.ents {
		if !isPlayerKind(e.kind) || e.team != b.team || !e.crouch || e.state == StateDead {
			continue
		}
		dy := e.y - b.pos[1]
		if d := math.Sqrt(b.dist2(e.x, e.z) + dy*dy); d <= r && (best == nil || e.id < best.id) {
			best = e
		}
	}
	return best
}

// atWarehouse walks to the own base (the warehouse) and reports arrival.
func (br *brain) atWarehouse(in *sim.InputRec) bool {
	b := br.b
	base := b.bases[b.team]
	r := float64(b.m.Config.WarehouseRangeM)
	gy := float64(b.mp.World.HeightAt(float32(base[0]), float32(base[1])))
	if b.dist(base[0], base[1]) <= r-3 && math.Abs(b.pos[1]-gy) < 2 {
		return true
	}
	br.walkTo(base, r-3.5, in)
	return false
}

// mine walks to its crystal node and crouches there (mining needs
// crouching, standing still, within mining_range_m). The node is one of the
// own half's nodes (clearly nearer the own base than the enemy's; none: the
// nearest), taken in turn by the team's bots (a war_15 map's flank node gets
// its share of miners).
func (br *brain) mine(in *sim.InputRec) {
	b := br.b
	if !br.haveSpot {
		spot, ok := mineNode(b.mp.Crystals, b.bases[b.team], b.bases[1-b.team], b.cfg.Index/2)
		br.nodeSpot, br.haveSpot = spot, ok
		if !br.haveSpot {
			return
		}
	}
	r := float64(b.m.Config.MiningRangeM)
	ny := float64(b.mp.World.HeightAt(float32(br.nodeSpot[0]), float32(br.nodeSpot[1])))
	dy := b.pos[1] - ny
	if d := math.Sqrt(b.dist2(br.nodeSpot[0], br.nodeSpot[1]) + dy*dy); d <= r-1.5 && b.onGround {
		in.Buttons = sim.BtnCrouch
		br.nav.lastMove = br.ticks
		return
	}
	br.walkTo(br.nodeSpot, 1.5, in)
}

// --- build site --------------------------------------------------------------

// chooseSite picks the build point for a building of type typ whose
// footprint is on Buildable, gentle ground (map files, tuning) and clear of
// the buildings the bot knows of, among those a path reaches:
//   - territory_tower: an own-exclusive cell (territory message) at the
//     edge of the own territory, the one nearest to the enemy base;
//   - siege_foundry: an own-exclusive cell inside the own territory (no
//     enemy or neutral ground within foundryInnerM), nearest to the enemy
//     base (the front part of the own territory);
//   - spirit_gate: a point inside the base radius (base_only), halfway
//     between the base centre and the radius.
func (br *brain) chooseSite(typ string) bool {
	b := br.b
	g := b.terrGrid
	if g == 0 || len(b.terr) != g*g {
		return false
	}
	own := uint8(b.team + 1)
	cell := b.mp.Size / float64(g)
	ownAt := func(x, z float64) bool {
		i, j := int(x/cell), int(z/cell)
		return i >= 0 && j >= 0 && i < g && j < g && b.terr[j*g+i] == own
	}
	ownAround := func(x, z, r float64) bool {
		for k := 0; k < 8; k++ {
			a := float64(k) * math.Pi / 4
			if !ownAt(x+r*math.Cos(a), z+r*math.Sin(a)) {
				return false
			}
		}
		return true
	}
	fp := b.m.Tuning.Footprints[typ]
	slopeMax := math.Tan(float64(b.m.Config.BuildMaxSlopeDeg)*math.Pi/180) * 0.8
	ob, eb := b.bases[b.team], b.bases[1-b.team]
	type cand struct {
		x, z, score float64
	}
	var cs []cand
	add := func(x, z, score float64) {
		if !br.bad[br.cellKey([2]float64{x, z})] && br.footprintOK(x, z, fp, slopeMax) {
			cs = append(cs, cand{x, z, score + 0.2*b.dist(x, z)})
		}
	}
	if typ == "spirit_gate" {
		r := b.rules.Mode.BaseRadiusM - math.Max(fp[0], fp[1])/2 - 1
		for z := ob[1] - r; z <= ob[1]+r; z += 2 {
			for x := ob[0] - r; x <= ob[0]+r; x += 2 {
				if d := math.Hypot(x-ob[0], z-ob[1]); d <= r {
					add(x, z, math.Abs(d-r/2))
				}
			}
		}
	} else {
		// the candidates sample every other cell; team B's lattice is team A's turned 180° (odd
		// cells turn into even ones on an even grid), so on a rotate180 map both sides weigh the
		// same spots
		start := 1
		if b.team == 1 && g%2 == 0 {
			start = 0
		}
		for j := start; j < g; j += 2 {
			for i := start; i < g; i += 2 {
				if b.terr[j*g+i] != own {
					continue
				}
				x, z := (float64(i)+0.5)*cell, (float64(j)+0.5)*cell
				if typ == "siege_foundry" {
					if !ownAround(x, z, foundryInnerM) {
						continue
					}
				} else if ownAround(x, z, edgeProbeM) {
					continue // not at the edge
				}
				add(x, z, math.Hypot(x-eb[0], z-eb[1]))
			}
		}
	}
	// best first (a few tries: the path must reach it)
	for try := 0; try < 6 && len(cs) > 0; try++ {
		k := 0
		for i := range cs {
			if cs[i].score < cs[k].score {
				k = i
			}
		}
		c := cs[k]
		cs[k] = cs[len(cs)-1]
		cs = cs[:len(cs)-1]
		to := [3]float64{c.x, float64(b.mp.World.HeightAt(float32(c.x), float32(c.z))), c.z}
		if br.reachable(to) {
			br.site, br.siteType, br.haveSite = [2]float64{c.x, c.z}, typ, true
			br.nav.reset()
			return true
		}
		br.bad[br.cellKey([2]float64{c.x, c.z})] = true
	}
	return false
}

// footprintOK: inside the map, every overlapped mask cell Buildable, the
// corner slope gentle, and no known building closer than both half
// footprints plus the spacing.
func (br *brain) footprintOK(x, z float64, fp [2]float64, slopeMax float64) bool {
	b := br.b
	mp := b.mp
	minX, minZ, maxX, maxZ := x-fp[0]/2, z-fp[1]/2, x+fp[0]/2, z+fp[1]/2
	if minX < 0 || minZ < 0 || maxX > mp.Size || maxZ > mp.Size {
		return false
	}
	const eps = 1e-9
	c := mp.Cell
	i0, j0 := int(math.Floor(minX/c+eps)), int(math.Floor(minZ/c+eps))
	i1, j1 := int(math.Ceil(maxX/c-eps))-1, int(math.Ceil(maxZ/c-eps))-1
	for j := j0; j <= j1; j++ {
		for i := i0; i <= i1; i++ {
			if !mp.Masks.Buildable.Has(i, j) {
				return false
			}
		}
	}
	h := func(x, z float64) float64 { return float64(mp.World.HeightAt(float32(x), float32(z))) }
	h00, h10, h01, h11 := h(minX, minZ), h(maxX, minZ), h(minX, maxZ), h(maxX, maxZ)
	lo := math.Min(math.Min(h00, h10), math.Min(h01, h11))
	hi := math.Max(math.Max(h00, h10), math.Max(h01, h11))
	if (hi-lo)/math.Hypot(fp[0], fp[1]) > slopeMax {
		return false
	}
	gu := ((h10 - h00) + (h11 - h01)) / (2 * fp[0])
	gv := ((h01 - h00) + (h11 - h10)) / (2 * fp[1])
	if math.Hypot(gu, gv) > slopeMax {
		return false
	}
	for _, o := range b.blds {
		ofp := b.m.Tuning.Footprints[o.Type]
		gap := math.Max(fp[0], fp[1])/2 + math.Max(ofp[0], ofp[1])/2 + b.m.Tuning.MinSpacingM + 2
		if math.Abs(o.X-x) < gap && math.Abs(o.Z-z) < gap {
			return false
		}
	}
	clear := true // keep clear of rocks, bridges and the dressing too
	mp.PropsIn(minX-1, minZ-1, maxX+1, maxZ+1, func(p *mapdata.Prop) bool {
		clear = !(p.Max[0] > float32(minX-1) && p.Min[0] < float32(maxX+1) && p.Max[2] > float32(minZ-1) && p.Min[2] < float32(maxZ+1))
		return clear
	})
	return clear
}

// mineNode is the node a miner of team slot k (bot index / 2) uses: the
// nodes clearly on the own half (nearer the own base than the enemy base
// by over 10 m), nearest first, taken in turn; none on the own half: the
// node nearest the own base.
func mineNode(nodes []mapdata.CrystalNode, own, enemy [2]float64, k int) ([2]float64, bool) {
	type cand struct {
		at [2]float64
		d  float64
	}
	var mine []cand
	best, nearest := math.Inf(1), [2]float64{}
	for _, c := range nodes {
		do := math.Hypot(c.X-own[0], c.Z-own[1])
		de := math.Hypot(c.X-enemy[0], c.Z-enemy[1])
		if do < best {
			best, nearest = do, [2]float64{c.X, c.Z}
		}
		if do < de-10 {
			mine = append(mine, cand{[2]float64{c.X, c.Z}, do})
		}
	}
	if len(mine) == 0 {
		return nearest, !math.IsInf(best, 1)
	}
	// nearest first; nodes at the same distance by their side in the
	// team's own frame (not by the map's node order): on a rotate180 map
	// both teams send slot k to twin nodes (M9)
	dx, dz := enemy[0]-own[0], enemy[1]-own[1]
	side := func(p [2]float64) float64 { return -(p[0]-own[0])*dz + (p[1]-own[1])*dx }
	sort.SliceStable(mine, func(i, j int) bool {
		if math.Abs(mine[i].d-mine[j].d) > 1e-6 {
			return mine[i].d < mine[j].d
		}
		return side(mine[i].at) < side(mine[j].at)
	})
	return mine[k%len(mine)].at, true
}
