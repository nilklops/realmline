package devbot

import (
	"math"
	"strings"

	"ryoiki/data"
	"ryoiki/sim"
)

// Front fighting (a front bot on foot, brain.front). The aim is a battle
// that looks like one: everyone near the same clash, spread along it, not
// on one spot and not in a conga line, casting a mix of skills.
//
//   - The front: each bot keeps its own estimate of where its side meets
//     the enemy: on the line between the two bases, at the depth of the
//     centroid of the nearest visible enemies (at most frontMaxEnemies
//     within frontSenseM), moved sideways half the centroid's offset from
//     that line (at most frontSideMaxM). Bots see much the same enemies and
//     the sideways pull is damped, so the side shares one front line
//     without talking, even where the ground splits the enemies into
//     groups (river crossings). The
//     estimate follows slowly (frontFollow per tick) and is kept for
//     frontMemory ticks when nothing is in sight (a bot back from the
//     spawn walks to where the fight was); with no sighting at all it
//     falls back to a point just past the edge of the own territory on the
//     line between the bases (fallbackFront), or the map centre. As one
//     side wins locally, the enemies it sees fall back and its front moves
//     with them: the battle shifts.
//   - The band: each bot stands at the front point moved sideways by its
//     own lateral offset (±bandHalfM, redrawn every 15-35 s) and back
//     toward the own base by a depth for its style: melee (vanguard,
//     guardian, infiltrator) at the contact line, casters and the ranger
//     8-20 m behind it, within their skill range.
//   - Targets: an enemy within the style's engage distance, chosen by a
//     score (near, low HP, already fought by an ally within 5 m, the
//     current one a little preferred, plus noise), re-chosen every 0.8-1.6
//     s. Melee closes in and circles; ranged keeps its distance (backs off
//     when pressed) and strafes. Now and then a side step or a jump.
//   - Skills (chooseSkill): a weighted draw among the usable skills of the
//     bar (reach, Pw, required effect): stronger skills weigh more, area
//     skills much more with two or more enemies in the area and little
//     with one, self buffs when missing (more with allies near), skills
//     used in the last few casts much less; a random pause after each cast.
//   - Far shots (farShot): with nobody in the engage distance, a skill
//     reaching past it (遠矢, a barrage) fires at the nearest enemy in its
//     reach (a barrage at the densest spot) while the bot holds its band.
//   - Retreat: under lowHPRetreat % HP, or alone against regroupEnemies
//     enemies, the bot falls back behind its band toward its side for a
//     while (crouching for Pw once safe), then returns; a cooldown keeps
//     it from bouncing.
//
// All randomness comes from the bot's own generator (Bot.rand: Index and
// Config.Seed), so runs are reproducible. Nothing here allocates per tick.

// fightStyle is how a style fights: in melee, as a caster, as an archer.
type fightStyle int

const (
	fightMelee fightStyle = iota
	fightCaster
	fightRanger
)

func fightStyleOf(style string) fightStyle {
	switch style {
	case "vanguard", "guardian", "infiltrator":
		return fightMelee
	case "ranger":
		return fightRanger
	}
	return fightCaster
}

