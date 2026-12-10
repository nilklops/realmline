package combat

import (
	"testing"

	"ryoiki/data"
	"ryoiki/sim"
)

func loadMaster(t *testing.T) *data.Master {
	t.Helper()
	m, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	return m
}

// runTo drives the engine on the 30 Hz server clock (nowMs = tick*1000/30)
// from tick `from` until nowMs would exceed untilMs; it returns all events and
// the next tick to run.
func runTo(e *Engine, from int64, untilMs int64) ([]Event, int64) {
	var out []Event
	tick := from
	for {
		now := tick * 1000 / 30
		if now > untilMs {
			return out, tick
		}
		out = append(out, e.Tick(now)...)
		tick++
	}
}

func infantry(m *data.Master, id uint32, team uint8, style string) *Actor {
	return &Actor{ID: id, Team: team, Kind: KindInfantry, Style: m.Styles[style]}
}

func mustSchedule(t *testing.T, e *Engine, at int64, src, dst uint32) {
	t.Helper()
	if _, err := e.ScheduleHit(at, src, dst, "basic_melee"); err != nil {
		t.Fatal(err)
	}
}

func countKind(evs []Event, k EventKind) int {
	n := 0
	for _, ev := range evs {
		if ev.Kind == k {
			n++
		}
	}
	return n
}

func TestDamageBaseline(t *testing.T) {
	if d := Damage(100, 100, 100, 1, 1); d != 100 {
		t.Fatalf("Damage baseline = %d, want 100", d)
	}
}

func TestDamageRoundHalfUp(t *testing.T) {
	// 101 * 0.5 = 50.5 -> 51; negative defence is clamped to 0 (x2).
	if d := Damage(101, 100, 100, 1, 0.5); d != 51 {
		t.Fatalf("got %d, want 51", d)
	}
	if d := Damage(100, 100, -50, 1, 1); d != 200 {
		t.Fatalf("got %d, want 200", d)
	}
	if d := Damage(100, -100, 100, 1, 1); d != 0 {
		t.Fatalf("got %d, want 0 (max 0)", d)
	}
}

func TestDamageGuardianVsVanguard(t *testing.T) {
	m := loadMaster(t)
	van, gua := m.Styles["vanguard"], m.Styles["guardian"]
	sk := m.Skills["axe_strike"]
	if van.Attack != 106 || gua.Defense != 140 || sk.Power != 170 {
		t.Fatalf("master changed: atk %d def %d power %d", van.Attack, gua.Defense, sk.Power)
	}
	aff, ok := m.Affinity[[2]string{van.FamilyID, gua.FamilyID}]
	if ok {
		t.Fatalf("line->line affinity %v, want none", aff)
	}
	aff = 1
	if d := Damage(sk.Power, float64(van.Attack), float64(gua.Defense), aff, sk.TargetMultipliers["infantry"]); d != 150 {
		t.Fatalf("Damage = %d, want 150", d)
	}
	// The same through the engine.
	e := NewEngine(m)
	a, b := infantry(m, 1, 0, "vanguard"), infantry(m, 2, 1, "guardian")
	e.Add(a)
	e.Add(b)
	ev, ok := e.ApplyHit(0, a, b, sk)
	if !ok || ev.Kind != EvHit || ev.Amount != 150 || b.HP != 1000-150 {
		t.Fatalf("engine hit = %+v ok=%v hp=%d", ev, ok, b.HP)
	}
}

func TestAffinityInfantryOnly(t *testing.T) {
	m := loadMaster(t)
	sk := m.Skills["axe_strike"]
	e := NewEngine(m)
	// line -> skirmish is 1.1 between infantry (line beats skirmish).
	a, s := infantry(m, 1, 0, "vanguard"), infantry(m, 2, 1, "ranger")
	e.Add(a)
	e.Add(s)
	ev, _ := e.ApplyHit(0, a, s, sk)
	want := Damage(170, 106, 100, 1.1, 1)
	if ev.Amount != want {
		t.Fatalf("infantry hit %d, want %d", ev.Amount, want)
	}
	// Building: affinity 1, defence 100, building multiplier.
	bld := &Actor{ID: 3, Team: 1, Kind: KindBuilding, MaxHP: 5000}
	e.Add(bld)
	ev, _ = e.ApplyHit(0, a, bld, sk)
	want = Damage(170, 106, 100, 1, sk.TargetMultipliers["building"])
	if ev.Amount != want {
		t.Fatalf("building hit %d, want %d", ev.Amount, want)
	}
}

