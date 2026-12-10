package devbot

import (
	"fmt"
	"math"
	"testing"

	"ryoiki/sim"
)

// v2Bot is fightBot with AIv2Perfect (no human layer: exact timings).
func v2Bot(t *testing.T, index int, x, z float64) *driver {
	t.Helper()
	d := fightBot(t, index, x, z, nil)
	d.b.br.v2, d.b.br.human = true, false
	d.b.br.ticks = 100
	d.b.br.tr = traits{0.5, 0.5, 0.5} // the thresholds as written
	return d
}

func allyAt(b *Bot, id uint32, x, z float64) *entity {
	e := enemyAt(b, id, x, z)
	e.team = b.team
	return e
}

// TestAIByTeam: Config.AITeams overrides Config.AI for the team the
// welcome assigns; ParseAI accepts v1, v2 and "".
func TestAIByTeam(t *testing.T) {
	m, mp := fixture(t)
	for _, c := range []struct {
		ai    string
		teams [2]string
		team  int
		want  bool
	}{{"", [2]string{}, 0, DefaultAI == AIv2}, {AIv2, [2]string{}, 1, true}, {AIv2Perfect, [2]string{}, 1, true}, {AIv1, [2]string{AIv2, ""}, 0, true}, {AIv2, [2]string{AIv2, AIv1}, 1, false}} {
		b := New(Config{Index: 0, Master: m, Map: mp, AI: c.ai, AITeams: c.teams})
		b.HandleFrame(1, []byte(fmt.Sprintf(`{"t":"welcome","id":5,"team":%d,"loadout":[]}`, c.team)))
		if b.br.v2 != c.want {
			t.Errorf("AI %q teams %v team %d: v2 %v", c.ai, c.teams, c.team, b.br.v2)
		}
	}
	for _, s := range []string{"", "v1", "v2", "v2p"} {
		if _, err := ParseAI(s); err != nil {
			t.Errorf("ParseAI(%q): %v", s, err)
		}
	}
	if _, err := ParseAI("v3"); err == nil {
		t.Error("ParseAI(v3) accepted")
	}
}

// TestTeamHeatAndAttackers: hit messages book the side's damage on an
// enemy (decaying with heatTau), an enemy's latest victim, and distinct
// attackers of the bot itself.
func TestTeamHeatAndAttackers(t *testing.T) {
	d := v2Bot(t, 0, 60, 125)
	b := d.b
	e := enemyAt(b, 900, 70, 125)
	allyAt(b, 300, 65, 125)
	d.frame(`{"t":"hit","src":300,"dst":900,"amount":200}`)
	d.frame(`{"t":"hit","src":100,"dst":900,"amount":100}`) // the bot itself (id 100)
	if h := b.br.teamHeat(e); math.Abs(h-300) > 1e-9 {
		t.Fatalf("heat %g, want 300", h)
	}
	b.br.ticks += int(heatTau)
	if h := b.br.teamHeat(e); math.Abs(h-300/math.E) > 1e-6 {
		t.Fatalf("heat after heatTau %g, want %g", h, 300/math.E)
	}
	enemyAt(b, 901, 72, 126)
	d.frame(`{"t":"hit","src":900,"dst":300,"amount":50}`)
	if e.atk != 300 || e.atkAt != b.br.ticks {
		t.Fatalf("victim %d at %d", e.atk, e.atkAt)
	}
	d.frame(`{"t":"hit","src":900,"dst":100,"amount":50}`)
	d.frame(`{"t":"hit","src":900,"dst":100,"amount":50}`)
	if n := b.br.attackers(); n != 1 {
		t.Fatalf("attackers %d, want 1", n)
	}
	d.frame(`{"t":"hit","src":901,"dst":100,"amount":50}`)
	if n := b.br.attackers(); n != 2 {
		t.Fatalf("attackers %d, want 2", n)
	}
	b.br.ticks += focusedTicks + 1
	if n := b.br.attackers(); n != 0 {
		t.Fatalf("attackers after focusedTicks %d", n)
	}
	// v1 books nothing
	b.br.v2 = false
	e.teamDmg = 0
	d.frame(`{"t":"hit","src":300,"dst":900,"amount":200}`)
	if e.teamDmg != 0 {
		t.Fatal("v1 booked team damage")
	}
}

