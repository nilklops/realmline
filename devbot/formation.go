package devbot

import (
	"math"
	"slices"

	"ryoiki/data"
	"ryoiki/sim"
)

// Formations (mass-war round 15): with ArmyHub.Formation the commander
// splits its army into squads of squadMax or fewer (6-10 at war_30 and
// war_50) and gives every member a slot in its squad's formation instead of
// a place along one long line. The aim is to exercise the mass-war rules
// (the guardian wall, the area share, barrages, divers) the way a crowd of
// people would: bunched in lines, not spread out one by one.
//
//   - Squads (buildSquads): the army members sorted by style (the
//     styleCycle order) and rank, dealt round robin, so every squad gets the
//     same mix of styles. They stay fixed for the roster: a respawned member
//     walks back to its slot.
//   - The squad anchor is the point its front line stands on. The squads
//     stand side by side along the army's line (squadGap apart around the
//     commander's anchor). In an engagement each squad bends toward the
//     enemies near it (squadSenseM): its anchor moves to just short of their
//     centroid and its facing turns toward them, so the squads meet the
//     nearest clash rather than one point of the army. Within squadFormM
//     of that point the anchor leads the members' own front by at most
//     squadLeadM along the navmesh path (the squad closes in as a
//     formation); farther off the members walk there on their own paths.
//   - Slot keeping: the walking goal follows a slot that moved
//     formGoalMoveM and a member arrives within formArriveM; in a fight the
//     back line shoots from its slot and the wall steps out only to enemies
//     within slotMeleeM of its slot (engageInSlot).
//   - Slots (assignSlots), relative to the anchor and the squad's facing:
//     guardians in the front line wallGapM apart; vanguards (and other melee)
//     on the flanks of that line, infiltrators in a second line behind the
//     flanks; casters casterDepthM and rangers rangerDepthM behind it,
//     backGapM apart. A squad without guardians puts its vanguards in front.
//   - Bot side (formationAct): the wall holds (a short leash), and a
//     guardian braces (guard_stance) when an enemy caster or ranger within
//     braceM faces it (braceThreat); flanks and the second line hold until
//     an enemy comes within chargeM of the squad's front, then charge (a
//     long leash); a charging infiltrator dives at the nearest enemy caster
//     or ranger behind the enemy line (diveTarget). Casters keep drawing
//     their barrages at the densest enemy spot (battle.go groundSpot).
//
// Round 4 (ArmyHub.HoldLine, on with NewFormationHub): the squads hold
// their line in contact. The anchor steps as a unit (anchorStepM) and leads
// the members near their slots along the path at any distance; a stance
// (squadStance: press, hold, give ground) sets how close it stands; at a
// choke the slots fold into a column (fitFrontage, fitSlot); the members
// keep slot discipline (holdsSlot, inFrontage, the leash, regroups and
// retreats at the slot, the back line firing from its slot); and the
// infiltrators dive only an exposed back line, with their kit (diveAct).
//
// The squad update runs with the commander (every cmdEvery ticks, 2 Hz),
// in member id order, with no randomness: a lockstep run stays
// reproducible.

// fLine is a slot's line in a squad's formation.
type fLine uint8

const (
	lineNone   fLine = iota
	lineFront        // the wall: guardians
	lineFlank        // beside the wall: vanguards, other melee
	lineSecond       // behind the flanks: infiltrators
	lineBack         // casters and rangers
)

func (l fLine) String() string {
	return [...]string{"none", "front", "flank", "second", "back"}[l]
}

// fslot is a place in a squad: lat metres to the left of the anchor (along
// the squad's v) and depth metres behind it.
type fslot struct {
	line       fLine
	lat, depth float64
}

// Formation heuristics (bot behaviour, not game rules).
const (
	squadMax      = 10   // members per squad at most
	wallGapM      = 1.5  // guardians this far apart in the front line
	flankGapM     = 1.6  // flankers this far apart beside the wall
	flankDepthM   = 1.0  //
	secondDepthM  = 3.0  // the second line, behind the flanks
	backGapM      = 1.8  // casters and rangers this far apart
	casterDepthM  = 8.5  // casters this far behind the front line
	rangerDepthM  = 11.5 // rangers
	squadGapMinM  = 14.0 // squad anchors at least this far apart along the army line
	squadSenseM   = 32.0 // enemies this close to a squad's place bend it toward them
	squadStandM   = 3.0  // the front line stands this short of the enemies' centroid
	squadBendM    = 10.0 // and at most this far sideways from its place on the army line
	squadPushM    = 8.0  // …forward
	squadPullM    = 12.0 // …back
	squadFollow   = 0.5  // share of the way to the new anchor per update
	squadFormM    = 45.0 // engaged: the squad forms up within this of its target anchor
	squadLeadM    = 8.0  // engaged: the anchor at most this far ahead of the members' front (along the path)
	wallLeashM    = 4.0  // the wall chases enemies at most this far from its slot
	holdLeashM    = 6.0  // flanks and the second line before the charge
	chargeLeashM  = 9.0  // …and charging (round 4: 22 → 9, fight near the slot)
	leaveSlotM    = 4.0  // a target this much past the leash is let go (back to the slot)
	stanceHoldM   = 2.0  // stances: the anchor this short of the enemies' centroid (hold)
	stancePressM  = 0.0  // …(press)
	stanceGiveM   = 12.0 // …(give ground)
	pressShare    = 1.1  // own/enemy strength above this, mean HP above pressHP: press
	pressHP       = 0.6  //
	giveShare     = 1.4  // enemy/own strength above this, or mean HP under giveHP: give ground
	giveHP        = 0.4  //
	stanceSenseM  = 20.0 // the strength comparison: enemies this close to the anchor
	presentM      = 30.0 // members this close to their slots make the squad's front
	anchorStepM   = 2.0  // in contact the anchor moves at most this far per update (5 m/s)
	fitStepM      = 1.0  // frontage: the free ground is probed this far apart
	fitClimbM     = 1.6  // …a probe this much above or below the anchor's ground is not free
	fitDepthMul   = 0.6  // a slot pulled in by x metres goes back by this share of x (columns)
	frontageM     = 6.0  // a target this far outside the squad's frontage is left to others
	backStepM     = 6.0  // the back line steps up at most this far from its slot to reach
	chargeM       = 8.0  // an enemy this close to the squad's front: charge
	braceM        = 30.0 // an enemy caster or ranger this close…
	braceFaceDeg  = 35.0 // …facing the guardian within this: brace
	diveM         = 30.0 // infiltrators dive at casters this close
	diveBehindM   = 2.0  // …at least this far behind the squad's front
	formGoalMoveM = 1.5  // the walking goal follows a slot that moved this far
	formArriveM   = 1.2  // at the slot within this
	slotMeleeM    = 4.0  // the wall fights enemies this close to its slot from where it stands
	braceStatusID = "brace"
	braceSkillID  = "guard_stance"
	// bot-brain round: commitment in contact
	stanceMinTicks = 90  // a squad keeps a stance at least this long (3 s)
	squadDeadM     = 2.5 // the anchor's target in contact moves once it shifted this far
	// bot-flow round: narrow ground folds the squads into a column
	squadHalfM   = 4.0  // a squad's place needs this much free ground either side
	squadColumnM = 16.0 // folded squads stand this far apart in the column
	stepClimbM   = 0.8  // …and free ground has no step over this per fitStepM
	blockTolM    = 8.0  // …and an unplayable block narrower than this does not end it
)