func TestPwRegenSchedule(t *testing.T) {
	m := loadMaster(t)
	e := NewEngine(m)
	idle := infantry(m, 1, 0, "vanguard")
	caster := infantry(m, 2, 0, "vanguard")
	e.Add(idle)
	e.Add(caster)
	idle.Pw, caster.Pw = 0, 0
	// A free skill whose Startup+Active+Recovery spans 2000..3500.
	sk := &data.Skill{ID: "test_swing", Power: 0, HitCount: 1, StartupMs: 500, ActiveMs: 500, RecoveryMs: 500}

	_, next := runTo(e, 0, 1999)
	if !e.castSkill(2000, caster, sk) {
		t.Fatal("cast refused")
	}
	_, next = runTo(e, next, 2999)
	if idle.Pw != 0 || caster.Pw != 0 {
		t.Fatalf("before 3000: %d %d", idle.Pw, caster.Pw)
	}
	_, next = runTo(e, next, 3000)
	if idle.Pw != 16 {
		t.Fatalf("idle at 3000: %d, want 16", idle.Pw)
	}
	if caster.Pw != 0 || caster.State != Recovery {
		t.Fatalf("caster at 3000: pw %d state %v, want 0 Recovery", caster.Pw, caster.State)
	}
	_, next = runTo(e, next, 5999)
	if caster.State != Idle || caster.Pw != 0 {
		t.Fatalf("caster before 6000: pw %d state %v", caster.Pw, caster.State)
	}
	runTo(e, next, 6000)
	if idle.Pw != 32 || caster.Pw != 16 {
		t.Fatalf("at 6000: idle %d caster %d, want 32 16", idle.Pw, caster.Pw)
	}
}

func TestPwRegenCrouchAndCap(t *testing.T) {
	m := loadMaster(t)
	e := NewEngine(m)
	a := infantry(m, 1, 0, "vanguard")
	e.Add(a)
	a.Pw = 0
	a.Crouch = true
	_, next := runTo(e, 0, 1500)
	if a.Pw != 16 {
		t.Fatalf("crouch at 1500: %d, want 16", a.Pw)
	}
	_, next = runTo(e, next, 3000)
	if a.Pw != 32 {
		t.Fatalf("crouch at 3000: %d, want 32", a.Pw)
	}
	b := infantry(m, 2, 0, "vanguard")
	e.Add(b)
	b.Pw = 95 // anchored at its Add time (3000): next standing regen at 6000
	runTo(e, next, 7000)
	if b.Pw != m.Config.BasePW {
		t.Fatalf("cap: %d, want %d", b.Pw, m.Config.BasePW)
	}
}

func TestOverlap180(t *testing.T) {
	m := loadMaster(t)
	sk := m.Skills["basic_melee"]
	e := NewEngine(m)
	a, b, c := infantry(m, 1, 0, "vanguard"), infantry(m, 2, 1, "guardian"), infantry(m, 3, 1, "guardian")
	e.Add(a)
	e.Add(b)
	e.Add(c)
	if _, ok := e.ApplyHit(0, a, b, sk); !ok {
		t.Fatal("first hit refused")
	}
	hp := b.HP
	e.Tick(0) // drain the first hit's event
	if ev, ok := e.ApplyHit(170, a, b, sk); ok || ev != (Event{}) || b.HP != hp {
		t.Fatalf("hit at 170 accepted: %+v (hp %d -> %d)", ev, hp, b.HP)
	}
	if evs := e.Tick(170); len(evs) != 0 {
		t.Fatalf("refused hit produced events %+v", evs)
	}
	if _, ok := e.ApplyHit(0, a, c, sk); !ok {
		t.Fatal("first hit refused")
	}
	if ev, ok := e.ApplyHit(180, a, c, sk); !ok || ev.Kind != EvHit {
		t.Fatalf("hit at 180 refused: %+v", ev)
	}
	// A power-0 (status) hit also opens the window.
	d := infantry(m, 4, 1, "guardian")
	e.Add(d)
	zero := &data.Skill{ID: "test_zero", Power: 0, HitCount: 1}
	if ev, ok := e.ApplyHit(1000, a, d, zero); !ok || ev.Kind != EvHit || ev.Amount != 0 {
		t.Fatalf("power-0 hit: %+v", ev)
	}
	if _, ok := e.ApplyHit(1100, a, d, sk); ok || d.HP != d.MaxHP {
		t.Fatalf("hit 100ms after a power-0 hit accepted")
	}
	if _, ok := e.ApplyHit(1180, a, d, sk); !ok {
		t.Fatal("hit at +180 after power-0 refused")
	}
}

