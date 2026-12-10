package devbot

import (
	"math"
	"testing"

	"ryoiki/mapdata"
)

func loadWarMap(t *testing.T, id string) *mapdata.Map {
	t.Helper()
	m, _ := fixture(t)
	p, err := m.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	mp, err := mapdata.Load("../maps/"+id, m.Maps[id], p)
	if err != nil {
		t.Fatal(err)
	}
	return mp
}

func basesOf(mp *mapdata.Map) [2][2]float64 {
	return [2][2]float64{{mp.Bases[0].X, mp.Bases[0].Z}, {mp.Bases[1].X, mp.Bases[1].Z}}
}

// testCommander is a commander on mp for team with n members per team in
// the big role cycle (front, builder, carrier), all alive at the own base.
func testCommander(t *testing.T, mp *mapdata.Map, team, perTeam int) *commander {
	t.Helper()
	c := newCommander(team, mp, basesOf(mp), perTeam, 80)
	c.navOff = true
	for k := 0; k < perTeam; k++ {
		idx := 2*k + team
		m := &member{id: uint32(idx + 1), slot: k, role: RoleIn(idx, perTeam), kind: fightStyleOf(StyleOf(idx)), alive: true, hp: 1, x: c.own[0], z: c.own[1]}
		c.byID[m.id] = m
		c.members = append(c.members, m)
	}
	return c
}

// The squads: the last tenth of the front slots raid, the rest is the army;
// a 5v5 keeps no army (front bots < 6 → no raiders, and armyTick is off).
func TestArmyRoster(t *testing.T) {
	mp := loadWarMap(t, "shoro_15")
	for _, c := range []struct{ perTeam, army, raid int }{{50, 31, 4}, {30, 19, 2}, {15, 10, 1}} {
		cm := testCommander(t, mp, 0, c.perTeam)
		cm.roster()
		if cm.armyN != c.army || len(cm.raidK) != c.raid {
			t.Fatalf("perTeam %d: army %d raid %d, want %d %d", c.perTeam, cm.armyN, len(cm.raidK), c.army, c.raid)
		}
		// raiders are the highest front slots
		maxArmy := -1
		for id := range cm.rank {
			maxArmy = max(maxArmy, cm.byID[id].slot)
		}
		for id := range cm.raidK {
			if cm.byID[id].slot < maxArmy {
				t.Fatalf("perTeam %d: raider slot %d below army slot %d", c.perTeam, cm.byID[id].slot, maxArmy)
			}
		}
	}
}

// On a rotate180 map the two commanders plan twin lanes: each team's
// vias are the other's turned round (to the cell), and the centre lane
// passes the map's centre.
func TestArmyLanesRotate180(t *testing.T) {
	for _, id := range []string{"shoro_15", "homura_50", "chihiro_30"} {
		mp := loadWarMap(t, id)
		a, b := testCommander(t, mp, 0, 30), testCommander(t, mp, 1, 30)
		la, lb := a.makeLanes(), b.makeLanes()
		if len(la) != 3 || len(lb) != 3 {
			t.Fatalf("%s: lanes %d %d", id, len(la), len(lb))
		}
		for k := range la {
			for i := range la[k].vias {
				p, q := la[k].vias[i], lb[k].vias[i]
				if math.Abs(p[0]+q[0]-mp.Size) > 1e-6 || math.Abs(p[1]+q[1]-mp.Size) > 1e-6 {
					t.Fatalf("%s lane %d via %d: %v vs %v (not twins)", id, k, i, p, q)
				}
				if i, j := mp.GridOf(p[0], p[1]); !mp.Masks.Playable.Has(i, j) {
					t.Fatalf("%s lane %d via %v off the playable area", id, k, p)
				}
			}
		}
		if c := la[0].vias[0]; math.Hypot(c[0]-mp.Size/2, c[1]-mp.Size/2) > 30 {
			t.Fatalf("%s: centre lane via %v", id, c)
		}
	}
}