// Battle heuristics (bot behaviour, not game rules).
const (
	frontSenseM     = 70.0 // enemies this close shape the front estimate
	frontMaxEnemies = 12   // at most this many of the nearest enemies
	frontFollow     = 0.04 // share of the way to the measured front per tick
	frontSidePull   = 0.5  // the front's sideways offset: this share of the enemies'
	frontSideMaxM   = 25.0 // and at most this far from the line between the bases
	frontMemory     = 300  // ticks a front seen last stays before the fallback
	fallbackPushM   = 12.0 // fallback front: this far past the own territory edge
	bandHalfM       = 18.0 // lateral place in the band: within ±bandHalfM
	bandRedraw      = 450  // ticks before the place in the band is redrawn (plus up to bandRedrawSpan)
	bandRedrawSpan  = 600  //
	goalMoveM       = 8.0  // the walking goal follows the band point once it moved this far
	edgeMarginM     = 4.0  // band points stay this far inside the map
	meleeEngageM    = 20.0 // melee: fight enemies this close
	rangedEngageM   = 30.0 // casters, ranger: at most this far (their reach + a little)
	leashM          = 22.0 // no target farther than this from the own band point
	rethinkTicks    = 24   // a target is re-chosen after this (plus up to as many again)
	engagedM        = 5.0  // an enemy with an ally this close is "engaged"
	lowHPRetreat    = 30   // retreat under this share (%) of the max HP
	regroupEnemies  = 3    // this many enemies within regroupM, no ally there: fall back
	regroupM        = 14.0 //
	retreatBackM    = 30.0 // a retreat goes this far behind the band point
	retreatTicks    = 210  // a low-HP retreat lasts this (plus up to 120)
	regroupTicks    = 75   // a regroup lasts this (plus up to 45)
	retreatCooldown = 450  // ticks after a retreat before the next
	safeM           = 15.0 // retreating: crouch for Pw with no enemy this close
	defendRetreatM  = 4.0  // retreating: fight back against enemies this close
	castPauseMax    = 20   // extra ticks after a cast press, drawn in [0, castPauseMax)
	strafeEvery     = 30   // ticks between strafe changes (plus up to 45)
	dodgeChance     = 1.0 / 90
	dodgeNearM      = 9.0 // dodge only with the target this close
	dodgeCooldown   = 90  // ticks (plus up to 150)
	recentDamp      = 0.35
	basicWeight     = 0.7  // a 0-Pw basic attack's weight factor
	planBoost       = 3    // the planned skill's weight factor (drawPlan)
	planSave        = 0.05 // another paid skill that would delay the plan
	planTicks       = 600  // a plan not cast by then is drawn again
	holdBasic       = 0.8  // basic attack drawn while saving for the plan: chance to wait instead
	holdTicks       = 12   // that wait (plus up to as much again)
	hideMinPw       = 90   // hide only with this much Pw (the strike from hiding is dear)
	openPower       = 200  // hidden: open with a skill at least this strong (影's first hit marks)
	primeNearM      = 30.0 // prime (呼び水) only with the target this close
	primeTicks      = 450  // a primer is taken as spent after this (the server's prime_ms is longer)
	lookM           = 55.0 // holding its place, the bot watches an enemy this close
	lookTicks       = 45   // …the same one this long
	spotMinR        = 2.5  // ground skills at least this wide aim at the densest enemy spot (groundSpot)
)

// battle is the tick of a front bot on foot that is not on its way to
// summon. It returns whether to press cast.
func (br *brain) battle(in *sim.InputRec) bool {
	if br.v2 {
		return br.battle2(in)
	}
	b := br.b
	es := b.enemies()
	br.senseFront(es)
	if br.ticks >= br.bandAt {
		br.redrawBand()
	}
	if br.retreating(es) {
		return br.retreat(es, in)
	}
	if e := br.chooseTarget(es); e != nil {
		return br.engage(e, es, in)
	}
	br.holdBand(in)
	return br.farShot(es, in)
}

// axis: u the unit vector from the own base toward the enemy base, v
// perpendicular to it (the band's direction), l the distance.
func (br *brain) axis() (u, v [2]float64, l float64) {
	b := br.b
	if br.ord.ok { // the army's facing (army.go)
		u = br.ord.u
		return u, [2]float64{-u[1], u[0]}, math.Hypot(b.bases[1-b.team][0]-b.bases[b.team][0], b.bases[1-b.team][1]-b.bases[b.team][1])
	}
	ob, eb := b.bases[b.team], b.bases[1-b.team]
	dx, dz := eb[0]-ob[0], eb[1]-ob[1]
	l = math.Hypot(dx, dz)
	if l < 1 {
		return [2]float64{1, 0}, [2]float64{0, 1}, 1
	}
	u = [2]float64{dx / l, dz / l}
	return u, [2]float64{-u[1], u[0]}, l
}

// baseAxis is axis without the army's facing: always the own base →
// enemy base line.
func (br *brain) baseAxis() (u, v [2]float64, l float64) {
	b := br.b
	ob, eb := b.bases[b.team], b.bases[1-b.team]
	if b.team < 0 || b.team > 1 {
		return [2]float64{1, 0}, [2]float64{0, 1}, 1
	}
	dx, dz := eb[0]-ob[0], eb[1]-ob[1]
	l = math.Hypot(dx, dz)
	if l < 1 {
		return [2]float64{1, 0}, [2]float64{0, 1}, 1
	}
	u = [2]float64{dx / l, dz / l}
	return u, [2]float64{-u[1], u[0]}, l
}

