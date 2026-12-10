package combat

import (
	"math"
	"testing"
)

// The healer, 祈り手.

func healsOn(evs []Event, dst uint32, skill string) []Event {
	var out []Event
	for _, ev := range evs {
		if ev.Kind == EvHeal && ev.Dst == dst && (skill == "" || ev.Skill == skill) {
			out = append(out, ev)
		}
	}
	return out
}

func healTotal(evs []Event, dst uint32) int {
	n := 0
	for _, ev := range healsOn(evs, dst, "") {
		n += ev.Amount
	}
	return n
}

func TestMenderStyle(t *testing.T) {
	m := loadMaster(t)
	st := m.Styles["mender"]
	if st == nil || st.FamilyID != "caster" || st.HP >= m.Styles["pyromancer"].HP || st.Defense >= m.Styles["pyromancer"].Defense {
		t.Fatalf("the healer is a fragile caster: %+v", st)
	}
	if err := ValidateLoadout(m, "mender", m.Loadouts["mender"], nil); err != nil || len(m.Loadouts["mender"]) != 8 {
		t.Fatalf("loadout %v: %v", m.Loadouts["mender"], err)
	}
}

// 癒しの光: the ally nearest the aimed point, capped at max HP; enemies and
// buildings in the circle are never healed.
func TestMendHealsNearestAllyOnly(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	h := fighter(m, 1, 0, "mender", 50, 50)
	a1 := fighter(m, 2, 0, "guardian", 60, 50)
	a2 := fighter(m, 3, 0, "vanguard", 61.6, 50)
	en := fighter(m, 4, 1, "vanguard", 60.3, 50.3)
	bld := &Actor{ID: 5, Team: 0, Kind: KindBuilding, X: 60, Z: 50.5, MaxHP: 3000}
	for _, a := range []*Actor{h, a1, a2, en, bld} {
		e.Add(a)
	}
	a1.HP, a2.HP, en.HP, bld.HP = 400, 400, 400, 1000
	if err := e.Cast(0, h, "mend", Aim{GX: 60.4, GZ: 50}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 1500)
	heal := m.Skills["mend"].Heal
	if hs := healsOn(evs, 2, "mend"); len(hs) != 1 || hs[0].Amount != heal || a1.HP != 400+heal || hs[0].Src != 1 {
		t.Fatalf("nearest ally: %+v, HP %d", hs, a1.HP)
	}
	if a2.HP != 400 || en.HP != 400 || bld.HP != 1000 || len(healsOn(evs, 3, "")) != 0 || len(healsOn(evs, 4, "")) != 0 || len(healsOn(evs, 5, "")) != 0 {
		t.Fatalf("only one ally: a2 %d enemy %d building %d", a2.HP, en.HP, bld.HP)
	}
	// aimed at an enemy standing alone: nothing
	en.X, en.Z = 40, 40
	if err := e.Cast(2000, h, "mend", Aim{GX: 40, GZ: 40}); err != nil {
		t.Fatal(err)
	}
	evs, _ = runTo(e, 60, 3500)
	if en.HP != 400 || len(healsOn(evs, 4, "")) != 0 {
		t.Fatalf("an enemy was healed: %d", en.HP)
	}
	// the cap: 50 short of full takes 50
	a1.HP = a1.MaxHP - 50
	if err := e.Cast(4000, h, "mend", Aim{GX: 60, GZ: 50}); err != nil {
		t.Fatal(err)
	}
	evs, _ = runTo(e, 120, 5500)
	if hs := healsOn(evs, 2, "mend"); len(hs) != 1 || hs[0].Amount != 50 || a1.HP != a1.MaxHP {
		t.Fatalf("cap: %+v HP %d/%d", hs, a1.HP, a1.MaxHP)
	}
}

