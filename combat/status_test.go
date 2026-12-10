package combat

import (
	"math"
	"testing"
)

func TestStunNoChain(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	g := fighter(m, 1, 0, "guardian", 50, 50)
	v := fighter(m, 2, 1, "vanguard", 50, 48)
	e.Add(g)
	e.Add(v)
	if err := e.Cast(0, g, "shield_strike", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs, tick := runTo(e, 0, 1300)
	if len(hitsOn(evs, 2, "shield_strike")) != 1 {
		t.Fatal("first shield_strike missed")
	}
	st := v.Status("stun", 1300)
	if st == nil || st.UntilMs != 330+1200 || v.State != Stun {
		t.Fatalf("stun %+v state %v", st, v.State)
	}
	// Second strike lands at 1300+330, after the stun ended at 1530: an
	// accepted hit, but no second stun (immunity 8000 ms from the end).
	if err := e.Cast(1300, g, "shield_strike", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs, _ = runTo(e, tick, 2000)
	if len(hitsOn(evs, 2, "shield_strike")) != 1 {
		t.Fatal("second shield_strike should be an accepted hit")
	}
	if v.Status("stun", 2000) != nil || v.State == Stun {
		t.Fatalf("stun chained: state %v", v.State)
	}
	off := false
	for _, ev := range evs {
		if ev.Kind == EvStatusOff && ev.Dst == 2 && ev.Status == "stun" && ev.AtMs == 1530 {
			off = true
		}
	}
	if !off {
		t.Fatal("no EvStatusOff for stun at 1530")
	}
	// Immunity: 8000 ms from the end.
	if e.ApplyStatus(1530+7999, v, "stun", 0) {
		t.Fatal("stun applied during immunity")
	}
	if !e.ApplyStatus(1530+8000, v, "stun", 0) {
		t.Fatal("stun refused after immunity")
	}
}

func TestStunOverKnockdown(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	v := fighter(m, 2, 1, "vanguard", 50, 48)
	e.Add(v)
	if !e.ApplyStatus(0, v, "stun", 0) {
		t.Fatal("stun")
	}
	if e.ApplyStatus(100, v, "knockdown", 0) {
		t.Fatal("knockdown during stun must be refused (stun has priority)")
	}
	m, e = newEngine(t, flatWorld())
	v = fighter(m, 2, 1, "vanguard", 50, 48)
	e.Add(v)
	if !e.ApplyStatus(0, v, "knockdown", 0) || v.State != Down {
		t.Fatal("knockdown")
	}
	if !e.ApplyStatus(100, v, "stun", 0) || v.State != Stun || v.Status("knockdown", 100) != nil {
		t.Fatalf("stun should replace knockdown: state %v", v.State)
	}
	// Knockdown immunity started when it was replaced.
	if e.ApplyStatus(100+1999, v, "knockdown", 0) {
		t.Fatal("knockdown immunity")
	}
}

func TestKnockdownInvulnerable(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "vanguard", 50, 50)
	v := fighter(m, 2, 1, "vanguard", 50, 48)
	e.Add(a)
	e.Add(v)
	e.ApplyStatus(0, v, "knockdown", 0)
	ev, _ := e.ApplyHit(500, a, v, m.Skills["basic_melee"])
	if ev.Kind != EvReject || v.HP != v.MaxHP {
		t.Fatalf("hit during knockdown: %+v", ev)
	}
	runTo(e, 0, 1800)
	if v.State != Idle {
		t.Fatalf("state %v after knockdown", v.State)
	}
	ev, _ = e.ApplyHit(1800, a, v, m.Skills["basic_melee"])
	if ev.Kind != EvHit {
		t.Fatalf("after knockdown: %+v", ev)
	}
}

// TestSnareBreak: 縛り roots (the holder can still act); a melee hit with
// damage ends it, a bolt, a DoT tick and a tower shot do not; its immunity
// runs from the break.
func TestSnareBreak(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "vanguard", 50, 50)
	v := fighter(m, 2, 1, "vanguard", 50, 48)
	tower := &Actor{ID: 9, Team: 0, Kind: KindBuilding, MaxHP: 3000, X: 60, Z: 48}
	e.Add(a)
	e.Add(v)
	e.Add(tower)
	if !e.ApplyStatus(0, v, "snare", 0) {
		t.Fatal("snare")
	}
	if st := v.Status("snare", 0); st == nil || st.UntilMs != 2500 {
		t.Fatalf("snare %+v, want 2500 ms", st)
	}
	if md := e.Mods(v, 0); !md.Rooted || !md.NoStep {
		t.Fatalf("snared mods %+v", md)
	}
	if err := e.Cast(0, v, "basic_melee", Aim{}); err != nil {
		t.Fatalf("a snared actor can still act: %v", err)
	}
	runTo(e, 0, 1100)
	if ev, _ := e.ApplyHit(1100, a, v, m.Skills["ice_bolt"]); ev.Kind != EvHit || ev.Amount <= 0 {
		t.Fatalf("bolt %+v", ev)
	}
	if v.Status("snare", 1100) == nil {
		t.Fatal("a bolt broke snare")
	}
	if ev, ok := e.ApplyTowerHit(1400, tower, v, m.Config.GuardTowerDamage); !ok || ev.Amount != m.Config.GuardTowerDamage {
		t.Fatalf("tower hit %+v", ev)
	}
	if v.Status("snare", 1400) == nil {
		t.Fatal("tower hit broke snare")
	}
	if ev, _ := e.ApplyHit(1700, a, v, m.Skills["basic_melee"]); ev.Amount <= 0 {
		t.Fatalf("melee hit %+v", ev)
	}
	if v.Status("snare", 1700) != nil {
		t.Fatal("a melee hit should break snare")
	}
	if md := e.Mods(v, 1700); md.Rooted {
		t.Fatal("still rooted after break")
	}
	// Immunity counts from the break.
	if e.ApplyStatus(1700+11999, v, "snare", 0) || !e.ApplyStatus(1700+12000, v, "snare", 0) {
		t.Fatal("snare immunity should run 12000 ms from the break")
	}
	// A DoT tick does not break it (the snare applied at 13700 is on).
	if _, ok := e.ApplyDoT(13800, a.ID, v, 10, "burn"); !ok || v.Status("snare", 13800) == nil {
		t.Fatal("a DoT tick broke snare")
	}
}