// senseFront updates the front estimate from es (enemies(), nearest first).
func (br *brain) senseFront(es []*entity) {
	b := br.b
	var sx, sz float64
	n := 0
	for _, e := range es {
		if n == frontMaxEnemies || b.dist(e.x, e.z) > frontSenseM {
			break
		}
		sx, sz = sx+e.x, sz+e.z
		n++
	}
	var to [2]float64
	switch {
	case n > 0:
		// on the line between the bases at the enemies' depth, pulled
		// sideways only part of the way toward them: one front line for
		// the side, not one spot per group of enemies
		u, v, _ := br.axis()
		ob := b.bases[b.team]
		dx, dz := sx/float64(n)-ob[0], sz/float64(n)-ob[1]
		along := dx*u[0] + dz*u[1]
		side := math.Max(-frontSideMaxM, math.Min(frontSideMaxM, frontSidePull*(dx*v[0]+dz*v[1])))
		to = [2]float64{ob[0] + u[0]*along + v[0]*side, ob[1] + u[1]*along + v[1]*side}
		br.frontSeen = br.ticks
	case br.haveFront && br.ticks-br.frontSeen < frontMemory:
		return
	default:
		to = br.fallbackFront()
	}
	if !br.haveFront {
		br.frontAt, br.haveFront = to, true
		return
	}
	br.frontAt[0] += (to[0] - br.frontAt[0]) * frontFollow
	br.frontAt[1] += (to[1] - br.frontAt[1]) * frontFollow
}

// fallbackFront is the front with no enemy in sight: fallbackPushM past the
// first cell on the line from the own base to the enemy base that is not
// own-exclusive territory (territory message), short of the enemy base; the
// middle between the bases without a territory map.
func (br *brain) fallbackFront() [2]float64 {
	b := br.b
	ob, eb := b.bases[b.team], b.bases[1-b.team]
	mid := [2]float64{(ob[0] + eb[0]) / 2, (ob[1] + eb[1]) / 2}
	g := b.terrGrid
	if g == 0 || len(b.terr) != g*g {
		return mid
	}
	u, _, l := br.axis()
	own := uint8(b.team + 1)
	cell := b.mp.Size / float64(g)
	for s := 0.0; s < l; s += cell {
		x, z := ob[0]+u[0]*s, ob[1]+u[1]*s
		i, j := int(x/cell), int(z/cell)
		if i < 0 || j < 0 || i >= g || j >= g || b.terr[j*g+i] != own {
			s = math.Max(0, math.Min(s+fallbackPushM, l-20))
			return [2]float64{ob[0] + u[0]*s, ob[1] + u[1]*s}
		}
	}
	return mid
}

// redrawBand draws the bot's place in the band: a lateral offset and a
// depth behind the front for its style.
func (br *brain) redrawBand() {
	b := br.b
	br.lateral = (2*b.rand() - 1) * bandHalfM
	switch br.kind {
	case fightMelee:
		br.depth = 1 + 4*b.rand()
	case fightCaster:
		br.depth = 9 + 9*b.rand()
	default:
		br.depth = 12 + 8*b.rand()
	}
	br.bandAt = br.ticks + bandRedraw + int(b.rand()*bandRedrawSpan)
	if br.human {
		br.holdOff = (2*b.rand() - 1) * holdJitter(br.skill)
	}
}

// bandPoint is the bot's place: the front moved back by back metres
// (toward the own base) and sideways by its lateral offset, inside the map.
func (br *brain) bandPoint(back float64) [2]float64 {
	u, v, _ := br.axis()
	p := [2]float64{
		br.frontAt[0] - u[0]*back + v[0]*br.lateral,
		br.frontAt[1] - u[1]*back + v[1]*br.lateral,
	}
	hi := br.b.mp.Size - edgeMarginM
	p[0] = math.Max(edgeMarginM, math.Min(hi, p[0]))
	p[1] = math.Max(edgeMarginM, math.Min(hi, p[1]))
	return p
}

// walkGoal walks toward p through a goal that follows p only once it moved
// goalMoveM (a moving front would otherwise start a path search per tick).
func (br *brain) walkGoal(p [2]float64, arrive float64, in *sim.InputRec) bool {
	br.trackGoal(p)
	return br.walkTo(br.goal, arrive, in)
}

// trackGoal moves the walking goal to p once p moved goalMoveM from it.
func (br *brain) trackGoal(p [2]float64) {
	move := goalMoveM
	if br.ord.form {
		move = formGoalMoveM // a slot in a formation is kept closely (formation.go)
	}
	if !br.haveGoal || math.Hypot(p[0]-br.goal[0], p[1]-br.goal[1]) > move {
		br.goal, br.haveGoal = p, true
	}
}