// styleRank orders styles for the squad deal (styleCycle order; others
// after).
func styleRank(st string) int {
	for i, s := range styleCycle {
		if s == st {
			return i
		}
	}
	return len(styleCycle)
}

// slotLine is the line style st stands in.
func slotLine(st string) fLine {
	switch st {
	case "guardian":
		return lineFront
	case "infiltrator":
		return lineSecond
	}
	switch fightStyleOf(st) {
	case fightCaster, fightRanger:
		return lineBack
	}
	return lineFlank
}

// assignSlots gives the members of one squad (their styles, in squad
// order) their slots; see the file comment.
func assignSlots(styles []string) []fslot {
	out := make([]fslot, len(styles))
	nFront := 0
	for _, st := range styles {
		if slotLine(st) == lineFront {
			nFront++
		}
	}
	promote := nFront == 0 // no guardian: the flankers form the front line
	nFlank, nCast, nRang := 0, 0, 0
	for _, st := range styles {
		switch slotLine(st) {
		case lineFlank:
			nFlank++
		case lineBack:
			if fightStyleOf(st) == fightRanger {
				nRang++
			} else {
				nCast++
			}
		}
	}
	if promote {
		nFront = nFlank
	}
	half := float64(nFront-1) / 2 * wallGapM
	if nFront == 0 {
		half = 0
	}
	kF, kFl, kS, kC, kR := 0, 0, 0, 0, 0
	centred := func(k, n int, gap float64) float64 { return (float64(k) - float64(n-1)/2) * gap }
	side := func(k int) float64 { // alternate left (+) and right (-)
		if k%2 == 0 {
			return 1
		}
		return -1
	}
	for i, st := range styles {
		l := slotLine(st)
		if promote && l == lineFlank {
			l = lineFront
		}
		switch l {
		case lineFront:
			out[i] = fslot{line: lineFront, lat: centred(kF, nFront, wallGapM)}
			kF++
		case lineFlank:
			out[i] = fslot{line: lineFlank, lat: side(kFl) * (half + flankGapM*float64(kFl/2+1)), depth: flankDepthM}
			kFl++
		case lineSecond:
			out[i] = fslot{line: lineSecond, lat: side(kS) * (half + 1 + flankGapM*float64(kS/2)), depth: secondDepthM}
			kS++
		default:
			if fightStyleOf(st) == fightRanger {
				out[i] = fslot{line: lineBack, lat: centred(kR, nRang, backGapM) + backGapM/2, depth: rangerDepthM}
				kR++
			} else {
				out[i] = fslot{line: lineBack, lat: centred(kC, nCast, backGapM), depth: casterDepthM}
				kC++
			}
		}
	}
	return out
}

// squadState is one squad of the army.
type squadState struct {
	ids    []uint32 // members, in squad order
	anchor [2]float64
	u      [2]float64
	set    bool
	// the line-holding stance (round 4): the free ground beside the anchor
	// (halfL to its left along v, halfR to its right; 0 = not measured:
	// the full frontage), and the stance the squad takes in contact
	halfL, halfR float64
	stance       stance
	stanceAt     uint32 // commander tick the stance was taken (stanceMinTicks)
	// the target the anchor moves toward, kept until the new one is
	// squadDeadM away (bot-brain round: no back-and-forth in contact)
	to    [2]float64
	toSet bool
	lastD [2]float64 // the anchor's last move in contact (CmdStats.SquadRev)
	// wings (wing.go): the squad's wing, and when it last changed wings
	wing    int
	movedAt uint32
	moved   bool
}

// stance is a squad's posture in contact (squadHold).
type stance uint8

