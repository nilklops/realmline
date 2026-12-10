package combat

import (
	"errors"
	"math"
	"reflect"
	"testing"

	"ryoiki/data"
)

// summonEngine is newEngine on a flat 100 m world with the war_5 summon
// skills registered.
func summonEngine(t *testing.T) (*data.Master, *data.Rules, *Engine) {
	t.Helper()
	m, e := newEngine(t, flatWorld())
	r, err := m.Rules("war_5")
	if err != nil {
		t.Fatal(err)
	}
	e.SummonSkills = r.SummonSkills()
	return m, r, e
}

// summonForm is the Form the server builds for summon id.
func summonForm(t *testing.T, r *data.Rules, id string) Form {
	t.Helper()
	s, ok := r.Summon(id)
	if !ok {
		t.Fatalf("no summon %q", id)
	}
	return Form{Kind: KindSummon, Summon: id, Loadout: append([]string(nil), s.Skills...),
		HP: s.HP, MaxHP: s.HP, Pw: s.Pw, MaxPw: s.Pw,
		HitRadius: s.HitRadius, HitHeight: s.HitHeight, SpeedMul: s.SpeedMul}
}

// summonActor is a registered-shape actor already in summon form at (x, 0, z).
func summonActor(t *testing.T, r *data.Rules, id uint32, team uint8, summon string, x, z float64) *Actor {
	t.Helper()
	f := summonForm(t, r, summon)
	return &Actor{ID: id, Team: team, Kind: f.Kind, Summon: f.Summon, Loadout: f.Loadout,
		HP: f.HP, MaxHP: f.MaxHP, Pw: f.Pw, MaxPw: f.MaxPw,
		HitRadius: f.HitRadius, HitHeight: f.HitHeight, SpeedMul: f.SpeedMul, X: x, Z: z}
}

func TestSummonTargetMultipliers(t *testing.T) {
	m, r, e := summonEngine(t)
	beast := summonActor(t, r, 1, 0, "siege_beast", 50, 50)
	bld := &Actor{ID: 2, Team: 1, Kind: KindBuilding, MaxHP: 5000, X: 52, Z: 50}
	gua := infantry(m, 3, 1, "guardian")
	spirit := summonActor(t, r, 4, 1, "war_spirit", 50, 52)
	for _, a := range []*Actor{beast, bld, gua, spirit} {
		e.Add(a)
	}
	sk := e.SkillDef("cannon")
	if sk == nil {
		t.Fatal("SkillDef(cannon) = nil")
	}
	def := float64(m.Styles["guardian"].Defense)
	for _, c := range []struct {
		dst  *Actor
		want int
	}{
		{bld, Damage(540, 100, 100, 1, 1)},
		{gua, Damage(540, 100, def, 1, 0.06)},
		{spirit, Damage(540, 100, 100, 1, 0.1)},
	} {
		ev, ok := e.ApplyHit(0, beast, c.dst, sk)
		if !ok || ev.Kind != EvHit || ev.Amount != c.want {
			t.Errorf("cannon on %d: %+v ok=%v, want %d", c.dst.ID, ev, ok, c.want)
		}
	}
	if Damage(540, 100, 100, 1, 1) != 540 || Damage(540, 100, 100, 1, 0.1) != 54 {
		t.Fatal("expected 540 / 54")
	}
}

func TestInfantrySkillOnSummon(t *testing.T) {
	m, r, e := summonEngine(t)
	a := infantry(m, 1, 0, "vanguard")
	spirit := summonActor(t, r, 2, 1, "war_spirit", 0, 0)
	e.Add(a)
	e.Add(spirit)
	sk := m.Skills["basic_melee"]
	if sk.TargetMultipliers["summon"] != 0.5 {
		t.Fatalf("basic_melee summon multiplier = %v", sk.TargetMultipliers["summon"])
	}
	atk, _ := a.atkDef(0)
	want := Damage(100, atk, 100, 1, 0.5)
	ev, ok := e.ApplyHit(0, a, spirit, sk)
	if !ok || ev.Amount != want {
		t.Fatalf("basic_melee on summon: %+v, want %d", ev, want)
	}
	// The affinity table has a value for line vs "" only if the summon
	// were treated as infantry; make sure none was applied even with one set.
	m.Affinity[[2]string{"line", ""}] = 2
	ev, ok = e.ApplyHit(1000, a, spirit, sk)
	if !ok || ev.Amount != want {
		t.Fatalf("affinity applied to summon: %+v, want %d", ev, want)
	}
}