func TestDotNonLethal(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	v := fighter(m, 2, 1, "vanguard", 50, 48)
	e.Add(v)
	v.HP = 10
	if !e.ApplyStatus(0, v, "burn", 30) {
		t.Fatal("burn")
	}
	evs, _ := runTo(e, 0, 10000)
	if v.HP != 1 || v.Dead || countKind(evs, EvKill) != 0 {
		t.Fatalf("hp %d dead %v kills %d", v.HP, v.Dead, countKind(evs, EvKill))
	}
}

func TestDotSlotsAndTicks(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	v := fighter(m, 2, 1, "vanguard", 50, 48)
	e.Add(v)
	e.ApplyStatus(0, v, "burn", 30)   // 9000 ms: ticks at 3000, 6000, 9000
	e.ApplyStatus(0, v, "poison", 20) // 12000 ms: 4 ticks
	evs, _ := runTo(e, 0, 20000)
	burn, poison := 0, 0
	for _, ev := range evs {
		if ev.Kind == EvHit && ev.Status == "burn" {
			burn += ev.Amount
		}
		if ev.Kind == EvHit && ev.Status == "poison" {
			poison += ev.Amount
		}
	}
	if burn != 90 || poison != 80 || v.HP != v.MaxHP-170 {
		t.Fatalf("burn %d poison %d hp %d", burn, poison, v.HP)
	}
	// Stronger burn replaces magnitude, weaker is refused.
	e.ApplyStatus(20000, v, "burn", 20)
	if e.ApplyStatus(20100, v, "burn", 10) {
		t.Fatal("weaker burn accepted")
	}
	if !e.ApplyStatus(20200, v, "burn", 40) || v.Status("burn", 20200).Magnitude != 40 {
		t.Fatal("stronger burn refused")
	}
}

func TestSlowStronger(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	v := fighter(m, 2, 1, "vanguard", 50, 48)
	e.Add(v)
	if !e.ApplyStatus(0, v, "slow", 0.25) {
		t.Fatal("slow")
	}
	if md := e.Mods(v, 0); md.SpeedMul != 0.75 || md.Rooted {
		t.Fatalf("mods %+v", md)
	}
	if e.ApplyStatus(1000, v, "slow", 0.10) {
		t.Fatal("weaker slow accepted")
	}
	st := v.Status("slow", 1000)
	if st.Magnitude != 0.25 || st.UntilMs != 10000 {
		t.Fatalf("slow after weaker: %+v", st)
	}
	if !e.ApplyStatus(2000, v, "slow", 0.25) || st.UntilMs != 12000 || st.Magnitude != 0.25 {
		t.Fatalf("equal slow should refresh time: %+v", st)
	}
	runTo(e, 0, 12000)
	if v.Status("slow", 12000) != nil || e.Mods(v, 12000).SpeedMul != 1 {
		t.Fatal("slow should end at 12000")
	}
}