const (
	stanceHold  stance = iota // stand at the enemy line's edge
	stancePress               // strong: close into contact
	stanceGive                // weak: give ground, still in line
)

// buildSquads splits the army (c.rank) into squads and slots.
func (c *commander) buildSquads() {
	c.squads = c.squads[:0]
	clear(c.sqOf)
	clear(c.slotOf)
	var army []*member
	for _, m := range c.members {
		if _, ok := c.rank[m.id]; ok {
			army = append(army, m)
		}
	}
	if len(army) == 0 {
		return
	}
	slices.SortFunc(army, func(a, b *member) int {
		if d := styleRank(a.style) - styleRank(b.style); d != 0 {
			return d
		}
		return c.rank[a.id] - c.rank[b.id]
	})
	n := (len(army) + squadMax - 1) / squadMax
	c.squads = make([]squadState, n)
	for i, m := range army {
		k := i % n
		c.squads[k].ids = append(c.squads[k].ids, m.id)
		c.sqOf[m.id] = k
	}
	for k := range c.squads {
		sq := &c.squads[k]
		styles := make([]string, len(sq.ids))
		for i, id := range sq.ids {
			styles[i] = c.byID[id].style
		}
		for i, s := range assignSlots(styles) {
			c.slotOf[sq.ids[i]] = s
		}
	}
}

// squadBase is squad k's place on the army line. Where the ground beside
// the anchor is not free that far (a bridge, a ramp, a pass: freeRun) the
// line folds into a column (bot-flow round): a squad past the free width
// goes onto the free ground and back along the facing, squadColumnM behind
// the one before it in the column, so a wing crosses a bridge in file rather than its
// outer squads looking for their places in the gorge beside it (and
// walking round through the field).
func (c *wing) squadBase(k int) [2]float64 {
	n := len(c.sqs)
	i := max(0, slices.Index(c.sqs, k))
	gap := math.Max(squadGapMinM, c.lineWidth()/float64(max(1, n)))
	latOf := func(i int) float64 { return (float64(i) - float64(n-1)/2) * gap }
	lat := latOf(i)
	v := [2]float64{-c.u[1], c.u[0]}
	if lat == 0 || c.mp == nil {
		return [2]float64{c.anchor[0] + v[0]*lat, c.anchor[1] + v[1]*lat}
	}
	far := math.Abs(latOf(0)) + squadHalfM
	free := [2]float64{
		c.freeRun(c.anchor, v, far, math.NaN()),
		c.freeRun(c.anchor, [2]float64{-v[0], -v[1]}, far, math.NaN()),
	}
	over := func(l float64) bool {
		f := free[0]
		if l < 0 {
			f = free[1]
		}
		return l != 0 && math.Abs(l)+squadHalfM > f
	}
	if !over(lat) {
		return [2]float64{c.anchor[0] + v[0]*lat, c.anchor[1] + v[1]*lat}
	}
	// its place in the column: after the folded squads nearer the middle
	// (the right side first at equal distance)
	col := 1
	for x := 0; x < n; x++ {
		l := latOf(x)
		if x != i && over(l) && (math.Abs(l) < math.Abs(lat) || math.Abs(l) == math.Abs(lat) && l > lat) {
			col++
		}
	}
	f := free[0]
	if lat < 0 {
		f = free[1]
	}
	lat = math.Copysign(math.Max(0, math.Min(math.Abs(lat), f-squadHalfM)), lat)
	back := float64(col) * squadColumnM
	return [2]float64{c.anchor[0] + v[0]*lat - c.u[0]*back, c.anchor[1] + v[1]*lat - c.u[1]*back}
}

// updateSquads moves the squad anchors (after the commander's step).
func (c *wing) updateSquads() {
	for _, k := range c.sqs {
		sq := &c.squads[k]
		base := c.squadBase(k)
		to, u := base, c.u
		if c.st == stEngage {
			if n, _, at := c.enemyNear(base, squadSenseM); n > 0 {
				// a stance is held stanceMinTicks before the next (the
				// strength comparison flickers as bodies come and go)
				if st := c.squadStance(sq); st != sq.stance && c.now-sq.stanceAt >= stanceMinTicks {
					sq.stance, sq.stanceAt = st, c.now
				}
				to, u = squadBend(base, c.u, at, sq.stance)
			}
			// the anchor's target moves only once it shifted squadDeadM
			if sq.toSet && dist2D(to, sq.to) < squadDeadM {
				to = sq.to
			}
		}
		sq.to, sq.toSet = to, true
		if !sq.set || c.st == stFallback {
			sq.anchor, sq.u, sq.set = to, u, true
			c.fitFrontage(sq)
			continue
		}
		prev := sq.anchor
		c.moveSquad(sq, to, u)
		c.fitFrontage(sq)
		if c.st == stEngage {
			d := sub(sq.anchor, prev)
			if math.Hypot(d[0], d[1]) >= 0.3 {
				if dot(d, sq.lastD) < 0 {
					c.cst.SquadRev++
				}
				sq.lastD = d
			}
		}
	}
}