// holdBand walks to the band point; there, it faces the front and keeps
// moving round its place (steer.go keepMoving), or shuffles sideways with
// an enemy near.
func (br *brain) holdBand(in *sim.InputRec) {
	b := br.b
	arrive := 3.0
	if br.ord.form {
		arrive = formArriveM
	}
	face := func() float32 {
		// face the front; near the front point itself (the wall stands on
		// it) the army's facing, not a point a step away that swings the
		// view round at every shuffle
		u, _, _ := br.axis()
		switch e := br.lookAt(); {
		case e != nil:
			return yawTo(e.x-b.pos[0], e.z-b.pos[2]) // watch the enemy it would shoot at
		case math.Hypot(br.frontAt[0]-b.pos[0], br.frontAt[1]-b.pos[2]) > 6:
			return yawTo(br.frontAt[0]-b.pos[0], br.frontAt[1]-b.pos[2])
		default:
			return yawTo(u[0], u[1])
		}
	}
	if br.holdPlace(br.bandPoint(br.depth), arrive, face, in) {
		// shuffle sideways with an enemy near (the strafe's still draws
		// leave the place's own motion)
		if es := b.enemies(); len(es) > 0 && b.dist(es[0].x, es[0].z) <= calmM+10 {
			const walk = sim.BtnFwd | sim.BtnBack | sim.BtnLeft | sim.BtnRight
			saved := in.Buttons
			in.Buttons &^= walk
			br.strafe(in)
			if in.Buttons&walk == 0 {
				in.Buttons = saved
			}
		}
	}
}

// lookAt is the enemy the bot watches while it holds its place: the
// nearest visible one within lookM, kept for lookTicks (a person keeps an
// eye on one enemy rather than turning to whichever is nearest this tick);
// nil if none.
func (br *brain) lookAt() *entity {
	b := br.b
	es := b.enemies()
	if br.ticks < br.lookUntil {
		for _, e := range es {
			if e.id == br.lookID {
				if b.dist(e.x, e.z) <= lookM+10 {
					return e
				}
				break
			}
		}
	}
	br.lookID, br.lookUntil = 0, br.ticks+lookTicks
	if len(es) == 0 || b.dist(es[0].x, es[0].z) > lookM {
		return nil
	}
	br.lookID = es[0].id
	return es[0]
}

// engageDist is how far the bot takes on enemies: meleeEngageM for melee;
// for the others the reach of their longest attack, plus a little, at most
// rangedEngageM.
func (br *brain) engageDist() float64 {
	if br.kind == fightMelee {
		return meleeEngageM
	}
	r := 0.0
	for _, id := range br.b.loadoutNow() {
		if sk := br.b.skillDef(id); sk != nil && sk.Enabled && sk.Geometry != "self" {
			r = math.Max(r, sk.RangeM)
		}
	}
	return math.Max(meleeEngageM, math.Min(r+4, rangedEngageM))
}

// chooseTarget keeps the current target until its time is up (while it
// stays in reach), then picks again among the enemies in reach and near the
// band (see the file comment); nil if none.
func (br *brain) chooseTarget(es []*entity) *entity {
	b := br.b
	reach := br.engageDist()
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
	if cur != nil && br.ticks < br.targetAt {
		return cur
	}
	home := br.bandPoint(br.depth)
	allies := b.allies()
	var best *entity
	bestS := math.Inf(1)
	for _, e := range es {
		d := b.dist(e.x, e.z)
		if d > reach {
			break
		}
		if d > 6 && math.Hypot(e.x-home[0], e.z-home[1]) > leashM {
			continue // far from the band: leave it to others
		}
		s := d + 6*b.rand()
		if e.maxHP > 0 {
			s += 12 * float64(e.hp) / float64(e.maxHP)
		}
		if e.id == br.target {
			s -= 4
		}
		for _, a := range allies {
			if math.Hypot(a.x-e.x, a.z-e.z) <= engagedM {
				s -= 6
				break
			}
		}
		if s < bestS {
			best, bestS = e, s
		}
	}
	br.targetAt = br.ticks + rethinkTicks + int(b.rand()*rethinkTicks)
	br.target = 0
	if best != nil {
		br.target = best.id
	}
	return best
}

// engage fights e: moves for the style, dodges now and then, and returns
// whether to press cast (the skill drawn by chooseSkill).
func (br *brain) engage(e *entity, es []*entity, in *sim.InputRec) bool {
	b := br.b
	d := b.dist(e.x, e.z)
	face := yawTo(e.x-b.pos[0], e.z-b.pos[2])
	in.Yaw = face
	in.GX, in.GZ = float32(e.x), float32(e.z)
	if br.kind == fightMelee {
		if d > 2.2 {
			br.approach(e, d, in)
		} else {
			br.strafe(in)
		}
	} else {
		keep := br.engageDist() * 0.6
		switch {
		case d > br.engageDist()-6:
			br.approach(e, d, in)
		case d < keep-5:
			in.Buttons |= sim.BtnBack
			br.nav.reset()
		default:
			br.strafe(in)
		}
	}
	br.faceWalking(in, face) // aim at e, still walking the path approach chose
	br.dodge(d, in)
	return br.press(e, d, es, in)
}

