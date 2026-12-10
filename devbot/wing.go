package devbot

import (
	"fmt"
	"math"
	"slices"
)

// Wings (bot-brain round): the commander's army marches and fights as one
// to a few wings, each a group of squads with its own lane, route and plan
// (the gather → advance → engage → fallback → regroup state machine of
// army.go runs per wing). Without the round's variety (commander.vary
// false: the unit tests, the army hub without formations) there is one
// wing on the centre lane, as before.
//
// With variety (the hub's commanders) the war gets a plan drawn from a
// per-war seed (the war's end time, the bot seed and the team):
//
//   - the lanes' preferences (the centre lane a little favoured), so the
//     armies do not march the same way every war;
//   - how many wings (one main body, or a main body and a flank of a third
//     to half the squads; with many squads now and then three), and their
//     shares of the squads.
//
// A lane is drawn by its preference, a lane another wing marches already
// counting a quarter (a used path costs more: the wings spread).
//
// Every assignEvery ticks the commander revisits the plan (assign): the
// objectives are the wings, each with a weight (its share; more when its
// fight goes badly, less while it falls back, more when it defends) times
// the squads it should have; squads move greedily from wings with a surplus
// to those short of squads, one at a time, only when the gap is clear
// (moveGap) and not for a squad that moved within squadMoveHold (the
// previous assignment holds unless clearly worse). A wing beaten back that
// is down to one squad or a handful of bodies joins the nearest other
// wing; once the main body is on the march again and resplitHold has
// passed, the plan's flank splits off again on a newly drawn lane. The
// healers go to the squad that needs them most (menders), with the same
// hold.
//
// Everything is drawn from the commander's own generator in a fixed order,
// so a lockstep run stays reproducible.
type wing struct {
	*commander
	id     int
	active bool
	sqs    []int // squads of the wing (formations), in squad order
	armyN  int   // members of the wing

	lane       int
	fails      int
	st         armyState
	stAt       uint32
	anchor     [2]float64
	u          [2]float64
	route      [][2]float64
	routeK     int
	objective  int // 0: the lane's vias, 1: the enemy base
	waitSince  uint32
	progAt     uint32
	progPos    [2]float64
	quietSince uint32
	contact    [2]float64
	intercept  bool
	defend     bool
	threatAt   uint32 // the last tick a big threat was seen
	raze       uint32
	razeAt     [2]float64
	routeAt    uint32 // the last route plan

	ratio       float64 // own/enemy strength at the contact (engage)
	pressing    bool    // the line presses past the enemies' centroid (hysteresis)
	pressOff    float64 // how far past it now (eased)
	beatenSince uint32
	// losses: wing deaths, and the counts at the start of the engagement
	deaths             int
	deaths0, enDeaths0 int
	// CmdStats.AnchorRev
	lastA, lastAD [2]float64
	// pace (bot-pace round): the last update an enemy was within idleM
	// of the anchor (or the wing fought), the wing (id+1) whose fight this
	// one marches to (0: none), and whether the wing has fought at all
	enemyAt uint32
	join    int
	fought  bool
	// icept: the share of interceptM within which this wing marches at the
	// enemy main body (drawn per wing: some keep to their lane longer)
	icept float64
}

// Wing heuristics (bot behaviour, not game rules).
const (
	maxWings      = 3
	assignEvery   = 150  // ticks between plan revisions (5 s)
	squadMoveHold = 900  // a squad that changed wings stays 30 s
	resplitHold   = 1350 // after a merge, 45 s before the flank splits off again
	moveGap       = 0.75 // squads: a wing short of this many (and another over by as many) moves one
	moveMaxM      = 320.0
	mergeAlive    = 4 // a beaten wing with fewer living bodies merges
	menderGap     = 0.35
)

// Pace (bot-pace round): the plan's variety must not keep the armies apart.
//
//   - reach: a wing's drawn intercept reach (icept) shapes its opening
//     march. Once the wing has fought it is halfway to the full reach (a
//     wing that has met the enemy army goes after it more readily), and
//     it grows by the time no enemy came within idleM, to the full reach
//     after idleReach: a wing does not walk an empty lane for long while
//     the enemy army is known to be within interceptM.
//   - joining: a wing on the march that has had no enemy within idleM for
//     joinIdle, while another wing has been engaged for joinAfter, marches
//     to that fight and comes in on its flank (flankOf).
const (
	idleM      = 90.0
	idleReach  = 900 // ticks (30 s) from the drawn reach to the full one
	joinIdle   = 300 // ticks (10 s)
	joinAfter  = 450 // ticks (15 s)
	joinFlankM = 22.0
)

