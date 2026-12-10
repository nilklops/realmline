package combat

import (
	"errors"
	"math"
	"testing"
)

// Melee kits of the mass war: guardian, vanguard, infiltrator.

// 押し返し (repel): a circle that pushes its targets push_m (3 m) away from
// the caster, with no knockdown.
func TestRepelPushesNoKnockdown(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	g := fighter(m, 1, 0, "guardian", 50, 50)
	g.Loadout = append(g.Loadout, "repel")
	v := fighter(m, 2, 1, "vanguard", 50, 48) // 2 m in front
	e.Add(g)
	e.Add(v)
	if sk := m.Skills["repel"]; sk.PushM != 3 || grants(sk, "knockdown") {
		t.Fatalf("repel push_m %v, effects %+v", sk.PushM, sk.Effects)
	}
	if err := e.Cast(0, g, "repel", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 2000)
	if len(hitsOn(evs, 2, "repel")) != 1 {
		t.Fatal("repel did not hit")
	}
	if d := math.Hypot(v.X-g.X, v.Z-g.Z); math.Abs(d-5) > 0.2 {
		t.Fatalf("pushed to %.2f m from the caster (%.2f, %.2f), want about 2 + 3", d, v.X, v.Z)
	}
	if v.Status("knockdown", 2000) != nil || v.State == Down {
		t.Fatalf("repel knocked down: state %v", v.State)
	}
}

// 標投げ (wind_cut): a thrown shield, 18 m, marks what it hits.
func TestWindCutMarks(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	g := fighter(m, 1, 0, "guardian", 50, 50)
	v := fighter(m, 2, 1, "vanguard", 50, 35) // 15 m in front
	e.Add(g)
	e.Add(v)
	if err := e.Cast(0, g, "wind_cut", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 2000)
	if len(hitsOn(evs, 2, "wind_cut")) != 1 {
		t.Fatal("wind_cut did not reach 15 m")
	}
	if v.Status("mark", 2000) == nil {
		t.Fatal("wind_cut did not mark")
	}
}

// 影渡り (power_cut): a 12 m dash, no status.
func TestPowerCutDash12m(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "infiltrator", 50, 50)
	v := fighter(m, 2, 1, "vanguard", 50, 44) // on the path
	e.Add(a)
	e.Add(v)
	if err := e.Cast(0, a, "power_cut", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 2000)
	if math.Abs(a.Z-38) > 0.05 || math.Abs(a.X-50) > 0.05 {
		t.Fatalf("caster at (%.2f, %.2f), want 12 m on at (50, 38)", a.X, a.Z)
	}
	if len(hitsOn(evs, 2, "power_cut")) != 1 {
		t.Fatal("power_cut missed the enemy on its path")
	}
	for id := range v.Statuses {
		t.Fatalf("power_cut left status %q", id)
	}
}

// 跳躍斬 (leap_strike): a 10 m dash.
func TestLeapStrikeReaches10m(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "vanguard", 50, 50)
	v := fighter(m, 2, 1, "guardian", 50, 40.5) // 9.5 m ahead: past the old 8 m
	e.Add(a)
	e.Add(v)
	if err := e.Cast(0, a, "leap_strike", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 2000)
	if math.Abs(a.Z-40) > 0.05 {
		t.Fatalf("caster at z %.2f, want 40", a.Z)
	}
	if len(hitsOn(evs, 2, "leap_strike")) != 1 {
		t.Fatal("leap_strike missed at 9.5 m")
	}
}

// 急襲 (ambush): castable without stealth; it marks its target.
func TestAmbushWithoutStealthMarks(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "infiltrator", 50, 50)
	v := fighter(m, 2, 1, "vanguard", 50, 48)
	e.Add(a)
	e.Add(v)
	if sk := m.Skills["ambush"]; sk.RequiredEffect != "" || sk.Power != 260 {
		t.Fatalf("ambush requires %q, power %d", sk.RequiredEffect, sk.Power)
	}
	a.Pw = a.MaxPw
	if err := e.Cast(0, a, "ambush", Aim{}); err != nil {
		t.Fatalf("ambush without stealth: %v", err)
	}
	evs, _ := runTo(e, 0, 2000)
	if len(hitsOn(evs, 2, "ambush")) != 1 {
		t.Fatal("ambush did not hit")
	}
	if v.Status("mark", 2000) == nil {
		t.Fatal("ambush did not mark")
	}
}