func TestNoSelfHit(t *testing.T) {
	m := loadMaster(t)
	e := NewEngine(m)
	a := infantry(m, 1, 0, "vanguard")
	e.Add(a)
	e.cfg.FriendlyFire = true // even with friendly fire on
	defer func() { e.cfg.FriendlyFire = false }()
	if ev, ok := e.ApplyHit(0, a, a, m.Skills["axe_strike"]); ok || ev != (Event{}) || a.HP != a.MaxHP {
		t.Fatalf("self hit: %+v", ev)
	}
	// Self-geometry casts go to OnSelf, not the Targeter.
	var self, targeted int
	e.Targeter = func(int64, *Actor, *data.Skill, int) []*Actor { targeted++; return nil }
	e.OnSelf = func(_ int64, c *Actor, _ *data.Skill, _ int) {
		if c == a {
			self++
		}
	}
	if !e.castSkill(0, a, m.Skills["resolve"]) {
		t.Fatal("cast refused")
	}
	runTo(e, 0, 1000)
	if self != 1 || targeted != 0 {
		t.Fatalf("self %d targeted %d", self, targeted)
	}
}

func TestReAddAndRemove(t *testing.T) {
	m := loadMaster(t)
	e := NewEngine(m)
	a, b := infantry(m, 1, 0, "vanguard"), infantry(m, 2, 1, "guardian")
	e.Add(a)
	e.Add(b)
	e.Add(a) // must not start a second regen chain
	a.Pw = 0
	_, next := runTo(e, 0, 3000)
	if a.Pw != 16 {
		t.Fatalf("re-added actor Pw at 3000: %d, want 16", a.Pw)
	}
	// Regen is on the global grid: an actor added at 3500 regens at 6000.
	c := infantry(m, 3, 0, "vanguard")
	_, next = runTo(e, next, 3500)
	e.Add(c)
	c.Pw = 0
	_, next = runTo(e, next, 5999)
	if c.Pw != 0 {
		t.Fatalf("off-grid regen: %d", c.Pw)
	}
	_, next = runTo(e, next, 6000)
	if c.Pw != 16 {
		t.Fatalf("grid regen at 6000: %d", c.Pw)
	}
	// Remove drops pending hits from and on the actor, and its regen.
	if _, err := e.ScheduleHit(6100, a.ID, b.ID, "basic_melee"); err != nil {
		t.Fatal(err)
	}
	if _, err := e.ScheduleHit(6100, b.ID, c.ID, "basic_melee"); err != nil {
		t.Fatal(err)
	}
	e.Remove(a.ID)
	e.Remove(c.ID)
	a.Pw, c.Pw = 0, 0
	evs, _ := runTo(e, next, 12000)
	if len(evs) != 0 || a.Pw != 0 || c.Pw != 0 {
		t.Fatalf("after Remove: evs %+v pw %d %d", evs, a.Pw, c.Pw)
	}
	if e.Actor(a.ID) != nil {
		t.Fatal("still registered")
	}
}