// moveSquad moves squad sq's anchor toward `to` (facing u).
func (c *wing) moveSquad(sq *squadState, to, u [2]float64) {
	{
		// close in: within squadFormM of the clash, the anchor leads the
		// squad's members by at most squadLeadM along the navmesh path from
		// their front, so the squad meets the enemy as a formation rather
		// than strung out (farther off, across ravines and rivers, a path
		// can wind a long way: there the anchor is the target itself)
		at, ok := c.squadFront(sq)
		if c.st != stEngage || !ok || dist2D(at, to) <= squadLeadM {
			step := [2]float64{(to[0] - sq.anchor[0]) * squadFollow, (to[1] - sq.anchor[1]) * squadFollow}
			if l := math.Hypot(step[0], step[1]); c.st == stEngage && l > anchorStepM {
				// in contact the line steps, it does not jump: the members
				// keep up with their slots
				step[0], step[1] = step[0]*anchorStepM/l, step[1]*anchorStepM/l
			}
			sq.anchor[0] += step[0]
			sq.anchor[1] += step[1]
			sq.turn(u)
			return
		}
		if dist2D(at, to) > squadFormM && !c.holdLine {
			// far from the clash: the members walk there each on its own
			// path (as the army line does) and form up on arrival
			sq.anchor, sq.u = to, u
			return
		}
		// the squad marches as a block: the anchor leads the members' front
		// by squadLeadM along the path, however far the clash (round 4;
		// the front counts only the members near their slots, so a
		// respawned member walking back does not hold the squad up)
		lead := alongPath(at, c.path(at, to), squadLeadM)
		if dot(sub(lead, sq.anchor), sub(to, sq.anchor)) < 0 && dist2D(sq.anchor, to) > 0.5 {
			// the members lag: the anchor waits for them where it is
			// rather than stepping back toward them (bot-brain round: the
			// lead and the step rule pulled it to and fro)
			lead = sq.anchor
		}
		sq.anchor = lead
		if d := sub(to, sq.anchor); c.st != stEngage && math.Hypot(d[0], d[1]) > 3 {
			// facing the way: the march is not there yet (the way from
			// the anchor on, not from the members, whose shuffling would
			// swing the whole formation round)
			u = unit(d[0], d[1])
		}
		sq.turn(u)
	}
}

// turn turns the squad's facing halfway toward u once u is
// facingDeadDeg off it (small swings of the wanted facing leave the
// formation still: a turn of a few degrees moves the wide slots by metres).
func (sq *squadState) turn(u [2]float64) {
	if dot(u, sq.u) >= math.Cos(facingDeadDeg*math.Pi/180) {
		return
	}
	sq.u = unit(sq.u[0]*0.5+u[0]*0.5, sq.u[1]*0.5+u[1]*0.5)
}

// squadStance is squad sq's posture against the enemies near its anchor:
// press when clearly stronger and healthy, give ground when outmatched or
// worn down, hold otherwise (the whole squad moves together: its anchor).
func (c *commander) squadStance(sq *squadState) stance {
	if !c.holdLine {
		return stanceHold
	}
	var own, hp float64
	n := 0
	for _, id := range sq.ids {
		m := c.byID[id]
		if m == nil || !m.alive {
			continue
		}
		hp += m.hp
		n++
		if math.Hypot(m.x-sq.anchor[0], m.z-sq.anchor[1]) <= stanceSenseM+rangerDepthM {
			s := m.hp
			if m.summon {
				s *= summonWeight
			}
			own += s
		}
	}
	if n == 0 {
		return stanceGive
	}
	hp /= float64(n)
	_, en, _ := c.enemyNear(sq.anchor, stanceSenseM)
	switch {
	case hp < giveHP || en > giveShare*math.Max(own, 0.5):
		return stanceGive
	case hp > pressHP && own > pressShare*en:
		return stancePress
	}
	return stanceHold
}

// fitFrontage measures the free ground beside squad sq's anchor (halfL,
// halfR): probes fitStepM apart along its line, out to the widest slot,
// stopping at ground that is not playable or climbs or drops more than
// fitClimbM (a bridge's edge, a ravine, a cliff). At a choke or on a
// bridge the slots are pulled in to fit (fitSlot): the squad goes through
// in a column of two or three instead of dissolving.
func (c *commander) fitFrontage(sq *squadState) {
	sq.halfL, sq.halfR = 0, 0
	if !c.holdLine || c.mp == nil {
		return
	}
	need := 0.0
	for _, id := range sq.ids {
		need = math.Max(need, math.Abs(c.slotOf[id].lat))
	}
	need += 1
	v := [2]float64{-sq.u[1], sq.u[0]}
	y0 := c.groundY(sq.anchor)
	free := func(sign float64) float64 {
		return c.freeRun(sq.anchor, [2]float64{v[0] * sign, v[1] * sign}, need, y0)
	}
	sq.halfL, sq.halfR = math.Max(free(1), 0.75), math.Max(free(-1), 0.75)
	if sq.halfL >= need && sq.halfR >= need {
		sq.halfL, sq.halfR = 0, 0 // room for the full frontage
	}
}

// freeRun is how far from p along the unit direction d the ground stays
// free (inside the map, playable, within fitClimbM of height y0; probed
// every fitStepM), at most need. With y0 NaN it looks for narrow ground
// instead (a bridge, a pass): no step over stepClimbM from the last probe
// (a cliff, a deck's edge), so a long run may climb a slope, and a block
// (a tree, a rock) narrower than blockTolM does not end it.
func (c *commander) freeRun(p, d [2]float64, need, y0 float64) float64 {
	step := math.IsNaN(y0)
	last := c.groundY(p)
	blocked := 0.0 // the run of unplayable probes so far
	for x := fitStepM; x <= need; x += fitStepM {
		q := [2]float64{p[0] + d[0]*x, p[1] + d[1]*x}
		if q[0] < 0 || q[1] < 0 || q[0] >= c.mp.Size || q[1] >= c.mp.Size {
			return x - fitStepM - blocked
		}
		if len(c.mp.Masks.Playable) > 0 {
			if i, j := c.mp.GridOf(q[0], q[1]); !c.mp.Masks.Playable.Has(i, j) {
				if !step {
					return x - fitStepM
				}
				if blocked += fitStepM; blocked >= blockTolM {
					return x - blocked
				}
				continue
			}
		}
		y := c.groundY(q)
		if step && math.Abs(y-last) > stepClimbM*(1+blocked/fitStepM) || !step && math.Abs(y-y0) > fitClimbM {
			return x - fitStepM - blocked
		}
		last, blocked = y, 0
	}
	return need
}

