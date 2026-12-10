package combat

import (
	"errors"
	"math"
	"slices"
	"testing"

	"ryoiki/data"
	"ryoiki/sim"
)

// flatWorld is a 100 m square of flat ground at y=0 with the given boxes.
func flatWorld(boxes ...sim.Box) *sim.World {
	n := 101
	w := &sim.World{Size: 100, Cell: 1, N: n, H: make([]float32, n*n)}
	w.SetBoxes(boxes)
	return w
}

// fighter is an infantry actor of the style with its master loadout equipped,
// standing at (x, 0, z).
func fighter(m *data.Master, id uint32, team uint8, style string, x, z float64) *Actor {
	a := infantry(m, id, team, style)
	a.Loadout = append([]string(nil), m.Loadouts[style]...)
	a.X, a.Z = x, z
	return a
}

// at returns the point d metres from (x, z) at angle deg from yaw 0's
// forward (-Z).
func at(x, z, deg, d float64) (float64, float64) {
	r := deg * math.Pi / 180
	return x - d*math.Sin(r), z - d*math.Cos(r)
}

func hitsOn(evs []Event, dst uint32, skill string) []Event {
	var out []Event
	for _, ev := range evs {
		if ev.Kind == EvHit && ev.Dst == dst && ev.Skill == skill {
			out = append(out, ev)
		}
	}
	return out
}

func newEngine(t *testing.T, w *sim.World) (*data.Master, *Engine) {
	t.Helper()
	m := loadMaster(t)
	e := NewEngine(m)
	e.World = w
	return m, e
}

func TestConeEdges(t *testing.T) {
	// basic_melee: master 3 m 75°, widened by tuning.hit_scale (Task 42) to
	// 3.6 m 90° (±45°), measured to the target's centre. 3.4 m at 40° off-axis
	// missed with master's shape and hits now.
	cases := []struct {
		deg, d float64
		hit    bool
	}{
		{44, 2, true}, {-44, 2, true}, {46, 2, false}, {-46, 2, false},
		{0, 3.59, true}, {0, 3.61, false}, {44, 3.59, true},
		{40, 3.4, true}, {-40, 3.4, true},
	}
	for _, c := range cases {
		m, e := newEngine(t, flatWorld())
		a := fighter(m, 1, 0, "vanguard", 50, 50)
		x, z := at(50, 50, c.deg, c.d)
		b := fighter(m, 2, 1, "vanguard", x, z)
		e.Add(a)
		e.Add(b)
		if err := e.Cast(0, a, "basic_melee", Aim{}); err != nil {
			t.Fatal(err)
		}
		evs, _ := runTo(e, 0, 1000)
		if got := len(hitsOn(evs, 2, "basic_melee")) == 1; got != c.hit {
			t.Errorf("cone %v° %vm: hit=%v want %v", c.deg, c.d, got, c.hit)
		}
	}
}

func TestBadAim(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "ranger", 50, 50)
	e.Add(a)
	for _, aim := range []Aim{
		{Yaw: math.NaN()},
		{GX: math.Inf(1), GZ: 50},
		{Pitch: math.Inf(-1)},
		{Pitch: 2}, // beyond straight up
	} {
		for _, id := range []string{"basic_bow", "arrow_rain"} {
			if err := e.Cast(0, a, id, aim); !errors.Is(err, ErrBadAim) {
				t.Fatalf("%s %+v: err %v, want ErrBadAim", id, aim, err)
			}
		}
	}
	if a.Pw != 100 || a.State != Idle {
		t.Fatalf("Pw %d state %v after rejected casts", a.Pw, a.State)
	}
}

func TestGroundOutOfRange(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "stormcaller", 10, 50)
	e.Add(a)
	if err := e.Cast(0, a, "lightning", Aim{GX: 33.1, GZ: 50}); !errors.Is(err, ErrRange) {
		t.Fatalf("23.1 m: err %v, want ErrRange", err)
	}
	if a.Pw != 100 || a.State != Idle {
		t.Fatalf("Pw %d state %v after ErrRange", a.Pw, a.State)
	}
	if err := e.Cast(0, a, "lightning", Aim{GX: 33, GZ: 50}); err != nil {
		t.Fatalf("23.0 m: %v", err)
	}
	if a.Pw != 100-18 {
		t.Fatalf("Pw %d after cast", a.Pw)
	}
}

