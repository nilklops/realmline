package devbot

import (
	"math"

	"ryoiki/sim"
)

// AIv2: team tactics for front bots on foot (Config.AI = AIv2). The
// band, the front estimate and the skill draw are v1's (battle.go); v2
// changes whom a bot fights, when it gives ground and how it moves:
//
//   - Focus fire (chooseTarget2): the target score is built mostly from
//     what every bot of the side sees alike: the enemy's HP share, the
//     damage the side dealt it lately (hit messages, decayed: teamHeat),
//     how many allies stand on it, how many of its own allies stand by it
//     (isolated enemies first), its style (casters and the ranger: less
//     defence) and whether it is hitting one of ours (peel, more for a
//     builder or carrier). The own distance weighs less than in v1 and no
//     noise is added, so nearby bots converge on the same enemy without
//     talking: the shared view is the coordination.
//   - Local force ratio (localRatio): the HP shares of the living enemy
//     and allied players (self included) within ratioM, summons counting
//     summonWeight. Outnumbered (ratio above outnumberedRatio), the bot
//     falls back to its allies' centroid (regroup2) for a short while;
//     outnumbering (ratio under pushRatio), it chases further (a longer
//     leash and reach): collapse on the weak side.
//   - Retreat (retreating2): v1's low-HP retreat, also earlier when two or
//     more enemies hit the bot lately (it is being focused).
//   - Ranged spacing: casters and the ranger hold most of their reach and
//     back off from a melee enemy closing in.
//   - Area dodging: an enemy area skill (cast message: ground aim, or a
//     circle around the caster) about to land on the bot is side-stepped
//     (the step's invincibility covers the rest).
//
// Everything comes from the bot's own wire view (snapshots, player, hit,
// cast messages) and its own generator; there is no shared state.

// AIv2 heuristics.
const (
	heatTau          = 90.0 // ticks: teamHeat decays by e per heatTau
	ratioM           = 16.0 // local force ratio: players this close
	summonWeight     = 3.0  // a summon counts as this many players
	outnumberedRatio = 1.6  // enemy/ally strength above this: regroup
	pushRatio        = 0.6  // below this: chase further
	pushLeashM       = 12.0 // extra leash and reach when pushing
	regroupMinTicks  = 40   // a regroup lasts at least this (plus up to 30)
	regroupCool2     = 45   // ticks after a regroup before the next
	regroupAllyM     = 45.0 // regroup toward allies this close
	focusedHits      = 2    // this many distinct attackers lately: being focused
	focusedTicks     = 60   // "lately"
	focusedHP        = 50   // being focused under this HP share (%): retreat
	rangedHold       = 0.8  // ranged: hold this share of the engage distance
	armyRangedHold   = 0.6  // in an army (army.go)
	armyLowHP        = 22   // in an army: retreat under this HP share (%)
	armyFocusedHP    = 35   // or under this one with armyFocusedHits attackers
	armyFocusedHits  = 3
	armyRetreatBackM = 16.0 // and fall back this far behind the place
	holdRetreatBackM = 7.0  // in a holding squad (formation.go): this far behind the slot
	holdPushM        = 3.0  // a holding squad's flanks: extra leash when pushing
	meleeCloseM      = 7.0  // ranged: a melee enemy this close: back off
	dangerMarginM    = 0.8  // area dodging: inside the radius plus this
	stepLeadTicks    = 9    // dodge: step at most this long before the hit (step invincible 60-510 ms)
	stepGapTicks     = 24   // dodge: ticks between steps
	dodgeMinPower    = 100  // dodge aimed skills of at least this power (areas always)
	rethink2         = 20   // v2 re-chooses its target after this (plus up to as many)
	targetKeep       = 8.0  // the current target's score bonus (a new one must beat it by this)
)

// danger is an enemy area skill about to land: centre, radius, the brain
// tick it is over.
type danger struct {
	x, z, r float64
	at      int  // brain tick the hit lands
	area    bool // an area at (x, z) of radius r; else aimed at the bot
	power   int
	// human play (human.go): the first tick the bot may react, whether it
	// missed the cast, steps as soon as it reacts, or steps the wrong way
	react                int
	ignore, early, wrong bool
}