// Anti-stall 1: heals from other streams within the window shrink a heal
// (×0.7 per other stream, floor 0.25); one stream repeating is not cut.
func TestHealStacksShrink(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	mw := m.Tuning.MassWar
	if mw.HealStackCut != 0.3 || mw.HealFloor != 0.25 || mw.HealWindowMs != 4000 || mw.HealMarkMul != 0.5 {
		t.Fatalf("tuning %+v", mw)
	}
	var hs []*Actor
	for i := range 5 {
		h := fighter(m, uint32(10+i), 0, "mender", 40+float64(i), 50)
		hs = append(hs, h)
		e.Add(h)
	}
	a := fighter(m, 2, 0, "guardian", 50, 60)
	e.Add(a)
	a.MaxHP, a.HP = 5000, 100
	for _, h := range hs {
		if err := e.Cast(0, h, "mend", Aim{GX: 50, GZ: 60}); err != nil {
			t.Fatal(err)
		}
	}
	evs, _ := runTo(e, 0, 1500)
	var got []int
	for _, ev := range healsOn(evs, 2, "mend") {
		got = append(got, ev.Amount)
	}
	heal := float64(m.Skills["mend"].Heal)
	want := []int{int(heal + 0.5), int(heal*0.7 + 0.5), int(heal*0.4 + 0.5), int(heal*0.25 + 0.5), int(heal*0.25 + 0.5)}
	if len(got) != 5 {
		t.Fatalf("heals %v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("stacked heals %v, want %v", got, want)
		}
	}
	// one healer alone, again and again on the same ally: never cut
	m2, e2 := newEngine(t, flatWorld())
	h := fighter(m2, 1, 0, "mender", 40, 50)
	b := fighter(m2, 2, 0, "guardian", 50, 50)
	e2.Add(h)
	e2.Add(b)
	b.MaxHP, b.HP = 5000, 100
	tick := int64(0)
	var evs2 []Event
	for k := range 3 {
		h.Pw = h.MaxPw
		if err := e2.Cast(int64(k)*1000+tick*0, h, "mend", Aim{GX: 50, GZ: 50}); err != nil {
			t.Fatal(k, err)
		}
		var ev []Event
		ev, tick = runTo(e2, tick, int64(k+1)*1000)
		evs2 = append(evs2, ev...)
	}
	for _, ev := range healsOn(evs2, 2, "mend") {
		if ev.Amount != int(heal) {
			t.Fatalf("one stream was cut: %+v", healsOn(evs2, 2, "mend"))
		}
	}
	if len(healsOn(evs2, 2, "mend")) != 3 {
		t.Fatalf("3 casts, %d heals", len(healsOn(evs2, 2, "mend")))
	}
}

// Anti-stall 2: 印 halves a heal and a barrier.
func TestMarkHalvesHealing(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	h := fighter(m, 1, 0, "mender", 40, 50)
	a := fighter(m, 2, 0, "guardian", 50, 50)
	b := fighter(m, 3, 0, "guardian", 50, 40)
	e.Add(h)
	e.Add(a)
	e.Add(b)
	a.HP = 300
	e.ApplyStatus(0, a, "mark", 0)
	e.ApplyStatus(0, b, "mark", 0)
	if err := e.Cast(0, h, "mend", Aim{GX: 50, GZ: 50}); err != nil {
		t.Fatal(err)
	}
	evs, tick := runTo(e, 0, 1500)
	heal := m.Skills["mend"].Heal
	if got := healTotal(evs, 2); got != int(float64(heal)*0.5+0.5) {
		t.Fatalf("marked heal %d, want half of %d", got, heal)
	}
	if err := e.Cast(1500, h, "aegis", Aim{GX: 50, GZ: 40}); err != nil {
		t.Fatal(err)
	}
	runTo(e, tick, 2500)
	st := b.Status("aegis", 2500)
	if st == nil || st.Magnitude != m.Skills["aegis"].Effects[0].Magnitude*0.5 {
		t.Fatalf("marked barrier %+v", st)
	}
}

