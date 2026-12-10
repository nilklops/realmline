package devbot

import (
	"math"
	"testing"

	"ryoiki/sim"
)

// humanBot is v2Bot with the human layer at skill level s.
func humanBot(t *testing.T, index int, s float64) *driver {
	t.Helper()
	d := v2Bot(t, index, 60, 125)
	d.b.br.human, d.b.br.skill = true, s
	d.b.state, d.b.onGround = StateIdle, true
	return d
}

// TestSkillLevel: stable per index and seed, within [0, 1], spread around
// the difficulty (DefaultDifficulty for 0), and different seeds differ.
func TestSkillLevel(t *testing.T) {
	for _, diff := range []float64{0, 0.2, 0.5, 0.9} {
		c := diff
		if c == 0 {
			c = DefaultDifficulty
		}
		var sum, lo, hi float64 = 0, 1, 0
		const n = 2000
		for i := 0; i < n; i++ {
			s := skillLevel(i, 7, diff)
			if s != skillLevel(i, 7, diff) || s < 0 || s > 1 || s < c-skillSpread/2-1e-9 || s > c+skillSpread/2+1e-9 {
				t.Fatalf("difficulty %g bot %d: level %g", diff, i, s)
			}
			sum += s
			lo, hi = math.Min(lo, s), math.Max(hi, s)
		}
		want := c
		if diff == 0.9 { // clamped at 1
			want = 0.9 - 0.02
		}
		if math.Abs(sum/n-want) > 0.05 || hi-lo < 0.3 {
			t.Errorf("difficulty %g: mean %g range [%g, %g]", diff, sum/n, lo, hi)
		}
	}
	same := 0
	for i := 0; i < 100; i++ {
		if skillLevel(i, 1, 0) == skillLevel(i, 2, 0) {
			same++
		}
	}
	if same > 2 {
		t.Errorf("seeds 1 and 2 give %d equal levels", same)
	}
}

// TestReactionBounds: reaction times stay in [reactMinMs, reactMaxMs],
// good players are faster on average, a few reactions are slow (> 550 ms).
func TestReactionBounds(t *testing.T) {
	mean := func(s float64) (m float64, slow int) {
		d := humanBot(t, 0, s)
		const n = 4000
		for k := 0; k < n; k++ {
			ms := d.b.br.reactionMs()
			if ms < reactMinMs || ms > reactMaxMs {
				t.Fatalf("skill %g: reaction %g ms", s, ms)
			}
			m += ms / n
			if ms > 550 {
				slow++
			}
		}
		return m, slow
	}
	good, gs := mean(1)
	poor, ps := mean(0)
	if good < 180 || good > 290 || poor < 290 || poor > 420 || good >= poor {
		t.Fatalf("mean reaction good %g ms, poor %g ms", good, poor)
	}
	if gs < 50 || ps < 100 || gs > 600 || ps > 900 {
		t.Fatalf("slow reactions (of 4000): good %d poor %d", gs, ps)
	}
}

// TestMissChance: worse players, busy bots and casters out of view miss
// more; never above missMax.
func TestMissChance(t *testing.T) {
	d := humanBot(t, 0, 1)
	b := d.b
	b.br.yaw = yawTo(1, 0) // facing east
	front := enemyAt(b, 900, 70, 125)
	behind := enemyAt(b, 901, 50, 125)
	p0 := b.br.missChance(front, false)
	if math.Abs(p0-missGood) > 1e-9 {
		t.Fatalf("good, idle, in view: %g", p0)
	}
	pb := b.br.missChance(behind, false)
	if math.Abs(pb-(missGood+missUnseen)) > 1e-9 {
		t.Fatalf("out of view: %g", pb)
	}
	if p := b.br.missChance(behind, true); math.Abs(p-(missGood+missUnseen/2)) > 1e-9 {
		t.Fatalf("area, out of view: %g", p)
	}
	b.state = 3 // casting
	if p := b.br.missChance(behind, false); math.Abs(p-(missGood+missUnseen+missBusy)) > 1e-9 {
		t.Fatalf("busy, out of view: %g", p)
	}
	b.br.skill = 0
	if p := b.br.missChance(behind, false); p != missMax && p > missMax {
		t.Fatalf("poor, busy, out of view: %g > missMax", p)
	}
}

