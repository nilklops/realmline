package devbot

import (
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"testing"

	"ryoiki/sim"
)

// TestRoleMixByModeSize: war_5 keeps 2 front, 2 builders, 1 carrier per
// team; a 50-player team gets 70 % front (35), 10 builders, 5 carriers, on
// both teams; each team's first builder slot builds the siege foundry and
// the second the spirit gate, in both cycles.
func TestRoleMixByModeSize(t *testing.T) {
	for _, c := range []struct {
		perTeam int
		want    [3]int // front, builder, carrier per team
	}{{5, [3]int{2, 2, 1}}, {15, [3]int{11, 3, 1}}, {50, [3]int{35, 10, 5}}} {
		for team := 0; team < 2; team++ {
			var n [3]int
			for i := team; i < 2*c.perTeam; i += 2 {
				n[RoleIn(i, c.perTeam)]++
			}
			if n != c.want {
				t.Errorf("perTeam %d team %d: roles %v, want %v", c.perTeam, team, n, c.want)
			}
		}
	}
	for i := 0; i < 10; i++ {
		if RoleIn(i, 5) != RoleOf(i) {
			t.Fatalf("RoleOf(%d) differs from RoleIn(.., 5)", i)
		}
	}
	for _, perTeam := range []int{5, 50} {
		var slots []int
		for i := 0; i < 2*len(cycleFor(perTeam)); i += 2 {
			if RoleIn(i, perTeam) == RoleBuilder {
				slots = append(slots, builderSlot(i, perTeam))
			} else if builderSlot(i, perTeam) != 0 {
				t.Fatalf("perTeam %d: bot %d is no builder but has slot %d", perTeam, i, builderSlot(i, perTeam))
			}
		}
		if fmt.Sprint(slots) != "[1 2]" {
			t.Errorf("perTeam %d: builder slots %v, want [1 2]", perTeam, slots)
		}
	}
	m, mp := fixture(t)
	if b := New(Config{Index: 4, Master: m, Map: mp, Mode: "war_5"}); b.stats.Role != RoleFront {
		t.Errorf("war_5 bot 4: role %v", b.stats.Role)
	}
	if b := New(Config{Index: 6, Master: m, Map: mp, Mode: "war_15"}); b.stats.Role != RoleFront {
		t.Errorf("war_15 bot 6: role %v", b.stats.Role)
	}
	for i := 0; i < 200; i++ {
		if k, ok := IndexOfName(Name(i)); !ok || k != i {
			t.Fatalf("IndexOfName(Name(%d)) = %d, %v", i, k, ok)
		}
	}
	for _, s := range []string{"", "p", "x・試3", Name(3) + "0", "・試0"} {
		if _, ok := IndexOfName(s); ok {
			t.Errorf("IndexOfName(%q) accepted", s)
		}
	}
}

// fightBot is a welcomed front bot of team 0 on the fixture map, Active,
// standing at (x, z) with the given loadout (nil = its style's).
func fightBot(t *testing.T, index int, x, z float64, loadout []string) *driver {
	t.Helper()
	d := newDriver(t, index, 0, x, z)
	if loadout == nil {
		loadout = d.b.m.Loadouts[d.b.style]
	}
	js, _ := json.Marshal(loadout)
	d.frame(`{"t":"loadout","skills":` + string(js) + `}`)
	return d
}

func enemyAt(b *Bot, id uint32, x, z float64) *entity {
	e := &entity{id: id, team: 1 - b.team, kind: KindInfantry, x: x, z: z, y: float64(b.mp.World.HeightAt(float32(x), float32(z))), hp: 1500, maxHP: 1500}
	b.ents[id] = e
	return e
}