// 足払い (leg_cut): a cone that knocks down.
func TestLegCutKnocksDown(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "infiltrator", 50, 50)
	v := fighter(m, 2, 1, "vanguard", 50, 48)
	e.Add(a)
	e.Add(v)
	if err := e.Cast(0, a, "leg_cut", Aim{}); err != nil {
		t.Fatal(err)
	}
	runTo(e, 0, 400)
	if v.Status("knockdown", 400) == nil || v.Status("slow", 400) != nil {
		t.Fatalf("leg_cut: knockdown %v slow %v", v.Status("knockdown", 400), v.Status("slow", 400))
	}
}

// 突破 (shield_charge): a dash hits every enemy on its path, knocking each
// down, and its power is shared over a crowd like any area hit.
func TestDashHitsWholePathShared(t *testing.T) {
	charge := func(n, capN int) (per int) {
		m, e := newEngine(t, flatWorld())
		e.AreaShareCap = capN
		g := fighter(m, 1, 0, "guardian", 50, 50)
		e.Add(g)
		var vs []*Actor
		for i := 0; i < n; i++ {
			// a column along the path, side by side in pairs
			v := fighter(m, uint32(10+i), 1, "vanguard", 49.5+float64(i%2), 48.5-float64(i/2)*1.0)
			vs = append(vs, v)
			e.Add(v)
		}
		if err := e.Cast(0, g, "shield_charge", Aim{}); err != nil {
			t.Fatal(err)
		}
		evs, _ := runTo(e, 0, 400)
		for i, v := range vs {
			h := hitsOn(evs, v.ID, "shield_charge")
			if len(h) != 1 {
				t.Fatalf("n=%d target %d: %d hits", n, i, len(h))
			}
			if i == 0 {
				per = h[0].Amount
			} else if h[0].Amount != per {
				t.Fatalf("n=%d: unequal %d vs %d", n, h[0].Amount, per)
			}
			if v.Status("knockdown", 400) == nil {
				t.Fatalf("n=%d target %d not knocked down", n, i)
			}
		}
		return per
	}
	full := charge(4, 6)
	if p := charge(12, 6); p >= full*6/10 || p < full*4/10 {
		t.Fatalf("12 on the path at cap 6: %d each, want about half of %d", p, full)
	}
}

// Magic kits of the mass war (round 3): pyromancer, frostbinder,
// stormcaller, the barrage band and the 呼び水 primer.

// 火の雨 (fire_burst): a barrage aimed 45 m off. Nothing lands until 1.6 s
// after the cast fires (the caster is free by then); then everyone within
// the 6 m circle (hit-scaled) takes it, and nobody outside.
func TestFireBurstBarrageLandsLate(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	p := fighter(m, 1, 0, "pyromancer", 5, 50)
	in := fighter(m, 2, 1, "vanguard", 55, 54.5) // 4.5 m from the point
	out := fighter(m, 3, 1, "vanguard", 55, 60)  // 10 m from it
	for _, a := range []*Actor{p, in, out} {
		e.Add(a)
	}
	sk := m.Skills["fire_burst"]
	if sk.RangeM != 45 || sk.LandMs != 1600 || sk.Geometry != "ground" {
		t.Fatalf("fire_burst %+v", sk)
	}
	if err := e.Cast(0, p, "fire_burst", Aim{Yaw: -math.Pi / 2, GX: 50, GZ: 50}); err != nil {
		t.Fatal(err)
	}
	land := int64(sk.StartupMs + sk.LandMs)
	evs, tick := runTo(e, 0, land-1)
	if h := hitsOn(evs, 2, "fire_burst"); len(h) != 0 {
		t.Fatalf("landed early: %+v", h)
	}
	if p.State != Idle {
		t.Fatalf("caster %v before the landing, want Idle (free while it falls)", p.State)
	}
	more, _ := runTo(e, tick, land+500)
	h := hitsOn(more, 2, "fire_burst")
	if len(h) != 1 || h[0].AtMs != land {
		t.Fatalf("hits on the target in the circle %+v, want one at %d", h, land)
	}
	if len(hitsOn(more, 3, "fire_burst")) != 0 {
		t.Fatal("hit outside the circle")
	}
	p.Pw = 100
	if err := e.Cast(3000, p, "fire_burst", Aim{GX: 50.2, GZ: 50}); !errors.Is(err, ErrRange) {
		t.Fatalf("45.2 m: %v, want ErrRange", err)
	}
}