// fitSlot is slot s pulled in to squad sq's free ground (fitFrontage): a
// lateral past the free half-width is scaled into it, and the slot goes
// back by fitDepthMul of what it lost, so the wide lines fold into a
// column behind the narrow front.
func (sq *squadState) fitSlot(s fslot, need float64) fslot {
	if sq.halfL == 0 && sq.halfR == 0 || need <= 0 {
		return s
	}
	lim := sq.halfL
	if s.lat < 0 {
		lim = sq.halfR
	}
	a := math.Abs(s.lat)
	if a <= lim {
		return s
	}
	n := lim * a / need // scaled into the free half-width
	s.depth += fitDepthMul * (a - n)
	s.lat = math.Copysign(n, s.lat)
	return s
}

// slotNow is member id's slot as placed now (fitted to the frontage).
func (c *commander) slotNow(k int, id uint32) fslot {
	sq := &c.squads[k]
	s := c.slotOf[id]
	if sq.halfL == 0 && sq.halfR == 0 {
		return s
	}
	need := 0.0
	for _, x := range sq.ids {
		need = math.Max(need, math.Abs(c.slotOf[x].lat))
	}
	return sq.fitSlot(s, need)
}

// alongPath is the point d metres along the corner path pts from `from`
// (its end if shorter).
func alongPath(from [2]float64, pts [][2]float64, d float64) [2]float64 {
	at := from
	for _, p := range pts {
		l := dist2D(at, p)
		if l >= d {
			return [2]float64{at[0] + (p[0]-at[0])*d/l, at[1] + (p[1]-at[1])*d/l}
		}
		at, d = p, d-l
	}
	return at
}

// squadFront is where squad sq's living members put its front: their
// centroid moved forward (along sq.u) by their mean slot depth, and
// sideways by their mean lateral; false with fewer than half the squad
// alive.
func (c *commander) squadFront(sq *squadState) ([2]float64, bool) {
	v := [2]float64{-sq.u[1], sq.u[0]}
	sum := func(near bool) (sx, sz, sd, sl float64, n, alive int) {
		for _, id := range sq.ids {
			m := c.byID[id]
			if m == nil || !m.alive {
				continue
			}
			alive++
			s := c.slotOf[id]
			if near {
				p := [2]float64{sq.anchor[0] - sq.u[0]*s.depth + v[0]*s.lat, sq.anchor[1] - sq.u[1]*s.depth + v[1]*s.lat}
				if math.Hypot(m.x-p[0], m.z-p[1]) > presentM {
					continue
				}
			}
			sx, sz, sd, sl = sx+m.x, sz+m.z, sd+s.depth, sl+s.lat
			n++
		}
		return
	}
	// round 4 (holdLine): only the members near their slots make the
	// front (a respawned member walking back does not drag it home), unless
	// under a third of the living are near
	sx, sz, sd, sl, n, alive := sum(c.holdLine)
	if c.holdLine && 3*n < alive {
		sx, sz, sd, sl, n, alive = sum(false)
	}
	if n == 0 || 2*alive < len(sq.ids) {
		return [2]float64{}, false
	}
	f := float64(n)
	return [2]float64{sx/f + sq.u[0]*sd/f - v[0]*sl/f, sz/f + sq.u[1]*sd/f - v[1]*sl/f}, true
}

// squadBend is a squad's anchor and facing with enemies centred at `at`
// near its place base on a line facing u: squadStandM short of them (or
// the stance's distance: stancePressM, stanceGiveM), bent
// sideways and forward or back within limits, facing them.
func squadBend(base, u, at [2]float64, st stance) (anchor, face [2]float64) {
	v := [2]float64{-u[1], u[0]}
	off := sub(at, base)
	stand := squadStandM
	switch st {
	case stancePress:
		stand = stancePressM
	case stanceGive:
		stand = stanceGiveM
	}
	along := math.Max(-squadPullM, math.Min(squadPushM, dot(off, u)-stand))
	side := math.Max(-squadBendM, math.Min(squadBendM, 0.6*dot(off, v)))
	anchor = [2]float64{base[0] + u[0]*along + v[0]*side, base[1] + u[1]*along + v[1]*side}
	face = u
	if dist2D(at, anchor) > 1 {
		d := unit(at[0]-anchor[0], at[1]-anchor[1])
		face = unit(u[0]+d[0], u[1]+d[1])
	}
	return anchor, face
}

// formOrder fills m's formation slot into its army order o.
func (c *commander) formOrder(m *member, o *order) bool {
	k, ok := c.sqOf[m.id]
	if !ok || k >= len(c.squads) || !c.squads[k].set {
		return false
	}
	sq := &c.squads[k]
	s := c.slotNow(k, m.id)
	o.form, o.line = true, s.line
	o.hold = c.holdLine
	if o.hold {
		o.frontL, o.frontR = sq.frontage(c, k)
	}
	o.front, o.u = sq.anchor, sq.u
	o.lateral, o.depth = s.lat, s.depth
	if o.retreat {
		return true
	}
	switch s.line {
	case lineFront:
		o.leash = wallLeashM
	case lineFlank, lineSecond:
		o.leash = holdLeashM // charge: formationAct
	}
	return true
}