// reach is the share of interceptM within which wing c marches at the
// enemy main body.
func (c *wing) reach() float64 {
	r := c.icept
	if c.fought {
		r = (1 + c.icept) / 2
	}
	return math.Min(1, r+float64(c.now-c.enemyAt)/idleReach)
}

// joinTarget is the engaged wing whose fight wing c should join (nil: none).
func (c *wing) joinTarget() *wing {
	if !c.vary || c.defend || c.st != stAdvance || c.now-c.enemyAt < joinIdle {
		return nil
	}
	var best *wing
	bd := math.Inf(1)
	for _, o := range c.wings {
		if o == c || !o.active || o.st != stEngage || c.now-o.stAt < joinAfter {
			continue
		}
		if c.pastFront() && c.depth(o.contact) < c.depth(c.anchor)-20 {
			continue // past the middle on its lane: it presses on, not back (bot-flow round)
		}
		if d := dist2D(o.contact, c.anchor); d < bd {
			best, bd = o, d
		}
	}
	return best
}

// pastFront: wing c is past passFrontShare of the way to the enemy base
// (across a far bridge, say).
func (c *wing) pastFront() bool {
	return c.depth(c.anchor) > passFrontShare*dist2D(c.own, c.en)
}

// flankOf is where wing c comes in on wing o's fight: beside o's contact,
// on c's side of it.
func (c *wing) flankOf(o *wing) [2]float64 {
	v := [2]float64{-o.u[1], o.u[0]}
	side := 1.0
	if dot(sub(c.anchor, o.contact), v) < 0 {
		side = -1
	}
	return c.snap([2]float64{o.contact[0] + v[0]*side*joinFlankM, o.contact[1] + v[1]*side*joinFlankM}, 30)
}

// drawIntercept draws the wing's intercept reach (icept).
func (c *wing) drawIntercept() {
	c.icept = 1
	if c.vary {
		c.icept = 0.45 + 0.55*c.random()
	}
}

// mainWing is the active wing with the most squads (wings[0] on a tie or
// without formations).
func (c *commander) mainWing() *wing {
	best := c.wings[0]
	for _, w := range c.wings {
		if w.active && (!best.active || len(w.sqs) > len(best.sqs)) {
			best = w
		}
	}
	return best
}

// leaveIntercept: with variety, a wing leaves the enemy main body to
// another wing that is nearer to it and already marches at it or fights
// (it keeps to its own lane: a flank).
func (c *wing) leaveIntercept() bool {
	if !c.vary {
		return false
	}
	d := dist2D(c.mainLast, c.anchor)
	for _, o := range c.wings {
		if o != c && o.active && (o.intercept || o.st == stEngage) && dist2D(c.mainLast, o.anchor) < d {
			return true
		}
	}
	return false
}

// has: m is a ranked member of wing c.
func (c *wing) has(m *member) bool {
	if _, ok := c.rank[m.id]; !ok {
		return false
	}
	return c.wingOf(m.id) == c
}

// wingOf is the wing of member id (wings[0] for those without a squad).
func (c *commander) wingOf(id uint32) *wing {
	if c.formation {
		if k, ok := c.sqOf[id]; ok && k < len(c.squads) {
			if w := c.squads[k].wing; w < len(c.wings) {
				return c.wings[w]
			}
		}
	}
	return c.wings[0]
}

// random is the commander's generator (splitmix64).
func (c *commander) random() float64 {
	c.rng += 0x9E3779B97F4A7C15
	z := c.rng
	z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9
	z = (z ^ (z >> 27)) * 0x94D049BB133111EB
	z ^= z >> 31
	return float64(z>>11) / (1 << 53)
}

// plan draws the war's plan (see the type comment).
func (c *commander) plan() {
	c.laneW = make([]float64, len(c.lanes))
	for k := range c.laneW {
		c.laneW[k] = 1
		if !c.vary {
			continue
		}
		pref := 0.75
		switch k {
		case 0:
			pref = 1.1 // the centre: the short way
		case 1, 2:
			pref = 0.85
		}
		c.laneW[k] = pref * (0.35 + 1.3*c.random())
	}
	c.wantW, c.shareW = 1, [maxWings]float64{1}
	if c.vary && c.formation {
		c.planR = [3]float64{c.random(), c.random(), c.random()}
	}
}