// TestFrontEstimate: the front lies on the line between the bases at the
// depth of the visible enemies' centroid, moved sideways half their offset
// (at most frontSideMaxM); it is kept while nothing is in sight, then
// drifts to the fallback just past the own territory edge.
func TestFrontEstimate(t *testing.T) {
	d := fightBot(t, 0, 60, 125, nil)
	b := d.b
	b.bases = [2][2]float64{{30, 125}, {220, 125}}
	enemyAt(b, 900, 120, 100)
	enemyAt(b, 901, 124, 110)
	enemyAt(b, 902, 128, 120)
	b.br.senseFront(b.enemies())
	if f := b.br.frontAt; math.Abs(f[0]-124) > 1e-9 || math.Abs(f[1]-117.5) > 1e-9 {
		t.Fatalf("front %v, want [124 117.5]", f)
	}
	// far to one side: the sideways pull stops at frontSideMaxM
	clear(b.ents)
	enemyAt(b, 903, 90, 180) // 55 m off the line, within frontSenseM
	b.br.haveFront = false
	b.br.senseFront(b.enemies())
	if f := b.br.frontAt; math.Abs(f[1]-(125+frontSideMaxM)) > 1e-9 {
		t.Fatalf("front %v: sideways %g, want %g", f, f[1]-125, frontSideMaxM)
	}
	// moving enemies: the estimate follows gradually
	b.br.frontAt = [2]float64{124, 117.5}
	clear(b.ents)
	enemyAt(b, 904, 110, 125)
	b.br.senseFront(b.enemies())
	if f := b.br.frontAt; f[0] >= 124 || f[0] <= 123 {
		t.Fatalf("front after one tick %v: want a small step toward x 110", f)
	}
	// nothing in sight: kept for frontMemory ticks, then the fallback (a
	// territory edge at x 80: own-exclusive cells up to it) pulls it in
	clear(b.ents)
	const g = 25 // 10 m cells
	b.terrGrid, b.terr = g, make([]uint8, g*g)
	for j := 0; j < g; j++ {
		for i := 0; i < 8; i++ {
			b.terr[j*g+i] = 1
		}
	}
	fb := b.br.fallbackFront()
	if math.Abs(fb[0]-(80+fallbackPushM)) > 1e-9 || fb[1] != 125 {
		t.Fatalf("fallback %v, want [%g 125]", fb, 80+fallbackPushM)
	}
	held := b.br.frontAt
	b.br.frontSeen = b.br.ticks
	for k := 0; k < frontMemory-1; k++ {
		b.br.ticks++
		b.br.senseFront(b.enemies())
	}
	if b.br.frontAt != held {
		t.Fatalf("front moved within frontMemory: %v -> %v", held, b.br.frontAt)
	}
	for k := 0; k < 400; k++ {
		b.br.ticks++
		b.br.senseFront(b.enemies())
	}
	if f := b.br.frontAt; math.Hypot(f[0]-fb[0], f[1]-fb[1]) > 0.5 {
		t.Fatalf("front %v did not settle on the fallback %v", f, fb)
	}
	// no territory map: the middle between the bases
	b.terrGrid, b.terr = 0, nil
	if fb := b.br.fallbackFront(); fb != [2]float64{125, 125} {
		t.Fatalf("fallback without territory %v", fb)
	}
}

// TestBandPlacementByStyle: melee stands at the contact line (1-5 m
// behind the front), casters 9-18 m and the ranger 12-20 m behind it; the
// lateral offsets spread over ±bandHalfM (std >= 9 m over many draws), the
// place stays inside the map, and two bots of a side do not share one spot.
func TestBandPlacementByStyle(t *testing.T) {
	for _, c := range []struct {
		index  int
		kind   fightStyle
		lo, hi float64
	}{{0, fightMelee, 1, 5}, {6, fightMelee, 1, 5}, {5, fightMelee, 1, 5}, {1, fightCaster, 9, 18}, {3, fightCaster, 9, 18}, {4, fightRanger, 12, 20}} {
		d := fightBot(t, c.index, 60, 125, nil)
		br := &d.b.br
		d.b.bases = [2][2]float64{{30, 125}, {220, 125}}
		if br.kind != c.kind {
			t.Fatalf("bot %d (%s): kind %v, want %v", c.index, d.b.style, br.kind, c.kind)
		}
		br.frontAt, br.haveFront = [2]float64{125, 125}, true
		var s, s2 float64
		const n = 400
		for k := 0; k < n; k++ {
			br.redrawBand()
			if br.depth < c.lo || br.depth > c.hi || math.Abs(br.lateral) > bandHalfM {
				t.Fatalf("%s: depth %.1f lateral %.1f", d.b.style, br.depth, br.lateral)
			}
			p := br.bandPoint(br.depth)
			// along the axis (+x): depth behind the front; across (+z): lateral
			if math.Abs(p[0]-(125-br.depth)) > 1e-9 || math.Abs(p[1]-(125+br.lateral)) > 1e-9 {
				t.Fatalf("%s: band point %v for depth %.1f lateral %.1f", d.b.style, p, br.depth, br.lateral)
			}
			s, s2 = s+br.lateral, s2+br.lateral*br.lateral
		}
		if std := math.Sqrt(s2/n - (s/n)*(s/n)); std < 9 {
			t.Errorf("%s: lateral std %.1f m", d.b.style, std)
		}
		if at := br.bandAt - br.ticks; at < bandRedraw || at > bandRedraw+bandRedrawSpan {
			t.Errorf("redraw in %d ticks", at)
		}
		// at the map's edge the place is clamped inside
		br.frontAt, br.lateral = [2]float64{125, 2}, -bandHalfM
		if p := br.bandPoint(br.depth); p[1] < edgeMarginM {
			t.Errorf("band point %v outside the map", p)
		}
	}
	// different bots draw different places
	a, b := fightBot(t, 0, 60, 125, nil), fightBot(t, 14, 60, 125, nil)
	a.b.br.redrawBand()
	b.b.br.redrawBand()
	if a.b.br.lateral == b.b.br.lateral {
		t.Error("two bots drew the same lateral offset")
	}
}