func TestSummonNoHitstun(t *testing.T) {
	m, r, e := summonEngine(t)
	a := infantry(m, 1, 0, "vanguard")
	spirit := summonActor(t, r, 2, 1, "war_spirit", 0, 0)
	foe := infantry(m, 3, 1, "vanguard")
	for _, x := range []*Actor{a, spirit, foe} {
		e.Add(x)
	}
	sk := m.Skills["basic_melee"]
	if _, ok := e.ApplyHit(0, a, spirit, sk); !ok {
		t.Fatal("hit refused")
	}
	if spirit.State != Idle {
		t.Fatalf("summon state %v after hit, want Idle", spirit.State)
	}
	if _, ok := e.ApplyHit(0, a, foe, sk); !ok {
		t.Fatal("hit refused")
	}
	if foe.State != Hitstun || foe.StateUntilMs != int64(m.Config.NormalHitstunMS) {
		t.Fatalf("infantry state %v until %d, want Hitstun", foe.State, foe.StateUntilMs)
	}
}

func TestSummonSpeedMul(t *testing.T) {
	m, r, e := summonEngine(t)
	cav := summonActor(t, r, 1, 0, "cavalier", 0, 0)
	inf := infantry(m, 2, 0, "vanguard")
	e.Add(cav)
	e.Add(inf)
	// master speed_multiplier 2.35 is relative to config's 5 m/s; with the
	// tuned walk speed the multiplier shrinks so the cavalier keeps 11.75 m/s.
	cavMul := 2.35 * float64(m.Config.MovementSpeedMps) / m.WalkSpeedMps()
	if cav.SpeedMul != cavMul {
		t.Fatalf("cavalier SpeedMul = %v, want %v", cav.SpeedMul, cavMul)
	}
	if got := e.Mods(cav, 0).SpeedMul; math.Abs(float64(got)-cavMul) > 1e-6 {
		t.Fatalf("Mods.SpeedMul = %v, want %v", got, cavMul)
	}
	if got := float64(e.Mods(cav, 0).SpeedMul * e.params.Speed); math.Abs(got-2.35*5) > 1e-4 {
		t.Fatalf("cavalier absolute speed %v m/s, want 11.75", got)
	}
	if !e.ApplyStatus(0, cav, "slow", 0.3) {
		t.Fatal("slow refused")
	}
	if got := e.Mods(cav, 0).SpeedMul; math.Abs(float64(got)-cavMul*0.7) > 1e-6 {
		t.Fatalf("slowed Mods.SpeedMul = %v, want %v", got, cavMul*0.7)
	}
	if got := e.Mods(inf, 0).SpeedMul; got != 1 {
		t.Fatalf("infantry Mods.SpeedMul = %v, want 1", got)
	}
}

func TestSummonCastsOwnSkills(t *testing.T) {
	_, r, e := summonEngine(t)
	beast := summonActor(t, r, 1, 0, "siege_beast", 10, 50)
	bld := &Actor{ID: 2, Team: 1, Kind: KindBuilding, MaxHP: 5000, X: 49, Z: 50}
	e.Add(beast)
	e.Add(bld)

	if err := e.Cast(0, beast, "basic_melee", Aim{}); !errors.Is(err, ErrNotEquipped) {
		t.Fatalf("basic_melee on siege beast: %v, want ErrNotEquipped", err)
	}
	if err := e.Cast(0, beast, "cannon", Aim{GX: 49.2, GZ: 50}); !errors.Is(err, ErrRange) {
		t.Fatalf("cannon at 39.2 m: %v, want ErrRange", err)
	}
	if err := e.Cast(0, beast, "cannon", Aim{GX: 49, GZ: 50}); err != nil {
		t.Fatalf("cannon at 39.0 m: %v", err)
	}
	evs, _ := runTo(e, 0, 6000)
	if n := countKind(evs, EvProjSpawn); n != 2 {
		t.Fatalf("%d shells, want 2", n)
	}
	h := hitsOn(evs, 2, "cannon")
	if len(h) != 2 {
		t.Fatalf("cannon hits on building: %+v, want 2", h)
	}
	for _, ev := range h {
		if ev.Amount != 540 {
			t.Errorf("shell damage %d, want 540", ev.Amount)
		}
	}
	if d := h[1].AtMs - h[0].AtMs; d < 350-34 || d > 350+34 {
		t.Fatalf("shells %d ms apart, want 350", d)
	}
	if bld.HP != 5000-1080 {
		t.Fatalf("building HP %d", bld.HP)
	}
}

