package devbot

import (
	"math"
	"testing"

	"ryoiki/sim"
)

// Round 4 (holdLine): the bot decisions of a squad that holds its line.

// A dive goes only at an exposed caster or ranger: behind the enemy line
// and with no enemy guardian or vanguard at its side.
func TestDiveOpen(t *testing.T) {
	front, u := [2]float64{0, 0}, [2]float64{1, 0}
	es := []*entity{
		ent(1, "guardian", 3, 0, 0),     // the enemy wall
		ent(2, "pyromancer", 12, 0, 0),  // covered by the vanguard beside it
		ent(3, "vanguard", 13, 2, 0),    //
		ent(4, "stormcaller", 16, 9, 0), // exposed
		ent(5, "ranger", -5, 0, 0),      // on our side of the front: not a dive
		ent(6, "frostbinder", 40, 0, 0), // beyond the dive reach
	}
	if e := diveOpen(es, front, u, 0, 0, diveM); e == nil || e.id != 4 {
		t.Fatalf("dive at %v, want the exposed stormcaller (4)", e)
	}
	if e := diveOpen(es[:3], front, u, 0, 0, diveM); e != nil {
		t.Fatalf("dive at %d: every caster in reach is covered", e.id)
	}
}

// infiltratorBot is an AIv2 infiltrator of a holding squad's second line,
// charging (an enemy wall at its front).
func infiltratorBot(t *testing.T) *driver {
	t.Helper()
	idx := 0
	for StyleOf(idx) != "infiltrator" {
		idx += 2
	}
	d := v2Bot(t, idx, 60, 125)
	b := d.b
	if b.style != "infiltrator" {
		t.Fatalf("style %s", b.style)
	}
	b.hp, b.maxHP, b.pw = 1000, 1000, 100
	b.bases = [2][2]float64{{30, 125}, {220, 125}}
	b.br.ord = order{ok: true, sq: sqArmy, form: true, hold: true, line: lineSecond, front: [2]float64{62, 125}, u: [2]float64{1, 0},
		frontL: 4, frontR: 4, leash: holdLeashM}
	b.br.frontAt, b.br.haveFront = b.br.ord.front, true
	enemyAt(b, 900, 66, 125).style = "guardian" // their wall, at our front
	return d
}

// slotOf is the bar slot of skill id (-1 if absent).
func barSlot(b *Bot, id string) int {
	for i, x := range b.loadoutNow() {
		if x == id {
			return i
		}
	}
	return -1
}

// An infiltrator dives an exposed caster: 影渡り (power_cut) from out of
// reach, 封じ打ち (arm_cut) on the caster once on it, then 急襲 (ambush);
// under diveOutHP it hides and gets out.
func TestDiveUsesTheKit(t *testing.T) {
	d := infiltratorBot(t)
	b := d.b
	c := enemyAt(b, 901, 70, 126) // 10 m off, behind their wall, alone
	c.style = "pyromancer"
	var in sim.InputRec
	press, ok := b.br.formationAct(b.enemies(), &in)
	if !ok || !press || int(in.Slot) != barSlot(b, "power_cut") || b.br.diveID != 901 {
		t.Fatalf("dash: press %v ok %v slot %d (power_cut %d), dive %d", press, ok, in.Slot, barSlot(b, "power_cut"), b.br.diveID)
	}
	// on the caster: the disarm first
	b.br.castPause, b.br.castWait = 0, 0
	b.pos[0], b.pos[2] = 68.5, 126
	in = sim.InputRec{}
	if press, _ := b.br.formationAct(b.enemies(), &in); !press || int(in.Slot) != barSlot(b, "arm_cut") {
		t.Fatalf("at the caster: press %v slot %d, want arm_cut %d", press, in.Slot, barSlot(b, "arm_cut"))
	}
	// disarmed: the heavy strike
	b.pw = 100
	in = sim.InputRec{}
	if press, _ := b.br.formationAct(b.enemies(), &in); !press || int(in.Slot) != barSlot(b, "ambush") {
		t.Fatalf("after the disarm: press %v slot %d, want ambush %d", press, in.Slot, barSlot(b, "ambush"))
	}
	// hurt: hide and get out
	b.hp = 300
	b.pw = 100
	in = sim.InputRec{}
	press, _ = b.br.formationAct(b.enemies(), &in)
	if !press || int(in.Slot) != barSlot(b, "hide") || b.br.diveID != 0 || b.br.retreatUntil <= b.br.ticks {
		t.Fatalf("hurt: press %v slot %d (hide %d), dive %d", press, in.Slot, barSlot(b, "hide"), b.br.diveID)
	}
}