// TestHumanDodge: a humanized danger is never stepped before its reaction
// tick nor within two ticks of the hit, an ignored one never; a cast with
// a short wind-up (a reaction longer than it) is not dodged.
func TestHumanDodge(t *testing.T) {
	steps := sim.BtnStepL | sim.BtnStepR
	for k := 0; k < 300; k++ {
		d := humanBot(t, k, float64(k%5)/4)
		b := d.b
		b.br.yaw = yawTo(1, 0)
		enemyAt(b, 900, 62.5, 125)
		b.br.noteCast2(900, "heavy_cleave", float64(yawTo(-1, 0)), 0, 0)
		dg := b.br.dangers[0]
		if dg.react <= b.br.ticks {
			t.Fatalf("bot %d: no reaction delay", k)
		}
		stepped := -1
		for b.br.ticks < dg.at+3 {
			b.br.ticks++
			in := sim.InputRec{Yaw: b.br.yaw}
			if b.br.dodgeArea(&in) && in.Buttons&steps != 0 {
				stepped = b.br.ticks
				break
			}
		}
		switch {
		case stepped < 0:
		case dg.ignore:
			t.Fatalf("bot %d: stepped for an ignored cast", k)
		case stepped < dg.react || stepped > dg.at-2:
			t.Fatalf("bot %d: stepped at %d (react %d, hit %d)", k, stepped, dg.react, dg.at)
		}
	}
	// basic_melee winds up 200 ms: faster than any reaction plus 2 ticks
	d := humanBot(t, 1, 1)
	b := d.b
	enemyAt(b, 900, 62.5, 125)
	b.br.noteCast2(900, "basic_melee", float64(yawTo(-1, 0)), 0, 0)
	for k := 0; k < 20; k++ {
		b.br.ticks++
		if b.br.dodgeArea(&sim.InputRec{}) {
			t.Fatal("dodged a 200 ms wind-up")
		}
	}
}

// TestNoticedAndJitter: the back-off from a close melee enemy waits a
// reaction time; hold offsets and aim jitter stay within their bounds.
func TestNoticedAndJitter(t *testing.T) {
	d := humanBot(t, 3, 0.5)
	b := d.b
	n := 0
	for !b.br.noticed(true) {
		b.br.ticks++
		n++
	}
	if ms := float64(n) * 1000 / 30; ms < reactMinMs-34 || ms > reactMaxMs+34 {
		t.Fatalf("noticed after %g ms", ms)
	}
	if b.br.noticed(false) || b.br.closeAt != 0 {
		t.Fatal("not reset")
	}
	sk := b.m.Skills["lightning"] // ground
	for k := 0; k < 500; k++ {
		b.br.redrawBand()
		if math.Abs(b.br.holdOff) > holdJitter(b.br.skill) {
			t.Fatalf("hold offset %g", b.br.holdOff)
		}
		in := sim.InputRec{Yaw: 1, Pitch: 0.2, GX: 50, GZ: 50}
		b.br.jitterAim(sk, &in)
		j := aimJitterDeg(b.br.skill) * math.Pi / 180
		g := groundJitterM(b.br.skill)
		if math.Abs(float64(in.Yaw)-1) > j+1e-6 || math.Abs(float64(in.Pitch)-0.2) > j/2+1e-6 ||
			math.Abs(float64(in.GX)-50) > g+1e-4 || math.Abs(float64(in.GZ)-50) > g+1e-4 {
			t.Fatalf("jitter out of bounds: %+v", in)
		}
	}
}

// TestDodgeStats: hit messages on the bot count as dodged (blocked while
// stepping) or hit (damage), by class.
func TestDodgeStats(t *testing.T) {
	d := fightBot(t, 0, 60, 125, nil)
	b := d.b
	b.state = stateStep
	d.frame(`{"t":"hit","src":900,"dst":100,"skill":"ambush","blocked":true}`)
	b.state = StateIdle
	d.frame(`{"t":"hit","src":900,"dst":100,"skill":"basic_melee","amount":80}`)
	d.frame(`{"t":"hit","src":900,"dst":100,"skill":"fire_burst","amount":40,"status":"burn"}`) // a DoT tick: not counted
	d.frame(`{"t":"hit","src":900,"dst":100,"skill":"fire_burst","blocked":true}`)              // blocked, not stepping (down)
	if s := b.stats.Dodge; s[DodgeAimedSlow] != (DodgeStat{1, 0}) || s[DodgeAimedFast] != (DodgeStat{0, 1}) || s[DodgeArea] != (DodgeStat{}) {
		t.Fatalf("dodge stats %+v", s)
	}
}