func TestLOSBlocked(t *testing.T) {
	// A 4 m high wall across x in [20, 21] between caster (x=10) and target (x=30).
	wall := sim.Box{Min: [3]float32{20, 0, 0}, Max: [3]float32{21, 4, 100}, ID: 7}
	m, e := newEngine(t, flatWorld(wall))
	a := fighter(m, 1, 0, "frostbinder", 10, 50)
	b := fighter(m, 2, 1, "vanguard", 30, 50)
	e.Add(a)
	e.Add(b)
	east := -math.Pi / 2 // yaw facing +X
	if err := e.Cast(0, a, "ice_bolt", Aim{Yaw: east}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 3000)
	if h := hitsOn(evs, 2, "ice_bolt"); len(h) != 0 {
		t.Fatalf("ice_bolt hit through the wall: %+v", h)
	}
	var end *Event
	for i := range evs {
		if evs[i].Kind == EvProjEnd {
			end = &evs[i]
		}
	}
	if end == nil || end.Dst != 0 || math.Abs(end.Pos[0]-20) > 0.05 {
		t.Fatalf("projectile should end on the wall face x=20, got %+v", end)
	}
	if b.Status("chill", 3000) != nil {
		t.Fatal("chill applied through the wall")
	}
	// Same target without the wall: hit.
	m2, e2 := newEngine(t, flatWorld())
	a2 := fighter(m2, 1, 0, "frostbinder", 10, 50)
	b2 := fighter(m2, 2, 1, "vanguard", 30, 50)
	e2.Add(a2)
	e2.Add(b2)
	if err := e2.Cast(0, a2, "ice_bolt", Aim{Yaw: east}); err != nil {
		t.Fatal(err)
	}
	evs, _ = runTo(e2, 0, 3000)
	if len(hitsOn(evs, 2, "ice_bolt")) != 1 || b2.Status("chill", 1500) == nil {
		t.Fatal("control: ice_bolt should hit and chill without the wall")
	}

	// Ground target behind the wall: ErrLOS, no Pw spent.
	r := fighter(m, 3, 0, "ranger", 10, 60)
	e.Add(r)
	if err := e.Cast(4000, r, "arrow_rain", Aim{GX: 30, GZ: 60}); !errors.Is(err, ErrLOS) {
		t.Fatalf("ground behind wall: err %v, want ErrLOS", err)
	}
	if r.Pw != 100 || r.State != Idle {
		t.Fatalf("Pw %d state %v after ErrLOS", r.Pw, r.State)
	}
	// In front of the wall is fine.
	if err := e.Cast(4000, r, "arrow_rain", Aim{GX: 18, GZ: 60}); err != nil {
		t.Fatal(err)
	}
}

func TestProjectileTravel(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "frostbinder", 10, 50)
	b := fighter(m, 2, 1, "vanguard", 34, 50) // 24 m away
	e.Add(a)
	e.Add(b)
	if err := e.Cast(0, a, "ice_spear", Aim{Yaw: -math.Pi / 2}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 2000)
	h := hitsOn(evs, 2, "ice_spear")
	if len(h) != 1 {
		t.Fatalf("ice_spear hits %d, want 1", len(h))
	}
	want := int64(430 + 400) // startup + 24 m / 60 m/s
	if d := h[0].AtMs - want; d < -34 || d > 34 {
		t.Fatalf("hit at %d ms, want %d ±1 tick", h[0].AtMs, want)
	}
	if st := b.Status("chill", h[0].AtMs); st == nil || st.Magnitude != 2 {
		t.Fatalf("ice_spear should leave 2 chill stacks: %+v", st)
	}
}

func TestMultiHit(t *testing.T) {
	for _, stun := range []bool{false, true} {
		m, e := newEngine(t, flatWorld())
		a := fighter(m, 1, 0, "vanguard", 50, 50)
		b := fighter(m, 2, 1, "guardian", 52, 50)
		e.Add(a)
		e.Add(b)
		if err := e.Cast(0, a, "triple_cleave", Aim{}); err != nil {
			t.Fatal(err)
		}
		evs, tick := runTo(e, 0, 500) // first hit at 350
		if stun {
			if !e.ApplyStatus(500, a, "stun", 0) {
				t.Fatal("stun not applied")
			}
		}
		more, _ := runTo(e, tick, 3000)
		evs = append(evs, more...)
		h := hitsOn(evs, 2, "triple_cleave")
		if !stun {
			if len(h) != 3 || h[0].AtMs != 350 || h[1].AtMs != 650 || h[2].AtMs != 950 {
				t.Fatalf("hits %+v, want 3 at 350/650/950", h)
			}
		} else if len(h) != 1 {
			t.Fatalf("stunned caster: %d hits, want 1", len(h))
		}
	}
}