// No dive at a covered caster, nor without the Pw for the dash and the
// disarm.
func TestNoDiveCoveredOrDry(t *testing.T) {
	d := infiltratorBot(t)
	b := d.b
	c := enemyAt(b, 901, 70, 126)
	c.style = "pyromancer"
	enemyAt(b, 902, 71, 127).style = "vanguard"
	var in sim.InputRec
	if _, ok := b.br.diveAct(b.enemies(), &in); ok {
		t.Fatal("dived at a covered caster")
	}
	delete(b.ents, 902)
	b.pw = b.br.skillCost("power_cut") + b.br.skillCost("arm_cut") - 1
	if _, ok := b.br.diveAct(b.enemies(), &in); ok {
		t.Fatal("dived without the Pw for the dash and the disarm")
	}
}

// A holding squad's member regroups at its slot, not at its allies'
// centroid; and lets a target go that would pull it past its leash.
func TestHoldRegroupsAtSlotAndLetsGo(t *testing.T) {
	d := v2Bot(t, 0, 60, 125)
	b := d.b
	b.bases = [2][2]float64{{30, 125}, {220, 125}}
	b.br.ord = order{ok: true, sq: sqArmy, form: true, hold: true, line: lineFront, front: [2]float64{80, 125}, u: [2]float64{1, 0},
		frontL: 4, frontR: 4, leash: wallLeashM}
	b.br.frontAt, b.br.haveFront = b.br.ord.front, true
	b.br.lateral, b.br.depth = 0, 0
	allyAt(b, 300, 40, 125)
	var in sim.InputRec
	b.br.regroup2(b.enemies(), b.allies(), &in)
	if !b.br.haveGoal || b.br.goal != [2]float64{80, 125} {
		t.Fatalf("regroup goal %v %v, want the slot (80,125)", b.br.goal, b.br.haveGoal)
	}
	// a target 12 m from the slot, kept from before: let go
	e := enemyAt(b, 900, 92, 125)
	b.br.target, b.br.targetAt = 900, b.br.ticks+100
	b.pos[0] = 85
	if got := b.br.chooseTarget2(b.enemies(), b.allies(), 1); got == e {
		t.Fatal("kept chasing a target past the leash")
	}
	// outside the frontage (another squad's), not taken
	b.br.target = 0
	f := enemyAt(b, 901, 84, 125+4+frontageM+3)
	if got := b.br.chooseTarget2(b.enemies(), b.allies(), 1); got == f {
		t.Fatal("took a target outside the squad's frontage")
	}
}