func TestSameTickOrder(t *testing.T) {
	m := loadMaster(t)
	e := NewEngine(m)
	a1, a2 := infantry(m, 1, 0, "vanguard"), infantry(m, 2, 0, "vanguard")
	dst := infantry(m, 3, 1, "guardian")
	e.Add(a1)
	e.Add(a2)
	e.Add(dst)
	// Both land in the tick at nowMs=1033; a1 was scheduled first (lower Seq)
	// but a2's AtMs is earlier, so only a2 gets through.
	s1, err1 := e.ScheduleHit(1010, a1.ID, dst.ID, "basic_melee")
	s2, err2 := e.ScheduleHit(1005, a2.ID, dst.ID, "basic_melee")
	if err1 != nil || err2 != nil {
		t.Fatal(err1, err2)
	}
	if _, err := e.ScheduleHit(1005, a2.ID, dst.ID, "no_such_skill"); err == nil {
		t.Fatal("unknown skill accepted")
	}
	if s1 >= s2 {
		t.Fatalf("seq not increasing: %d %d", s1, s2)
	}
	evs := e.Tick(1033)
	if len(evs) != 1 || evs[0].Kind != EvHit || evs[0].Src != a2.ID || evs[0].AtMs != 1005 || evs[0].Seq != s2 {
		t.Fatalf("events %+v", evs)
	}
	// Equal AtMs: lower Seq wins.
	e2 := NewEngine(m)
	b1, b2, d2 := infantry(m, 1, 0, "vanguard"), infantry(m, 2, 0, "vanguard"), infantry(m, 3, 1, "guardian")
	e2.Add(b1)
	e2.Add(b2)
	e2.Add(d2)
	mustSchedule(t, e2, 1010, b2.ID, d2.ID)
	mustSchedule(t, e2, 1010, b1.ID, d2.ID)
	evs = e2.Tick(1033)
	if len(evs) != 1 || evs[0].Src != b2.ID {
		t.Fatalf("equal AtMs events %+v", evs)
	}
	// Not yet due: nothing fires before nowMs >= AtMs.
	e3 := NewEngine(m)
	e3.Add(infantry(m, 1, 0, "vanguard"))
	e3.Add(infantry(m, 2, 1, "guardian"))
	mustSchedule(t, e3, 1034, 1, 2)
	if evs := e3.Tick(1033); len(evs) != 0 {
		t.Fatalf("fired early: %+v", evs)
	}
	if evs := e3.Tick(1066); len(evs) != 1 {
		t.Fatalf("did not fire: %+v", evs)
	}
}

func TestCastLifecycleAndMultiHit(t *testing.T) {
	m := loadMaster(t)
	e := NewEngine(m)
	a, b := infantry(m, 1, 0, "vanguard"), infantry(m, 2, 1, "guardian")
	e.Add(a)
	e.Add(b)
	sk := &data.Skill{ID: "test_triple", PwCost: 10, Power: 50, HitCount: 3, HitIntervalMs: 200,
		StartupMs: 100, ActiveMs: 50, RecoveryMs: 300, TargetMultipliers: map[string]float64{"infantry": 1}}
	e.Targeter = func(nowMs int64, caster *Actor, s *data.Skill, hit int) []*Actor { return []*Actor{b} }
	if !e.castSkill(0, a, sk) || a.Pw != 90 || a.State != Startup {
		t.Fatalf("cast: pw %d state %v", a.Pw, a.State)
	}
	if e.castSkill(0, a, sk) {
		t.Fatal("second cast during Startup accepted")
	}
	evs, next := runTo(e, 0, 99)
	if a.State != Startup || len(evs) != 0 {
		t.Fatalf("at 99: %v %+v", a.State, evs)
	}
	// Hits at 100, 300, 500; Active ends 550; Recovery ends 850.
	evs, next = runTo(e, next, 549)
	if a.State != Active || countKind(evs, EvHit) != 3 {
		t.Fatalf("active: %v hits %d", a.State, countKind(evs, EvHit))
	}
	for i, at := range []int64{100, 300, 500} {
		if evs[i].AtMs != at {
			t.Fatalf("hit %d at %d, want %d", i, evs[i].AtMs, at)
		}
	}
	_, next = runTo(e, next, 849)
	if a.State != Recovery {
		t.Fatalf("at 849: %v", a.State)
	}
	runTo(e, next, 866) // first tick with nowMs >= 850
	if a.State != Idle {
		t.Fatalf("at 866: %v", a.State)
	}
	poor := infantry(m, 3, 0, "vanguard")
	e.Add(poor)
	poor.Pw = 9
	if e.castSkill(900, poor, sk) || poor.Pw != 9 {
		t.Fatal("cast without enough Pw accepted")
	}
}