func TestSetFormSwapsAndClears(t *testing.T) {
	m, r, e := summonEngine(t)
	a := fighter(m, 1, 0, "vanguard", 50, 50)
	foe := fighter(m, 2, 1, "vanguard", 50, 48)
	e.Add(a)
	e.Add(foe)
	if !e.ApplyStatus(0, a, "poison", 10) || !e.ApplyStatus(0, a, "slow", 0.3) || !e.ApplyStatus(0, a, "snare", 0) {
		t.Fatal("status refused")
	}
	e.endStatus(0, a, "snare") // snare immunity starts
	e.Tick(0)
	if e.ApplyStatus(0, a, "snare", 0) {
		t.Fatal("snare immunity missing before SetForm")
	}
	a.HP, a.Pw = 1234, 77
	if err := e.Cast(10, a, "basic_melee", Aim{}); err != nil {
		t.Fatal(err)
	}
	if a.State != Startup {
		t.Fatalf("state %v, want Startup", a.State)
	}
	inf := a.Form()
	pw := a.Pw

	sf := summonForm(t, r, "siege_beast")
	e.SetForm(20, a, sf)
	evs := e.Tick(20)
	off := map[string]bool{}
	for _, ev := range evs {
		if ev.Kind == EvStatusOff && ev.Dst == a.ID {
			off[ev.Status] = true
		}
	}
	if !off["poison"] || !off["slow"] || len(off) != 2 {
		t.Fatalf("EvStatusOff %v, want poison and slow", off)
	}
	if len(a.Statuses) != 0 {
		t.Fatalf("statuses left: %v", a.Statuses)
	}
	if a.State != Idle || a.Kind != KindSummon || a.Summon != "siege_beast" || a.Style != nil ||
		a.HP != sf.HP || a.MaxHP != sf.MaxHP || a.Pw != sf.Pw || a.HitRadius != 1.8 || a.SpeedMul != sf.SpeedMul {
		t.Fatalf("summon form not applied: %+v", a)
	}
	if !reflect.DeepEqual(a.Form(), sf) {
		t.Fatalf("Form() = %+v, want %+v", a.Form(), sf)
	}
	if !e.ApplyStatus(20, a, "snare", 0) {
		t.Fatal("snare immunity survived SetForm")
	}
	evs, _ = runTo(e, 1, 3000)
	if len(hitsOn(evs, 2, "basic_melee")) != 0 {
		t.Fatal("cancelled cast still hit")
	}

	// The returned Form owns its Loadout.
	got := a.Form()
	got.Loadout[0] = "x"
	if a.Loadout[0] == "x" {
		t.Fatal("Form shares Loadout")
	}

	e.SetForm(3000, a, inf)
	if !reflect.DeepEqual(a.Form(), inf) || a.HP != 1234 || a.Pw != pw || a.Style != m.Styles["vanguard"] || a.Kind != KindInfantry {
		t.Fatalf("restore: %+v, want %+v", a.Form(), inf)
	}

	// A dead actor stays dead at HP 0; Respawn uses the new MaxHP.
	e.kill(4000, a)
	e.SetForm(4000, a, sf)
	if !a.Dead || a.HP != 0 || a.State != Dead || a.MaxHP != sf.MaxHP || a.Kind != KindSummon {
		t.Fatalf("dead SetForm: %+v", a)
	}
	e.Respawn(5000, a)
	if a.Dead || a.HP != sf.MaxHP {
		t.Fatalf("respawn HP %d, want %d", a.HP, sf.MaxHP)
	}
}