// 雷嵐 (storm): a barrage 48 m off, three landings hit_interval_ms apart
// after the 1.4 s wait; a caster stunned after the cast fired (inside its
// multi-hit Active window) does not stop them.
func TestStormLandsThreeTimes(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	s := fighter(m, 1, 0, "stormcaller", 2, 50)
	v := fighter(m, 2, 1, "vanguard", 50, 50)
	e.Add(s)
	e.Add(v)
	sk := m.Skills["storm"]
	if err := e.Cast(0, s, "storm", Aim{Yaw: -math.Pi / 2, GX: 50, GZ: 50}); err != nil {
		t.Fatal(err)
	}
	fire := int64(sk.StartupMs)
	evs, tick := runTo(e, 0, fire+100)
	if s.State != Active {
		t.Fatalf("caster %v, want Active (the multi-hit window)", s.State)
	}
	if !e.ApplyStatus(fire+100, s, "stun", 0) {
		t.Fatal("stun not applied")
	}
	for _, ev := range evs {
		if ev.Kind == EvCastCancel {
			t.Fatalf("cast cancelled: %+v", ev)
		}
	}
	more, _ := runTo(e, tick, 5000)
	h := hitsOn(append(evs, more...), 2, "storm")
	iv := int64(sk.HitIntervalMs)
	want := []int64{fire + 1400, fire + 1400 + iv, fire + 1400 + 2*iv}
	if len(h) != 3 {
		t.Fatalf("storm hits %+v, want 3", h)
	}
	for i := range h {
		if h[i].AtMs != want[i] {
			t.Fatalf("storm hit %d at %d, want %d", i, h[i].AtMs, want[i])
		}
	}
}

// A barrage falls from above: 盾構え (brace) neither stops nor softens it.
func TestBarrageIgnoresBrace(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	p := fighter(m, 1, 0, "pyromancer", 5, 50)
	g := fighter(m, 2, 1, "guardian", 40, 50)
	g.Yaw = math.Pi / 2 // facing -X, toward the caster
	e.Add(p)
	e.Add(g)
	plain := fighter(m, 3, 1, "guardian", 40, 47)
	e.Add(plain)
	if !e.ApplyStatus(0, g, "brace", 0) {
		t.Fatal("brace not applied")
	}
	if err := e.Cast(0, p, "fire_burst", Aim{GX: 40, GZ: 48.5}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 3000)
	a, b := hitsOn(evs, 2, "fire_burst"), hitsOn(evs, 3, "fire_burst")
	if len(a) != 1 || len(b) != 1 || a[0].Guarded || a[0].Amount != b[0].Amount {
		t.Fatalf("braced %+v, plain %+v: want the same full hit", a, b)
	}
}