func TestStartupCancelNoRefund(t *testing.T) {
	m := loadMaster(t)
	e := NewEngine(m)
	a, b := infantry(m, 1, 0, "vanguard"), infantry(m, 2, 1, "guardian")
	e.Add(a)
	e.Add(b)
	sk := m.Skills["axe_strike"] // pw 12, startup 170
	e.Targeter = func(nowMs int64, caster *Actor, s *data.Skill, hit int) []*Actor { return []*Actor{b} }
	if !e.castSkill(0, a, sk) {
		t.Fatal("cast refused")
	}
	pw := a.Pw
	if pw != 100-sk.PwCost {
		t.Fatalf("pw %d", pw)
	}
	_, next := runTo(e, 0, 99)
	if _, ok := e.ApplyHit(100, b, a, m.Skills["basic_melee"]); !ok {
		t.Fatal("hit on caster refused")
	}
	if a.State != Hitstun || a.StateUntilMs != 100+int64(m.Config.NormalHitstunMS) {
		t.Fatalf("state %v until %d", a.State, a.StateUntilMs)
	}
	if a.Pw != pw {
		t.Fatalf("pw refunded: %d", a.Pw)
	}
	evs, _ := runTo(e, next, 1500)
	for _, ev := range evs {
		if ev.Kind == EvHit && ev.Src == a.ID {
			t.Fatalf("cancelled cast still hit: %+v", ev)
		}
	}
	if a.State != Idle {
		t.Fatalf("after hitstun: %v", a.State)
	}
}

func TestStunCancelsPendingHits(t *testing.T) {
	m := loadMaster(t)
	e := NewEngine(m)
	a, b := infantry(m, 1, 0, "vanguard"), infantry(m, 2, 1, "guardian")
	e.Add(a)
	e.Add(b)
	sk := &data.Skill{ID: "test_triple", Power: 50, HitCount: 3, HitIntervalMs: 200,
		StartupMs: 100, ActiveMs: 50, RecoveryMs: 300, TargetMultipliers: map[string]float64{"infantry": 1}}
	e.Targeter = func(nowMs int64, caster *Actor, s *data.Skill, hit int) []*Actor { return []*Actor{b} }
	e.castSkill(0, a, sk)
	evs, next := runTo(e, 0, 200)
	if countKind(evs, EvHit) != 1 {
		t.Fatalf("first hit: %+v", evs)
	}
	e.ForceState(210, a, Stun, 1000)
	evs, _ = runTo(e, next, 2000)
	if countKind(evs, EvHit) != 0 {
		t.Fatalf("hits after stun: %+v", evs)
	}
	if a.State != Idle {
		t.Fatalf("state %v", a.State)
	}
}

func TestPoiseIgnoresNormalHitstun(t *testing.T) {
	m := loadMaster(t)
	e := NewEngine(m)
	a, b := infantry(m, 1, 0, "vanguard"), infantry(m, 2, 1, "guardian")
	e.Add(a)
	e.Add(b)
	b.Statuses["poise"] = &StatusInst{ID: "poise", UntilMs: 5000}
	if _, ok := e.ApplyHit(0, a, b, m.Skills["basic_melee"]); !ok {
		t.Fatal("refused")
	}
	if b.State != Idle {
		t.Fatalf("poise: state %v", b.State)
	}
}