// TestWeightedSkillChoice: over a simulated 15-minute fight per style
// (Pw regen at the master rate, each skill busy for its own timing, the
// brain's pauses, self buffs granting their status, two enemies at the
// style's range), no skill takes more than 60 % of the casts made while at
// least two skills were usable, and at least three
// different skills are cast; area skills are drawn far more often with two
// enemies in the area than with one.
func TestWeightedSkillChoice(t *testing.T) {
	m, _ := fixture(t)
	regen := float64(m.Config.PWRegenAmount) / (float64(m.Config.PWRegenIntervalMS) / 1000)
	for k, style := range styleCycle {
		d := fightBot(t, k, 60, 125, nil)
		b := d.b
		dist := map[fightStyle]float64{fightMelee: 2.5, fightCaster: 14, fightRanger: 18}[b.br.kind]
		e := enemyAt(b, 900, 60+dist, 125)
		enemyAt(b, 901, 60+dist+0.5, 125.5)
		// tick by tick: a press while Idle starts the skill, which keeps the
		// bot busy for its startup + active + recovery; the brain's own gap
		// and pause follow (as Tick does); Pw regenerates at the master rate
		pw := 100.0
		count := map[string]int{}
		counted, busy := 0, 0
		for tick := 0; tick < 30*900; tick++ {
			br := &b.br
			br.ticks++
			if br.castWait > 0 {
				br.castWait--
			}
			pw = math.Min(100, pw+regen/30)
			if busy > 0 {
				busy--
				continue
			}
			b.pw = int(pw)
			usable := 0
			for _, id := range b.loadoutNow() {
				if br.skillWeight(b.skillDef(id), e, dist, b.enemies(), 0) > 0 {
					usable++
				}
			}
			var in sim.InputRec
			if !br.press(e, dist, b.enemies(), &in) {
				continue
			}
			sk := b.skillDef(b.loadoutNow()[in.Slot])
			if usable >= 2 {
				count[sk.ID]++
				counted++
			}
			pw -= float64(sk.PwCost)
			busy = (sk.StartupMs + sk.ActiveMs + sk.RecoveryMs) * 30 / 1000
			br.castWait = castGapTicks + br.castPause
			if sk.Geometry == "self" && len(sk.Effects) > 0 {
				b.status |= b.statusBit[sk.Effects[0].StatusID]
			} else if sk.RequiredEffect != "stealth" {
				b.status &^= b.statusBit["stealth"] // an attack ends hiding
			}
		}
		top, topN := "", 0
		for id, n := range count {
			if n > topN {
				top, topN = id, n
			}
		}
		share := float64(topN) / float64(max(1, counted))
		t.Logf("%-12s %3d casts with a choice: top %-14s %.0f%%  %v", style, counted, top, 100*share, count)
		if counted < 100 || share > 0.6 || len(count) < 3 {
			t.Errorf("%s: %d counted casts, top %s %.0f%%, %d skills", style, counted, top, 100*share, len(count))
		}
	}
	// area: whirlwind (circle 4.5 m) with one enemy in reach vs three
	d := fightBot(t, 0, 60, 125, []string{"basic_melee", "whirlwind"})
	b := d.b
	b.pw = 100
	e := enemyAt(b, 900, 62, 125)
	draws := func() int {
		n := 0
		for k := 0; k < 400; k++ {
			b.br.recent = [3]string{}
			b.br.plan, b.br.planCost, b.br.planAt = "-", 0, 1<<30 // no plan: the weights alone
			if _, sk, _ := b.br.chooseSkill(e, 2, b.enemies()); sk != nil && sk.ID == "whirlwind" {
				n++
			}
		}
		return n
	}
	one := draws()
	enemyAt(b, 901, 60, 127)
	enemyAt(b, 902, 58, 124)
	three := draws()
	if three < 2*one || three < 300 {
		t.Errorf("whirlwind drawn %d/400 with one enemy, %d/400 with three", one, three)
	}
}