// v2 state (in brain): see brain.dangers, hitBy, regroupUntil.

// noteHit books a hit message (AIv2): damage of the own side on an enemy
// (teamHeat), an enemy's latest victim on the own side (peel), attackers
// of the bot itself.
func (br *brain) noteHit(src, dst uint32, amount int) {
	if !br.v2 || amount <= 0 {
		return
	}
	b := br.b
	st, ok := br.teamOf(src)
	if !ok {
		return
	}
	if st == b.team {
		if d := b.ents[dst]; d != nil && d.team != b.team {
			d.teamDmg = br.teamHeat(d) + float64(amount)
			d.teamDmgAt = br.ticks
		}
		return
	}
	if s := b.ents[src]; s != nil {
		s.atk, s.atkAt = dst, br.ticks
	}
	if dst == b.id {
		br.hitBy[br.hitByK%len(br.hitBy)] = hitter{src, br.ticks}
		br.hitByK++
	}
}

type hitter struct {
	id   uint32
	tick int
}

// teamOf is the team of actor id as the bot knows it.
func (br *brain) teamOf(id uint32) (int, bool) {
	b := br.b
	if id == b.id {
		return b.team, true
	}
	if e := b.ents[id]; e != nil {
		return e.team, true
	}
	if p, ok := b.players[id]; ok {
		return p.team, true
	}
	return 0, false
}

// teamHeat is the side's recent damage on e (decayed).
func (br *brain) teamHeat(e *entity) float64 {
	if e.teamDmg <= 0 {
		return 0
	}
	return e.teamDmg * math.Exp(-float64(br.ticks-e.teamDmgAt)/heatTau)
}

// noteCast2 books an enemy skill that may land on the bot (AIv2): an
// area (ground aim, or a circle around the caster) the bot stands in, or
// a cone, line, dash or projectile aimed along a yaw that passes the bot;
// the danger is the tick the hit lands (startup, plus the flight).
func (br *brain) noteCast2(id uint32, skill string, yaw, gx, gz float64) {
	if !br.v2 {
		return
	}
	b := br.b
	e := b.ents[id]
	if e == nil || e.team == b.team || e.summon != "" {
		return
	}
	sk := b.m.Skills[skill]
	if sk == nil || sk.Power == 0 && len(sk.Effects) == 0 {
		return
	}
	ms := float64(sk.StartupMs)
	x, z, r := e.x, e.z, sk.RadiusOrHalfWidthM
	area := false
	switch sk.Geometry {
	case "ground":
		x, z, area = gx, gz, true
	case "circle":
		area = true
	case "cone", "line", "dash", "projectile":
		dx, dz := b.pos[0]-e.x, b.pos[2]-e.z
		fx, fz := -math.Sin(yaw), -math.Cos(yaw)
		along := dx*fx + dz*fz
		side := math.Abs(dx*fz - dz*fx)
		if along <= 0 || along > sk.RangeM+1.5 {
			return
		}
		if sk.Geometry == "cone" {
			if math.Atan2(side, along) > (sk.AngleDeg/2+15)*math.Pi/180 {
				return
			}
		} else if side > r+1.2 {
			return
		}
		if sk.Geometry == "projectile" && sk.ProjectileSpeedMps > 0 {
			ms += 1000 * along / sk.ProjectileSpeedMps
		}
		x, z, r = b.pos[0], b.pos[2], 0
	default:
		return
	}
	if area && (r < 1.5 || b.dist(x, z) > r+10) {
		return
	}
	if !br.v2 {
		return
	}
	at := br.ticks + int(ms*30/1000)
	dg := danger{x: x, z: z, r: r, at: at, area: area, power: sk.Power * max(1, sk.HitCount)}
	if br.human {
		br.humanize(&dg, e)
	}
	br.dangers[br.dangerK%len(br.dangers)] = dg
	br.dangerK++
}

// attackers counts distinct enemies that hit the bot in the last
// focusedTicks.
func (br *brain) attackers() int {
	var seen [len(brain{}.hitBy)]uint32
	n := 0
	for _, h := range br.hitBy {
		if h.id == 0 || br.ticks-h.tick > focusedTicks {
			continue
		}
		dup := false
		for _, s := range seen[:n] {
			dup = dup || s == h.id
		}
		if !dup {
			seen[n] = h.id
			n++
		}
	}
	return n
}