// frontage is the lateral extent of squad k's slots now (left along v,
// right), for the bot's target filter (chooseTarget2).
func (sq *squadState) frontage(c *commander, k int) (l, r float64) {
	for _, id := range sq.ids {
		s := c.slotNow(k, id)
		l, r = math.Max(l, s.lat), math.Max(r, -s.lat)
	}
	return l, r
}

// placeOf is m's place now: its slot (formations) or its rank in the
// line, the anchor moved back by its style's mean depth.
func (c *wing) placeOf(m *member, r int, w float64) [2]float64 {
	if c.formation {
		if k, ok := c.sqOf[m.id]; ok && k < len(c.squads) && c.squads[k].set {
			sq := &c.squads[k]
			s := c.slotNow(k, m.id)
			v := [2]float64{-sq.u[1], sq.u[0]}
			return [2]float64{sq.anchor[0] - sq.u[0]*s.depth + v[0]*s.lat, sq.anchor[1] - sq.u[1]*s.depth + v[1]*s.lat}
		}
	}
	u := c.u
	v := [2]float64{-u[1], u[0]}
	depth := 3.0
	switch m.kind {
	case fightCaster:
		depth = 13.5
	case fightRanger:
		depth = 16
	}
	lat := c.lateralOf(r, w)
	return [2]float64{c.anchor[0] - u[0]*depth + v[0]*lat, c.anchor[1] - u[1]*depth + v[1]*lat}
}

// bot side -------------------------------------------------------------

// facing reports whether e faces the point (x, z) within halfDeg (its
// snapshot yaw; forward is (-sin yaw, -cos yaw)).
func facing(e *entity, x, z, halfDeg float64) bool {
	dx, dz := x-e.x, z-e.z
	l := math.Hypot(dx, dz)
	if l < 0.5 {
		return true
	}
	fx, fz := -math.Sin(e.yaw), -math.Cos(e.yaw)
	return (dx*fx+dz*fz)/l >= math.Cos(halfDeg*math.Pi/180)
}

// rangedStyle: a caster or a ranger (an infantry player with a style).
func rangedStyle(e *entity) bool {
	if e.style == "" || e.summon != "" {
		return false
	}
	k := fightStyleOf(e.style)
	return k == fightCaster || k == fightRanger
}

// braceThreat is the nearest enemy caster or ranger within r of (x, z)
// that faces it (es nearest first); nil if none.
func braceThreat(es []*entity, x, z, r, halfDeg float64) *entity {
	for _, e := range es {
		if math.Hypot(e.x-x, e.z-z) > r {
			continue
		}
		if rangedStyle(e) && facing(e, x, z, halfDeg) {
			return e
		}
	}
	return nil
}

// chargeNow: an enemy within chargeM of the squad's front (anchor).
func chargeNow(es []*entity, anchor [2]float64) bool {
	for _, e := range es {
		if math.Hypot(e.x-anchor[0], e.z-anchor[1]) <= chargeM {
			return true
		}
	}
	return false
}

// diveTarget is the enemy caster or ranger nearest (x, z) within r that
// stands at least diveBehindM past the squad's front (anchor, facing u);
// nil if none.
func diveTarget(es []*entity, anchor, u [2]float64, x, z, r float64) *entity {
	var best *entity
	bd := r
	for _, e := range es {
		if !rangedStyle(e) || dot(sub([2]float64{e.x, e.z}, anchor), u) < diveBehindM {
			continue
		}
		if d := math.Hypot(e.x-x, e.z-z); d <= bd {
			best, bd = e, d
		}
	}
	return best
}

// formationAct is the formation's part of armyBattle (after dodging and
// retreats): a guardian of the wall braces against casters facing it; the
// flanks and the second line charge once the enemy is near the squad's
// front (a longer leash), and a charging infiltrator dives at a caster
// behind the enemy line. done: the tick is decided (press: cast).
func (br *brain) formationAct(es []*entity, in *sim.InputRec) (press, done bool) {
	b := br.b
	o := &br.ord
	switch o.line {
	case lineFront:
		if b.style != "guardian" || b.hasStatus(braceStatusID) || !br.canPress() {
			return false, false
		}
		e := braceThreat(es, b.pos[0], b.pos[2], braceM, braceFaceDeg)
		if e == nil {
			return false, false
		}
		for i, id := range b.loadoutNow() {
			sk := b.skillDef(id)
			if id != braceSkillID || sk == nil || !sk.Enabled || sk.PwCost > b.pw {
				continue
			}
			in.Yaw = yawTo(e.x-b.pos[0], e.z-b.pos[2])
			in.Slot = uint8(i)
			br.noteCast(id)
			br.fmode = fmBrace
			return true, true
		}
	case lineFlank, lineSecond:
		if !chargeNow(es, o.front) {
			return false, false
		}
		o.leash = chargeLeashM
		if b.style != "infiltrator" {
			return false, false
		}
		if o.hold {
			if press, ok := br.diveAct(es, in); ok {
				br.fmode = fmDive
				return press, true
			}
			return false, false
		}
		if e := diveTarget(es, o.front, o.u, b.pos[0], b.pos[2], diveM); e != nil {
			br.target, br.targetAt = e.id, br.ticks+rethink2
			p := br.engage2(e, es, in)
			br.fmode = fmDive
			return p, true
		}
	}
	return false, false
}