// TestRetreatAtLowHP: a front bot under 30 % HP falls back away from the
// enemy (behind its band), and after the retreat it comes back (the
// cooldown lets it fight on with low HP) to fight again.
func TestRetreatAtLowHP(t *testing.T) {
	d := fightBot(t, 0, 0, 0, []string{"basic_melee"})
	b := d.b
	ob, eb := b.mp.Bases[0], b.mp.Bases[1]
	b.bases = [2][2]float64{{ob.X, ob.Z}, {eb.X, eb.Z}}
	// stand 20 m out from the own base toward the enemy (short of the river),
	// the enemy 8 m further
	ux, uz := eb.X-ob.X, eb.Z-ob.Z
	l := math.Hypot(ux, uz)
	ux, uz = ux/l, uz/l
	x, z := ob.X+ux*20, ob.Z+uz*20
	d.body.X, d.body.Z = float32(x), float32(z)
	d.body.Y = b.mp.World.HeightAt(float32(x), float32(z))
	d.sync()
	enemy := enemyAt(b, 900, x+ux*8, z+uz*8)
	dist := func() float64 { return b.dist(enemy.x, enemy.z) }
	// healthy: it closes in
	for k := 0; k < 30; k++ {
		d.step()
	}
	if dist() > 6 {
		t.Fatalf("healthy bot did not close in: %.1f m", dist())
	}
	if b.br.ticks < b.br.retreatUntil {
		t.Fatal("healthy bot retreats")
	}
	// low HP: it falls back
	b.hp = b.maxHP * 25 / 100
	start := dist()
	for k := 0; k < 150; k++ {
		d.step()
	}
	if b.br.ticks >= b.br.retreatUntil {
		t.Fatal("low-HP bot is not retreating")
	}
	if dist() < start+10 {
		t.Fatalf("low-HP bot did not fall back: %.1f m -> %.1f m", start, dist())
	}
	// after the retreat (still low HP: no healing here) it comes back
	for b.br.ticks < b.br.retreatUntil {
		d.step()
	}
	far := dist()
	for k := 0; k < 150; k++ {
		d.step()
	}
	if b.br.target != enemy.id || dist() > far-5 {
		t.Fatalf("did not come back: target %d, %.1f m -> %.1f m", b.br.target, far, dist())
	}
}

// TestFrontTickAllocs: a fighting front bot's tick allocates nothing (the
// enemy and ally lists are reused).
func TestFrontTickAllocs(t *testing.T) {
	d := fightBot(t, 1, 60, 125, nil)
	b := d.b
	b.bases = [2][2]float64{{30, 125}, {220, 125}}
	for k := 0; k < 12; k++ {
		enemyAt(b, uint32(900+k), 72+float64(k%4), 120+float64(k))
		b.ents[uint32(800+k)] = &entity{id: uint32(800 + k), team: 0, kind: KindInfantry, x: 58, z: 118 + float64(k), hp: 1500, maxHP: 1500}
	}
	for k := 0; k < 60; k++ {
		b.Tick()
	}
	if n := testing.AllocsPerRun(300, func() { b.Tick() }); n > 0.05 {
		t.Errorf("%.2f allocations per tick", n)
	}
}