// wantWings sets the plan's wings and their shares for n squads (the plan's
// draws: planR).
func (c *commander) wantWings(n int) {
	c.wantW, c.shareW = 1, [maxWings]float64{1}
	if !c.vary || !c.formation {
		return
	}
	r := c.planR[0]
	switch {
	case n >= 6 && r < 0.25:
		c.wantW = 3
		a := 0.45 + 0.1*c.planR[1]
		c.shareW = [maxWings]float64{a, (1 - a) / 2, (1 - a) / 2}
	case n >= 3 && r < 0.7, n == 2 && r < 0.3:
		c.wantW = 2
		a := 0.55 + 0.15*c.planR[1]
		c.shareW = [maxWings]float64{a, 1 - a}
	}
}

// pickLane draws a lane by the war's preferences; lanes other active
// wings (but skip) march count a quarter. Without variety: the centre
// lane.
func (c *commander) pickLane(skip int) int {
	if !c.vary {
		return 0
	}
	w := make([]float64, len(c.lanes))
	total := 0.0
	for k := range c.lanes {
		w[k] = c.laneW[k]
		for _, o := range c.wings {
			if o.active && o.id != skip && o.lane == k {
				w[k] *= 0.25
			}
		}
		total += w[k]
	}
	r := c.random() * total
	for k := range w {
		if r -= w[k]; r < 0 {
			return k
		}
	}
	return len(w) - 1
}

// dealWings shares the squads out among the wings the plan wants (a new
// roster: buildSquads dealt them afresh). The squads go in their order
// along the line: the main body takes its share, the rest the flank(s).
func (c *commander) dealWings() {
	if !c.formation {
		c.recount()
		return
	}
	n := len(c.squads)
	c.wantWings(n)
	want := c.wantW
	if c.now-c.t0 > 300 {
		// a new roster in the war (a rejoin): the wings that march now
		want = 0
		for _, w := range c.wings {
			if w.active {
				want = w.id + 1
			}
		}
	}
	if n == 0 {
		c.recount()
		return
	}
	if n < want {
		want = n
	}
	for len(c.wings) < want {
		c.wings = append(c.wings, &wing{commander: c, id: len(c.wings)})
	}
	if c.dealt != want {
		c.dealt = want
		c.note(fmt.Sprintf("plan: %d squads in %d wing(s) %.2f, lane weights %.2f", n, want, c.shareW[:want], c.laneW))
	}
	k := 0
	for wi := 0; wi < want; wi++ {
		cnt := int(math.Round(c.shareW[wi] * float64(n)))
		if wi == want-1 {
			cnt = n - k
		}
		cnt = max(1, min(cnt, n-k-(want-1-wi)))
		for j := 0; j < cnt; j++ {
			c.squads[k].wing = wi
			k++
		}
	}
	for wi := 1; wi < len(c.wings); wi++ {
		w := c.wings[wi]
		if wi < want && !w.active {
			w.lane = c.pickLane(wi)
			w.start()
			w.note(fmt.Sprintf("wing %d out on lane %d", wi, w.lane))
		} else if wi >= want {
			w.active = false
		}
	}
	c.recount()
}

// recount lists each wing's squads and members.
func (c *commander) recount() {
	for _, w := range c.wings {
		w.sqs, w.armyN = w.sqs[:0], 0
	}
	for k := range c.squads {
		w := c.wings[min(c.squads[k].wing, len(c.wings)-1)]
		w.sqs = append(w.sqs, k)
	}
	for _, m := range c.members {
		if _, ok := c.rank[m.id]; ok {
			c.wingOf(m.id).armyN++
		}
	}
	if !c.formation {
		c.wings[0].armyN = c.armyN
	}
	for _, w := range c.wings[1:] {
		if w.active && len(w.sqs) == 0 {
			w.active = false
		}
	}
}

// assign revisits the plan every assignEvery ticks (see the type comment).
func (c *commander) assign() {
	if !c.vary || !c.formation || len(c.squads) < 2 || c.now%assignEvery >= cmdEvery {
		return
	}
	c.pickDefender()
	if c.mergeBeaten() || c.resplit() || c.reinforce() {
		c.recount()
	}
	c.menders()
}