// approach walks toward e (straight when near and nothing is in the way,
// else along a path).
func (br *brain) approach(e *entity, d float64, in *sim.InputRec) {
	if d < 15 && br.lineClear(e.x, e.z) {
		in.Buttons |= sim.BtnFwd
		br.nav.reset()
		br.haveGoal = false
		return
	}
	br.walkGoal([2]float64{e.x, e.z}, 2, in)
}

// press draws a skill for e and, when one is usable and a press would
// start it, aims it and returns true.
func (br *brain) press(e *entity, d float64, es []*entity, in *sim.InputRec) bool {
	b := br.b
	if !br.canPress() {
		return false
	}
	slot, sk, _ := br.chooseSkill(e, d, es)
	if sk == nil {
		return false
	}
	if sk.PwCost == 0 && b.pw < br.planCost && b.rand() < holdBasic {
		// low on Pw: let it build up now and then instead of firing the
		// basic attack without end (the bot keeps moving meanwhile)
		br.castWait = holdTicks + int(b.rand()*holdTicks)
		return false
	}
	br.aim(slot, sk, e, d, es, in)
	return true
}

// aim points the press of sk (bar slot) at e, d metres off: pitch for a
// projectile or line, the densest enemy spot for a barrage; and notes the
// cast.
func (br *brain) aim(slot int, sk *data.Skill, e *entity, d float64, es []*entity, in *sim.InputRec) {
	b := br.b
	if br.ord.form && br.ord.hold && br.diveID == 0 && sk.Power > 0 && !strings.HasPrefix(sk.ID, "basic_") &&
		(sk.Geometry == "cone" || sk.Geometry == "line" || sk.Geometry == "dash") {
		// round 4 (a holding squad): a cleave, a line or a dash goes the
		// way it catches the most enemies (one of them in its reach)
		if t, n := br.bestReach(es, e, sk); n > 1 && t != e {
			e, d = t, b.dist(t.x, t.z)
			in.Yaw = yawTo(e.x-b.pos[0], e.z-b.pos[2])
			in.GX, in.GZ = float32(e.x), float32(e.z)
		}
	}
	if sk.Geometry == "projectile" || sk.Geometry == "line" {
		dy := (e.y + 1.0) - (b.pos[1] + b.m.Tuning.CastOriginH)
		in.Pitch = float32(math.Atan2(dy, math.Max(d, 0.1)))
	}
	if sk.Geometry == "ground" && sk.RadiusOrHalfWidthM >= spotMinR {
		// a wide ground skill (a barrage): the densest enemy spot in its reach
		if x, z, n := br.groundSpot(es, sk); n > 0 {
			in.GX, in.GZ = float32(x), float32(z)
		}
	}
	if br.human {
		br.jitterAim(sk, in)
	}
	in.Slot = uint8(slot)
	br.noteCast(sk.ID)
}

// farShot: with no target in reach (engageDist), a skill that reaches past
// it (遠矢 60 m, a barrage 45-50 m) still fires at the nearest enemy in its
// reach (a barrage at the densest spot there), drawn by skillWeight among
// those skills only. The bot keeps walking its band meanwhile. It returns
// whether to press cast.
func (br *brain) farShot(es []*entity, in *sim.InputRec) bool {
	b := br.b
	if len(es) == 0 || !br.canPress() {
		return false
	}
	reach := br.engageDist()
	e := es[0]
	if l := br.lookAt(); l != nil {
		e = l // the enemy it watches (no turning to another for one shot)
	}
	d := b.dist(e.x, e.z)
	lo := b.loadoutNow()
	var w [16]float64
	total := 0.0
	weigh := func() {
		total = 0
		for i, id := range lo {
			if i == len(w) {
				break
			}
			w[i] = 0
			if sk := b.skillDef(id); sk != nil && sk.Geometry != "self" && sk.RangeM > reach {
				w[i] = br.skillWeight(sk, e, d, es, 0)
				total += w[i]
			}
		}
	}
	weigh()
	if total <= 0 && e != es[0] {
		// no skill reaches the watched enemy: the nearest one (bot-pace
		// round: the watched one kept ranged bots from shooting at all)
		e = es[0]
		d = b.dist(e.x, e.z)
		weigh()
	}
	if total <= 0 {
		return false
	}
	r := b.rand() * total
	slot := -1
	for i := range lo {
		if i == len(w) {
			break
		}
		if w[i] <= 0 {
			continue
		}
		slot = i
		if r -= w[i]; r < 0 {
			break
		}
	}
	sk := b.skillDef(lo[slot])
	face := yawTo(e.x-b.pos[0], e.z-b.pos[2])
	br.faceWalking(in, face)
	in.GX, in.GZ = float32(e.x), float32(e.z)
	br.aim(slot, sk, e, d, es, in)
	return true
}