// strength is what a player counts for in the force ratio: its HP share,
// a summon summonWeight times that.
func strength(e *entity) float64 {
	s := 1.0
	if e.maxHP > 0 {
		s = float64(e.hp) / float64(e.maxHP)
	}
	if e.kind == KindSummon || e.summon != "" {
		s *= summonWeight
	}
	return s
}

// localRatio is the enemy/ally strength within ratioM of (x, z), the bot
// itself counted as an ally when it is within reach; enemies the number
// of enemies there.
func (br *brain) localRatio(es, as []*entity, x, z float64) (ratio float64, enemies int) {
	b := br.b
	var se, sa float64
	if math.Hypot(b.pos[0]-x, b.pos[2]-z) <= ratioM {
		sa = 1
		if b.maxHP > 0 {
			sa = float64(b.hp) / float64(b.maxHP)
		}
		if b.summon != "" {
			sa *= summonWeight
		}
	}
	for _, e := range es {
		if math.Hypot(e.x-x, e.z-z) <= ratioM {
			se += strength(e)
			enemies++
		}
	}
	for _, a := range as {
		if math.Hypot(a.x-x, a.z-z) <= ratioM {
			sa += strength(a)
		}
	}
	return se / math.Max(sa, 0.1), enemies
}

// battle2 is battle for AIv2.
func (br *brain) battle2(in *sim.InputRec) bool {
	if br.ord.ok {
		return br.armyBattle(in)
	}
	b := br.b
	es := b.enemies()
	br.senseFront(es)
	if br.ticks >= br.bandAt {
		br.redrawBand()
	}
	br.pingOrder() // a human's call (ping.go): the spot is the front now
	as := b.allies()
	ratio, n := br.localRatio(es, as, b.pos[0], b.pos[2])
	if br.dodgeArea(in) {
		return false
	}
	if br.retreating2(es, ratio, n) {
		return br.retreat(es, in)
	}
	if br.ticks < br.regroupUntil {
		return br.regroup2(es, as, in)
	}
	if press, ok := br.mendAct(es, in); ok { // the healer looks after its allies first
		br.holdBand(in)
		return press
	}
	if e := br.chooseTarget2(es, as, ratio); e != nil {
		return br.engage2(e, es, in)
	}
	br.holdBand(in)
	return br.farShot(es, in)
}

// retreating2: v1's low-HP retreat (also when being focused under
// focusedHP), and the start of a regroup when outnumbered.
func (br *brain) retreating2(es []*entity, ratio float64, n int) bool {
	b := br.b
	if br.ticks < br.retreatUntil {
		return true
	}
	if br.ticks < br.retreatCool {
		return false
	}
	hp := 100
	if b.maxHP > 0 {
		hp = b.hp * 100 / b.maxHP
	}
	lowAt, focAt, focN := lowHPRetreat, focusedHP, focusedHits
	if br.ord.ok { // in an army's line (army.go): hold on longer, the line covers
		lowAt, focAt, focN = armyLowHP, armyFocusedHP, armyFocusedHits
	}
	lowAt, focAt = lowAt+br.hpAdj(), focAt+br.hpAdj()
	low := hp < lowAt || (hp < focAt && br.attackers() >= focN)
	if low {
		br.retreatUntil = br.ticks + retreatTicks + int(b.rand()*120)
		br.retreatCool = br.retreatUntil + retreatCooldown
		br.target = 0
		return true
	}
	if n >= 2 && ratio > br.outnumbered() && br.ticks >= br.regroupCool {
		br.regroupUntil = br.ticks + regroupMinTicks + int(b.rand()*30)
		br.regroupCool = br.regroupUntil + regroupCool2
		br.target = 0
	}
	return false
}