// pickDefender: the active wing nearest the threat that is not fighting
// answers it (wings[0] when all fight).
func (c *commander) pickDefender() {
	c.defender = 0
	best := math.Inf(1)
	for _, w := range c.wings {
		if !w.active || w.st == stEngage || w.st == stFallback {
			continue
		}
		if d := dist2D(w.anchor, c.threat); d < best {
			best, c.defender = d, w.id
		}
	}
}

// mergeBeaten: a wing beaten back (falling back or regrouping after a
// lost fight) that is down to one squad or a handful of living bodies
// joins the nearest other active wing.
func (c *commander) mergeBeaten() bool {
	for _, w := range c.wings {
		if !w.active || (w.st != stFallback && w.st != stRegroup) || w.fails == 0 {
			continue
		}
		alive, _, _ := w.armyAlive(w.anchor, 0)
		if len(w.sqs) > 1 && alive >= mergeAlive {
			continue
		}
		to := c.nearestWing(w.anchor, w.id)
		if to == nil {
			continue
		}
		for _, k := range w.sqs {
			c.squads[k].wing, c.squads[k].movedAt, c.squads[k].moved = to.id, c.now, true
			c.cst.Moves++
		}
		w.active = false
		c.splitAt = c.now
		c.cst.ObjSw++
		c.note(fmt.Sprintf("wing %d (beaten, %d alive) joins wing %d", w.id, alive, to.id))
		return true
	}
	return false
}

func (c *commander) nearestWing(p [2]float64, skip int) *wing {
	var best *wing
	bd := math.Inf(1)
	for _, o := range c.wings {
		if o.active && o.id != skip {
			if d := dist2D(o.anchor, p); d < bd {
				best, bd = o, d
			}
		}
	}
	return best
}

// resplit: fewer wings than the plan wants, resplitHold after the last
// merge, a wing on the march with two squads or more: its squads farthest
// along its line split off as a new wing on a newly drawn lane.
func (c *commander) resplit() bool {
	act := 0
	for _, w := range c.wings {
		if w.active {
			act++
		}
	}
	if act >= c.wantW || c.now-c.splitAt < resplitHold {
		return false
	}
	var src *wing
	for _, w := range c.wings {
		if w.active && w.st == stAdvance && !w.defend && !w.intercept && len(w.sqs) >= 2 && (src == nil || len(w.sqs) > len(src.sqs)) {
			src = w
		}
	}
	if src == nil {
		return false
	}
	var nw *wing
	for _, w := range c.wings {
		if !w.active && w.id != 0 {
			nw = w
			break
		}
	}
	if nw == nil {
		if len(c.wings) >= maxWings {
			return false
		}
		nw = &wing{commander: c, id: len(c.wings)}
		c.wings = append(c.wings, nw)
	}
	cnt := max(1, min(len(src.sqs)-1, int(math.Round(c.shareW[min(nw.id, maxWings-1)]*float64(len(c.squads))))))
	for _, k := range src.sqs[len(src.sqs)-cnt:] {
		c.squads[k].wing, c.squads[k].movedAt, c.squads[k].moved = nw.id, c.now, true
		c.cst.Moves++
	}
	nw.lane = c.pickLane(nw.id)
	nw.active = true
	nw.drawIntercept()
	nw.fails, nw.defend, nw.intercept, nw.objective = 0, false, false, 0
	nw.enemyAt, nw.fought, nw.join = src.enemyAt, src.fought, 0
	nw.anchor, nw.u = src.anchor, src.u
	nw.enter(stAdvance)
	nw.setRoute(nw.anchor, nw.viasAhead(), c.enStop())
	nw.progAt, nw.progPos = c.now, nw.anchor
	c.cst.Lanes[min(nw.lane, 7)]++
	c.splitAt = c.now
	c.cst.ObjSw++
	c.note(fmt.Sprintf("wing %d splits off wing %d: %d squads on lane %d", nw.id, src.id, cnt, nw.lane))
	return true
}