// engageInSlot fights e without leaving the slot (ok false: fight as
// usual): the back line shoots from its slot, backing off only from melee
// enemies on top of it; the wall steps up only to enemies within
// slotMeleeM of its slot, else it holds and uses what reaches from there.
// The flanks and the second line (charging, or diving) fight as usual.
func (br *brain) engageInSlot(e *entity, es []*entity, in *sim.InputRec) (press, ok bool) {
	b := br.b
	o := &br.ord
	slot := br.bandPoint(br.depth)
	d := b.dist(e.x, e.z)
	face := yawTo(e.x-b.pos[0], e.z-b.pos[2])
	switch o.line {
	case lineBack:
		close := false
		for _, x := range es {
			if b.dist(x.x, x.z) > meleeCloseM {
				break
			}
			if x.style == "" || fightStyleOf(x.style) == fightMelee {
				close = true
				break
			}
		}
		if br.noticed(close) {
			return false, false // engage2's back-off
		}
		if d > br.engageDist() {
			if !o.hold {
				return false, false // out of reach from here: walk up as usual
			}
			// round 4: the back line keeps its slot (the squad's anchor
			// brings it into reach), stepping up at most backStepM toward
			// the enemy, and fires what reaches from there
			br.fmode = fmSlot
			if step := math.Min(backStepM, d-br.engageDist()+1); step > 0 {
				slot[0] += (e.x - b.pos[0]) / d * step
				slot[1] += (e.z - b.pos[2]) / d * step
			}
			if br.walkGoal(slot, formArriveM, in) {
				br.strafe(in)
			}
			br.faceWalking(in, face)
			return br.farShot(es, in), true
		}
		if br.walkGoal(slot, formArriveM, in) {
			br.strafe(in)
		}
	case lineFront:
		if math.Hypot(e.x-slot[0], e.z-slot[1]) <= slotMeleeM {
			return false, false // at the wall: melee as usual
		}
		br.walkGoal(slot, formArriveM, in)
	default:
		return false, false
	}
	in.Yaw = face
	in.GX, in.GZ = float32(e.x), float32(e.z)
	br.faceWalking(in, face)
	br.fmode = fmSlot
	return br.press(e, d, es, in), true
}

// slotSpread counts the living army members within 3 m and 8 m of their
// slots, and the living ones (traces).
func (c *wing) slotSpread() (in3, in8, alive int) {
	w := c.lineWidth()
	for _, m := range c.members {
		r, ok := c.rank[m.id]
		if !ok || !m.alive || !c.has(m) {
			continue
		}
		alive++
		p := c.placeOf(m, r, w)
		d := math.Hypot(m.x-p[0], m.z-p[1])
		if d <= 3 {
			in3++
		}
		if d <= 8 {
			in8++
		}
	}
	return in3, in8, alive
}

// fMode is what a member's armyBattle did on its last tick (SlotStats).
type fMode uint8

const (
	fmNone     fMode = iota
	fmHold           // walking to or holding its place
	fmEngage         // fighting a target (engage2)
	fmSlot           // fighting from its slot (engageInSlot)
	fmRetreat        // a low-HP retreat
	fmRegroup        // outnumbered: regrouping
	fmDodge          // side-stepping an area
	fmBreakOff       // the army falls back
	fmRaze           // knocking down a building
	fmDive           // an infiltrator's dive
	fmBrace          // a guardian bracing
	fmCount
)

// joinFarM: a member this far from its slot is still walking back (a
// respawn) rather than out of formation (SlotStats.Far).
const joinFarM = 40.0

// countSlots books the slot keeping of the squads in contact (SlotStats).
func (c *wing) countSlots() {
	if c.st == stGather {
		return
	}
	for _, k := range c.sqs {
		sq := &c.squads[k]
		if !sq.set {
			continue
		}
		if n, _, _ := c.enemyNear(sq.anchor, squadSenseM); n == 0 {
			continue
		}
		c.sstat.Squads++
		if sq.halfL > 0 || sq.halfR > 0 {
			c.sstat.Narrow++
		}
		w := c.lineWidth()
		for _, id := range sq.ids {
			m := c.byID[id]
			if m == nil || !m.alive {
				continue
			}
			p := c.placeOf(m, c.rank[id], w)
			d := math.Hypot(m.x-p[0], m.z-p[1])
			c.sstat.Contact++
			if d <= 3 {
				c.sstat.In3++
			}
			if d <= 8 {
				c.sstat.In8++
			} else if d <= joinFarM {
				c.sstat.OutBy[m.mode]++
				c.sstat.OutLine[c.slotOf[id].line]++
			}
			if d > joinFarM {
				c.sstat.Far++
			}
		}
	}
}

// inFrontage reports whether e stands within the frontage of the bot's
// squad (its order: anchor, facing, frontL/frontR) widened by frontageM
// each side; always true without the hold.
func (br *brain) inFrontage(e *entity) bool {
	o := &br.ord
	if !o.form || !o.hold {
		return true
	}
	v := [2]float64{-o.u[1], o.u[0]}
	lat := dot(sub([2]float64{e.x, e.z}, o.front), v)
	return lat <= o.frontL+frontageM && lat >= -o.frontR-frontageM
}

// holdsSlot: a member of a holding squad's wall or back line (no push
// past its leash, regroups at its slot).
func (br *brain) holdsSlot() bool {
	o := &br.ord
	return o.form && o.hold && !o.retreat && (o.line == lineFront || o.line == lineBack)
}

