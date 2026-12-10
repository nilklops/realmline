package combat

import (
	"errors"
	"math"
	"testing"
)

// Mass-war statuses (2026-12-08 round 6): 印 mark, 盾構え brace, 昂り rally.

func TestMarkRaisesDamageFromAnyone(t *testing.T) {
	plain := func(mark bool) int {
		m, e := newEngine(t, flatWorld())
		a := fighter(m, 1, 0, "vanguard", 50, 50)
		b := fighter(m, 2, 1, "vanguard", 50, 48)
		e.Add(a)
		e.Add(b)
		if mark && !e.ApplyStatus(0, b, "mark", 0) {
			t.Fatal("mark refused")
		}
		if err := e.Cast(0, a, "basic_melee", Aim{}); err != nil {
			t.Fatal(err)
		}
		evs, _ := runTo(e, 0, 1000)
		return hitsOn(evs, 2, "basic_melee")[0].Amount
	}
	base, marked := plain(false), plain(true)
	want := int(math.Floor(float64(base)*1.2 + 0.5))
	if d := marked - want; d < -1 || d > 1 {
		t.Fatalf("marked %d, want about %d (base %d)", marked, want, base)
	}
}

func TestBraceStopsFrontBoltsAndSoftensBlows(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	r := fighter(m, 1, 0, "ranger", 50, 70) // south of the shield
	g := fighter(m, 2, 1, "guardian", 50, 60)
	g.Yaw = math.Pi // facing +Z, toward the ranger
	e.Add(r)
	e.Add(g)
	if !e.ApplyStatus(0, g, "brace", 0) {
		t.Fatal("brace refused")
	}
	if err := e.Cast(0, r, "basic_bow", Aim{Yaw: 0}); err != nil { // yaw 0 faces -Z: toward the shield
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 2000)
	h := hitsOn(evs, 2, "basic_bow")
	if len(h) != 1 || h[0].Amount != 0 || !h[0].Guarded {
		t.Fatalf("a bolt into a braced front: %+v", h)
	}
	// the same shot from behind lands in full
	m, e = newEngine(t, flatWorld())
	r = fighter(m, 1, 0, "ranger", 50, 70)
	g = fighter(m, 2, 1, "guardian", 50, 60)
	g.Yaw = 0 // facing -Z, its back to the ranger
	e.Add(r)
	e.Add(g)
	e.ApplyStatus(0, g, "brace", 0)
	if err := e.Cast(0, r, "basic_bow", Aim{Yaw: 0}); err != nil {
		t.Fatal(err)
	}
	evs, _ = runTo(e, 0, 2000)
	if h := hitsOn(evs, 2, "basic_bow"); len(h) != 1 || h[0].Amount == 0 || h[0].Guarded {
		t.Fatalf("a bolt into a braced back: %+v", h)
	}
}

func TestBraceCatchesBoltsBesideTheShield(t *testing.T) {
	// the ranger shoots at an archer standing 1.4 m beside a braced guardian, both 10 m off: the shield takes it
	m, e := newEngine(t, flatWorld())
	r := fighter(m, 1, 0, "ranger", 50, 70)
	g := fighter(m, 2, 1, "guardian", 51.2, 62)
	g.Yaw = math.Pi
	back := fighter(m, 3, 1, "ranger", 50, 58)
	for _, a := range []*Actor{r, g, back} {
		e.Add(a)
	}
	e.ApplyStatus(0, g, "brace", 0)
	if err := e.Cast(0, r, "basic_bow", Aim{Yaw: 0}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 2000)
	if len(hitsOn(evs, 3, "basic_bow")) != 0 || len(hitsOn(evs, 2, "basic_bow")) != 1 {
		t.Fatalf("the wall did not catch the bolt: %+v", evs)
	}
}

func TestRallyAura(t *testing.T) {
	hit := func(rallyOn uint32, allyAt float64) int {
		m, e := newEngine(t, flatWorld())
		a := fighter(m, 1, 0, "vanguard", 50, 50)
		b := fighter(m, 2, 1, "vanguard", 50, 48)
		ally := fighter(m, 3, 0, "vanguard", 50+allyAt, 52)
		for _, x := range []*Actor{a, b, ally} {
			e.Add(x)
		}
		if rallyOn != 0 {
			e.ApplyStatus(0, e.Actor(rallyOn), "rally", 0)
		}
		if err := e.Cast(0, a, "basic_melee", Aim{}); err != nil {
			t.Fatal(err)
		}
		evs, _ := runTo(e, 0, 1000)
		return hitsOn(evs, 2, "basic_melee")[0].Amount
	}
	base := hit(0, 2)
	self := hit(1, 2)
	near := hit(3, 2)
	far := hit(3, 20)
	if self <= near || near <= base || far != base {
		t.Fatalf("base %d self %d near ally %d far ally %d", base, self, near, far)
	}
}