// BenchmarkFrontTick: one tick of a front bot fighting among 12 enemies and
// 12 allies (M12: the cost of the move guard's navmesh rays).
func BenchmarkFrontTick(bm *testing.B) {
	t := &testing.T{}
	d := fightBot(t, 1, 60, 125, nil)
	b := d.b
	b.bases = [2][2]float64{{30, 125}, {220, 125}}
	for k := 0; k < 12; k++ {
		enemyAt(b, uint32(900+k), 72+float64(k%4), 120+float64(k))
		b.ents[uint32(800+k)] = &entity{id: uint32(800 + k), team: 0, kind: KindInfantry, x: 58, z: 118 + float64(k), hp: 1500, maxHP: 1500}
	}
	for k := 0; k < 60; k++ {
		b.Tick()
	}
	bm.ReportAllocs()
	bm.ResetTimer()
	for bm.Loop() {
		b.Tick()
	}
}

// TestHiddenOpensHeavy: 急襲 needs no stealth now (kits 2026-12-08), but a
// hidden bot still opens with the heavy strike (影's first hit marks), and
// a visible one draws it like any other skill.
func TestHiddenOpensHeavy(t *testing.T) {
	d := fightBot(t, 5, 60, 125, []string{"basic_melee", "hide", "leg_cut", "armor_cut", "ambush"})
	b := d.b
	if b.style != "infiltrator" {
		t.Fatalf("style %s", b.style)
	}
	e := enemyAt(b, 900, 62, 125)
	draw := func() int {
		n := 0
		for k := 0; k < 400; k++ {
			b.pw = 100
			b.br.recent = [3]string{}
			b.br.plan, b.br.planCost, b.br.planAt = "-", 0, 1<<30
			if _, sk, _ := b.br.chooseSkill(e, 2, b.enemies()); sk != nil && sk.ID == "ambush" {
				n++
			}
		}
		return n
	}
	seen := draw()
	b.status |= b.statusBit["stealth"]
	hidden := draw()
	if seen == 0 || hidden < 300 || hidden <= seen {
		t.Fatalf("ambush drawn %d/400 seen, %d/400 hidden", seen, hidden)
	}
}

// TestBarrageAimsAtCluster: a barrage (雷嵐, 50 m) is drawn against a near
// target too, and aimed at the densest enemy spot in its reach, not at the
// target; with no enemy in reach it is not drawn.
func TestBarrageAimsAtCluster(t *testing.T) {
	d := fightBot(t, 3, 60, 125, []string{"basic_magic", "storm"})
	b := d.b
	if b.style != "stormcaller" {
		t.Fatalf("style %s", b.style)
	}
	storm := b.skillDef("storm")
	far := enemyAt(b, 900, 120, 125) // 60 m: out of reach
	b.pw = 100
	if w := b.br.skillWeight(storm, far, 60, b.enemies(), 0); w != 0 {
		t.Fatalf("storm drawn with nobody in reach: %v", w)
	}
	e := enemyAt(b, 901, 75, 125) // the target, 15 m, alone
	for i, x := range []float64{104, 105, 106} {
		enemyAt(b, 902+uint32(i), x, 126) // a cluster 45 m off
	}
	es := b.enemies()
	if x, z, n := b.br.groundSpot(es, storm); n != 3 || math.Abs(z-126) > 1e-9 || x < 104 || x > 106 {
		t.Fatalf("spot (%v, %v) n %d, want the cluster of 3", x, z, n)
	}
	if w := b.br.skillWeight(storm, e, 15, es, 0); w <= 0 {
		t.Fatal("storm not drawn with a cluster in reach")
	}
	var in sim.InputRec
	in.GX, in.GZ = float32(e.x), float32(e.z)
	b.br.plan, b.br.planCost, b.br.planAt = "storm", storm.PwCost, 1<<30
	for k := 0; k < 200; k++ {
		b.pw, b.br.castWait, b.br.recent = 100, 0, [3]string{}
		if b.br.press(e, 15, es, &in) && b.loadoutNow()[in.Slot] == "storm" {
			// (a human-like bot jitters its aim a little)
			if in.GX < 102 || in.GX > 108 || math.Abs(float64(in.GZ)-126) > 2 {
				t.Fatalf("storm aimed at (%v, %v), want the cluster", in.GX, in.GZ)
			}
			return
		}
	}
	t.Fatal("storm never pressed")
}