func TestSummonHitCylinder(t *testing.T) {
	m, r, e := summonEngine(t)
	rg := fighter(m, 1, 0, "ranger", 10, 50)
	beast := summonActor(t, r, 2, 1, "siege_beast", 30, 52) // 2.0 m off the line
	inf := fighter(m, 3, 1, "vanguard", 25, 52)
	e.Add(rg)
	e.Add(beast)
	e.Add(inf)
	if err := e.Cast(0, rg, "piercing_arrow", Aim{Yaw: -math.Pi / 2}); err != nil {
		t.Fatal(err)
	}
	evs, _ := runTo(e, 0, 2000)
	if len(hitsOn(evs, 2, "piercing_arrow")) != 1 {
		t.Fatal("line missed the siege beast's 1.8 m cylinder")
	}
	if len(hitsOn(evs, 3, "piercing_arrow")) != 0 {
		t.Fatal("line hit infantry 2.0 m off the line")
	}
}

// kindsFrom returns the events of kind k from src (channel/unsummon events).
func kindsFrom(evs []Event, k EventKind, src uint32) []Event {
	var out []Event
	for _, ev := range evs {
		if ev.Kind == k && ev.Src == src {
			out = append(out, ev)
		}
	}
	return out
}

func statusOn(evs []Event, dst uint32, id string) []Event {
	var out []Event
	for _, ev := range evs {
		if ev.Kind == EvStatusOn && ev.Dst == dst && ev.Status == id {
			out = append(out, ev)
		}
	}
	return out
}

func TestStateNumbering(t *testing.T) {
	if Dead != 9 || Unsummon != 10 || Unsummon.String() != "Unsummon" {
		t.Fatalf("Dead=%d Unsummon=%d %q", Dead, Unsummon, Unsummon.String())
	}
}