// --- the 2026-12-08 status rework: chill, static, stealth's mark, disarm ---

// TestChillStacksToSnare: each 冷え adds a stack and restarts its 6 s; the
// third turns into 縛り (snare) for its 2.5 s.
func TestChillStacksToSnare(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	v := fighter(m, 2, 1, "vanguard", 50, 48)
	e.Add(v)
	if !e.ApplyStatus(0, v, "chill", 0) {
		t.Fatal("chill refused")
	}
	if st := v.Status("chill", 0); st == nil || st.Magnitude != 1 || st.UntilMs != 6000 {
		t.Fatalf("first chill %+v", st)
	}
	if e.Mods(v, 0).Rooted {
		t.Fatal("chill alone roots")
	}
	if !e.ApplyStatus(1000, v, "chill", 0) {
		t.Fatal("second chill refused")
	}
	if st := v.Status("chill", 1000); st == nil || st.Magnitude != 2 || st.UntilMs != 7000 {
		t.Fatalf("second chill %+v", st)
	}
	if !e.ApplyStatus(2000, v, "chill", 0) {
		t.Fatal("third chill refused")
	}
	evs := e.Tick(2000)
	if v.Status("chill", 2000) != nil {
		t.Fatal("chill should end at its third stack")
	}
	if st := v.Status("snare", 2000); st == nil || st.UntilMs != 4500 || !e.Mods(v, 2000).Rooted {
		t.Fatalf("snare %+v", st)
	}
	off := false
	for _, ev := range evs {
		if ev.Kind == EvStatusOff && ev.Status == "chill" && ev.Dst == 2 {
			off = true
		}
	}
	if !off || len(statusOn(evs, 2, "snare")) != 1 {
		t.Fatalf("events %+v", evs)
	}
	// A stack left alone runs out: two stacks, then nothing for 6 s.
	e.ApplyStatus(5000, v, "chill", 0)
	e.ApplyStatus(5100, v, "chill", 0)
	runTo(e, 0, 11200)
	if v.Status("chill", 11200) != nil {
		t.Fatal("chill should run out 6 s after its last stack")
	}
	if !e.ApplyStatus(11200, v, "chill", 0) || v.Status("chill", 11200).Magnitude != 1 {
		t.Fatal("a fresh chill should start at one stack")
	}
}

// TestStaticArcs: a damaging skill hit on a 痺れ holder arcs to its 2 nearest
// allies within 4 m for 50 % of the hit (EvHit Skill static_arc), spends the
// static, and an arc never sets off another static.
func TestStaticArcs(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "vanguard", 50, 50)
	h := fighter(m, 2, 1, "vanguard", 50, 48)    // the holder
	n1 := fighter(m, 3, 1, "vanguard", 51.5, 48) // 1.5 m
	n2 := fighter(m, 4, 1, "vanguard", 47, 48)   // 3 m
	n3 := fighter(m, 5, 1, "vanguard", 50, 44.5) // 3.5 m: third nearest, left out
	far := fighter(m, 6, 1, "vanguard", 55, 48)  // 5 m: out of reach
	friend := fighter(m, 7, 0, "vanguard", 49, 48)
	for _, x := range []*Actor{a, h, n1, n2, n3, far, friend} {
		e.Add(x)
	}
	if !e.ApplyStatus(0, h, "static", 0) || !e.ApplyStatus(0, n1, "static", 0) {
		t.Fatal("static refused")
	}
	if e.ApplyStatus(10, h, "static", 0) {
		t.Fatal("static should reject while active")
	}
	ev, _ := e.ApplyHit(100, a, h, m.Skills["basic_melee"])
	if ev.Amount <= 0 {
		t.Fatalf("hit %+v", ev)
	}
	evs := e.Tick(100)
	want := int(math.Floor(float64(ev.Amount)*0.5 + 0.5))
	for _, id := range []uint32{3, 4} {
		arc := hitsOn(evs, id, StaticArcSkill)
		if len(arc) != 1 || arc[0].Amount != want || arc[0].Src != 1 {
			t.Fatalf("arc on %d: %+v, want %d", id, arc, want)
		}
	}
	for _, id := range []uint32{5, 6, 7, 1} {
		if len(hitsOn(evs, id, StaticArcSkill)) != 0 {
			t.Fatalf("arc on %d", id)
		}
	}
	if h.Status("static", 100) != nil {
		t.Fatal("static not spent")
	}
	if n1.Status("static", 100) == nil {
		t.Fatal("an arc set off another static")
	}
	if n1.HP != n1.MaxHP-want || n1.State == Hitstun {
		t.Fatalf("arc target hp %d state %v", n1.HP, n1.State)
	}
	// spent: the next hit on the holder arcs no more
	e.ApplyHit(400, a, h, m.Skills["basic_melee"])
	if evs := e.Tick(400); len(hitsOn(evs, 3, StaticArcSkill))+len(hitsOn(evs, 4, StaticArcSkill)) != 0 {
		t.Fatalf("arcs after the static was spent: %+v", evs)
	}
}