// need is wing w's weight: its share of the plan, more when its fight
// goes badly or it defends, less while it falls back or regroups.
func (c *commander) need(w *wing) float64 {
	n := c.shareW[min(w.id, maxWings-1)]
	if n <= 0 {
		n = 0.3
	}
	switch w.st {
	case stEngage:
		n *= math.Max(0.8, math.Min(2, 1/math.Max(w.ratio, 0.1)))
	case stFallback, stRegroup:
		n *= 0.7
	}
	if w.defend {
		n *= 1.5
	}
	return n
}

// reinforce moves one squad from the wing with the largest surplus over
// its ideal count to the wing with the largest shortfall, when both are
// clear (moveGap), the donor keeps a squad and the squad may move.
func (c *commander) reinforce() bool {
	var act []*wing
	total := 0.0
	for _, w := range c.wings {
		if w.active {
			act = append(act, w)
			total += c.need(w)
		}
	}
	if len(act) < 2 || total <= 0 {
		return false
	}
	n := float64(len(c.squads))
	var to, from *wing
	short, over := moveGap, moveGap
	for _, w := range act {
		gap := n*c.need(w)/total - float64(len(w.sqs))
		if gap >= short {
			to, short = w, gap
		}
		if -gap >= over && len(w.sqs) >= 2 {
			from, over = w, -gap
		}
	}
	if to == nil || from == nil || to == from {
		return false
	}
	best, bd := -1, moveMaxM
	for _, k := range from.sqs {
		sq := &c.squads[k]
		if sq.moved && c.now-sq.movedAt < squadMoveHold {
			continue
		}
		if d := dist2D(sq.anchor, to.anchor); d < bd {
			best, bd = k, d
		}
	}
	if best < 0 {
		return false
	}
	sq := &c.squads[best]
	sq.wing, sq.movedAt, sq.moved = to.id, c.now, true
	c.cst.Moves++
	c.note(fmt.Sprintf("squad %d: wing %d → wing %d (%s, ratio %.2f)", best, from.id, to.id, to.st, to.ratio))
	return true
}

// menders sends a healer to the squad that needs one most: a squad in
// contact, worn down, without a healer, when the healer's own squad needs
// it clearly less (menderGap) and the healer has not moved within
// squadMoveHold. One move per revision.
func (c *commander) menders() {
	press := make([]float64, len(c.squads))
	has := make([]int, len(c.squads))
	for k := range c.squads {
		sq := &c.squads[k]
		hp, n := 0.0, 0
		for _, id := range sq.ids {
			m := c.byID[id]
			if m == nil || !m.alive {
				continue
			}
			hp += m.hp
			n++
			if m.style == MenderStyle {
				has[k]++
			}
		}
		if n == 0 {
			continue
		}
		en, _, _ := c.enemyNear(sq.anchor, squadSenseM)
		press[k] = (1 - hp/float64(n)) + 0.1*math.Min(float64(en), 6)
	}
	for k := range c.squads {
		if has[k] < 1 {
			continue
		}
		for _, id := range c.squads[k].ids {
			m := c.byID[id]
			if m == nil || m.style != MenderStyle || !m.alive {
				continue
			}
			if at, ok := c.menderAt[id]; ok && c.now-at < squadMoveHold {
				continue
			}
			best := -1
			for j := range c.squads {
				if j != k && has[j] == 0 && press[j] > press[k]+menderGap && (best < 0 || press[j] > press[best]) &&
					dist2D(c.squads[j].anchor, c.squads[k].anchor) < moveMaxM {
					best = j
				}
			}
			if best < 0 {
				continue
			}
			c.moveMember(id, k, best)
			c.menderAt[id] = c.now
			c.cst.Moves++
			c.note(fmt.Sprintf("healer %d: squad %d → %d (pressure %.2f → %.2f)", id, k, best, press[k], press[best]))
			return
		}
	}
}

// moveMember moves member id from squad a to squad b and gives both their
// slots anew.
func (c *commander) moveMember(id uint32, a, b int) {
	sa, sb := &c.squads[a], &c.squads[b]
	sa.ids = slices.DeleteFunc(sa.ids, func(x uint32) bool { return x == id })
	sb.ids = append(sb.ids, id)
	c.sqOf[id] = b
	for _, sq := range []*squadState{sa, sb} {
		styles := make([]string, len(sq.ids))
		for i, x := range sq.ids {
			styles[i] = c.byID[x].style
		}
		for i, s := range assignSlots(styles) {
			c.slotOf[sq.ids[i]] = s
		}
	}
	c.recount()
}
