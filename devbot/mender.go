package devbot

import (
	"math"

	"ryoiki/data"
	"ryoiki/sim"
)

// The healer's brain, 祈り手.
//
// A mender fights as a caster (fightCaster: the band's caster depth, a
// squad's back line), but before choosing an enemy it looks after its
// allies (mendAct), in this order:
//
//  1. Flee when targeted: an enemy within menderFleeM — 光の環 (light_ring)
//     when it is within the ring and the ring is ready, else a short
//     retreat toward its side.
//  2. 清め (purify): at least menderPurifyN allies within the cleanse
//     circle carry a cleansable status (the healer itself counts; read
//     from the snapshot's status bits).
//  3. 癒しの泉 (spring): the centre of the largest cluster of hurt allies
//     (under menderHurtHP), at least menderSpringN within the spring's
//     radius of one of them, in reach. 3b. 薬香の煙 (incense_mend, the
//     crafted censer staff's zone): the same with menderIncenseN allies
//     that are hurt or carry a cleansable status.
//  4. 加護 (aegis): an ally under menderAegisHP with an enemy within
//     menderAegisNearM of it.
//  5. 癒しの光 (mend): the ally (or itself) with the lowest HP share under
//     menderMendHP, in reach.
//  6. 追い風 (tailwind): its squad charges (or, alone, an enemy is near)
//     with at least menderHasteN allies within the circle and none of
//     them hasted.
//
// Otherwise it fights as usual; skillWeight never draws an ally skill
// against an enemy. One ally skill press per decision, no randomness
// beyond the brain's own pauses.

// healer heuristics (bot behaviour, not game rules)
const (
	menderFleeM      = 5.0
	menderPurifyN    = 2
	menderHurtHP     = 0.85
	menderSpringN    = 3
	menderIncenseN   = 2
	menderAegisHP    = 0.5
	menderAegisNearM = 6.0
	menderMendHP     = 0.7
	menderHasteN     = 3
	menderFleeTicks  = 45 // a flight lasts this (plus up to as much again)
	menderReachSlack = 1.0
	humanHealW       = 1.35 // a human ally's HP share counts divided by this (mend choice)
)

// Healer skill ids (master).
const (
	mendSkillID    = "mend"
	springSkillID  = "spring"
	aegisSkillID   = "aegis"
	purifySkillID  = "purify"
	hasteSkillID   = "tailwind"
	ringSkillID    = "light_ring"
	incenseSkillID = "incense_mend" // crafting.json, the censer staff
	hasteStatusID  = "haste"
	aegisStatusID  = "aegis"
)

// ward is one ally as the healer sees it (itself included): where, its HP
// share and its status bits.
type ward struct {
	x, z   float64
	hp     float64
	status uint32
	self   bool
	// prio: the HP share the mend choice counts (hp, lower for a human
	// ally and for the caller of a heal the healer answers: ping.go)
	prio float64
}