// TestStealthBreaksOnCastAndFirstHitMarks: any cast ends 影; the first
// damaging hit of that cast marks its target (印), later hits do not.
func TestStealthBreaksOnCastAndFirstHitMarks(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "infiltrator", 50, 50)
	v := fighter(m, 2, 1, "vanguard", 50, 48.5)
	e.Add(a)
	e.Add(v)
	if !e.ApplyStatus(0, a, "stealth", 0) {
		t.Fatal("stealth refused")
	}
	if err := e.Cast(0, a, "basic_melee", Aim{}); err != nil {
		t.Fatal(err)
	}
	if a.Status("stealth", 0) != nil {
		t.Fatal("a cast should end stealth")
	}
	evs, tick := runTo(e, 0, 1500)
	if len(hitsOn(evs, 2, "basic_melee")) != 1 {
		t.Fatalf("hit missed: %+v", evs)
	}
	if v.Status("mark", 1500) == nil || len(statusOn(evs, 2, "mark")) != 1 {
		t.Fatal("the first hit from stealth should mark")
	}
	delete(v.Statuses, "mark")
	if err := e.Cast(1500, a, "basic_melee", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs, _ = runTo(e, tick, 3000)
	if len(hitsOn(evs, 2, "basic_melee")) != 1 || v.Status("mark", 3000) != nil {
		t.Fatalf("a hit out of stealth marked: %+v", evs)
	}
}

// TestDisarmLeavesBasicAttack: 封 stops every skill but the basic attack.
func TestDisarmLeavesBasicAttack(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "vanguard", 50, 50)
	e.Add(a)
	if !e.ApplyStatus(0, a, "disarm", 0) {
		t.Fatal("disarm refused")
	}
	if err := e.Cast(0, a, "axe_strike", Aim{}); !errors.Is(err, ErrState) {
		t.Fatalf("axe_strike while disarmed: %v, want ErrState", err)
	}
	if err := e.Cast(0, a, "basic_melee", Aim{}); err != nil {
		t.Fatalf("basic_melee while disarmed: %v", err)
	}
}

// TestIceHitsSnaredHarder (round 16, wars only): an ice spell's hit on a
// snared target is scaled by Engine.IceSnaredMul; not without the snare,
// not other elements, not with the multiplier off (PvE, tests).
func TestIceHitsSnaredHarder(t *testing.T) {
	hit := func(skill string, snared bool, mul float64) int {
		m, e := newEngine(t, flatWorld())
		a := fighter(m, 1, 0, "frostbinder", 50, 50)
		b := fighter(m, 2, 1, "vanguard", 50, 40)
		e.Add(a)
		e.Add(b)
		e.IceSnaredMul = mul
		if snared && !e.ApplyStatus(0, b, "snare", 0) {
			t.Fatal("snare refused")
		}
		ev, ok := e.ApplyHit(0, a, b, m.Skills[skill])
		if !ok {
			t.Fatalf("%s refused", skill)
		}
		return ev.Amount
	}
	base := hit("ice_bolt", false, 1.3)
	want := int(math.Floor(float64(base)*1.3 + 0.5))
	if got := hit("ice_bolt", true, 1.3); got < want-1 || got > want+1 {
		t.Fatalf("snared ice_bolt %d, want about %d (base %d)", got, want, base)
	}
	if got := hit("ice_bolt", true, 0); got != base {
		t.Fatalf("multiplier off: %d, want %d", got, base)
	}
	if f, fs := hit("fire_bolt", false, 1.3), hit("fire_bolt", true, 1.3); f != fs {
		t.Fatalf("fire_bolt on a snared target %d, unsnared %d: only ice gains", fs, f)
	}
}