func TestGenericStackRules(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	v := fighter(m, 2, 1, "vanguard", 50, 48)
	e.Add(v)
	// reject + immunity (disarm: 4000 ms, immunity 12000).
	if !e.ApplyStatus(0, v, "disarm", 0) || e.ApplyStatus(100, v, "disarm", 0) {
		t.Fatal("disarm reject")
	}
	runTo(e, 0, 4000)
	if e.ApplyStatus(4000+11999, v, "disarm", 0) || !e.ApplyStatus(16000, v, "disarm", 0) {
		t.Fatal("disarm immunity")
	}
	// refresh (poise 120000).
	e.ApplyStatus(0, v, "poise", 0)
	e.ApplyStatus(5000, v, "poise", 0)
	if v.Status("poise", 5000).UntilMs != 125000 {
		t.Fatal("poise refresh")
	}
	// Every master status has a known stack rule.
	for id, st := range m.Statuses {
		switch st.StackRule {
		case "reject", "refresh", "stronger", "stack":
		default:
			t.Errorf("status %s: unknown stack_rule %q", id, st.StackRule)
		}
	}
	if len(m.Statuses) != 17 { // the mass-war 15, and the healer's aegis and haste
		t.Fatalf("%d statuses, want 17", len(m.Statuses))
	}
	// Default magnitude from tuning when the master/skill magnitude is 0.
	e.ApplyStatus(0, v, "mark", 0)
	if st := v.Status("mark", 0); st == nil || st.Magnitude != m.Tuning.StatusDefaultMagnitude["mark"] {
		t.Fatalf("mark default %+v", st)
	}
}

func TestStealthBreaks(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "vanguard", 50, 50)
	v := fighter(m, 2, 1, "vanguard", 50, 48)
	e.Add(a)
	e.Add(v)
	e.ApplyStatus(0, a, "stealth", 0)
	e.ApplyStatus(0, v, "stealth", 0)
	if err := e.Cast(0, a, "basic_melee", Aim{}); err != nil {
		t.Fatal(err)
	}
	if a.Status("stealth", 0) != nil {
		t.Fatal("attacking should break stealth")
	}
	runTo(e, 0, 1000)
	if v.Status("stealth", 1000) != nil {
		t.Fatal("being hit should break stealth")
	}
}

func TestDeathClearsStatuses(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "vanguard", 50, 50)
	v := fighter(m, 2, 1, "vanguard", 50, 48)
	e.Add(a)
	e.Add(v)
	e.ApplyStatus(0, v, "burn", 30)
	v.HP = 5
	e.ApplyHit(100, a, v, m.Skills["basic_melee"])
	if !v.Dead || len(v.Statuses) != 0 {
		t.Fatal("dead with statuses")
	}
	runTo(e, 0, 10000) // stale burn items must do nothing
	if v.HP != 0 {
		t.Fatalf("hp %d", v.HP)
	}
}

func TestStealthBrokenByAnyCastButHide(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "vanguard", 50, 50)
	a.Loadout = append(a.Loadout, "hide")
	e.Add(a)
	e.ApplyStatus(0, a, "stealth", 0)
	if err := e.Cast(0, a, "hide", Aim{}); err != nil {
		t.Fatal(err)
	}
	if a.Status("stealth", 0) == nil {
		t.Fatal("the stealth skill itself must not break stealth")
	}
	runTo(e, 0, 2000)
	if err := e.Cast(2000, a, "resolve", Aim{}); err != nil { // self buff
		t.Fatal(err)
	}
	if a.Status("stealth", 2000) != nil {
		t.Fatal("a self buff cast should break stealth")
	}
}

// 急襲 no longer needs stealth (kits round 2), but cast from hiding it
// still ends it.
func TestAmbushFromStealthEndsIt(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	a := fighter(m, 1, 0, "infiltrator", 50, 50)
	e.Add(a)
	if err := e.Cast(0, a, "hide", Aim{}); err != nil {
		t.Fatal(err)
	}
	runTo(e, 0, 1000)
	if a.Status("stealth", 1000) == nil {
		t.Fatal("hide did not grant stealth")
	}
	a.Pw = a.MaxPw
	if err := e.Cast(1000, a, "ambush", Aim{}); err != nil {
		t.Fatal(err)
	}
	if a.Status("stealth", 1000) != nil {
		t.Fatal("ambush did not end stealth")
	}
}

func TestStealthSpeedMul(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	e.m.Tuning.StealthSpeedMul = 0.8
	a := fighter(m, 1, 0, "infiltrator", 50, 50)
	e.Add(a)
	if got := e.Mods(a, 0).SpeedMul; got != 1 {
		t.Fatalf("no stealth: %v", got)
	}
	e.ApplyStatus(0, a, "stealth", 0)
	if got := e.Mods(a, 0).SpeedMul; got != 0.8 {
		t.Fatalf("stealth: %v, want 0.8", got)
	}
	e.ApplyStatus(0, a, "slow", 0.35)
	if got := e.Mods(a, 0).SpeedMul; math.Abs(float64(got)-0.8*0.65) > 1e-6 {
		t.Fatalf("stealth+slow: %v, want %v", got, 0.8*0.65)
	}
}