// mendAct runs the healer's own decisions; ok false: nothing to do for an
// ally now (fight as usual). press: cast.
func (br *brain) mendAct(es []*entity, in *sim.InputRec) (press, ok bool) {
	b := br.b
	if b.style != MenderStyle || b.summon != "" {
		return false, false
	}
	// 1. flee
	if len(es) > 0 {
		e := es[0]
		if d := b.dist(e.x, e.z); d <= menderFleeM {
			if sk := b.skillDef(ringSkillID); sk != nil && d <= sk.RadiusOrHalfWidthM && br.canPress() {
				if slot, s := br.skillSlot(ringSkillID); s != nil {
					in.Yaw = yawTo(e.x-b.pos[0], e.z-b.pos[2])
					in.Slot = uint8(slot)
					br.noteCast(s.ID)
					return true, true
				}
			}
			if br.ticks >= br.retreatUntil {
				br.retreatUntil = br.ticks + menderFleeTicks + int(b.rand()*menderFleeTicks)
			}
			br.target = 0
			return br.retreat(es, in), true
		}
	}
	if !br.canPress() {
		return false, false
	}
	ws := br.wards()
	// 2. 清め
	if slot, sk := br.skillSlot(purifySkillID); sk != nil {
		n := 0
		for _, w := range ws {
			if b.dist(w.x, w.z) <= sk.RadiusOrHalfWidthM && br.cleansable(w.status) {
				n++
			}
		}
		if n >= menderPurifyN || (n >= 1 && br.cleansable(b.status) && b.hasStatus("disarm")) {
			in.Slot = uint8(slot)
			br.noteCast(sk.ID)
			return true, true
		}
	}
	// 3. 癒しの泉 on the largest cluster of hurt allies
	if slot, sk := br.skillSlot(springSkillID); sk != nil {
		if n, x, z := br.cluster(ws, sk, func(w ward) bool { return w.hp < menderHurtHP }); n >= menderSpringN {
			return br.pressAlly(slot, sk, x, z, in), true
		}
	}
	// 3b. 薬香の煙 (the crafted censer staff): a smaller cluster, hurt or
	// carrying a status it cleanses
	if slot, sk := br.skillSlot(incenseSkillID); sk != nil {
		if n, x, z := br.cluster(ws, sk, func(w ward) bool { return w.hp < menderHurtHP || br.cleansable(w.status) }); n >= menderIncenseN {
			return br.pressAlly(slot, sk, x, z, in), true
		}
	}
	// 4. 加護 on a low ally under attack
	if slot, sk := br.skillSlot(aegisSkillID); sk != nil {
		for _, w := range ws {
			if w.hp >= menderAegisHP || w.status&b.statusBit[aegisStatusID] != 0 || b.dist(w.x, w.z) > sk.RangeM-menderReachSlack {
				continue
			}
			for _, e := range es {
				if math.Hypot(e.x-w.x, e.z-w.z) <= menderAegisNearM {
					return br.pressAlly(slot, sk, w.x, w.z, in), true
				}
			}
		}
	}
	// 5. 癒しの光 on the lowest
	if slot, sk := br.skillSlot(mendSkillID); sk != nil {
		var best *ward
		for i := range ws {
			w := &ws[i]
			if w.prio >= menderMendHP || b.dist(w.x, w.z) > sk.RangeM-menderReachSlack {
				continue
			}
			if best == nil || w.prio < best.prio {
				best = w
			}
		}
		if best != nil {
			return br.pressAlly(slot, sk, best.x, best.z, in), true
		}
	}
	// 6. 追い風 with the squad's charge
	if slot, sk := br.skillSlot(hasteSkillID); sk != nil {
		charge := (br.ord.form && chargeNow(es, br.ord.front)) || (!br.ord.ok && len(es) > 0 && b.dist(es[0].x, es[0].z) <= 20)
		if charge {
			n, hasted := 0, false
			for _, w := range ws {
				if w.self || b.dist(w.x, w.z) > sk.RadiusOrHalfWidthM {
					continue
				}
				n++
				hasted = hasted || w.status&b.statusBit[hasteStatusID] != 0
			}
			if n >= menderHasteN && !hasted {
				in.Slot = uint8(slot)
				br.noteCast(sk.ID)
				return true, true
			}
		}
	}
	return false, false
}

// cluster finds, for a ground ally zone sk, the largest group of wards
// that want it: centred on one of them in reach, the count within the
// zone's radius and their centre (n 0: none, or the centre out of reach).
func (br *brain) cluster(ws []ward, sk *data.Skill, want func(ward) bool) (n int, x, z float64) {
	b := br.b
	for _, c := range ws {
		if !want(c) || b.dist(c.x, c.z) > sk.RangeM-menderReachSlack {
			continue
		}
		k, sx, sz := 0, 0.0, 0.0
		for _, w := range ws {
			if want(w) && math.Hypot(w.x-c.x, w.z-c.z) <= sk.RadiusOrHalfWidthM {
				k++
				sx, sz = sx+w.x, sz+w.z
			}
		}
		if k > n {
			n, x, z = k, sx/float64(k), sz/float64(k)
		}
	}
	if n > 0 && b.dist(x, z) > sk.RangeM-menderReachSlack {
		return 0, 0, 0
	}
	return n, x, z
}

// wards lists the healer itself and its visible living allies (infantry
// and summoned players).
func (br *brain) wards() []ward {
	b := br.b
	out := br.wardBuf[:0]
	self := 1.0
	if b.maxHP > 0 {
		self = float64(b.hp) / float64(b.maxHP)
	}
	out = append(out, ward{x: b.pos[0], z: b.pos[2], hp: self, status: b.status, self: true, prio: self})
	p := br.pingNow()
	for _, a := range b.allies() {
		hp := 1.0
		if a.maxHP > 0 {
			hp = float64(a.hp) / float64(a.maxHP)
		}
		prio := hp
		if _, bot := IndexOfName(a.name); !bot && a.name != "" {
			prio = hp / humanHealW // a human ally first (a good teammate)
		}
		if p != nil && p.heal && a.id == p.from {
			prio -= pingHealBias
		}
		out = append(out, ward{x: a.x, z: a.z, hp: hp, status: a.status, prio: prio})
	}
	br.wardBuf = out
	return out
}

// cleansable: the status bits hold one the cleanse removes (tuning
// mass_war.cleanse_ids).
func (br *brain) cleansable(bits uint32) bool {
	b := br.b
	for _, id := range b.m.Tuning.MassWar.CleanseIDs {
		if bit := b.statusBit[id]; bit != 0 && bits&bit != 0 {
			return true
		}
	}
	return false
}

// pressAlly presses the ally ground skill sk (bar slot) at the point.
func (br *brain) pressAlly(slot int, sk *data.Skill, x, z float64, in *sim.InputRec) bool {
	b := br.b
	in.Yaw = yawTo(x-b.pos[0], z-b.pos[2])
	in.GX, in.GZ = float32(x), float32(z)
	in.Slot = uint8(slot)
	br.noteCast(sk.ID)
	return true
}