// The state machine: gather at the base edge → advance once the army is
// in place → engage on enemies near the anchor → fall back after heavy
// losses → regroup at the rally → advance again (and switch lanes after
// laneFails fallbacks).
func TestArmyStateMachine(t *testing.T) {
	mp := loadWarMap(t, "shoro_15")
	c := testCommander(t, mp, 0, 15)
	now := uint32(1000)
	tick := func(n int) {
		for i := 0; i < n; i++ {
			now += cmdEvery
			c.update(now)
		}
	}
	place := func() { // every army member at its place
		u := c.wings[0].u
		v := [2]float64{-u[1], u[0]}
		w := c.wings[0].lineWidth()
		for _, m := range c.members {
			if r, ok := c.rank[m.id]; ok && m.alive {
				lat := c.wings[0].lateralOf(r, w)
				m.x, m.z = c.wings[0].anchor[0]+v[0]*lat-u[0]*8, c.wings[0].anchor[1]+v[1]*lat-u[1]*8
			}
		}
	}
	tick(1)
	if c.wings[0].st != stGather {
		t.Fatalf("start: %s", c.wings[0].st)
	}
	place()
	tick(1)
	if c.wings[0].st != stAdvance {
		t.Fatalf("army in place: %s, want advance", c.wings[0].st)
	}
	start := c.wings[0].anchor
	for i := 0; i < 20; i++ {
		place()
		tick(1)
	}
	if d := dist2D(start, c.wings[0].anchor); d < 30 {
		t.Fatalf("anchor moved %.1f m in 10 s", d)
	}
	// nobody keeps up: the anchor creeps (cohesionCreep of its pace)
	for _, m := range c.members {
		m.x, m.z = c.own[0], c.own[1]
	}
	at := c.wings[0].anchor
	tick(4)
	if d, want := dist2D(at, c.wings[0].anchor), 2*advanceMps*cohesionCreep; d > want+0.5 || d < 0.5*want {
		t.Fatalf("anchor without its army moved %.1f m in 2 s, want a creep of about %.1f", d, want)
	}
	// enemies ahead: engage
	place()
	u := c.wings[0].u
	for k := 0; k < 8; k++ {
		c.seen[uint32(100+k)] = &sighting{x: c.wings[0].anchor[0] + u[0]*25 + float64(k), z: c.wings[0].anchor[1] + u[1]*25, hp: 1, at: now}
	}
	tick(1)
	if c.wings[0].st != stEngage {
		t.Fatalf("enemies near: %s, want engage", c.wings[0].st)
	}
	// losses: most of the army dies
	k := 0
	for _, m := range c.members {
		if _, ok := c.rank[m.id]; ok && k < 7 {
			m.alive = false
			c.wings[0].deaths++
			k++
		}
	}
	for id := range c.seen {
		c.seen[id].at = now + cmdEvery*10
	}
	for i := 0; i < 20 && c.wings[0].st == stEngage; i++ {
		tick(1)
	}
	if c.wings[0].st != stFallback {
		t.Fatalf("heavy losses: %s, want fallback", c.wings[0].st)
	}
	if o := c.orderFor(c.members[0]); c.rank[c.members[0].id] >= 0 && !o.retreat {
		t.Fatalf("fallback order %+v: no retreat", o)
	}
	// the army comes back to the rally, enemies gone
	for _, m := range c.members {
		m.alive = true
	}
	clear(c.seen)
	place()
	tick(1)
	if c.wings[0].st != stRegroup {
		t.Fatalf("at the rally: %s, want regroup", c.wings[0].st)
	}
	place()
	tick(1)
	if c.wings[0].st != stAdvance {
		t.Fatalf("regrouped: %s, want advance", c.wings[0].st)
	}
	if c.wings[0].fails != 1 || c.wings[0].lane != 0 {
		t.Fatalf("fails %d lane %d", c.wings[0].fails, c.wings[0].lane)
	}
	// a second fallback on the lane switches the lane on the next advance
	c.wings[0].fails = laneFails
	c.wings[0].enter(stRegroup)
	place()
	tick(1)
	if c.wings[0].st != stAdvance || c.wings[0].lane == 0 || c.wings[0].fails != 0 {
		t.Fatalf("after %d fallbacks: %s lane %d fails %d", laneFails, c.wings[0].st, c.wings[0].lane, c.wings[0].fails)
	}
}