// 癒しの泉: 6 ticks a second apart on whoever stands inside then.
func TestSpringTicksOnWhoeverInside(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	sk := m.Skills["spring"]
	if sk.ZoneTicks != 6 || sk.ZoneTickMs != 1000 || sk.LandMs != 0 {
		t.Fatalf("spring %+v", sk)
	}
	h := fighter(m, 1, 0, "mender", 40, 50)
	in := fighter(m, 2, 0, "guardian", 50, 50)
	late := fighter(m, 3, 0, "vanguard", 70, 50)
	en := fighter(m, 4, 1, "vanguard", 51, 51)
	for _, a := range []*Actor{h, in, late, en} {
		e.Add(a)
	}
	in.MaxHP, in.HP = 5000, 100
	late.MaxHP, late.HP = 5000, 100
	en.HP = 100
	if err := e.Cast(0, h, "spring", Aim{GX: 50, GZ: 50}); err != nil {
		t.Fatal(err)
	}
	evs, tick := runTo(e, 0, 2700)
	late.X = 51 // walks in before the 3rd tick after the first
	more, _ := runTo(e, tick, 9000)
	evs = append(evs, more...)
	if n := len(healsOn(evs, 2, "spring")); n != 6 || healTotal(evs, 2) != 6*sk.Heal {
		t.Fatalf("inside all along: %d ticks, %d HP", n, healTotal(evs, 2))
	}
	if n := len(healsOn(evs, 3, "spring")); n != 3 {
		t.Fatalf("walked in late: %d ticks, want 3", n)
	}
	if en.HP != 100 || len(healsOn(evs, 4, "")) != 0 {
		t.Fatal("the spring healed an enemy")
	}
	// the caster was free long before the zone ended
	if h.State != Idle {
		t.Fatalf("caster state %v", h.State)
	}
}

// 加護: absorbs damage, ends when empty; a hit it takes whole does not
// stagger.
func TestAegisAbsorbs(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	h := fighter(m, 1, 0, "mender", 40, 50)
	a := fighter(m, 2, 0, "guardian", 50, 50)
	en := fighter(m, 3, 1, "vanguard", 50, 48.5)
	e.Add(h)
	e.Add(a)
	e.Add(en)
	if err := e.Cast(0, h, "aegis", Aim{GX: 50, GZ: 50}); err != nil {
		t.Fatal(err)
	}
	_, tick := runTo(e, 0, 800)
	cap := m.Skills["aegis"].Effects[0].Magnitude
	if st := a.Status("aegis", 800); st == nil || st.Magnitude != cap {
		t.Fatalf("barrier %+v", st)
	}
	// a small blow: the barrier takes it whole, no stagger
	ev, ok := e.ApplyHit(800, en, a, m.Skills["basic_melee"])
	if !ok || ev.Amount != 0 || ev.Absorbed <= 0 || a.HP != a.MaxHP || a.State == Hitstun {
		t.Fatalf("absorbed hit %+v HP %d state %v", ev, a.HP, a.State)
	}
	left := cap - float64(ev.Absorbed)
	// a big one goes through what is left and ends it
	ev2, _ := e.ApplyHit(1800, en, a, m.Skills["heavy_cleave"])
	if ev2.Absorbed != int(left) || ev2.Amount <= 0 || a.HP != a.MaxHP-ev2.Amount || a.Status("aegis", 1800) != nil {
		t.Fatalf("second hit %+v HP %d barrier %+v", ev2, a.HP, a.Status("aegis", 1800))
	}
	_ = tick
}

// 清め: one harmful status per ally, in cleanse_ids order; 印 stays; the
// cleansed status's immunity starts; enemies are not cleansed.
func TestPurifyCleansesOneEach(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	h := fighter(m, 1, 0, "mender", 50, 50)
	a := fighter(m, 2, 0, "guardian", 53, 50)
	b := fighter(m, 3, 0, "guardian", 50, 54)
	en := fighter(m, 4, 1, "vanguard", 47, 50)
	for _, x := range []*Actor{h, a, b, en} {
		e.Add(x)
	}
	for _, x := range []*Actor{a, en} {
		e.ApplyStatus(0, x, "slow", 0.3)
		e.ApplyStatus(0, x, "snare", 0)
		e.ApplyStatus(0, x, "mark", 0)
	}
	e.ApplyStatus(0, b, "mark", 0)
	e.ApplyStatus(0, h, "burn", 20)
	if err := e.Cast(0, h, "purify", Aim{}); err != nil {
		t.Fatal(err)
	}
	runTo(e, 0, 800)
	if a.Status("snare", 800) != nil || a.Status("slow", 800) == nil || a.Status("mark", 800) == nil {
		t.Fatalf("ally: snare first, one status only, mark stays: %v", a.Statuses)
	}
	if e.ApplyStatus(900, a, "snare", 0) {
		t.Fatal("a cleansed snare starts its immunity")
	}
	if b.Status("mark", 800) == nil || h.Status("burn", 800) != nil {
		t.Fatalf("mark cannot be cleansed; the healer cleanses itself: %v %v", b.Statuses, h.Statuses)
	}
	if en.Status("snare", 800) == nil {
		t.Fatal("an enemy was cleansed")
	}
}