// noteCast remembers a pressed skill (recentFactor) and draws the pause
// after it.
func (br *brain) noteCast(id string) {
	if id == br.plan {
		br.plan, br.planCost = "", 0
	}
	if sk := br.b.skillDef(id); sk != nil {
		switch {
		case sk.Prime:
			br.primedUntil = br.ticks + primeTicks
		case sk.Element != "":
			br.primedUntil = 0 // the spell spends it
		}
	}
	br.recent[br.recentK%len(br.recent)] = id
	br.recentK++
	br.castPause = int(br.b.rand() * castPauseMax)
}

// strafe moves sideways around the facing direction: left, right or not,
// changed every 1-2.5 s.
func (br *brain) strafe(in *sim.InputRec) {
	b := br.b
	if br.ticks >= br.strafeAt {
		switch r := b.rand(); {
		case r < 0.35:
			br.strafeBtn = 0
		case r < 0.675:
			br.strafeBtn = sim.BtnLeft
		default:
			br.strafeBtn = sim.BtnRight
		}
		br.strafeAt = br.ticks + strafeEvery + int(b.rand()*45)
	}
	in.Buttons |= br.strafeBtn
}

// dodge now and then side-steps (a one-tick press: the step starts on the
// rising edge) or jumps while the target is close.
func (br *brain) dodge(d float64, in *sim.InputRec) {
	b := br.b
	if d > dodgeNearM || br.ticks < br.dodgeAt || !b.onGround || b.state != StateIdle || b.rand() >= dodgeChance {
		return
	}
	switch r := b.rand(); {
	case r < 0.4:
		in.Buttons |= sim.BtnStepL
	case r < 0.8:
		in.Buttons |= sim.BtnStepR
	default:
		in.Buttons |= sim.BtnJump
	}
	br.dodgeAt = br.ticks + dodgeCooldown + int(b.rand()*150)
}

// retreating reports whether the bot is (or now starts) falling back: low
// HP, or alone against several enemies; not again during the cooldown.
func (br *brain) retreating(es []*entity) bool {
	b := br.b
	if br.ticks < br.retreatUntil {
		return true
	}
	if br.ticks < br.retreatCool {
		return false
	}
	low := b.maxHP > 0 && b.hp*100 < b.maxHP*lowHPRetreat
	alone := false
	if !low {
		n := 0
		for _, e := range es {
			if b.dist(e.x, e.z) > regroupM {
				break
			}
			n++
		}
		if n >= regroupEnemies {
			as := b.allies()
			alone = len(as) == 0 || b.dist(as[0].x, as[0].z) > regroupM
		}
	}
	if !low && !alone {
		return false
	}
	dur := retreatTicks + int(b.rand()*120)
	if !low {
		dur = regroupTicks + int(b.rand()*45)
	}
	br.retreatUntil = br.ticks + dur
	br.retreatCool = br.retreatUntil + retreatCooldown
	br.target = 0
	return true
}

// retreat walks behind the band (toward the own side), turning to hit
// back when an enemy is right on it, and crouches for Pw once no enemy is
// near.
func (br *brain) retreat(es []*entity, in *sim.InputRec) bool {
	b := br.b
	if len(es) > 0 && br.canPress() {
		if d := b.dist(es[0].x, es[0].z); d <= defendRetreatM {
			// on its heels: turn and hit back for this tick, then walk on
			e := es[0]
			if br.press(e, d, es, in) {
				in.Yaw = yawTo(e.x-b.pos[0], e.z-b.pos[2])
				in.GX, in.GZ = float32(e.x), float32(e.z)
				return true
			}
		}
	}
	back := retreatBackM
	if br.ord.ok {
		back = armyRetreatBackM
		if br.ord.form && br.ord.hold {
			back = holdRetreatBackM // round 4: behind the slot, still with the squad
		}
	}
	if br.walkGoal(br.bandPoint(br.depth+back), 4, in) && b.onGround &&
		(len(es) == 0 || b.dist(es[0].x, es[0].z) > safeM) {
		in.Buttons = sim.BtnCrouch
		br.nav.lastMove = br.ticks
	}
	return false
}

// --- skills ------------------------------------------------------------------