// 氷槍 (ice_spear) leaves 2 冷え stacks; the next 冷え (氷弾) makes 3, which
// turns into 縛り.
func TestIceSpearChillThenSnare(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	f := fighter(m, 1, 0, "frostbinder", 50, 50)
	v := fighter(m, 2, 1, "vanguard", 50, 35)
	e.Add(f)
	e.Add(v)
	if err := e.Cast(0, f, "ice_spear", Aim{}); err != nil {
		t.Fatal(err)
	}
	runTo(e, 0, 1500)
	if st := v.Status("chill", 1500); st == nil || st.Magnitude != 2 || v.Status("snare", 1500) != nil {
		t.Fatalf("after ice_spear: chill %+v snare %v", st, v.Status("snare", 1500) != nil)
	}
	if err := e.Cast(1500, f, "ice_bolt", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 46, 3000)
	if len(hitsOn(evs, 2, "ice_bolt")) != 1 {
		t.Fatal("ice_bolt missed")
	}
	if v.Status("snare", 3000) == nil || v.Status("chill", 3000) != nil {
		t.Fatalf("third chill: snare %v chill %v, want snare only", v.Status("snare", 3000) != nil, v.Status("chill", 3000) != nil)
	}
}

// 霜の帯 (ice_field): a 20 m strip along the aim chills everyone in it
// (round 16: 14 → 20 m, two 冷え per hit).
func TestIceFieldStrip(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	f := fighter(m, 1, 0, "frostbinder", 50, 50)
	near := fighter(m, 2, 1, "vanguard", 50.8, 45) // 5 m on, beside the axis
	far := fighter(m, 3, 1, "vanguard", 50, 32)    // 18 m on
	past := fighter(m, 4, 1, "vanguard", 50, 27)   // 23 m on
	for _, a := range []*Actor{f, near, far, past} {
		e.Add(a)
	}
	if sk := m.Skills["ice_field"]; sk.Geometry != "line" || sk.RangeM != 20 {
		t.Fatalf("ice_field %+v", sk)
	}
	if err := e.Cast(0, f, "ice_field", Aim{}); err != nil {
		t.Fatal(err)
	}
	runTo(e, 0, 1500)
	for _, c := range []struct {
		a    *Actor
		want bool
	}{{near, true}, {far, true}, {past, false}} {
		if got := c.a.Status("chill", 1500) != nil; got != c.want {
			t.Errorf("actor %d chilled %v, want %v", c.a.ID, got, c.want)
		}
	}
}