// 追い風: allies around move faster; 光の環 pushes enemies.
func TestTailwindAndLightRing(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	h := fighter(m, 1, 0, "mender", 50, 50)
	a := fighter(m, 2, 0, "guardian", 54, 50)
	en := fighter(m, 3, 1, "vanguard", 50, 47.5)
	for _, x := range []*Actor{h, a, en} {
		e.Add(x)
	}
	if err := e.Cast(0, h, "tailwind", Aim{}); err != nil {
		t.Fatal(err)
	}
	_, tick := runTo(e, 0, 1000)
	if mods := e.Mods(a, 800); math.Abs(float64(mods.SpeedMul)-1.25) > 1e-6 {
		t.Fatalf("haste %v", mods.SpeedMul)
	}
	if e.Mods(en, 800).SpeedMul != 1 {
		t.Fatal("an enemy got haste")
	}
	if err := e.Cast(1000, h, "light_ring", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, tick, 2500)
	if len(hitsOn(evs, 3, "light_ring")) != 1 || math.Hypot(en.X-h.X, en.Z-h.Z) < 5 {
		t.Fatalf("light_ring: hits %v, enemy at %.2f m", hitsOn(evs, 3, "light_ring"), math.Hypot(en.X-h.X, en.Z-h.Z))
	}
	if len(hitsOn(evs, 2, "light_ring")) != 0 {
		t.Fatal("light_ring hit an ally")
	}
}

// A dead ally is never healed (no revive).
func TestNoHealOnTheDead(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	h := fighter(m, 1, 0, "mender", 40, 50)
	a := fighter(m, 2, 0, "guardian", 50, 50)
	e.Add(h)
	e.Add(a)
	e.Kill(0, a)
	if err := e.Cast(0, h, "spring", Aim{GX: 50, GZ: 50}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 7000)
	if a.HP != 0 || !a.Dead || len(healsOn(evs, 2, "")) != 0 {
		t.Fatalf("dead ally HP %d", a.HP)
	}
}

// 薬香の煙 (incense_mend, the crafted censer staff): a zone that heals and
// cleanses one status on whoever stands inside, every tick; enemies get
// neither.
func TestIncenseHealsAndCleansesPerTick(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	sk := m.Skills["incense_mend"]
	if sk == nil || !sk.Ally || sk.ZoneTicks != 4 || sk.Cleanse != 1 || sk.RequiresWeapon != "censer_staff" {
		t.Fatalf("incense_mend %+v", sk)
	}
	h := fighter(m, 1, 0, "mender", 40, 50)
	h.Loadout = append(h.Loadout, "incense_mend")
	a := fighter(m, 2, 0, "guardian", 50, 50)
	en := fighter(m, 3, 1, "vanguard", 51, 51)
	for _, x := range []*Actor{h, a, en} {
		e.Add(x)
	}
	a.MaxHP, a.HP = 5000, 100
	en.HP = 100
	for _, x := range []*Actor{a, en} {
		e.ApplyStatus(0, x, "slow", 0.3)
		e.ApplyStatus(0, x, "burn", 20)
	}
	if err := e.Cast(0, h, "incense_mend", Aim{GX: 50, GZ: 50}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 6000)
	if n := len(healsOn(evs, 2, "incense_mend")); n != 4 || healTotal(evs, 2) != 4*sk.Heal {
		t.Fatalf("ally: %d ticks, %d HP", n, healTotal(evs, 2))
	}
	if a.Status("slow", 6000) != nil || a.Status("burn", 6000) != nil {
		t.Fatalf("ally keeps statuses: %v", a.Statuses)
	}
	if len(healsOn(evs, 3, "")) != 0 || en.Status("slow", 6000) == nil {
		t.Fatal("the incense helped an enemy")
	}
}