// A big threat at the base calls the army home; a small one sends the
// raiders.
func TestArmyDefend(t *testing.T) {
	mp := loadWarMap(t, "shoro_15")
	c := testCommander(t, mp, 0, 15)
	now := uint32(10)
	c.update(now)
	c.wings[0].enter(stAdvance)
	c.wings[0].anchor = [2]float64{mp.Size / 2, mp.Size / 2}
	for k := 0; k < 2; k++ {
		c.seen[uint32(200+k)] = &sighting{x: c.own[0] + 10, z: c.own[1] + float64(k), hp: 1, at: now + cmdEvery}
	}
	now += cmdEvery
	c.update(now)
	if c.wings[0].defend {
		t.Fatal("two enemies: the army went home")
	}
	var raider *member
	for _, m := range c.members {
		if _, ok := c.raidK[m.id]; ok {
			raider = m
		}
	}
	if o := c.orderFor(raider); !o.homeOK || dist2D(o.home, c.own) > threatM {
		t.Fatalf("raider order %+v, want the threat at the base", o)
	}
	for k := 2; k < 6; k++ {
		c.seen[uint32(200+k)] = &sighting{x: c.own[0] + 10, z: c.own[1] + float64(k), hp: 1, at: now + cmdEvery}
	}
	now += cmdEvery
	c.update(now)
	if !c.wings[0].defend || c.wings[0].st != stAdvance || len(c.wings[0].route) == 0 || dist2D(c.wings[0].route[len(c.wings[0].route)-1], c.own) > threatM {
		t.Fatalf("six enemies at the base: defend %v state %s route %v", c.wings[0].defend, c.wings[0].st, c.wings[0].route)
	}
}

// Orders: the army's places span the line symmetrically; raiders get an
// enemy-half node; non-members get none.
func TestArmyOrders(t *testing.T) {
	mp := loadWarMap(t, "shoro_15")
	c := testCommander(t, mp, 0, 30)
	c.update(10)
	lo, hi := math.Inf(1), math.Inf(-1)
	for _, m := range c.members {
		o := c.orderFor(m)
		switch {
		case m.role != RoleFront:
			if o.ok {
				t.Fatalf("%s member got an order", m.role)
			}
		case o.sq == sqArmy:
			lo, hi = math.Min(lo, o.lateral), math.Max(hi, o.lateral)
		case o.sq == sqRaid:
			if !o.homeOK || dist2D(o.home, c.en) >= dist2D(o.home, c.own) {
				t.Fatalf("raider home %v not on the enemy half", o.home)
			}
		}
	}
	if math.Abs(lo+hi) > 1e-6 || hi-lo < 10 {
		t.Fatalf("line %.1f..%.1f", lo, hi)
	}
}

// A kill message of an enemy reaches the commander once, however many
// bots of the side get it.
func TestArmyKillDedup(t *testing.T) {
	mp := loadWarMap(t, "shoro_15")
	h := NewArmyHub()
	c := testCommander(t, mp, 0, 15)
	h.cmds[0] = c
	m, _ := fixture(t)
	var bots []*Bot
	for i := 0; i < 3; i++ {
		b := New(Config{Index: 2 * i, Master: m, Map: mp, Mode: "war_15", Army: h})
		b.team, b.snapTick = 0, 500
		b.players[77] = playerInfo{team: 1}
		bots = append(bots, b)
	}
	for _, b := range bots {
		b.br.v2 = true
		b.br.armyKill(77)
	}
	if c.enDeaths != 1 {
		t.Fatalf("enemy deaths %d, want 1", c.enDeaths)
	}
	bots[0].snapTick += killDedup + 1
	bots[0].br.armyKill(77)
	if c.enDeaths != 2 {
		t.Fatalf("a later death: %d, want 2", c.enDeaths)
	}
	bots[0].players[78] = playerInfo{team: 0}
	bots[0].br.armyKill(78) // an ally
	if c.enDeaths != 2 {
		t.Fatal("an ally's death counted")
	}
}