func TestSummonResistBlocks(t *testing.T) {
	m, r, e := summonEngine(t)
	want := []string{"stun", "snare", "knockdown", "chill"}
	if !reflect.DeepEqual(m.Tuning.SummonResistBlocks, want) {
		t.Fatalf("summon_resist_blocks = %v, want %v", m.Tuning.SummonResistBlocks, want)
	}
	cav := summonActor(t, r, 1, 0, "cavalier", 50, 50)
	e.Add(cav)
	e.Tick(0)
	if err := e.Cast(0, cav, "resist", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs := e.Tick(450)
	on := statusOn(evs, 1, "summon_resist")
	if len(on) != 1 || on[0].AtMs != 450 {
		t.Fatalf("summon_resist on: %+v", on)
	}
	for _, id := range want {
		if e.ApplyStatus(1000, cav, id, 0) {
			t.Errorf("%s landed through summon_resist", id)
		}
	}
	if len(cav.immune) != 0 {
		t.Fatalf("refused statuses started immunity: %v", cav.immune)
	}
	for _, ev := range e.Tick(1000) {
		if ev.Kind == EvStatusOn || ev.Kind == EvStatusOff {
			t.Fatalf("event for a refused status: %+v", ev)
		}
	}
	for _, id := range []string{"slow", "mark"} {
		if !e.ApplyStatus(1000, cav, id, 0.3) {
			t.Errorf("%s refused under summon_resist", id)
		}
	}
	if e.ApplyStatus(450+5999, cav, "snare", 0) {
		t.Fatal("snare landed 5999 ms after summon_resist")
	}
	e.Tick(450 + 6000)
	if !e.ApplyStatus(450+6000, cav, "snare", 0) {
		t.Fatal("snare refused after summon_resist ended")
	}
}

func TestSummonStatusHitsLand(t *testing.T) {
	m, r, e := summonEngine(t)
	a := infantry(m, 1, 0, "vanguard")
	c1 := summonActor(t, r, 2, 1, "cavalier", 0, 0)
	c2 := summonActor(t, r, 3, 1, "cavalier", 0, 0)
	for _, x := range []*Actor{a, c1, c2} {
		e.Add(x)
	}
	if _, ok := e.ApplyHit(0, a, c1, m.Skills["shield_strike"]); !ok {
		t.Fatal("shield_strike refused")
	}
	if c1.Status("stun", 0) == nil || c1.State != Stun {
		t.Fatalf("stun on summon: state %v statuses %v", c1.State, c1.Statuses)
	}
	if _, ok := e.ApplyHit(0, a, c2, m.Skills["leg_cut"]); !ok {
		t.Fatal("leg_cut refused")
	}
	if c2.Status("knockdown", 0) == nil || c2.State != Down {
		t.Fatalf("knockdown on summon: state %v statuses %v", c2.State, c2.Statuses)
	}
}

// auraSetup: a war spirit (id 1) at (50, 50) with Pw 100 and enemy infantry
// at 6 m (id 2) and 9 m (id 3).
func auraSetup(t *testing.T) (*data.Master, *Engine, *Actor, *Actor, *Actor) {
	t.Helper()
	m, r, e := summonEngine(t)
	ws := summonActor(t, r, 1, 0, "war_spirit", 50, 50)
	near := fighter(m, 2, 1, "vanguard", 56, 50)
	far := fighter(m, 3, 1, "vanguard", 59, 50)
	for _, x := range []*Actor{ws, near, far} {
		e.Add(x)
	}
	return m, e, ws, near, far
}

func TestDarkAuraChannel(t *testing.T) {
	m, e, ws, near, far := auraSetup(t)
	sk := e.SkillDef("dark_aura")
	if sk == nil || sk.ChannelDrainPw != 9 || sk.ChannelTickMs != 3000 || m.Config.PWRegenIntervalMS != 3000 {
		t.Fatalf("dark_aura / regen data changed: %+v", sk)
	}
	// Cast at 2550 so the first hit (and every channel tick) falls on a regen time.
	e.Tick(2550)
	if err := e.Cast(2550, ws, "dark_aura", Aim{}); err != nil {
		t.Fatal(err)
	}
	if ws.Pw != 90 {
		t.Fatalf("Pw %d after cast, want 90", ws.Pw)
	}
	evs := e.Tick(3000)
	if len(statusOn(evs, near.ID, "slow")) != 1 || len(statusOn(evs, far.ID, "slow")) != 0 {
		t.Fatalf("first hit slow: %+v", evs)
	}
	if on := kindsFrom(evs, EvChannelOn, ws.ID); len(on) != 1 || on[0].Skill != "dark_aura" || on[0].AtMs != 3000 {
		t.Fatalf("EvChannelOn: %+v", on)
	}
	if ws.Pw != 90 {
		t.Fatalf("Pw %d at first hit, want 90", ws.Pw)
	}
	evs = e.Tick(6000)
	if ws.Pw != 81 {
		t.Fatalf("Pw %d after first channel tick, want 81", ws.Pw)
	}
	if len(hitsOn(evs, near.ID, "dark_aura")) != 1 || len(hitsOn(evs, far.ID, "dark_aura")) != 0 {
		t.Fatalf("channel tick hits: %+v", evs)
	}
	if on := statusOn(evs, near.ID, "slow"); len(on) != 1 || !on[0].Refresh {
		t.Fatalf("slow should be renewed by the channel tick (stronger, equal magnitude): %+v", on)
	}
	e.Tick(9000)
	if ws.Pw != 72 {
		t.Fatalf("Pw %d after second channel tick, want 72", ws.Pw)
	}
	if err := e.Cast(9500, ws, "dark_aura", Aim{}); !errors.Is(err, ErrChannelEnd) {
		t.Fatalf("re-press: %v, want ErrChannelEnd", err)
	}
	if ws.Pw != 72 {
		t.Fatalf("re-press spent Pw: %d", ws.Pw)
	}
	evs = e.Tick(9500)
	if off := kindsFrom(evs, EvChannelOff, ws.ID); len(off) != 1 || off[0].Skill != "dark_aura" {
		t.Fatalf("EvChannelOff: %+v", off)
	}
	evs = e.Tick(12000)
	if ws.Pw != 88 || len(hitsOn(evs, near.ID, "dark_aura")) != 0 {
		t.Fatalf("after channel: Pw %d (want 88), evs %+v", ws.Pw, evs)
	}

	// Pressing again stops the channel even at Pw 0 (checked before Pw).
	if err := e.Cast(12000, ws, "dark_aura", Aim{}); err != nil {
		t.Fatal(err)
	}
	evs = e.Tick(12450)
	if len(kindsFrom(evs, EvChannelOn, ws.ID)) != 1 {
		t.Fatal("second channel did not start")
	}
	ws.Pw = 0
	if err := e.Cast(12500, ws, "dark_aura", Aim{}); !errors.Is(err, ErrChannelEnd) {
		t.Fatalf("re-press at Pw 0: %v, want ErrChannelEnd", err)
	}
	evs = e.Tick(12500)
	if len(kindsFrom(evs, EvChannelOff, ws.ID)) != 1 {
		t.Fatal("no EvChannelOff at Pw 0")
	}
	evs = e.Tick(20000)
	if len(hitsOn(evs, near.ID, "dark_aura")) != 0 || len(kindsFrom(evs, EvChannelOff, ws.ID)) != 0 {
		t.Fatalf("stopped channel still ticks: %+v", evs)
	}
}

func TestDarkAuraEndsOnLowPwAndDeath(t *testing.T) {
	_, e, ws, near, _ := auraSetup(t)
	e.Tick(0)
	if err := e.Cast(0, ws, "dark_aura", Aim{}); err != nil {
		t.Fatal(err)
	}
	e.Tick(450)
	ws.Pw = 8
	evs := e.Tick(3450)
	if len(kindsFrom(evs, EvChannelOff, ws.ID)) != 1 || ws.Pw != 8 || len(hitsOn(evs, near.ID, "dark_aura")) != 0 {
		t.Fatalf("low Pw: Pw %d, evs %+v", ws.Pw, evs)
	}

	_, e, ws, near, _ = auraSetup(t)
	e.Tick(0)
	if err := e.Cast(0, ws, "dark_aura", Aim{}); err != nil {
		t.Fatal(err)
	}
	e.Tick(450)
	e.kill(1000, ws)
	evs = e.Tick(1000)
	if len(kindsFrom(evs, EvChannelOff, ws.ID)) != 1 {
		t.Fatalf("death: no EvChannelOff: %+v", evs)
	}
	evs = e.Tick(10000)
	if len(hitsOn(evs, near.ID, "dark_aura")) != 0 || len(kindsFrom(evs, EvChannelOff, ws.ID)) != 0 {
		t.Fatalf("dead channel still ticks: %+v", evs)
	}
}

func TestDarkAuraEndsOnSetFormAndUnsummon(t *testing.T) {
	m, e, ws, near, _ := auraSetup(t)
	e.Tick(0)
	if err := e.Cast(0, ws, "dark_aura", Aim{}); err != nil {
		t.Fatal(err)
	}
	e.Tick(450)
	inf := Form{Kind: KindInfantry, Style: m.Styles["vanguard"], Loadout: m.Loadouts["vanguard"],
		HP: 1000, MaxHP: 1000, Pw: 50, MaxPw: 100}
	e.SetForm(1000, ws, inf)
	evs := e.Tick(1000)
	if len(kindsFrom(evs, EvChannelOff, ws.ID)) != 1 {
		t.Fatalf("SetForm: no EvChannelOff: %+v", evs)
	}
	evs = e.Tick(3450)
	if len(hitsOn(evs, near.ID, "dark_aura")) != 0 || ws.Pw != 66 {
		t.Fatalf("after SetForm: Pw %d (want 66 = 50 + regen), evs %+v", ws.Pw, evs)
	}

	_, e, ws, near, _ = auraSetup(t)
	e.Tick(0)
	if err := e.Cast(0, ws, "dark_aura", Aim{}); err != nil {
		t.Fatal(err)
	}
	e.Tick(1350) // Recovery ends: Idle, channel running
	if ws.State != Idle {
		t.Fatalf("state %v, want Idle", ws.State)
	}
	if !e.StartUnsummon(1400, ws) {
		t.Fatal("StartUnsummon refused")
	}
	evs = e.Tick(1400)
	if len(kindsFrom(evs, EvChannelOff, ws.ID)) != 1 {
		t.Fatalf("StartUnsummon: no EvChannelOff: %+v", evs)
	}
	evs = e.Tick(3450)
	if len(hitsOn(evs, near.ID, "dark_aura")) != 0 {
		t.Fatal("channel ticked after StartUnsummon")
	}
}

func TestDarkAuraKeepsWhileCasting(t *testing.T) {
	_, e, ws, near, _ := auraSetup(t)
	e.Tick(0)
	if err := e.Cast(0, ws, "dark_aura", Aim{}); err != nil {
		t.Fatal(err)
	}
	e.Tick(1350)
	if err := e.Cast(1400, ws, "sickle", Aim{}); err != nil {
		t.Fatal(err)
	}
	if ws.Pw != 72 {
		t.Fatalf("Pw %d after sickle, want 72", ws.Pw)
	}
	if !e.ApplyStatus(1500, ws, "stun", 0) {
		t.Fatal("stun refused")
	}
	evs := e.Tick(3450)
	if len(kindsFrom(evs, EvChannelOff, ws.ID)) != 0 || len(hitsOn(evs, near.ID, "dark_aura")) != 1 || ws.Pw != 63 {
		t.Fatalf("channel during sickle/stun: Pw %d, evs %+v", ws.Pw, evs)
	}
}

func TestUnsummonWindup(t *testing.T) {
	m, r, e := summonEngine(t)
	cav := summonActor(t, r, 1, 0, "cavalier", 50, 50)
	foe := fighter(m, 2, 1, "vanguard", 50, 40)
	e.Add(cav)
	e.Add(foe)
	e.Tick(0)
	if e.StartUnsummon(0, foe) {
		t.Fatal("StartUnsummon on infantry")
	}
	if m.Config.SummonCancelMS != 1000 {
		t.Fatalf("summon_cancel_ms = %d", m.Config.SummonCancelMS)
	}
	if !e.StartUnsummon(100, cav) {
		t.Fatal("StartUnsummon refused")
	}
	if cav.State != Unsummon || cav.StateUntilMs != 1100 {
		t.Fatalf("state %v until %d", cav.State, cav.StateUntilMs)
	}
	if md := e.Mods(cav, 100); !md.Rooted || !md.NoStep {
		t.Fatalf("Mods during unsummon: %+v", md)
	}
	if err := e.Cast(200, cav, "lance_jab", Aim{}); !errors.Is(err, ErrState) {
		t.Fatalf("cast during unsummon: %v", err)
	}
	if evs := e.Tick(1099); len(kindsFrom(evs, EvUnsummoned, cav.ID)) != 0 {
		t.Fatal("EvUnsummoned early")
	}
	evs := e.Tick(1100)
	if u := kindsFrom(evs, EvUnsummoned, cav.ID); len(u) != 1 || u[0].AtMs != 1100 {
		t.Fatalf("EvUnsummoned: %+v", u)
	}
	if cav.State != Idle {
		t.Fatalf("state %v after unsummon, want Idle", cav.State)
	}
	if evs := e.Tick(5000); len(kindsFrom(evs, EvUnsummoned, cav.ID)) != 0 {
		t.Fatal("second EvUnsummoned")
	}

	// Not while casting.
	if err := e.Cast(5000, cav, "lance_jab", Aim{}); err != nil {
		t.Fatal(err)
	}
	if e.StartUnsummon(5100, cav) || cav.State != Startup {
		t.Fatalf("StartUnsummon in Startup: state %v", cav.State)
	}
	e.Tick(7000)

	// Stun and knockdown land but do not interrupt the wind-up.
	for _, id := range []string{"stun", "knockdown"} {
		_, r, e := summonEngine(t)
		cav := summonActor(t, r, 1, 0, "cavalier", 50, 50)
		e.Add(cav)
		e.Tick(0)
		if !e.StartUnsummon(0, cav) {
			t.Fatal("StartUnsummon refused")
		}
		if !e.ApplyStatus(200, cav, id, 0) {
			t.Fatalf("%s refused during unsummon", id)
		}
		if cav.State != Unsummon {
			t.Fatalf("%s overrode Unsummon: %v", id, cav.State)
		}
		evs := e.Tick(1000)
		if len(kindsFrom(evs, EvUnsummoned, cav.ID)) != 1 {
			t.Fatalf("%s: no EvUnsummoned at 1000: %+v", id, evs)
		}
	}

	// Death during the wind-up: no EvUnsummoned.
	_, r, e = summonEngine(t)
	cav = summonActor(t, r, 1, 0, "cavalier", 50, 50)
	e.Add(cav)
	e.Tick(0)
	if !e.StartUnsummon(0, cav) {
		t.Fatal("StartUnsummon refused")
	}
	e.kill(500, cav)
	if evs := e.Tick(3000); len(kindsFrom(evs, EvUnsummoned, cav.ID)) != 0 {
		t.Fatal("EvUnsummoned after death")
	}
}
