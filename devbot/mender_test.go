package devbot

import (
	"math"
	"slices"
	"testing"

	"ryoiki/sim"
)

// healerBot is a bot with the healer's style and loadout (bot index 8:
// StyleOf makes it a mender).
func healerBot(t *testing.T) *driver {
	t.Helper()
	if StyleOf(8) != MenderStyle {
		t.Fatalf("bot 8 is %q", StyleOf(8))
	}
	d := fightBot(t, 8, 60, 125, nil)
	if d.b.style != MenderStyle {
		t.Fatalf("style %q", d.b.style)
	}
	return d
}

func slotSkill(b *Bot, in sim.InputRec) string { return b.loadoutNow()[in.Slot] }

// One healer in six per team; every other style still dealt evenly.
func TestStyleOfHealerShare(t *testing.T) {
	n := map[int]map[string]int{0: {}, 1: {}}
	for i := 0; i < 60; i++ {
		n[i%2][StyleOf(i)]++
	}
	for team := range 2 {
		if n[team][MenderStyle] != 5 {
			t.Fatalf("team %d: %d healers of 30, want 5 (%v)", team, n[team][MenderStyle], n[team])
		}
		for _, st := range styleCycle {
			if c := n[team][st]; c < 3 || c > 4 {
				t.Fatalf("team %d: %d %s (%v)", team, c, st, n[team])
			}
		}
	}
}

// The healer heals the lowest ally in reach, puts a barrier on an ally
// under attack, springs a cluster and cleanses debuffs; ally skills never
// go at an enemy.
func TestMendActPicks(t *testing.T) {
	d := healerBot(t)
	b := d.b
	b.pw = 100
	// a hurt ally 12 m off (no enemy near it): 癒しの光 at it
	a := allyAt(b, 500, 72, 125)
	a.hp, a.maxHP = 120, 255
	var in sim.InputRec
	press, ok := b.br.mendAct(b.enemies(), &in)
	if !press || !ok || slotSkill(b, in) != mendSkillID || math.Abs(float64(in.GX)-72) > 1e-3 {
		t.Fatalf("mend: press %v ok %v skill %s at (%v, %v)", press, ok, slotSkill(b, in), in.GX, in.GZ)
	}
	// low and an enemy next to it: 加護
	b.br.castPause, b.br.castWait = 0, 0
	a.hp = 100
	enemyAt(b, 900, 74, 126)
	in = sim.InputRec{}
	if press, _ := b.br.mendAct(b.enemies(), &in); !press || slotSkill(b, in) != aegisSkillID {
		t.Fatalf("aegis: %v %s", press, slotSkill(b, in))
	}
	// three hurt allies together: 癒しの泉 at their centre
	delete(b.ents, 900)
	allyAt(b, 501, 73, 127).hp = 150
	allyAt(b, 502, 71, 123).hp = 160
	in = sim.InputRec{}
	if press, _ := b.br.mendAct(b.enemies(), &in); !press || slotSkill(b, in) != springSkillID || math.Abs(float64(in.GX)-72) > 0.5 {
		t.Fatalf("spring: %v %s at (%v, %v)", press, slotSkill(b, in), in.GX, in.GZ)
	}
	// two allies snared: 清め first
	for _, id := range []uint32{500, 501} {
		b.ents[id].status |= b.statusBit["snare"]
		b.ents[id].x, b.ents[id].z = 64, 125
	}
	in = sim.InputRec{}
	if press, _ := b.br.mendAct(b.enemies(), &in); !press || slotSkill(b, in) != purifySkillID {
		t.Fatalf("purify: %v %s", press, slotSkill(b, in))
	}
	// the weights never draw an ally skill against an enemy
	e := enemyAt(b, 901, 75, 125)
	for _, id := range b.loadoutNow() {
		if sk := b.skillDef(id); sk.Ally && b.br.skillWeight(sk, e, 15, b.enemies(), 0) != 0 {
			t.Fatalf("%s weighed against an enemy", id)
		}
	}
}

// Targeted: an enemy on top of the healer — 光の環, else back off.
func TestMendActFlees(t *testing.T) {
	d := healerBot(t)
	b := d.b
	b.pw = 100
	enemyAt(b, 900, 62, 125)
	var in sim.InputRec
	if press, ok := b.br.mendAct(b.enemies(), &in); !press || !ok || slotSkill(b, in) != ringSkillID {
		t.Fatalf("ring: %v %v %s", press, ok, slotSkill(b, in))
	}
	b.pw = 0
	b.br.castPause, b.br.castWait = 0, 0
	in = sim.InputRec{}
	if press, ok := b.br.mendAct(b.enemies(), &in); press || !ok || b.br.retreatUntil <= b.br.ticks {
		t.Fatalf("flee: press %v ok %v until %d now %d", press, ok, b.br.retreatUntil, b.br.ticks)
	}
}

// With the crafted censer staff (CraftedLoadout): two hurt allies together,
// too few for 癒しの泉, get 薬香の煙 at their centre; the crafted ember
// skill is an enemy skill the usual weights may draw.
func TestMendActIncense(t *testing.T) {
	d := healerBot(t)
	b := d.b
	b.loadout = CraftedLoadout(b.m, MenderStyle)
	if !slices.Contains(b.loadout, incenseSkillID) || !slices.Contains(b.loadout, "ember_censer") {
		t.Fatalf("crafted loadout %v", b.loadout)
	}
	b.pw = 100
	for i, x := range []float64{71, 73} {
		a := allyAt(b, uint32(500+i), x, 125)
		a.hp, a.maxHP = 200, 255
	}
	var in sim.InputRec
	if press, _ := b.br.mendAct(b.enemies(), &in); !press || slotSkill(b, in) != incenseSkillID || math.Abs(float64(in.GX)-72) > 0.5 {
		t.Fatalf("incense: %v %s at (%v, %v)", press, slotSkill(b, in), in.GX, in.GZ)
	}
	if sk := b.skillDef("ember_censer"); sk == nil || sk.Ally || b.br.skillWeight(sk, enemyAt(b, 900, 75, 125), 15, b.enemies(), 0) == 0 {
		t.Fatalf("ember_censer not drawn against an enemy: %+v", sk)
	}
}