// TestNoFocusGate: the upper spells need nothing (the cast_ready gate is
// gone); focus (呼び水) leaves no status: it primes the next spell
// (kits_test.go).
func TestNoFocusGate(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "frostbinder", 50, 50)
	e.Add(a)
	if err := e.Cast(0, a, "focus", Aim{}); err != nil {
		t.Fatal(err)
	}
	_, _ = runTo(e, 0, 1000) // startup 500, recovery 500
	if len(a.Statuses) != 0 || a.State != Idle || !a.Primed(1000) {
		t.Fatalf("after focus: statuses %+v state %v primed %v", a.Statuses, a.State, a.Primed(1000))
	}
	if err := e.Cast(1000, a, "ice_spear", Aim{}); err != nil {
		t.Fatalf("ice_spear: %v", err)
	}
}

func TestCastRejections(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "vanguard", 50, 50)
	e.Add(a)
	if err := e.Cast(0, a, "ice_bolt", Aim{}); !errors.Is(err, ErrNotEquipped) {
		t.Fatalf("not equipped: %v", err)
	}
	if err := e.Cast(0, a, "no_such_skill", Aim{}); !errors.Is(err, ErrNotEquipped) {
		t.Fatalf("unknown: %v", err)
	}
	a.Pw = 10
	if err := e.Cast(0, a, "axe_strike", Aim{}); !errors.Is(err, ErrNoPw) {
		t.Fatalf("no pw: %v", err)
	}
	a.Pw = 100
	if err := e.Cast(0, a, "axe_strike", Aim{}); err != nil {
		t.Fatal(err)
	}
	if err := e.Cast(0, a, "basic_melee", Aim{}); !errors.Is(err, ErrState) {
		t.Fatalf("busy: %v", err)
	}
	if a.Pw != 88 {
		t.Fatalf("Pw %d, want 88", a.Pw)
	}
}

func TestCircleLineTargetMultiplier(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "vanguard", 50, 50)
	in := fighter(m, 2, 1, "vanguard", 55.3, 50)  // 5.3 - capsule 0.35 <= 4.5 × hit_scale 1.1 = 4.95
	out := fighter(m, 3, 1, "vanguard", 50, 55.4) // 5.05 > 4.95
	ally := fighter(m, 4, 0, "vanguard", 51, 50)
	bld := &Actor{ID: 5, Team: 1, Kind: KindBuilding, MaxHP: 5000, X: 47, Z: 50}
	for _, x := range []*Actor{a, in, out, ally, bld} {
		e.Add(x)
	}
	if err := e.Cast(0, a, "whirlwind", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 2000)
	if len(hitsOn(evs, 2, "whirlwind")) != 1 || len(hitsOn(evs, 3, "whirlwind")) != 0 || len(hitsOn(evs, 4, "whirlwind")) != 0 {
		t.Fatalf("circle hits wrong: %+v", evs)
	}
	hb := hitsOn(evs, 5, "whirlwind")
	sk := m.Skills["whirlwind"]
	if len(hb) != 1 || hb[0].Amount != Damage(sk.Power, 106, 100, 1, sk.TargetMultipliers["building"]) {
		t.Fatalf("building hit %+v", hb)
	}

	// Line: piercing_arrow 34 m, half width 0.8 × hit_scale 1.25 = 1.0, pierces every enemy in it.
	m, e = newEngine(t, flatWorld())
	r := fighter(m, 1, 0, "ranger", 10, 50)
	t1 := fighter(m, 2, 1, "vanguard", 20, 50)
	t2 := fighter(m, 3, 1, "vanguard", 40, 51.3) // 1.3 off-axis <= 1.0+0.35
	t3 := fighter(m, 4, 1, "vanguard", 30, 51.4) // 1.4 > 1.35
	t4 := fighter(m, 5, 1, "vanguard", 44.5, 50) // 34.5 - 0.35 - 1.0 = 33.15 <= 34 → hit
	t5 := fighter(m, 6, 1, "vanguard", 45.5, 50) // 35.5 - 1.35 = 34.15 > 34
	for _, x := range []*Actor{r, t1, t2, t3, t4, t5} {
		e.Add(x)
	}
	if err := e.Cast(0, r, "piercing_arrow", Aim{Yaw: -math.Pi / 2}); err != nil {
		t.Fatal(err)
	}
	evs, _ = runTo(e, 0, 2000)
	for id, want := range map[uint32]int{2: 1, 3: 1, 4: 0, 5: 1, 6: 0} {
		if got := len(hitsOn(evs, id, "piercing_arrow")); got != want {
			t.Errorf("line target %d: %d hits, want %d", id, got, want)
		}
	}
}