// chooseSkill draws a skill of the bar for target e at d metres by weight
// (skillWeight); -1, nil if none is usable. paid counts the usable skills
// that cost Pw.
func (br *brain) chooseSkill(e *entity, d float64, es []*entity) (slot int, sk *data.Skill, paid int) {
	b := br.b
	if br.plan == "" || br.ticks >= br.planAt {
		br.drawPlan()
	}
	lo := b.loadoutNow()
	var w [16]float64
	total := 0.0
	allies := 0
	for _, a := range b.allies() {
		if b.dist(a.x, a.z) > safeM {
			break
		}
		allies++
	}
	for i, id := range lo {
		if i == len(w) {
			break
		}
		def := b.skillDef(id)
		w[i] = br.skillWeight(def, e, d, es, allies)
		total += w[i]
		if w[i] > 0 && def.PwCost > 0 {
			paid++
		}
	}
	if br.plan != "" && b.pw >= br.planCost {
		for i, id := range lo {
			if id == br.plan && i < len(w) && w[i] == 0 {
				br.planAt = br.ticks // saved up but not usable here: plan anew next time
			}
		}
	}
	if total <= 0 {
		return -1, nil, 0
	}
	r := b.rand() * total
	last := -1
	for i := range lo {
		if i == len(w) {
			break
		}
		if w[i] <= 0 {
			continue
		}
		last = i
		if r -= w[i]; r < 0 {
			break
		}
	}
	return last, b.skillDef(lo[last]), paid
}

// skillWeight is the draw weight of sk against e at d metres (0 = not
// usable now): reach by geometry, Pw, the required effect; power, effects,
// enemies in the area, Pw left and recent use set the weight.
func (br *brain) skillWeight(sk *data.Skill, e *entity, d float64, es []*entity, allies int) float64 {
	b := br.b
	if sk == nil || !sk.Enabled || sk.PwCost > b.pw || sk.ChannelTickMs > 0 || sk.Ally {
		return 0 // (an ally skill, the healer's, is never aimed at an enemy: mendAct)
	}
	if sk.RequiredEffect != "" && !b.hasStatus(sk.RequiredEffect) {
		return 0
	}
	area := 1.0
	switch sk.Geometry {
	case "cone", "line":
		if d > sk.RangeM-0.5 {
			return 0
		}
		if br.ord.form && br.ord.hold && sk.Power > 0 && !strings.HasPrefix(sk.ID, "basic_") {
			// round 4 (a holding squad): a cleave or a line is drawn by
			// the enemies it would catch, like a circle; on one alone the
			// basic attack and the bolts do the work
			_, n := br.bestReach(es, e, sk)
			area = areaFactor(n)
		}
	case "projectile":
		if d < 4 || d > sk.RangeM-2 {
			return 0
		}
	case "arc":
		if d < 6 || d > sk.RangeM-3 {
			return 0
		}
	case "dash":
		if d < 3 || d > sk.RangeM-0.5 {
			return 0
		}
	case "circle":
		n := countWithin(es, b.pos[0], b.pos[2], sk.RadiusOrHalfWidthM-0.5)
		if n == 0 {
			return 0
		}
		area = areaFactor(n)
	case "ground":
		if sk.RadiusOrHalfWidthM >= spotMinR {
			// wide: aimed at the densest spot in reach (press), not at e
			_, _, n := br.groundSpot(es, sk)
			if n == 0 {
				return 0
			}
			area = areaFactor(n)
			break
		}
		if d > sk.RangeM-1 {
			return 0
		}
	case "self":
		return br.buffWeight(sk, d, allies)
	default:
		return 0
	}
	w := math.Max(0.5, math.Sqrt(float64(sk.Power*max(1, sk.HitCount))/100))
	if len(sk.Effects) > 0 {
		w *= 1.25
	}
	if b.hasStatus("stealth") {
		// hidden: the cast ends it and its first hit marks, so open with a
		// heavy strike (急襲) rather than a light one
		if sk.Power < openPower {
			w *= 0.1
		} else {
			w *= 3
		}
	}
	switch {
	case sk.ID == br.plan:
		w *= planBoost
	case br.plan != "" && sk.PwCost > 0 && area < 2 && b.pw < br.planCost+sk.PwCost:
		w *= planSave // it would eat the Pw saved for the plan
	}
	return w * area * br.pwFactor(sk) * br.recentFactor(sk.ID)
}

// drawPlan picks the paid skill the bot saves Pw for next (br.plan),
// uniformly among the bar's attacks that cost Pw, so over a fight every
// skill comes round, the dear ones too; it is drawn again once cast, or
// after planTicks.
func (br *brain) drawPlan() {
	b := br.b
	br.plan, br.planCost = "", 0
	br.planAt = br.ticks + planTicks
	n := 0
	for _, id := range b.loadoutNow() {
		sk := b.skillDef(id)
		if sk == nil || !sk.Enabled || sk.PwCost == 0 || sk.Geometry == "self" || sk.ChannelTickMs > 0 {
			continue
		}
		if n++; b.rand()*float64(n) < 1 { // reservoir: each with chance 1/n
			br.plan, br.planCost = sk.ID, sk.PwCost
		}
	}
}