// regroup2 walks to the centroid of the allies within regroupAllyM (behind
// the band when none), hitting back at an enemy right on it.
func (br *brain) regroup2(es, as []*entity, in *sim.InputRec) bool {
	b := br.b
	if len(es) > 0 && br.canPress() {
		if d := b.dist(es[0].x, es[0].z); d <= defendRetreatM {
			e := es[0]
			if br.press(e, d, es, in) {
				in.Yaw = yawTo(e.x-b.pos[0], e.z-b.pos[2])
				in.GX, in.GZ = float32(e.x), float32(e.z)
				return true
			}
		}
	}
	if br.ord.form && br.ord.hold && !br.ord.retreat {
		// round 4: the squad is the group: regroup at the slot
		br.walkGoal(br.bandPoint(br.depth), formArriveM, in)
		return false
	}
	p, ok := br.allyCentroid(as)
	if !ok {
		p = br.bandPoint(br.depth + retreatBackM)
	}
	br.walkGoal(p, 3, in)
	return false
}

// allyCentroid is the mean position of the allies within regroupAllyM.
func (br *brain) allyCentroid(as []*entity) ([2]float64, bool) {
	b := br.b
	var sx, sz float64
	n := 0
	for _, a := range as {
		if b.dist(a.x, a.z) > regroupAllyM {
			break
		}
		sx, sz = sx+a.x, sz+a.z
		n++
	}
	if n == 0 {
		return [2]float64{}, false
	}
	return [2]float64{sx / float64(n), sz / float64(n)}, true
}

// chooseTarget2 is chooseTarget for AIv2 (see the file comment).
func (br *brain) chooseTarget2(es, as []*entity, ratio float64) *entity {
	b := br.b
	reach, leash := br.engageDist(), leashM
	if br.ord.ok {
		leash = br.ord.leash
	}
	leash = math.Max(2, leash+br.leashAdj()*leash/leashM)
	hold := br.ord.form && br.ord.hold
	if ratio < pushRatio && !br.holdsSlot() {
		if hold {
			leash += holdPushM // round 4: a holding squad's flanks lean in a little
		} else {
			reach, leash = reach+pushLeashM, leash+pushLeashM
		}
	}
	home := br.bandPoint(br.depth)
	var cur *entity
	for _, e := range es {
		if e.id == br.target {
			cur = e
			break
		}
	}
	if cur != nil && b.dist(cur.x, cur.z) > reach+8 {
		cur = nil
	}
	if cur != nil && hold && b.dist(cur.x, cur.z) > 3 && math.Hypot(cur.x-home[0], cur.z-home[1]) > leash+leaveSlotM {
		cur = nil // round 4: let it go rather than chase it out of the line
	}
	if cur != nil && br.ticks < br.targetAt {
		return cur
	}
	var best *entity
	bestS := math.Inf(1)
	for _, e := range es {
		d := b.dist(e.x, e.z)
		if d > reach {
			break
		}
		if d > 6 && math.Hypot(e.x-home[0], e.z-home[1]) > leash {
			continue
		}
		if d > 4 && !br.inFrontage(e) {
			continue // round 4: outside the squad's frontage: another squad's
		}
		if s := br.targetScore(e, d, es, as); s < bestS {
			best, bestS = e, s
		}
	}
	br.targetAt = br.ticks + rethink2 + int(b.rand()*rethink2)
	if cur != nil && best != nil && best != cur && br.human {
		// turning to another enemy takes a reaction time: the bot keeps
		// on the current one until then (no snapping from one to the next).
		// The time runs from the first moment a switch was due, whichever
		// enemy is best when it ends (bot-pace round: restarting it for
		// every new best kept bots on a worse target for seconds), and a
		// current target out of reach is let go at once.
		if br.pendID == 0 {
			br.pendID, br.pendAt = best.id, br.ticks+int(br.reactionMs()*30/1000)
		}
		if br.ticks < br.pendAt && b.dist(cur.x, cur.z) <= reach {
			br.targetAt = br.pendAt
			return cur
		}
	}
	br.pendID = 0
	br.target = 0
	if best != nil {
		br.target = best.id
	}
	return best
}