func TestLineStopsAtWall(t *testing.T) {
	wall := sim.Box{Min: [3]float32{25, 0, 0}, Max: [3]float32{26, 4, 100}}
	m, e := newEngine(t, flatWorld(wall))
	r := fighter(m, 1, 0, "ranger", 10, 50)
	near := fighter(m, 2, 1, "vanguard", 20, 50)
	far := fighter(m, 3, 1, "vanguard", 30, 50)
	for _, x := range []*Actor{r, near, far} {
		e.Add(x)
	}
	if err := e.Cast(0, r, "piercing_arrow", Aim{Yaw: -math.Pi / 2}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 2000)
	if len(hitsOn(evs, 2, "piercing_arrow")) != 1 || len(hitsOn(evs, 3, "piercing_arrow")) != 0 {
		t.Fatalf("line through wall: %+v", evs)
	}
}

func TestConeBlockedByWall(t *testing.T) {
	wall := sim.Box{Min: [3]float32{49, 0, 47.5}, Max: [3]float32{51, 3, 48}}
	m, e := newEngine(t, flatWorld(wall))
	a := fighter(m, 1, 0, "vanguard", 50, 50)
	b := fighter(m, 2, 1, "vanguard", 50, 47.2) // 2.8 m ahead, behind the wall
	e.Add(a)
	e.Add(b)
	if err := e.Cast(0, a, "basic_melee", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 1000)
	if len(hitsOn(evs, 2, "basic_melee")) != 0 {
		t.Fatal("cone hit through a wall")
	}
}

func TestArcLands(t *testing.T) {
	// arrow_arc lobs over a 3 m wall and hits within 1 m × hit_scale 1.4 (+capsule) of the point.
	wall := sim.Box{Min: [3]float32{20, 0, 0}, Max: [3]float32{21, 3, 100}}
	m, e := newEngine(t, flatWorld(wall))
	r := fighter(m, 1, 0, "ranger", 10, 50)
	in := fighter(m, 2, 1, "vanguard", 31.7, 50)  // 1.7 from the point (<= 1.75)
	out := fighter(m, 3, 1, "vanguard", 30, 51.8) // 1.8 from the point
	for _, x := range []*Actor{r, in, out} {
		e.Add(x)
	}
	if err := e.Cast(0, r, "arrow_arc", Aim{GX: 30, GZ: 50}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 3000)
	h := hitsOn(evs, 2, "arrow_arc")
	if len(h) != 1 || len(hitsOn(evs, 3, "arrow_arc")) != 0 {
		t.Fatalf("arc hits in=%d out=%d", len(h), len(hitsOn(evs, 3, "arrow_arc")))
	}
	// Startup 220 + 20 m / 60 m/s = 553 ms (±1 tick).
	if d := h[0].AtMs - 553; d < -34 || d > 34 {
		t.Fatalf("arc landed at %d", h[0].AtMs)
	}
	if err := e.Cast(4000, r, "arrow_arc", Aim{GX: 40.1, GZ: 50}); !errors.Is(err, ErrRange) {
		t.Fatalf("arc beyond 30 m: %v", err)
	}

	// A wall too tall to lob over (6 m apex above the start eye): the arc
	// lands on the wall and the target behind takes nothing.
	tall := sim.Box{Min: [3]float32{20, 0, 0}, Max: [3]float32{21, 20, 100}}
	m, e = newEngine(t, flatWorld(tall))
	r = fighter(m, 1, 0, "ranger", 10, 50)
	in = fighter(m, 2, 1, "vanguard", 30, 50)
	e.Add(r)
	e.Add(in)
	if err := e.Cast(0, r, "arrow_arc", Aim{GX: 30, GZ: 50}); err != nil {
		t.Fatal(err)
	}
	evs, _ = runTo(e, 0, 3000)
	if len(hitsOn(evs, 2, "arrow_arc")) != 0 {
		t.Fatal("arc passed through a 20 m wall")
	}
}