// At a choke the slots fold into a column: laterals past the free ground
// come in, and go back by fitDepthMul of what they lost; with the full
// frontage free nothing moves.
func TestFitSlotColumns(t *testing.T) {
	sq := &squadState{}
	s := fslot{line: lineFlank, lat: 6, depth: 1}
	if got := sq.fitSlot(s, 7); got != s {
		t.Fatalf("full frontage moved the slot: %+v", got)
	}
	sq.halfL, sq.halfR = 1.5, 2
	got := sq.fitSlot(s, 7)
	if got.lat > 1.5+1e-9 || got.lat <= 0 || got.depth <= s.depth {
		t.Fatalf("left slot at a choke: %+v", got)
	}
	if math.Abs(got.depth-(s.depth+fitDepthMul*(6-got.lat))) > 1e-9 {
		t.Fatalf("depth %.2f", got.depth)
	}
	r := sq.fitSlot(fslot{lat: -6, depth: 10}, 7)
	if r.lat < -2-1e-9 || r.lat >= 0 {
		t.Fatalf("right slot at a choke: %+v", r)
	}
	if in := sq.fitSlot(fslot{lat: 1}, 7); in.lat != 1 || in.depth != 0 {
		t.Fatalf("a slot inside the free ground moved: %+v", in)
	}
}

// Stances: clearly stronger and healthy, the squad presses (its anchor
// closer to the enemies); worn down or outmatched it gives ground.
func TestSquadStance(t *testing.T) {
	mp := loadWarMap(t, "shoro_15")
	c := testCommander(t, mp, 0, 30)
	c.holdLine = true
	c.now = 1000
	var ids []uint32
	for _, m := range c.members[:6] {
		m.x, m.z = 200, 225
		ids = append(ids, m.id)
	}
	c.squads = []squadState{{ids: ids, anchor: [2]float64{200, 225}, u: [2]float64{1, 0}, set: true}}
	see := func(n int) {
		c.seen, c.seenIDs = map[uint32]*sighting{}, nil
		for k := 0; k < n; k++ {
			id := uint32(900 + k)
			c.seen[id] = &sighting{x: 210, z: 225 + float64(k), hp: 1, at: c.now}
			c.seenIDs = append(c.seenIDs, id)
		}
	}
	see(2)
	if st := c.squadStance(&c.squads[0]); st != stancePress {
		t.Fatalf("6 healthy against 2: %v, want press", st)
	}
	see(6)
	if st := c.squadStance(&c.squads[0]); st != stanceHold {
		t.Fatalf("6 against 6: %v, want hold", st)
	}
	see(10)
	if st := c.squadStance(&c.squads[0]); st != stanceGive {
		t.Fatalf("6 against 10: %v, want give", st)
	}
	see(2)
	for _, id := range ids {
		c.byID[id].hp = 0.3
	}
	if st := c.squadStance(&c.squads[0]); st != stanceGive {
		t.Fatalf("worn down: %v, want give", st)
	}
	base, u, at := [2]float64{0, 0}, [2]float64{1, 0}, [2]float64{10, 0}
	p, _ := squadBend(base, u, at, stancePress)
	h, _ := squadBend(base, u, at, stanceHold)
	g, _ := squadBend(base, u, at, stanceGive)
	if !(p[0] > h[0] && h[0] > g[0]) {
		t.Fatalf("press %v hold %v give %v: want press nearest the enemy", p, h, g)
	}
}

// A holding squad's line skill goes the way it catches the most enemies:
// at the head of a file of three rather than at a lone nearer one.
func TestBestReachLine(t *testing.T) {
	d := v2Bot(t, 0, 60, 125)
	b := d.b
	b.br.ord = order{ok: true, sq: sqArmy, form: true, hold: true, line: lineBack, front: [2]float64{70, 125}, u: [2]float64{1, 0}}
	sk := b.m.Skills["lightning_line"]
	if sk == nil || sk.Geometry != "line" {
		t.Fatal("lightning_line")
	}
	lone := enemyAt(b, 900, 66, 120)
	for k := uint32(0); k < 3; k++ {
		enemyAt(b, 901+k, 70+3*float64(k), 128)
	}
	es := b.enemies()
	got, n := b.br.bestReach(es, lone, sk)
	if got.id == lone.id || n != 3 {
		t.Fatalf("aimed at %d catching %d, want the file of 3", got.id, n)
	}
	if w1, w3 := areaFactor(1), areaFactor(n); w3 <= w1 {
		t.Fatalf("weights %v %v", w1, w3)
	}
}