// targetScore is the AIv2 target score of e at d metres (lower first).
func (br *brain) targetScore(e *entity, d float64, es, as []*entity) float64 {
	b := br.b
	s := 0.6 * d
	if e.maxHP > 0 {
		s += 20 * float64(e.hp) / float64(e.maxHP)
	}
	s -= math.Min(10, br.teamHeat(e)/40)
	on, by := 0, 0
	for _, a := range as {
		if math.Hypot(a.x-e.x, a.z-e.z) <= engagedM+1 {
			on++
		}
	}
	for _, o := range es {
		if o != e && math.Hypot(o.x-e.x, o.z-e.z) <= 7 {
			by++
		}
	}
	s -= 5 * math.Min(float64(on), 3) * br.focusW()
	s += 2.5 * math.Min(float64(by), 4)
	switch fightStyleOf(e.style) {
	case fightCaster, fightRanger:
		if e.style != "" {
			s -= 3
		}
	}
	if e.kind == KindSummon || e.summon != "" {
		s += 8 // a summon soaks up a lot: infantry first
	}
	if e.atk != 0 && br.ticks-e.atkAt < focusedTicks {
		switch {
		case e.atk == b.id:
			s -= 3
		default:
			s -= 3
			if pi, ok := b.players[e.atk]; ok {
				if i, ok := IndexOfName(pi.name); ok && RoleIn(i, b.rules.Mode.PlayersPerTeam) != RoleFront {
					s -= 5 // peel for a builder or carrier
				}
			}
		}
	}
	s -= br.pingBonus(e)
	if e.id == br.target {
		s -= targetKeep // commitment: another must be clearly better
	}
	return s
}

// engage2 is engage for AIv2: ranged styles hold most of their reach and
// back off from melee enemies closing in.
func (br *brain) engage2(e *entity, es []*entity, in *sim.InputRec) bool {
	if br.ord.form && !br.ord.retreat {
		if press, ok := br.engageInSlot(e, es, in); ok {
			return press
		}
	}
	if br.kind == fightMelee {
		return br.engage(e, es, in)
	}
	b := br.b
	d := b.dist(e.x, e.z)
	face := yawTo(e.x-b.pos[0], e.z-b.pos[2])
	in.Yaw = face
	in.GX, in.GZ = float32(e.x), float32(e.z)
	reach := br.engageDist()
	hold := rangedHold
	if br.ord.ok {
		hold = armyRangedHold // in an army's line: closer, in the crowd
	}
	keep := reach * (hold + br.holdOff + br.holdAdj())
	close := false
	for _, o := range es {
		if b.dist(o.x, o.z) > meleeCloseM {
			break
		}
		if o.style == "" || fightStyleOf(o.style) == fightMelee {
			close = true
			break
		}
	}
	close = br.noticed(close)
	switch {
	case close || d < keep-6:
		in.Buttons |= sim.BtnBack
		br.nav.reset()
	case d > reach-4:
		br.approach(e, d, in)
	default:
		br.strafe(in)
	}
	br.faceWalking(in, face)
	br.dodge(d, in)
	return br.press(e, d, es, in)
}

// dodgeArea side-steps an enemy skill about to land on the bot (true:
// stepped this tick): pressed within stepLeadTicks of the hit, so the
// step's invincible window covers it; an area is left sideways away
// from its centre, an aimed skill to a random side.
func (br *brain) dodgeArea(in *sim.InputRec) bool {
	b := br.b
	if !b.onGround || b.state != StateIdle || br.ticks < br.dodgeAt {
		return false
	}
	for i := range br.dangers {
		dz := &br.dangers[i]
		if dz.ignore || dz.at < br.ticks || br.ticks < dz.react {
			continue
		}
		if dz.at-br.ticks > stepLeadTicks && !dz.early {
			continue
		}
		if br.human && dz.at-br.ticks < 2 {
			continue // too late: the invincible window would open after the hit
		}
		dx, dzz := b.pos[0]-dz.x, b.pos[2]-dz.z
		if dz.area && math.Hypot(dx, dzz) > dz.r+dangerMarginM {
			continue
		}
		if dz.power < dodgeMinPower && !dz.area {
			continue
		}
		s, c := math.Sincos(float64(in.Yaw))
		right := [2]float64{c, -s}
		side := dx*right[0] + dzz*right[1]
		if !dz.area {
			side = b.rand() - 0.5
		}
		if dz.wrong {
			side = -side
		}
		if side >= 0 {
			in.Buttons |= sim.BtnStepR
		} else {
			in.Buttons |= sim.BtnStepL
		}
		dz.at = -1
		br.dodgeAt = br.ticks + stepGapTicks
		return true
	}
	return false
}
