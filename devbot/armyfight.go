package devbot

import (
	"math"

	"ryoiki/data"
	"ryoiki/sim"
)

// How a bot under a commander's order fights (army.go). The commander's
// line takes the place of the bot's own front estimate and band: the bot
// stands at the line moved back by its style's depth (battle.go
// redrawBand) and sideways by its place in the line, and from there it
// fights like AIv2 (focus fire, local regroups, low-HP retreats, ranged
// spacing, dodging), only with the order's leash. On a fallback it breaks
// off; with no enemy in reach it knocks down the enemy building the
// commander holds the army at.

// armyBattle is battle2 for a bot with an order.
func (br *brain) armyBattle(in *sim.InputRec) bool {
	b := br.b
	o := &br.ord
	es := b.enemies()
	as := b.allies()
	br.frontAt, br.haveFront, br.frontSeen = o.front, true, br.ticks
	if br.ticks >= br.bandAt {
		br.redrawBand()
	}
	if o.sq == sqArmy {
		br.lateral = o.lateral + br.latJit
	}
	if o.form { // a slot in a squad's formation (formation.go)
		br.lateral, br.depth = o.lateral+0.15*br.latJit, o.depth
	}
	if br.pingOrder() { // a human's call (ping.go): the spot is the place now
		br.lateral = o.lateral + br.latJit
	}
	ratio, n := br.localRatio(es, as, b.pos[0], b.pos[2])
	if br.dodgeArea(in) {
		br.fmode = fmDodge
		return false
	}
	if o.retreat {
		br.fmode = fmBreakOff
		br.regroupUntil, br.retreatUntil, br.target = 0, 0, 0
		return br.breakOff(es, in)
	}
	if br.retreating2(es, ratio, n) {
		br.fmode = fmRetreat
		return br.retreat(es, in)
	}
	if br.ticks < br.regroupUntil {
		br.fmode = fmRegroup
		return br.regroup2(es, as, in)
	}
	if o.form {
		if press, done := br.formationAct(es, in); done {
			return press
		}
	}
	if press, ok := br.mendAct(es, in); ok { // the healer looks after its allies first
		br.fmode = fmHold
		if !o.form || !br.walkGoal(br.bandPoint(br.depth), formArriveM, in) {
			br.holdBand(in)
		}
		return press
	}
	if e := br.chooseTarget2(es, as, ratio); e != nil {
		br.fmode = fmEngage
		return br.engage2(e, es, in)
	}
	if o.raze != 0 {
		if press, ok := br.razeBuilding(o.raze, in); ok {
			br.fmode = fmRaze
			return press
		}
	}
	br.fmode = fmHold
	br.holdBand(in)
	return br.farShot(es, in)
}

// breakOff walks to the bot's place (behind the rally line), turning to hit
// back only at an enemy right on it.
func (br *brain) breakOff(es []*entity, in *sim.InputRec) bool {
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
	face := func() float32 { u, _, _ := br.axis(); return yawTo(u[0], u[1]) }
	if br.holdPlace(br.bandPoint(br.depth), 4, face, in) && b.onGround && (len(es) == 0 || b.dist(es[0].x, es[0].z) > safeM) && b.pw < br.maxPw() {
		in.Buttons = sim.BtnCrouch // at the rally: Pw back while the army regroups (full: it keeps moving)
		br.nav.lastMove = br.ticks
	}
	return false
}

// maxPw is the bot's full Pw (its style's; 100 if unknown).
func (br *brain) maxPw() int {
	if st := br.b.m.Styles[br.b.style]; st != nil && st.PW > 0 {
		return st.PW
	}
	return 100
}

// razeMaxM: a bot takes on the building the army is held at from at most
// this far (else it keeps its place).
const razeMaxM = 70.0

// razeBuilding attacks enemy building id (aims at its centre, walks into
// reach of the chosen skill); ok is false when the building is gone or far.
func (br *brain) razeBuilding(id uint32, in *sim.InputRec) (press, ok bool) {
	b := br.b
	var x *building
	for i := range b.blds {
		if b.blds[i].ID == id {
			x = &b.blds[i]
			break
		}
	}
	if x == nil || x.Team == b.team || !x.Done {
		return false, false
	}
	d := b.dist(x.X, x.Z)
	if d > razeMaxM {
		return false, false
	}
	fp := b.m.Tuning.Footprints[x.Type]
	half := math.Min(fp[0], fp[1]) / 2
	edge := math.Max(0.5, d-half)
	face := yawTo(x.X-b.pos[0], x.Z-b.pos[2])
	attack := func(sk *data.Skill) bool {
		return sk.Geometry != "self" && sk.Geometry != "dash" && sk.ChannelTickMs == 0
	}
	slot, sk := br.pickSkill(edge, attack)
	if sk == nil {
		br.walkGoal([2]float64{x.X, x.Z}, half+1.2, in)
		br.faceWalking(in, face)
		return false, true
	}
	in.Yaw = face
	in.GX, in.GZ = float32(x.X), float32(x.Z)
	if sk.Geometry == "projectile" || sk.Geometry == "line" {
		gy := float64(b.mp.World.HeightAt(float32(x.X), float32(x.Z))) + 2.5
		in.Pitch = float32(math.Atan2(gy-(b.pos[1]+b.m.Tuning.CastOriginH), math.Max(d, 0.1)))
	}
	br.strafe(in)
	if !br.canPress() {
		return false, true
	}
	in.Slot = uint8(slot)
	br.noteCast(sk.ID)
	return true, true
}

// armyHold walks a summoned army member to its place behind the line
// (instead of advance: the enemy base).
func (br *brain) armyHold(back float64, in *sim.InputRec) {
	br.frontAt, br.haveFront = br.ord.front, true
	br.lateral = br.ord.lateral + br.latJit
	br.walkGoal(br.bandPoint(back), 4, in)
}