// TestPrimerOnce: a caster draws 呼び水 (focus) with a fight at hand, not
// again while its primer waits, and again once a spell spent it.
func TestPrimerOnce(t *testing.T) {
	d := fightBot(t, 1, 60, 125, []string{"basic_magic", "focus", "fire_bolt"})
	b := d.b
	if b.style != "pyromancer" {
		t.Fatalf("style %s", b.style)
	}
	focus := b.skillDef("focus")
	b.pw = 100
	e := enemyAt(b, 900, 75, 125)
	if w := b.br.skillWeight(focus, e, 15, b.enemies(), 0); w <= 0 {
		t.Fatal("focus not drawn")
	}
	b.br.noteCast("focus")
	if w := b.br.skillWeight(focus, e, 15, b.enemies(), 0); w != 0 {
		t.Fatalf("focus drawn again while primed: %v", w)
	}
	b.br.noteCast("fire_bolt")
	if w := b.br.skillWeight(focus, e, 15, b.enemies(), 0); w <= 0 {
		t.Fatal("focus not drawn after the spell spent the primer")
	}
}

// TestRangerFarShots: the ranger's 一斉射 (arrow_rain) aims like any
// barrage at the densest spot in its reach; with nobody within its engage
// distance it still shoots: 遠矢 (longshot) at an enemy 55 m off, the
// barrage at a cluster 45 m off; nothing past every reach.
func TestRangerFarShots(t *testing.T) {
	d := fightBot(t, 4, 60, 125, nil)
	b := d.b
	if b.style != "ranger" {
		t.Fatalf("style %s", b.style)
	}
	lo := b.loadoutNow()
	if !slices.Contains(lo, "longshot") || !slices.Contains(lo, "arrow_rain") {
		t.Fatalf("ranger loadout %v", lo)
	}
	rain := b.skillDef("arrow_rain")
	for i, x := range []float64{104, 105, 106} {
		enemyAt(b, 902+uint32(i), x, 126) // a cluster 45 m off
	}
	if x, z, n := b.br.groundSpot(b.enemies(), rain); n != 3 || math.Abs(z-126) > 1e-9 || x < 104 || x > 106 {
		t.Fatalf("arrow_rain spot (%v, %v) n %d, want the cluster of 3", x, z, n)
	}
	if b.br.chooseTarget(b.enemies()) != nil {
		t.Fatal("a target 45 m off: past the engage distance")
	}
	press := func(want string) (sim.InputRec, bool) {
		for k := 0; k < 400; k++ {
			var in sim.InputRec
			b.pw, b.br.castWait, b.br.recent, b.br.plan = 100, 0, [3]string{}, ""
			if b.br.farShot(b.enemies(), &in) && lo[in.Slot] == want {
				return in, true
			}
		}
		return sim.InputRec{}, false
	}
	in, ok := press("arrow_rain")
	if !ok {
		t.Fatal("arrow_rain never fired at the cluster 45 m off")
	}
	if in.GX < 102 || in.GX > 108 || math.Abs(float64(in.GZ)-126) > 2 {
		t.Fatalf("arrow_rain aimed at (%v, %v), want the cluster", in.GX, in.GZ)
	}
	clear(b.ents)
	e := enemyAt(b, 900, 115, 125) // alone, 55 m off
	if _, ok := press("arrow_rain"); ok {
		t.Fatal("arrow_rain fired at 55 m, past its reach")
	}
	in, ok = press("longshot")
	if !ok {
		t.Fatal("longshot never fired at 55 m")
	}
	if want := yawTo(e.x-b.pos[0], e.z-b.pos[2]); math.Abs(float64(in.Yaw-want)) > 0.05 {
		t.Fatalf("longshot yaw %v, want %v", in.Yaw, want)
	}
	clear(b.ents)
	enemyAt(b, 901, 125, 125) // 65 m: past every reach
	for k := 0; k < 100; k++ {
		var in sim.InputRec
		b.pw, b.br.castWait = 100, 0
		if b.br.farShot(b.enemies(), &in) {
			t.Fatalf("fired %s at 65 m", lo[in.Slot])
		}
	}
}