func TestGroundHits(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	r := fighter(m, 1, 0, "ranger", 10, 50)
	in := fighter(m, 2, 1, "vanguard", 30, 56.9) // 6.9 - 0.35 <= 6 × hit_scale 1.1 = 6.6
	out := fighter(m, 3, 1, "vanguard", 30, 57.0)
	for _, x := range []*Actor{r, in, out} {
		e.Add(x)
	}
	if err := e.Cast(0, r, "arrow_rain", Aim{GX: 30, GZ: 50}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 3000)
	h := hitsOn(evs, 2, "arrow_rain")
	if len(h) != 1 || h[0].AtMs != 500+1400 || len(hitsOn(evs, 3, "arrow_rain")) != 0 {
		t.Fatalf("ground hits %+v / out %d", h, len(hitsOn(evs, 3, "arrow_rain")))
	}
}

func TestDash(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	g := fighter(m, 1, 0, "guardian", 50, 50)
	on := fighter(m, 2, 1, "vanguard", 52, 45)    // 2 m off the path (<= 1.4 × hit_scale 1.2 + 0.35 = 2.03)
	off := fighter(m, 3, 1, "vanguard", 52.1, 45) // 2.1 m off
	for _, x := range []*Actor{g, on, off} {
		e.Add(x)
	}
	if err := e.Cast(0, g, "shield_charge", Aim{}); err != nil { // yaw 0: towards -Z
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 2000)
	var mv *Event
	for i := range evs {
		if evs[i].Kind == EvMove {
			mv = &evs[i]
		}
	}
	if mv == nil || mv.Src != 1 || math.Abs(mv.Pos[2]-42) > 0.01 || math.Abs(g.Z-42) > 0.01 || math.Abs(g.X-50) > 0.01 {
		t.Fatalf("dash move %+v, caster at (%v,%v)", mv, g.X, g.Z)
	}
	if len(hitsOn(evs, 2, "shield_charge")) != 1 || len(hitsOn(evs, 3, "shield_charge")) != 0 {
		t.Fatal("dash sweep hits wrong")
	}
	if on.Status("knockdown", 260) == nil || on.State != Down {
		t.Fatalf("knockdown: state %v", on.State)
	}

	// A wall stops the dash flush (no passing through boxes).
	wall := sim.Box{Min: [3]float32{40, 0, 45}, Max: [3]float32{60, 3, 46}}
	m, e = newEngine(t, flatWorld(wall))
	g = fighter(m, 1, 0, "guardian", 50, 50)
	behind := fighter(m, 2, 1, "vanguard", 50, 44)
	e.Add(g)
	e.Add(behind)
	if err := e.Cast(0, g, "shield_charge", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs, _ = runTo(e, 0, 2000)
	if g.Z < 46+0.34 || g.Z > 46.5 {
		t.Fatalf("dash through wall: z=%v", g.Z)
	}
	if len(hitsOn(evs, 2, "shield_charge")) != 0 {
		t.Fatal("dash hit through the wall")
	}
}

func TestDashNoCliffClimb(t *testing.T) {
	// A 60° rise starting at z=46 (towards -Z): the dash stops at its foot.
	n := 101
	w := &sim.World{Size: 100, Cell: 1, N: n, H: make([]float32, n*n)}
	for j := 0; j < n; j++ {
		for i := 0; i < n; i++ {
			if j < 46 {
				w.H[j*n+i] = float32(46-j) * 1.75
			}
		}
	}
	m, e := newEngine(t, w)
	g := fighter(m, 1, 0, "guardian", 50, 50)
	e.Add(g)
	if err := e.Cast(0, g, "shield_charge", Aim{}); err != nil {
		t.Fatal(err)
	}
	runTo(e, 0, 2000)
	if g.Y > 1 || g.Z < 45 {
		t.Fatalf("dash climbed the cliff: y=%v z=%v", g.Y, g.Z)
	}
}

func TestSelfBuffs(t *testing.T) {
	// mass war: 守護の構え braces (盾構え), 猛攻の構え rallies (昂り)
	m, e := newEngine(t, flatWorld())
	g := fighter(m, 1, 0, "guardian", 50, 50)
	v := fighter(m, 2, 0, "vanguard", 54, 50)
	v.Loadout = append(v.Loadout, "war_fury")
	e.Add(g)
	e.Add(v)
	if err := e.Cast(0, g, "guard_stance", Aim{}); err != nil {
		t.Fatal(err)
	}
	if err := e.Cast(0, v, "war_fury", Aim{}); err != nil {
		t.Fatal(err)
	}
	runTo(e, 0, 1000)
	if st := g.Status("brace", 1000); st == nil {
		t.Fatalf("brace %+v", st)
	}
	if st := v.Status("rally", 1000); st == nil || st.Magnitude != 0.15 {
		t.Fatalf("rally %+v", st)
	}
}

// slopeWorld rises tan(deg) per metre along +X.
func slopeWorld(deg float64) *sim.World {
	n := 101
	w := &sim.World{Size: 100, Cell: 1, N: n, H: make([]float32, n*n)}
	k := math.Tan(deg * math.Pi / 180)
	for j := 0; j < n; j++ {
		for i := 0; i < n; i++ {
			w.H[j*n+i] = float32(float64(i) * k)
		}
	}
	return w
}

func TestLinePitch(t *testing.T) {
	five := 5 * math.Pi / 180
	cases := []struct {
		name        string
		cx, tx, yaw float64
		pitch       float64
		hit         bool
	}{
		{"uphill aimed", 10, 35, -math.Pi / 2, five, true},
		{"uphill level", 10, 35, -math.Pi / 2, 0, false}, // cut by the slope at ~16 m
		{"downhill aimed", 35, 10, math.Pi / 2, -five, true},
		{"downhill level", 35, 10, math.Pi / 2, 0, false}, // passes over the target
	}
	for _, c := range cases {
		w := slopeWorld(5)
		m, e := newEngine(t, w)
		r := fighter(m, 1, 0, "ranger", c.cx, 50)
		v := fighter(m, 2, 1, "vanguard", c.tx, 50)
		r.Y = float64(w.HeightAt(float32(c.cx), 50))
		v.Y = float64(w.HeightAt(float32(c.tx), 50))
		e.Add(r)
		e.Add(v)
		if err := e.Cast(0, r, "piercing_arrow", Aim{Yaw: c.yaw, Pitch: c.pitch}); err != nil {
			t.Fatal(err)
		}
		evs, _ := runTo(e, 0, 2000)
		if got := len(hitsOn(evs, 2, "piercing_arrow")) == 1; got != c.hit {
			t.Errorf("%s: hit=%v want %v", c.name, got, c.hit)
		}
	}
	// Pitch is clamped to ±line_pitch_max_deg (20°): aimed at 57°, a target
	// 3 m ahead is still hit (the line is 1.1 m up there), one 15 m ahead not.
	m, e := newEngine(t, flatWorld())
	r := fighter(m, 1, 0, "ranger", 10, 50)
	near := fighter(m, 2, 1, "vanguard", 13, 50)
	far := fighter(m, 3, 1, "vanguard", 25, 50)
	for _, x := range []*Actor{r, near, far} {
		e.Add(x)
	}
	if err := e.Cast(0, r, "piercing_arrow", Aim{Yaw: -math.Pi / 2, Pitch: 1}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 2000)
	if len(hitsOn(evs, 2, "piercing_arrow")) != 1 || len(hitsOn(evs, 3, "piercing_arrow")) != 0 {
		t.Fatal("line pitch clamp")
	}
}

func TestNewEnginePanicsWithoutSimParams(t *testing.T) {
	m := loadMaster(t)
	m.Tuning.CapsuleRadius = 0
	defer func() {
		if recover() == nil {
			t.Fatal("NewEngine should panic when sim params cannot be built")
		}
	}()
	NewEngine(m)
}

func TestDashHitsNeedLOS(t *testing.T) {
	// A thin wall beside the path hides a target within the sweep radius.
	wall := sim.Box{Min: [3]float32{50.8, 0, 40}, Max: [3]float32{51, 3, 50}}
	m, e := newEngine(t, flatWorld(wall))
	g := fighter(m, 1, 0, "guardian", 50, 50)
	hidden := fighter(m, 2, 1, "vanguard", 51.5, 45)
	open := fighter(m, 3, 1, "vanguard", 48.5, 45)
	for _, x := range []*Actor{g, hidden, open} {
		e.Add(x)
	}
	if err := e.Cast(0, g, "shield_charge", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 2000)
	if math.Abs(g.Z-42) > 0.01 {
		t.Fatalf("dash blocked: z=%v", g.Z)
	}
	if len(hitsOn(evs, 2, "shield_charge")) != 0 || len(hitsOn(evs, 3, "shield_charge")) != 1 {
		t.Fatal("dash LOS gate")
	}
}

func TestZeroSpeedProjectileUsesNoID(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	r := fighter(m, 1, 0, "ranger", 10, 50)
	e.Add(r)
	m.Skills["basic_bow"].ProjectileSpeedMps = 0
	if err := e.Cast(0, r, "basic_bow", Aim{}); err != nil {
		t.Fatal(err)
	}
	runTo(e, 0, 1000)
	if e.projID != 0 || len(e.projs) != 0 {
		t.Fatalf("projID %d projs %d", e.projID, len(e.projs))
	}
}

// retreatRanger is a ranger with retreat_arrow in its loadout at (50, 50)
// facing yaw 0 (towards -Z).
func retreatRanger(t *testing.T, w *sim.World) (*data.Master, *Engine, *Actor) {
	t.Helper()
	m, e := newEngine(t, w)
	r := fighter(m, 1, 0, "ranger", 50, 50)
	r.Loadout = append(r.Loadout, "retreat_arrow")
	e.Add(r)
	return m, e, r
}

func shoot(t *testing.T, e *Engine, r *Actor) (mv, spawn *Event) {
	t.Helper()
	if err := e.Cast(0, r, "retreat_arrow", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 1000)
	for i := range evs {
		switch evs[i].Kind {
		case EvMove:
			mv = &evs[i]
		case EvProjSpawn:
			spawn = &evs[i]
		}
	}
	return
}

func TestRetreatArrowBacksteps(t *testing.T) {
	_, e, r := retreatRanger(t, flatWorld())
	start := vec3{r.X, r.Y, r.Z}
	eyeY := e.eye(r)[1]
	mv, sp := shoot(t, e, r)
	if mv == nil || sp == nil || mv.AtMs != sp.AtMs {
		t.Fatalf("move %+v spawn %+v", mv, sp)
	}
	if mv.Src != 1 || mv.Skill != "retreat_arrow" {
		t.Fatalf("move %+v", mv)
	}
	if math.Abs(mv.Pos[0]-50) > 1e-3 || math.Abs(mv.Pos[2]-51.5) > 1e-3 || math.Abs(r.Z-51.5) > 1e-3 {
		t.Fatalf("backstep to %v, actor z=%v", mv.Pos, r.Z)
	}
	if math.Abs(sp.Pos[0]-start[0]) > 1e-9 || math.Abs(sp.Pos[2]-start[2]) > 1e-9 || math.Abs(sp.Pos[1]-eyeY) > 1e-9 {
		t.Fatalf("arrow starts at %v, want pre-step %v", sp.Pos, start)
	}
}

func TestRetreatArrowBlockedByWall(t *testing.T) {
	// Wall occupying z in [50.8, 52] behind the archer.
	wall := sim.Box{Min: [3]float32{40, 0, 50.8}, Max: [3]float32{60, 3, 52}}
	_, e, r := retreatRanger(t, flatWorld(wall))
	mv, _ := shoot(t, e, r)
	if mv == nil {
		t.Fatal("no move")
	}
	if mv.Pos[2] > 50.8-0.3 || mv.Pos[2] < 50.8-0.5 {
		t.Fatalf("stopped at z=%v, want flush before the wall (radius off 50.8)", mv.Pos[2])
	}
}

func TestRetreatArrowCliffEdge(t *testing.T) {
	// Ground drops steeply (>45 degrees) behind the archer from z=50.5.
	n := 101
	w := &sim.World{Size: 100, Cell: 1, N: n, H: make([]float32, n*n)}
	for j := 0; j < n; j++ {
		for i := 0; i < n; i++ {
			if j > 50 {
				w.H[j*n+i] = -float32(j-50) * 3
			}
		}
	}
	_, e, r := retreatRanger(t, w)
	p := e.params
	b := sim.Body{X: 50, Y: 0, Z: 50, Yaw: float32(math.Pi), OnGround: true}
	mods := e.Mods(r, 0)
	mods.SpeedMul = float32(1.5 / float64(p.Speed*p.Dt))
	sim.Step(&b, sim.Input{Buttons: sim.BtnFwd, Yaw: float32(math.Pi)}, w, mods, p)
	mv, _ := shoot(t, e, r)
	if mv == nil {
		t.Fatal("no move")
	}
	if math.Abs(mv.Pos[0]-float64(b.X)) > 1e-4 || math.Abs(mv.Pos[1]-float64(b.Y)) > 1e-4 || math.Abs(mv.Pos[2]-float64(b.Z)) > 1e-4 {
		t.Fatalf("cliff backstep %v, sim.Step gives (%v,%v,%v)", mv.Pos, b.X, b.Y, b.Z)
	}
}

func TestBackstepZeroIsPlainArrow(t *testing.T) {
	m, e, r := retreatRanger(t, flatWorld())
	m.Tuning.BackstepM["retreat_arrow"] = 0
	mv, sp := shoot(t, e, r)
	if mv != nil || sp == nil || r.Z != 50 {
		t.Fatalf("move %+v spawn %+v z=%v", mv, sp, r.Z)
	}
}

func TestRootedNoBackstep(t *testing.T) {
	_, e, r := retreatRanger(t, flatWorld())
	if !e.ApplyStatus(0, r, "snare", 0) {
		t.Fatal("snare")
	}
	mv, _ := shoot(t, e, r)
	if mv == nil || mv.Pos != [3]float64{50, 0, 50} || r.Z != 50 {
		t.Fatalf("rooted move %+v z=%v", mv, r.Z)
	}
}

// TestDashDistanceIndependentOfWalkSpeed: dash skills and backsteps travel
// their master/tuning distance whatever the walk speed (moveAlong derives its
// SpeedMul from Params.Speed), both at config's 5 m/s and the tuned speed.
func TestDashDistanceIndependentOfWalkSpeed(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	tuned := *e.params
	var dists []float64
	for _, id := range sortedSkillIDs(m) {
		if sk := m.Skills[id]; sk.Geometry == "dash" {
			dists = append(dists, sk.RangeM)
		}
	}
	for _, d := range m.Tuning.BackstepM {
		dists = append(dists, d)
	}
	if len(dists) < 4 {
		t.Fatalf("only %d dash/backstep distances", len(dists))
	}
	for _, speed := range []float32{float32(m.Config.MovementSpeedMps), tuned.Speed} {
		p := tuned
		p.Speed = speed
		e.params = &p
		for _, d := range dists {
			a := fighter(m, 1, 0, "guardian", 50, 50)
			end := e.moveAlong(0, a, 0, d) // yaw 0: towards -Z
			if got := 50 - end[2]; math.Abs(got-d) > 1e-3 || math.Abs(end[0]-50) > 1e-4 {
				t.Errorf("speed %v: dash %v m moved to %v (%v m)", speed, d, end, got)
			}
		}
	}
}

func sortedSkillIDs(m *data.Master) []string {
	ids := make([]string, 0, len(m.Skills))
	for id := range m.Skills {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	return ids
}

// TestSpawnSkillEmitsEvSpawn: a ground skill with spawn set (the cage)
// emits EvSpawn at its target point after startup and hits nobody.
func TestSpawnSkillEmitsEvSpawn(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "pyromancer", 50, 50)
	a.Loadout = append(a.Loadout, "frostfire_cage")
	foe := fighter(m, 2, 1, "vanguard", 60, 50)
	e.Add(a)
	e.Add(foe)
	if err := e.Cast(0, a, "frostfire_cage", Aim{GX: 60, GZ: 50}); err != nil {
		t.Fatal(err)
	}
	sk := e.SkillDef("frostfire_cage")
	evs, _ := runTo(e, 0, 2000)
	var spawns []Event
	for _, ev := range evs {
		if ev.Kind == EvSpawn {
			spawns = append(spawns, ev)
		}
		if ev.Kind == EvHit {
			t.Fatalf("spawn skill hit: %+v", ev)
		}
	}
	if len(spawns) != 1 {
		t.Fatalf("%d EvSpawn, want 1: %+v", len(spawns), evs)
	}
	sp := spawns[0]
	if sp.Src != 1 || sp.Skill != "frostfire_cage" || sp.Pos != [3]float64{60, 0, 50} || sp.AtMs < int64(sk.StartupMs) || sp.AtMs > int64(sk.StartupMs)+34 {
		t.Fatalf("EvSpawn %+v", sp)
	}
}