// TestLocalRatio: HP shares within ratioM, self included, summons
// weighing summonWeight; far players do not count.
func TestLocalRatio(t *testing.T) {
	d := v2Bot(t, 0, 60, 125)
	b := d.b
	b.hp, b.maxHP = 1000, 1000
	enemyAt(b, 900, 65, 125)
	enemyAt(b, 901, 66, 128).hp = 750 // half HP
	enemyAt(b, 902, 90, 125)          // too far
	allyAt(b, 300, 58, 125).hp = 750
	r, n := b.br.localRatio(b.enemies(), b.allies(), b.pos[0], b.pos[2])
	if n != 2 || math.Abs(r-1.5/1.5) > 1e-9 {
		t.Fatalf("ratio %g enemies %d, want 1 and 2", r, n)
	}
	s := enemyAt(b, 903, 62, 122)
	s.kind = KindSummon
	r, n = b.br.localRatio(b.enemies(), b.allies(), b.pos[0], b.pos[2])
	if n != 3 || math.Abs(r-(1.5+summonWeight)/1.5) > 1e-9 {
		t.Fatalf("with a summon: ratio %g enemies %d", r, n)
	}
}

// TestRegroupWhenOutnumbered: three enemies on a lone bot start a regroup
// toward the allies' centroid; with allies alongside, none.
func TestRegroupWhenOutnumbered(t *testing.T) {
	d := v2Bot(t, 0, 60, 125)
	b := d.b
	b.hp, b.maxHP = 1000, 1000
	b.bases = [2][2]float64{{30, 125}, {220, 125}}
	for k := uint32(0); k < 3; k++ {
		enemyAt(b, 900+k, 68, 122+3*float64(k))
	}
	allyAt(b, 300, 40, 125) // 20 m back: not in the local ratio
	es, as := b.enemies(), b.allies()
	r, n := b.br.localRatio(es, as, b.pos[0], b.pos[2])
	if b.br.retreating2(es, r, n) || b.br.regroupUntil <= b.br.ticks {
		t.Fatalf("ratio %g: no regroup started (retreat %v)", r, b.br.retreatUntil > b.br.ticks)
	}
	if c, ok := b.br.allyCentroid(as); !ok || c != [2]float64{40, 125} {
		t.Fatalf("centroid %v %v", c, ok)
	}
	var in sim.InputRec
	b.br.regroup2(es, as, &in)
	if in.Buttons&(sim.BtnFwd|sim.BtnBack|sim.BtnLeft|sim.BtnRight) == 0 {
		t.Fatal("regroup does not walk")
	}
	// same enemies, two healthy allies alongside: hold
	d2 := v2Bot(t, 2, 60, 125)
	b2 := d2.b
	b2.hp, b2.maxHP = 1000, 1000
	for k := uint32(0); k < 3; k++ {
		enemyAt(b2, 900+k, 68, 122+3*float64(k))
	}
	allyAt(b2, 300, 59, 122)
	allyAt(b2, 301, 59, 128)
	es, as = b2.enemies(), b2.allies()
	r, n = b2.br.localRatio(es, as, b2.pos[0], b2.pos[2])
	if b2.br.retreating2(es, r, n) || b2.br.regroupUntil > b2.br.ticks {
		t.Fatalf("ratio %g: regroup with allies alongside", r)
	}
	// being focused at 45 % HP: retreat
	b2.hp = 450
	b2.br.hitBy[0], b2.br.hitBy[1] = hitter{900, b2.br.ticks}, hitter{901, b2.br.ticks}
	if !b2.br.retreating2(es, r, n) {
		t.Fatal("no retreat when focused under focusedHP")
	}
}

// TestFocusConverges: two bots of a side standing apart, with the same
// view, pick the same enemy: the hurt one their side is already hitting,
// not each its nearest.
func TestFocusConverges(t *testing.T) {
	var picks []uint32
	for k, x := range []float64{60, 66} {
		d := v2Bot(t, 2*k, x, 120+float64(k)*10)
		b := d.b
		b.bases = [2][2]float64{{30, 125}, {220, 125}}
		b.br.frontAt, b.br.haveFront = [2]float64{72, 125}, true
		b.br.lateral, b.br.depth = 0, 2
		enemyAt(b, 900, 70, 118)         // near bot 0, full HP
		enemyAt(b, 901, 74, 133)         // near bot 1, full HP
		hurt := enemyAt(b, 902, 75, 126) // between them, 40 % HP
		hurt.hp = 600
		hurt.teamDmg, hurt.teamDmgAt = 400, b.br.ticks
		hurt.style = "pyromancer"
		allyAt(b, 300, 74, 128)
		as := b.allies()
		e := b.br.chooseTarget2(b.enemies(), as, 1)
		if e == nil {
			t.Fatalf("bot %d: no target", k)
		}
		picks = append(picks, e.id)
	}
	if picks[0] != 902 || picks[1] != 902 {
		t.Fatalf("picks %v, want both 902", picks)
	}
}