func TestStepInvuln(t *testing.T) {
	m := loadMaster(t)
	sk := m.Skills["basic_melee"]
	cases := []struct {
		stepMs float32
		want   EventKind
	}{{59, EvHit}, {60, EvReject}, {509, EvReject}, {510, EvHit}}
	for _, c := range cases {
		e := NewEngine(m)
		a, b := infantry(m, 1, 0, "vanguard"), infantry(m, 2, 1, "guardian")
		e.Add(a)
		e.Add(b)
		e.StartStep(1000, b)
		b.StepMs = c.stepMs
		hp := b.HP
		ev, ok := e.ApplyHit(1000+int64(c.stepMs), a, b, sk)
		if !ok || ev.Kind != c.want {
			t.Fatalf("StepMs %v: %+v ok=%v, want kind %v", c.stepMs, ev, ok, c.want)
		}
		if c.want == EvReject && b.HP != hp {
			t.Fatalf("rejected hit damaged")
		}
	}
	// A stale StepMs outside State Step gives no i-frames.
	e := NewEngine(m)
	a, b := infantry(m, 1, 0, "vanguard"), infantry(m, 2, 1, "guardian")
	e.Add(a)
	e.Add(b)
	b.StepMs = 400
	if ev, _ := e.ApplyHit(0, a, b, sk); ev.Kind != EvHit {
		t.Fatalf("stale StepMs: %+v", ev)
	}
	// A step interrupted into Hitstun during its startup loses the i-frames.
	c := infantry(m, 3, 1, "guardian")
	e.Add(c)
	e.StartStep(1000, c)
	c.StepMs = 30
	if ev, _ := e.ApplyHit(1030, a, c, sk); ev.Kind != EvHit || c.State != Hitstun {
		t.Fatalf("hit in step startup: %+v state %v", ev, c.State)
	}
	c.StepMs = 400 // glue has not cleared it yet
	if ev, _ := e.ApplyHit(1400, a, c, sk); ev.Kind != EvHit {
		t.Fatalf("interrupted step still invulnerable: %+v", ev)
	}
}

func TestRespawnInvuln(t *testing.T) {
	m := loadMaster(t)
	sk := m.Skills["basic_melee"]
	e := NewEngine(m)
	a, b := infantry(m, 1, 0, "vanguard"), infantry(m, 2, 1, "guardian")
	e.Add(a)
	e.Add(b)
	e.Respawn(0, b)
	if ev, ok := e.ApplyHit(0, a, b, sk); !ok || ev.Kind != EvReject {
		t.Fatalf("at 0: %+v", ev)
	}
	if ev, ok := e.ApplyHit(2499, a, b, sk); !ok || ev.Kind != EvReject {
		t.Fatalf("at 2499: %+v", ev)
	}
	if ev, ok := e.ApplyHit(2500, a, b, sk); !ok || ev.Kind != EvHit {
		t.Fatalf("at 2500: %+v", ev)
	}
	// Starting an attack ends the invulnerability at once.
	c := infantry(m, 3, 1, "guardian")
	e.Add(c)
	e.Respawn(3000, c)
	if !e.castSkill(3500, c, sk) {
		t.Fatal("cast refused")
	}
	if ev, ok := e.ApplyHit(3600, a, c, sk); !ok || ev.Kind != EvHit {
		t.Fatalf("after attacking: %+v", ev)
	}
}

func TestNoFriendlyFire(t *testing.T) {
	m := loadMaster(t)
	e := NewEngine(m)
	a, b := infantry(m, 1, 0, "vanguard"), infantry(m, 2, 0, "guardian")
	e.Add(a)
	e.Add(b)
	if ev, ok := e.ApplyHit(0, a, b, m.Skills["axe_strike"]); ok || b.HP != b.MaxHP {
		t.Fatalf("friendly hit: %+v hp %d", ev, b.HP)
	}
	mustSchedule(t, e, 10, a.ID, b.ID)
	if evs := e.Tick(33); len(evs) != 0 {
		t.Fatalf("friendly scheduled hit produced %+v", evs)
	}
}