// Well ahead on war HP with the enemy low, the army keeps trading where it
// would fall back otherwise (losses alone do not beat it).
func TestArmyClosing(t *testing.T) {
	mp := loadWarMap(t, "shoro_15")
	for _, closing := range []bool{false, true} {
		c := testCommander(t, mp, 0, 15)
		now := uint32(1000)
		c.update(now)
		c.gauge = [2]float64{5000, 4500}
		if closing {
			c.gauge = [2]float64{5000, 2500}
		}
		c.wings[0].st = stAdvance
		u := c.wings[0].u
		for _, m := range c.members {
			m.x, m.z = c.wings[0].anchor[0]-u[0]*5, c.wings[0].anchor[1]-u[1]*5
		}
		for k := 0; k < 14; k++ {
			c.seen[uint32(100+k)] = &sighting{x: c.wings[0].anchor[0] + u[0]*20 + float64(k%7), z: c.wings[0].anchor[1] + u[1]*20, hp: 1}
		}
		fresh := func() {
			for _, x := range c.seen {
				x.at = now
			}
		}
		now += cmdEvery
		fresh()
		c.update(now)
		if c.wings[0].st != stEngage {
			t.Fatalf("closing %v: %s, want engage", closing, c.wings[0].st)
		}
		c.wings[0].deaths += 6 // losses, none killed
		for i := 0; i < 12 && c.wings[0].st == stEngage; i++ {
			now += cmdEvery
			fresh()
			c.update(now)
		}
		if c.closing != closing {
			t.Fatalf("gauge %v: closing %v", c.gauge, c.closing)
		}
		if got := c.wings[0].st == stFallback; got == closing {
			t.Fatalf("closing %v: state %s after losses", closing, c.wings[0].st)
		}
	}
}

// Pace (bot-pace round): a wing's drawn intercept reach grows while no
// enemy comes near and goes halfway to whole once it has fought; an idle wing on the
// march joins another wing's fight once that has lasted joinAfter, on
// its own side of it.
func TestWingPace(t *testing.T) {
	mp := loadWarMap(t, "shoro_15")
	c := testCommander(t, mp, 0, 15)
	c.vary = true
	c.now = 3000
	w0 := c.wings[0]
	w1 := &wing{commander: c, id: 1, active: true}
	c.wings = append(c.wings, w1)

	w1.icept, w1.enemyAt = 0.45, c.now
	if r := w1.reach(); math.Abs(r-0.45) > 1e-9 {
		t.Fatalf("reach at contact: %.3f, want the drawn 0.45", r)
	}
	c.now += idleReach / 2
	if r := w1.reach(); math.Abs(r-0.95) > 1e-9 {
		t.Fatalf("reach after %d idle ticks: %.3f, want 0.95", idleReach/2, r)
	}
	w1.fought, w1.enemyAt = true, c.now
	if r := w1.reach(); math.Abs(r-0.725) > 1e-9 {
		t.Fatalf("reach after a fight: %.3f, want 0.725", r)
	}
	c.now += idleReach
	if r := w1.reach(); r != 1 {
		t.Fatalf("reach after a fight and %d idle ticks: %.3f, want 1", idleReach, r)
	}

	center := [2]float64{mp.Size / 2, mp.Size / 2}
	w0.st, w0.stAt, w0.contact, w0.u = stEngage, c.now-joinAfter, center, [2]float64{1, 0}
	w1.st, w1.enemyAt, w1.anchor = stAdvance, c.now-joinIdle, [2]float64{center[0] - 40, center[1] + 50}
	if o := w1.joinTarget(); o != w0 {
		t.Fatalf("idle wing beside a long fight: join %v, want wing 0", o)
	}
	if p := w1.flankOf(w0); p[1] <= center[1] {
		t.Fatalf("flank point %v: want on the joining wing's side (z > %.0f)", p, center[1])
	}
	w1.enemyAt = c.now
	if w1.joinTarget() != nil {
		t.Fatal("a wing with enemies near joined another fight")
	}
	w1.enemyAt, w0.stAt = c.now-joinIdle, c.now-joinAfter+30
	if w1.joinTarget() != nil {
		t.Fatal("joined a fight that just began")
	}
	c.vary = false
	w0.stAt = c.now - joinAfter
	if w1.joinTarget() != nil {
		t.Fatal("joined without the plan's variety (one wing, as before)")
	}
}
