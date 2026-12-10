package devbot

import (
	"math"

	"ryoiki/sim"
)

// Sprint (bot-flow round): bots hold Shift where a player would, and keep
// the stamina real (the sim spends and restores it; the bot reads it back
// from its own body in the snapshot):
//   - a long way to walk with no enemy near: a straggler catching up with
//     its place, a respawn walking back to the front, a march to a far
//     spot (the goal over sprintFarM away, the walk going well);
//   - fleeing: an order to break off, or hurt with an enemy close.
//
// A sprint starts only with sprintStartShare of the bar left and ends below
// sprintKeepShare (a reserve to flee with) or when winded, so bots do not
// flicker at an empty bar. Always forward (the sim's rule).
const (
	sprintFarM       = 28.0
	sprintEnemyM     = 20.0 // …and no enemy within engageDist + this
	sprintStartShare = 0.9
	sprintKeepShare  = 0.2
	sprintHurt       = 0.35 // HP share under which a bot near an enemy flees at a sprint
	sprintFleeM      = 25.0
)

// sprint reports whether this tick's walk (in) sprints.
func (br *brain) sprint(in sim.InputRec) bool {
	b := br.b
	if in.Buttons&sim.BtnFwd == 0 || in.Buttons&(sim.BtnBack|sim.BtnCast|sim.BtnCrouch) != 0 || b.mounted || !b.freeToWalk() {
		br.sprinting = false
		return false
	}
	full := br.staminaMax()
	left := full - b.stamUsed
	if full <= 0 || b.winded || left < sprintKeepShare*full {
		br.sprinting = false
		return false
	}
	near := math.Inf(1)
	var en *entity
	if es := b.enemies(); len(es) > 0 {
		en, near = es[0], b.dist(es[0].x, es[0].z)
	}
	want := false
	switch {
	case br.ord.ok && br.ord.retreat && near < br.engageDist()+sprintEnemyM:
		want = true
	case b.maxHP > 0 && float64(b.hp) < sprintHurt*float64(b.maxHP) && near < sprintFleeM:
		// fleeing: the walk leads away from the enemy
		want = math.Hypot(br.goal[0]-en.x, br.goal[1]-en.z) > near+2
	case near > br.engageDist()+sprintEnemyM && br.nav.mv == mvWalk:
		want = b.dist(br.goal[0], br.goal[1]) > sprintFarM
	}
	if want && !br.sprinting && left < sprintStartShare*full {
		want = false
	}
	br.sprinting = want
	return want
}

// staminaMax is a full stamina bar (the map's sim params; 0 without sprint).
func (br *brain) staminaMax() float32 {
	if mp := br.b.mp; mp != nil && mp.Params() != nil {
		return mp.Params().StaminaMax
	}
	return 0
}