func TestKillAttribution(t *testing.T) {
	m := loadMaster(t)
	e := NewEngine(m)
	a, c := infantry(m, 1, 0, "vanguard"), infantry(m, 3, 0, "vanguard")
	b := infantry(m, 2, 1, "guardian")
	e.Add(a)
	e.Add(b)
	e.Add(c)
	b.HP = 5
	if _, ok := e.ApplyHit(0, a, b, m.Skills["basic_melee"]); !ok {
		t.Fatal("refused")
	}
	if !b.Dead || b.State != Dead {
		t.Fatalf("not dead: hp %d", b.HP)
	}
	evs := e.Tick(0)
	if countKind(evs, EvKill) != 1 {
		t.Fatalf("events %+v", evs)
	}
	for _, ev := range evs {
		if ev.Kind == EvKill && (ev.Src != a.ID || ev.Dst != b.ID) {
			t.Fatalf("kill %+v", ev)
		}
	}
	// Dead targets take no further hits.
	if _, ok := e.ApplyHit(500, c, b, m.Skills["basic_melee"]); ok {
		t.Fatal("hit on dead accepted")
	}

	d := infantry(m, 4, 1, "guardian")
	e.Add(d)
	d.HP = 500
	if _, ok := e.ApplyHit(1000, c, d, m.Skills["basic_melee"]); !ok || d.Dead || d.LastAttacker != c.ID {
		t.Fatalf("c hit: hp %d last %d", d.HP, d.LastAttacker)
	}
	// DoT never kills (dot_can_kill false) and is not blocked by the overlap
	// window opened at 1000.
	ev, ok := e.ApplyDoT(1010, a.ID, d, 1000, "burn")
	if !ok || ev.Kind != EvHit || ev.Status != "burn" || d.HP != 1 || d.Dead {
		t.Fatalf("dot: %+v hp %d", ev, d.HP)
	}
	if d.LastAttacker != c.ID {
		t.Fatalf("DoT changed kill credit to %d", d.LastAttacker)
	}
	// A direct hit inside the overlap window after the DoT is still refused
	// by the earlier direct hit at 1000, but at 1180 it lands and kills; the
	// kill goes to the last accepted direct damage dealer.
	if _, ok := e.ApplyHit(1100, a, d, m.Skills["basic_melee"]); ok {
		t.Fatal("overlap ignored")
	}
	e.ApplyHit(1180, a, d, m.Skills["basic_melee"])
	evs = e.Tick(1200)
	var kill *Event
	for i := range evs {
		if evs[i].Kind == EvKill {
			kill = &evs[i]
		}
	}
	if kill == nil || kill.Src != a.ID || kill.Dst != d.ID {
		t.Fatalf("kill %+v", evs)
	}
}

// TestStepWindowMatchesSim (Task 38): the combat Step state lasts exactly the
// sim step (sim.Params.StepTotalMs) and the i-frames are the same StepMs
// window as sim.Body.StepInvincible at every tick of the step, both built
// from the tuned values.
func TestStepWindowMatchesSim(t *testing.T) {
	m := loadMaster(t)
	p, err := m.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	e := NewEngine(m)
	a := infantry(m, 1, 0, "vanguard")
	e.Add(a)
	if !e.StartStep(1000, a) {
		t.Fatal("step refused")
	}
	if got, want := a.StateUntilMs-1000, int64(p.StepTotalMs()); got != want || want != 710 {
		t.Fatalf("combat step lasts %v ms, sim %v (want 710)", got, want)
	}
	w := &sim.World{Size: 64, Cell: 2, N: 33, H: make([]float32, 33*33)}
	b := &sim.Body{X: 32, Z: 32, OnGround: true}
	sim.Step(b, sim.Input{Buttons: sim.BtnStepR}, w, sim.NormalMods, p)
	for i := 0; b.Stepping() && i < 100; i++ {
		a.StepMs = b.StepMs
		if got, want := e.invulnerable(a, 1000), b.StepInvincible(p); got != want {
			t.Fatalf("StepMs %v: combat i-frames %v, sim %v", b.StepMs, got, want)
		}
		sim.Step(b, sim.Input{}, w, sim.NormalMods, p)
	}
	for ms := float32(0); ms < p.StepTotalMs(); ms++ {
		a.StepMs = ms
		if got, want := e.invulnerable(a, 1000), (&sim.Body{StepMs: ms}).StepInvincible(p); got != want {
			t.Fatalf("StepMs %v: combat %v, sim %v", ms, got, want)
		}
	}
}