// buffWeight: a self skill whose status the bot lacks; focus (the
// required effect of other equipped skills) is wanted most, hiding only
// with the target still some way off, the rest while enemies are near, more
// with allies around.
func (br *brain) buffWeight(sk *data.Skill, d float64, allies int) float64 {
	b := br.b
	if sk.Prime {
		// 呼び水: once at a time, with a fight at hand and Pw for a spell after it
		if br.ticks < br.primedUntil || d > primeNearM || b.pw < sk.PwCost+30 {
			return 0
		}
		return 0.8 * br.pwFactor(sk) * br.recentFactor(sk.ID)
	}
	if len(sk.Effects) == 0 {
		return 0
	}
	st := sk.Effects[0].StatusID
	if b.hasStatus(st) {
		return 0
	}
	w := 1.2
	switch {
	case br.needed(st):
		w = 3
	case st == "stealth":
		if d < 5 || b.pw < hideMinPw {
			return 0
		}
	case d > 25:
		return 0
	case allies >= 2:
		w *= 1.5
	}
	return w * br.pwFactor(sk) * br.recentFactor(sk.ID)
}

// needed: an equipped skill requires status st.
func (br *brain) needed(st string) bool {
	for _, id := range br.b.loadoutNow() {
		if sk := br.b.skillDef(id); sk != nil && sk.RequiredEffect == st && st != "stealth" {
			return true
		}
	}
	return false
}

// pwFactor favours cheaper skills a little as Pw runs low; a 0-Pw basic
// attack weighs basicWeight.
func (br *brain) pwFactor(sk *data.Skill) float64 {
	if sk.PwCost == 0 {
		return basicWeight / br.recentFactor(sk.ID) // the filler: not damped by recent use
	}
	return math.Max(0.3, 1-0.5*float64(sk.PwCost)/float64(max(1, br.b.pw)))
}

// recentFactor damps a skill used in the last casts (recentDamp per use).
func (br *brain) recentFactor(id string) float64 {
	f := 1.0
	for _, r := range br.recent {
		if r == id {
			f *= recentDamp
		}
	}
	return f
}

func areaFactor(n int) float64 {
	if n <= 1 {
		return 0.4 * float64(n)
	}
	return math.Min(1+0.75*float64(n), 4)
}

// countWithin counts es within r metres (horizontal) of (x, z).
// groundSpot is where a wide ground skill does most: among the enemies
// within its reach (range_m - 1 of the bot), the one with the most enemies
// within its radius (the nearest on a tie; es is sorted by distance); n = 0
// when no enemy is in reach.
func (br *brain) groundSpot(es []*entity, sk *data.Skill) (x, z float64, n int) {
	b := br.b
	for _, e := range es {
		if b.dist(e.x, e.z) > sk.RangeM-1 {
			break
		}
		if c := countWithin(es, e.x, e.z, sk.RadiusOrHalfWidthM); c > n {
			x, z, n = e.x, e.z, c
		}
	}
	return x, z, n
}

// bestReach is the enemy in sk's reach to aim a cone, line or dash at
// for the most enemies caught (e itself on a tie), and that count.
func (br *brain) bestReach(es []*entity, e *entity, sk *data.Skill) (*entity, int) {
	best, bn := e, br.countReach(es, e, sk)
	for _, o := range es {
		if br.b.dist(o.x, o.z) > sk.RangeM {
			break
		}
		if o == e {
			continue
		}
		if n := br.countReach(es, o, sk); n > bn {
			best, bn = o, n
		}
	}
	return best, bn
}

// countReach counts the enemies a cone or line (or dash) of sk aimed at e
// would catch (its reach from the bot along the aim; a line's or dash's
// half width, a cone's angle).
func (br *brain) countReach(es []*entity, e *entity, sk *data.Skill) int {
	b := br.b
	ax, az := e.x-b.pos[0], e.z-b.pos[2]
	l := math.Hypot(ax, az)
	if l < 1e-6 {
		return 1
	}
	ax, az = ax/l, az/l
	n := 0
	for _, o := range es {
		dx, dz := o.x-b.pos[0], o.z-b.pos[2]
		along := dx*ax + dz*az
		if along < 0 || along > sk.RangeM+0.5 {
			continue
		}
		side := math.Abs(dx*az - dz*ax)
		if sk.Geometry != "cone" {
			if side <= sk.RadiusOrHalfWidthM+0.5 {
				n++
			}
		} else if math.Atan2(side, along) <= sk.AngleDeg/2*math.Pi/180 {
			n++
		}
	}
	return max(n, 1)
}

func countWithin(es []*entity, x, z, r float64) int {
	n := 0
	for _, e := range es {
		if math.Hypot(e.x-x, e.z-z) <= r {
			n++
		}
	}
	return n
}