// TestPeelScore: an enemy hitting an allied builder scores better than an
// identical one that is not.
func TestPeelScore(t *testing.T) {
	d := v2Bot(t, 0, 60, 125)
	b := d.b
	a, c := enemyAt(b, 900, 70, 120), enemyAt(b, 901, 70, 130)
	builder := uint32(301)
	d.frame(fmt.Sprintf(`{"t":"player","id":%d,"name":%q,"team":0,"style":"guardian"}`, builder, Name(2))) // index 2: a builder in war_5
	if RoleIn(2, b.rules.Mode.PlayersPerTeam) != RoleBuilder {
		t.Fatal("fixture: index 2 is no builder")
	}
	allyAt(b, builder, 72, 131)
	c.atk, c.atkAt = builder, b.br.ticks
	es, as := b.enemies(), b.allies()
	if sa, sc := b.br.targetScore(a, 11.2, es, as), b.br.targetScore(c, 11.2, es, as); sc >= sa-7 {
		t.Fatalf("peel: score %g for the builder's attacker, %g for the other", sc, sa)
	}
}

// TestDodgeTimed: an enemy heavy cleave aimed at the bot is side-stepped
// only once the hit is within stepLeadTicks; a cleave aimed elsewhere, or
// a weak one, is ignored; a ground area the bot stands in is left away
// from its centre.
func TestDodgeTimed(t *testing.T) {
	d := v2Bot(t, 0, 60, 125)
	b := d.b
	b.state, b.onGround = StateIdle, true
	enemyAt(b, 900, 62.5, 125)    // 2.5 m east
	east := float64(yawTo(-1, 0)) // the enemy faces west, at the bot
	b.br.noteCast2(900, "heavy_cleave", east, 0, 0)
	at := b.br.ticks + b.m.Skills["heavy_cleave"].StartupMs*30/1000
	steps := sim.BtnStepL | sim.BtnStepR
	for b.br.ticks < at-stepLeadTicks-1 {
		b.br.ticks++
		in := sim.InputRec{}
		if b.br.dodgeArea(&in) {
			t.Fatalf("stepped %d ticks before the hit", at-b.br.ticks)
		}
	}
	b.br.ticks++
	in := sim.InputRec{}
	if !b.br.dodgeArea(&in) || in.Buttons&steps == 0 {
		t.Fatal("no step within stepLeadTicks of the hit")
	}
	// aimed away (east) or weak: nothing
	b.br.dodgeAt = 0
	b.br.noteCast2(900, "heavy_cleave", float64(yawTo(1, 0)), 0, 0)
	b.br.noteCast2(900, "leg_cut", east, 0, 0) // power 65
	for k := 0; k < 30; k++ {
		b.br.ticks++
		if b.br.dodgeArea(&sim.InputRec{}) {
			t.Fatal("stepped for a cleave aimed away or a weak cut")
		}
	}
	// ground area centred 2 m north of the bot (z-): step south, away
	enemyAt(b, 901, 80, 125)
	b.br.noteCast2(901, "arrow_rain", 0, 60, 123)
	in = sim.InputRec{Yaw: yawTo(1, 0)} // facing east: right is south (z+)
	for k := 0; k < 30 && in.Buttons&steps == 0; k++ {
		b.br.ticks++
		b.br.dodgeArea(&in)
	}
	if in.Buttons&sim.BtnStepR == 0 {
		t.Fatalf("area: buttons %b, want a step right (away from the centre)", in.Buttons)
	}
}

// TestRangedBacksOffMelee: a caster with a melee enemy closing in walks
// back; with only a caster at the same distance it does not.
func TestRangedBacksOffMelee(t *testing.T) {
	d := v2Bot(t, 3, 60, 125) // style index 3: a caster
	b := d.b
	if b.br.kind == fightMelee {
		t.Fatalf("fixture: style %s is melee", b.style)
	}
	e := enemyAt(b, 900, 65, 125)
	e.style = "vanguard"
	var in sim.InputRec
	b.br.engage2(e, b.enemies(), &in)
	// facing the enemy (east), backing off = Back
	if in.Buttons&sim.BtnBack == 0 {
		t.Fatalf("buttons %b: no back-off from a melee enemy at 5 m", in.Buttons)
	}
	e.style = "pyromancer"
	e.x = 60 + b.br.engageDist()*rangedHold
	in = sim.InputRec{}
	b.br.engage2(e, b.enemies(), &in)
	if in.Buttons&sim.BtnBack != 0 {
		t.Fatalf("backs off from a caster at hold distance")
	}
}

// TestParseAISpec: one AI for all, or one per team.
func TestParseAISpec(t *testing.T) {
	if ai, tm, err := ParseAISpec("v2"); err != nil || ai != AIv2 || tm != [2]string{} {
		t.Fatalf("v2: %q %v %v", ai, tm, err)
	}
	if _, tm, err := ParseAISpec("v2/v1"); err != nil || tm != [2]string{AIv2, AIv1} {
		t.Fatalf("v2/v1: %v %v", tm, err)
	}
	for _, s := range []string{"v3", "v2/x"} {
		if _, _, err := ParseAISpec(s); err == nil {
			t.Errorf("%q accepted", s)
		}
	}
}