// 雷鎖 (static_bind): a bolt that leaves 痺れ; the next damaging hit arcs.
func TestStaticBindAppliesStatic(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	s := fighter(m, 1, 0, "stormcaller", 50, 50)
	v := fighter(m, 2, 1, "vanguard", 50, 35)
	w := fighter(m, 3, 1, "vanguard", 52, 35) // 2 m beside it
	for _, a := range []*Actor{s, v, w} {
		e.Add(a)
	}
	if err := e.Cast(0, s, "static_bind", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs, tick := runTo(e, 0, 1500)
	if len(hitsOn(evs, 2, "static_bind")) != 1 || v.Status("static", 1500) == nil {
		t.Fatal("static_bind did not leave static")
	}
	if v.Status("snare", 1500) != nil {
		t.Fatal("static_bind still snares")
	}
	if err := e.Cast(1500, s, "basic_magic", Aim{}); err != nil {
		t.Fatal(err)
	}
	more, _ := runTo(e, tick, 3000)
	if len(hitsOn(more, 3, StaticArcSkill)) != 1 {
		t.Fatal("the next hit did not arc to the neighbour")
	}
}

// 落雷 (lightning) adds 痺れ.
func TestLightningAddsStatic(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	s := fighter(m, 1, 0, "stormcaller", 50, 50)
	v := fighter(m, 2, 1, "vanguard", 50, 35)
	e.Add(s)
	e.Add(v)
	if err := e.Cast(0, s, "lightning", Aim{GX: 50, GZ: 35}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 1500)
	if len(hitsOn(evs, 2, "lightning")) != 1 || v.Status("static", 1500) == nil {
		t.Fatal("lightning did not leave static")
	}
}

// 呼び水 (focus) primes the next spell with an element, by that element,
// and is spent on it: fire halves the Pw cost; ice adds a 冷え stack;
// lightning adds 痺れ. The basic attack (no element) leaves it waiting; it
// fades after mass_war.prime_ms.
func TestFocusPrimesNextSpell(t *testing.T) {
	focus := func(t *testing.T, e *Engine, a *Actor) int64 {
		t.Helper()
		if err := e.Cast(0, a, "focus", Aim{}); err != nil {
			t.Fatal(err)
		}
		runTo(e, 0, 1100)
		if !a.Primed(1100) || len(a.Statuses) != 0 {
			t.Fatalf("after focus: primed %v statuses %+v", a.Primed(1100), a.Statuses)
		}
		return 1100
	}
	t.Run("fire", func(t *testing.T) {
		m, e := newEngine(t, flatWorld())
		p := fighter(m, 1, 0, "pyromancer", 50, 50)
		e.Add(p)
		now := focus(t, e, p)
		if err := e.Cast(now, p, "basic_magic", Aim{}); err != nil {
			t.Fatal(err)
		}
		runTo(e, 33, 2200)
		if !p.Primed(2200) {
			t.Fatal("the basic attack spent the primer")
		}
		p.Pw = 100
		if err := e.Cast(2200, p, "fire_lance", Aim{}); err != nil {
			t.Fatal(err)
		}
		if p.Pw != 100-18 || p.Primed(2200) {
			t.Fatalf("primed fire_lance: Pw %d primed %v, want 82 and spent", p.Pw, p.Primed(2200))
		}
		runTo(e, 66, 3500)
		p.Pw = 100
		if err := e.Cast(3500, p, "fire_lance", Aim{}); err != nil {
			t.Fatal(err)
		}
		if p.Pw != 100-36 {
			t.Fatalf("second fire_lance: Pw %d, want full cost 36", p.Pw)
		}
	})
	t.Run("ice", func(t *testing.T) {
		m, e := newEngine(t, flatWorld())
		f := fighter(m, 1, 0, "frostbinder", 50, 50)
		v := fighter(m, 2, 1, "vanguard", 50, 35)
		e.Add(f)
		e.Add(v)
		now := focus(t, e, f)
		if err := e.Cast(now, f, "ice_bolt", Aim{}); err != nil {
			t.Fatal(err)
		}
		runTo(e, 33, 2500)
		if st := v.Status("chill", 2500); st == nil || st.Magnitude != 2 || f.Primed(2500) {
			t.Fatalf("primed ice_bolt: chill %+v primed %v, want 2 stacks and spent", st, f.Primed(2500))
		}
		if len(m.Skills["ice_bolt"].Effects) != 1 {
			t.Fatal("the primer changed the master row")
		}
	})
	t.Run("lightning", func(t *testing.T) {
		m, e := newEngine(t, flatWorld())
		s := fighter(m, 1, 0, "stormcaller", 50, 50)
		v := fighter(m, 2, 1, "vanguard", 50, 35)
		e.Add(s)
		e.Add(v)
		now := focus(t, e, s)
		if err := e.Cast(now, s, "lightning_line", Aim{}); err != nil {
			t.Fatal(err)
		}
		runTo(e, 33, 2500)
		if v.Status("static", 2500) == nil || s.Primed(2500) {
			t.Fatalf("primed lightning_line: static %v primed %v", v.Status("static", 2500) != nil, s.Primed(2500))
		}
	})
	t.Run("fades", func(t *testing.T) {
		m, e := newEngine(t, flatWorld())
		p := fighter(m, 1, 0, "pyromancer", 50, 50)
		e.Add(p)
		focus(t, e, p)
		late := int64(500 + m.Tuning.MassWar.PrimeMs + 1)
		if p.Primed(late) {
			t.Fatal("the primer did not fade")
		}
		p.Pw = 100
		if err := e.Cast(late, p, "fire_lance", Aim{}); err != nil {
			t.Fatal(err)
		}
		if p.Pw != 100-36 {
			t.Fatalf("faded primer still halved the cost: Pw %d", p.Pw)
		}
	})
}

// Ranger kit (round 4): 遠矢, 一斉射, 絡め矢.

// 遠矢 (longshot): a 60 m arrow; it flies the whole way (its lifetime is
// range / speed) and marks what it hits at 58 m.
func TestLongshotMarksAt58m(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	r := fighter(m, 1, 0, "ranger", 50, 80)
	v := fighter(m, 2, 1, "vanguard", 50, 22) // 58 m in front
	e.Add(r)
	e.Add(v)
	sk := m.Skills["longshot"]
	if sk.RangeM != 60 || sk.Geometry != "projectile" || !grants(sk, "mark") {
		t.Fatalf("longshot %+v", sk)
	}
	if err := e.Cast(0, r, "longshot", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 3000)
	if len(hitsOn(evs, 2, "longshot")) != 1 {
		t.Fatal("longshot did not reach 58 m")
	}
	if v.Status("mark", 3000) == nil {
		t.Fatal("longshot did not mark")
	}
}

// 一斉射 (arrow_rain): a barrage aimed 50 m off. Nothing lands until 1.4 s
// after the cast fires; then the 6 m circle (hit-scaled) takes it.
func TestArrowRainBarrage(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	r := fighter(m, 1, 0, "ranger", 1, 50)
	in := fighter(m, 2, 1, "vanguard", 51, 55.5) // 5.5 m from the point
	out := fighter(m, 3, 1, "vanguard", 51, 58)  // 8 m from it
	for _, a := range []*Actor{r, in, out} {
		e.Add(a)
	}
	sk := m.Skills["arrow_rain"]
	if sk.RangeM != 50 || math.Abs(sk.RadiusOrHalfWidthM-6*m.Tuning.HitScale.AreaRadiusMul) > 1e-9 || sk.LandMs != 1400 || sk.Geometry != "ground" {
		t.Fatalf("arrow_rain %+v", sk)
	}
	if err := e.Cast(0, r, "arrow_rain", Aim{Yaw: -math.Pi / 2, GX: 51, GZ: 50}); err != nil {
		t.Fatal(err)
	}
	land := int64(sk.StartupMs + sk.LandMs)
	evs, tick := runTo(e, 0, land-1)
	if h := hitsOn(evs, 2, "arrow_rain"); len(h) != 0 {
		t.Fatalf("landed early: %+v", h)
	}
	if r.State != Idle {
		t.Fatalf("archer %v before the landing, want Idle", r.State)
	}
	more, _ := runTo(e, tick, land+500)
	h := hitsOn(more, 2, "arrow_rain")
	if len(h) != 1 || h[0].AtMs != land {
		t.Fatalf("hits in the circle %+v, want one at %d", h, land)
	}
	if len(hitsOn(more, 3, "arrow_rain")) != 0 {
		t.Fatal("hit outside the circle")
	}
	r.Pw = 100
	if err := e.Cast(3000, r, "arrow_rain", Aim{GX: 51.3, GZ: 50}); !errors.Is(err, ErrRange) {
		t.Fatalf("50.3 m: %v, want ErrRange", err)
	}
}

// 絡め矢 (slow_arrow): 縛り, not 鈍り.
func TestSlowArrowSnares(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	r := fighter(m, 1, 0, "ranger", 50, 50)
	v := fighter(m, 2, 1, "vanguard", 50, 35)
	e.Add(r)
	e.Add(v)
	if sk := m.Skills["slow_arrow"]; !grants(sk, "snare") || grants(sk, "slow") {
		t.Fatalf("slow_arrow effects %+v", sk.Effects)
	}
	if err := e.Cast(0, r, "slow_arrow", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 1500)
	if len(hitsOn(evs, 2, "slow_arrow")) != 1 {
		t.Fatal("slow_arrow missed")
	}
	if v.Status("snare", 1500) == nil || v.Status("slow", 1500) != nil {
		t.Fatalf("snare %v slow %v, want snare only", v.Status("snare", 1500) != nil, v.Status("slow", 1500) != nil)
	}
}

// 凍て霰 (ice_hail, round 4): the frostbinder's barrage. Aimed 45 m off it
// lands 1.5 s after the cast fires, chills everyone in its circle (braced
// or not: a barrage falls from above) and nobody outside.
func TestIceHailLandsLateAndChills(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	f := fighter(m, 1, 0, "frostbinder", 5, 50)
	in := fighter(m, 2, 1, "vanguard", 50, 54) // 4 m from the point
	g := fighter(m, 3, 1, "guardian", 47, 50)  // braced, facing the caster
	g.Yaw = math.Pi / 2
	out := fighter(m, 4, 1, "vanguard", 50, 60) // 10 m from it
	for _, a := range []*Actor{f, in, g, out} {
		e.Add(a)
	}
	if !e.ApplyStatus(0, g, "brace", 0) {
		t.Fatal("brace not applied")
	}
	sk := m.Skills["ice_hail"]
	if sk == nil || sk.Geometry != "ground" || sk.RangeM != 45 || sk.LandMs != 1500 || sk.Element != "ice" || sk.HitCount != 1 ||
		len(sk.Effects) != 1 || sk.Effects[0].StatusID != "chill" || sk.Effects[0].Magnitude < 1 || sk.Effects[0].Magnitude > 2 {
		t.Fatalf("ice_hail %+v", sk)
	}
	if err := e.Cast(0, f, "ice_hail", Aim{Yaw: -math.Pi / 2, GX: 50, GZ: 50}); err != nil {
		t.Fatal(err)
	}
	land := int64(sk.StartupMs + sk.LandMs)
	evs, tick := runTo(e, 0, land-1)
	if h := hitsOn(evs, 2, "ice_hail"); len(h) != 0 || in.Status("chill", land-1) != nil {
		t.Fatalf("landed early: %+v", h)
	}
	if f.State != Idle {
		t.Fatalf("caster %v before the landing, want Idle (free while it falls)", f.State)
	}
	more, _ := runTo(e, tick, land+500)
	a, b := hitsOn(more, 2, "ice_hail"), hitsOn(more, 3, "ice_hail")
	if len(a) != 1 || a[0].AtMs != land || len(b) != 1 || b[0].Guarded {
		t.Fatalf("hits in the circle %+v / braced %+v, want one each at %d, unguarded", a, b, land)
	}
	for _, x := range []*Actor{in, g} {
		if st := x.Status("chill", land+1); st == nil || st.Magnitude != sk.Effects[0].Magnitude {
			t.Fatalf("actor %d chill %+v, want %v stacks", x.ID, st, sk.Effects[0].Magnitude)
		}
	}
	if len(hitsOn(more, 4, "ice_hail")) != 0 || out.Status("chill", land+1) != nil {
		t.Fatal("hit outside the circle")
	}
}

// A hail over a crowd counts in the area share (hitAll): past the cap each
// target takes its share, and every one of them is still chilled.
func TestIceHailSharedOverCap(t *testing.T) {
	hail := func(n, capN int) (per int) {
		m, e := newEngine(t, flatWorld())
		e.AreaShareCap = capN
		f := fighter(m, 1, 0, "frostbinder", 10, 50)
		e.Add(f)
		var vs []*Actor
		for i := 0; i < n; i++ {
			x, z := at(50, 50, float64(i)*360/float64(n), 3)
			v := fighter(m, uint32(10+i), 1, "vanguard", x, z)
			vs = append(vs, v)
			e.Add(v)
		}
		if err := e.Cast(0, f, "ice_hail", Aim{GX: 50, GZ: 50}); err != nil {
			t.Fatal(err)
		}
		evs, _ := runTo(e, 0, 3000)
		for i, v := range vs {
			h := hitsOn(evs, v.ID, "ice_hail")
			if len(h) != 1 {
				t.Fatalf("n=%d target %d: %d hits", n, i, len(h))
			}
			if i == 0 {
				per = h[0].Amount
			} else if h[0].Amount != per {
				t.Fatalf("n=%d: unequal %d vs %d", n, h[0].Amount, per)
			}
			if v.Status("chill", 3000) == nil {
				t.Fatalf("n=%d target %d not chilled", n, i)
			}
		}
		return per
	}
	full := hail(4, 6)
	if p := hail(12, 6); p >= full*6/10 || p < full*4/10 {
		t.Fatalf("12 under the hail at cap 6: %d each, want about half of %d", p, full)
	}
}