// Dives (round 4, holdLine): an infiltrator of a holding squad dives the
// enemy back line only when it is exposed, and dives with its kit:
//
//   - start (diveStart): the squad is charging (the walls are engaged),
//     the bot has diveMinHP and Pw for the dash and the disarm, and an
//     enemy caster or ranger behind the enemy line has no enemy guardian
//     or vanguard within diveGuardM (diveOpen);
//   - in: 影渡り (power_cut, a 12 m dash) from diveDashM out passes the
//     wall; at the target, 封じ打ち (arm_cut: 封) opens on a caster, then
//     急襲 (ambush) with the Pw for it, else the usual melee;
//   - out: under diveOutHP, the target gone or diveTicks spent, it casts
//     影 (hide) when it can and walks back to its slot (a short retreat).
const (
	diveTicks   = 240 // a dive lasts at most this long
	diveMinHP   = 55  // % HP to start one
	diveOutHP   = 35  // % HP: get out
	diveGuardM  = 3.5 // an enemy guardian or vanguard this close to the target covers it
	diveDashM   = 5.0 // dash (power_cut) at a target farther than this (and within its reach)
	disarmTicks = 150 // 封 lasts 4 s: one disarm per target per this
	diveOutTick = 75  // the walk back after a dive
	diveDashID  = "power_cut"
	diveOpenID  = "arm_cut"
	diveKillID  = "ambush"
	diveHideID  = "hide"
)

// diveOpen is the enemy caster or ranger nearest (x, z) within r, at least
// diveBehindM past the squad's front (anchor, facing u), with no enemy
// guardian or vanguard within diveGuardM of it; nil if none.
func diveOpen(es []*entity, anchor, u [2]float64, x, z, r float64) *entity {
	var best *entity
	bd := r
	for _, e := range es {
		if !rangedStyle(e) || dot(sub([2]float64{e.x, e.z}, anchor), u) < diveBehindM {
			continue
		}
		d := math.Hypot(e.x-x, e.z-z)
		if d > bd {
			continue
		}
		guarded := false
		for _, g := range es {
			if (g.style == "guardian" || g.style == "vanguard") && g.summon == "" && math.Hypot(g.x-e.x, g.z-e.z) <= diveGuardM {
				guarded = true
				break
			}
		}
		if !guarded {
			best, bd = e, d
		}
	}
	return best
}

// skillSlot is the bar slot of skill id when it can be cast now (enabled,
// Pw); -1 otherwise.
func (br *brain) skillSlot(id string) (int, *data.Skill) {
	b := br.b
	for i, x := range b.loadoutNow() {
		if x != id {
			continue
		}
		if sk := b.skillDef(id); sk != nil && sk.Enabled && sk.PwCost <= b.pw {
			return i, sk
		}
	}
	return -1, nil
}

// pressAt presses skill id at e (d metres off) when it can be cast now.
func (br *brain) pressAt(id string, e *entity, d float64, es []*entity, in *sim.InputRec) bool {
	if !br.canPress() {
		return false
	}
	slot, sk := br.skillSlot(id)
	if sk == nil {
		return false
	}
	in.Yaw = yawTo(e.x-br.b.pos[0], e.z-br.b.pos[2])
	in.GX, in.GZ = float32(e.x), float32(e.z)
	br.aim(slot, sk, e, d, es, in)
	return true
}

// diveAct runs a holding squad's infiltrator's dive (see above); ok false:
// no dive now (fight as usual).
func (br *brain) diveAct(es []*entity, in *sim.InputRec) (press, ok bool) {
	b := br.b
	o := &br.ord
	hp := 100
	if b.maxHP > 0 {
		hp = b.hp * 100 / b.maxHP
	}
	var e *entity
	if br.diveID != 0 && br.ticks < br.diveUntil {
		for _, x := range es {
			if x.id == br.diveID {
				e = x
				break
			}
		}
		if e == nil || hp < diveOutHP {
			return br.diveEnd(es, in), true
		}
	} else {
		br.diveID = 0
		_, dk := br.skillSlot(diveDashID)
		_, ok := br.skillSlot(diveOpenID)
		if hp < diveMinHP || ok == nil || dk == nil || b.pw < dk.PwCost+ok.PwCost {
			return false, false
		}
		e = diveOpen(es, o.front, o.u, b.pos[0], b.pos[2], diveM)
		if e == nil {
			return false, false
		}
		br.diveID, br.diveUntil = e.id, br.ticks+diveTicks
	}
	br.target, br.targetAt = e.id, br.ticks+rethink2
	d := b.dist(e.x, e.z)
	if sk := b.skillDef(diveDashID); sk != nil && d > diveDashM && d <= sk.RangeM-0.5 && br.pressAt(diveDashID, e, d, es, in) {
		return true, true
	}
	if d <= 2.8 {
		if fightStyleOf(e.style) == fightCaster && br.ticks >= br.disarmAt && br.pressAt(diveOpenID, e, d, es, in) {
			br.disarmAt = br.ticks + disarmTicks
			return true, true
		}
		if br.pressAt(diveKillID, e, d, es, in) {
			return true, true
		}
	}
	return br.engage(e, es, in), true
}

// diveEnd ends a dive: hide when it can, then walk back to the slot.
func (br *brain) diveEnd(es []*entity, in *sim.InputRec) bool {
	b := br.b
	br.diveID, br.diveUntil, br.target = 0, 0, 0
	br.retreatUntil = br.ticks + diveOutTick
	if !b.hasStatus("stealth") && br.canPress() {
		if slot, sk := br.skillSlot(diveHideID); sk != nil {
			in.Slot = uint8(slot)
			br.noteCast(sk.ID)
			return true
		}
	}
	return br.retreat(es, in)
}

// skillCost is the Pw cost of skill id on the bar (0 when absent).
func (br *brain) skillCost(id string) int {
	if sk := br.b.skillDef(id); sk != nil {
		return sk.PwCost
	}
	return 0
}
