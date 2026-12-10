package main

import (
	"math"
	"testing"

	"ryoiki/combat"
	"ryoiki/sim"
)

// rider drives one client's inputs tick by tick.
type rider struct {
	g   *Game
	c   *Client
	seq uint32
	yaw float32
}

func (r *rider) press(btn uint16, slot uint8) {
	r.seq++
	r.c.pushInputs([]sim.InputRec{{Seq: r.seq, Buttons: btn, Yaw: r.yaw, Slot: slot}})
	r.g.step()
}

func (r *rider) hold(btn uint16, ticks int) {
	for i := 0; i < ticks; i++ {
		r.press(btn, 0)
	}
}

func (r *rider) e() *entity { return r.g.ents[r.c.ID] }

// mountUp presses the mount key and waits out the cast.
func (r *rider) mountUp(t *testing.T) {
	t.Helper()
	r.press(sim.BtnMount, 0)
	r.hold(0, int(r.e().horse.num.MountCastMs*int64(r.g.hz)/1000)+1)
	if !r.e().body.Mounted {
		t.Fatalf("not mounted after the cast: horse %+v", r.e().horse)
	}
}

func horseEvs(cp *capture, viewer, id uint32) []string {
	var out []string
	for _, m := range cp.msgs(viewer, "horse") {
		if m["id"] == float64(id) {
			s := m["ev"].(string)
			if w, ok := m["why"].(string); ok {
				s += ":" + w
			}
			out = append(out, s)
		}
	}
	return out
}

func lastHorseEv(cp *capture, viewer, id uint32) string {
	evs := horseEvs(cp, viewer, id)
	if len(evs) == 0 {
		return ""
	}
	return evs[len(evs)-1]
}

// TestMountCast: the mount key starts a cast that roots the player for the
// gear's cast time, then the body is mounted: snapshots carry it, the other
// players hear of it and see the mounted flag, and the horse outruns a
// walker by about speed_mul.
func TestMountCast(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	b := addTestClient(t, g, 1, "vanguard", 150, 60)
	r := &rider{g: g, c: a}
	e := r.e()
	if e.horse == nil || e.actor.HorseHP != g.m.Tuning.Horse.MaxHP || e.horse.set["saddle"] != "saddle_plain" {
		t.Fatalf("horse %+v hp %d", e.horse, e.actor.HorseHP)
	}
	cp.reset()
	r.press(sim.BtnMount, 0)
	if !e.horse.casting() || lastHorseEv(cp, b.ID, a.ID) != "cast" {
		t.Fatalf("no cast: %+v %v", e.horse, horseEvs(cp, b.ID, a.ID))
	}
	// rooted while casting: the walk keys do nothing
	x0, z0 := e.body.X, e.body.Z
	r.hold(sim.BtnFwd, 20)
	if e.body.X != x0 || e.body.Z != z0 || e.body.Mounted {
		t.Fatalf("moved or mounted during the cast: %+v", e.body)
	}
	snaps := tickDgrams(t, cp, a.ID)
	var sawCast bool
	for _, ss := range snaps {
		if ss[0].Self.HorseFlags&sim.HorseCasting != 0 && ss[0].Self.HorseWait > 0 {
			sawCast = true
		}
	}
	if !sawCast {
		t.Fatal("no snapshot with the cast flag")
	}
	r.hold(0, 30) // 1.5 s in all (+ margin)
	if !e.body.Mounted || !e.actor.Mounted || e.horse.casting() || lastHorseEv(cp, b.ID, a.ID) != "on" {
		t.Fatalf("not mounted: %+v %v", e.body, horseEvs(cp, b.ID, a.ID))
	}
	cp.reset()
	g.step()
	g.step()
	var mountedSeen bool
	for _, ss := range tickDgrams(t, cp, b.ID) {
		for _, en := range ss[0].Entities {
			if en.ID == a.ID && en.Flags&sim.EntMounted != 0 {
				mountedSeen = true
			}
		}
	}
	if !mountedSeen {
		t.Fatal("the enemy never saw the mounted flag")
	}
	// 8 s from a standstill against 8 s of walking (the horse speeds up
	// over ~2 s, then runs at speed_mul × walking)
	flat := &sim.World{Size: g.mp.World.Size, Cell: g.mp.World.Size, N: 2, H: make([]float32, 4)}
	world := g.mp.World
	g.mp.World = flat
	defer func() { g.mp.World = world }()
	place(g, a.ID, 50, 20)
	x0, z0 = e.body.X, e.body.Z
	r.yaw = math.Pi
	r.hold(sim.BtnFwd, 240)
	ride := math.Hypot(float64(e.body.X-x0), float64(e.body.Z-z0))
	walk := g.m.WalkSpeedMps() * 8
	if !(ride > walk*1.45 && ride < walk*1.8) {
		t.Fatalf("rode %.1f m in 8 s (walking: %.1f m)", ride, walk)
	}
}

// TestMountRefusedInCombat: no mount within combat_lock_ms of a direct hit
// taken or a skill cast; a hit cuts a running cast off.
func TestMountRefusedInCombat(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	b := addTestClient(t, g, 1, "vanguard", 121.5, 60)
	r := &rider{g: g, c: a}
	hitA := func() {
		g.eng.ApplyHit(g.nowMs, g.ents[b.ID].actor, r.e().actor, g.m.Skills["basic_melee"])
		g.step()
	}
	hitA()
	r.hold(0, 10) // the hitstun is over, the combat lock is not
	r.press(sim.BtnMount, 0)
	if r.e().horse.casting() || lastHorseEv(cp, a.ID, a.ID) != "fail:combat" {
		t.Fatalf("mounted in combat: %v", horseEvs(cp, a.ID, a.ID))
	}
	r.hold(0, int(g.m.Tuning.Horse.CombatLockMs/1000*30))
	r.press(sim.BtnMount, 0)
	if !r.e().horse.casting() {
		t.Fatalf("no cast after the lock: %v", horseEvs(cp, a.ID, a.ID))
	}
	// a hit cuts the cast off
	hitA()
	if r.e().horse.casting() || lastHorseEv(cp, a.ID, a.ID) != "cancel:hit" {
		t.Fatalf("cast survived a hit: %v", horseEvs(cp, a.ID, a.ID))
	}
	// attacking starts the lock too
	r.hold(0, 160)
	r.press(sim.BtnCast, slotOf(a, "basic_melee"))
	r.hold(0, 30)
	r.press(sim.BtnMount, 0)
	if lastHorseEv(cp, a.ID, a.ID) != "fail:combat" {
		t.Fatalf("mounted after attacking: %v", horseEvs(cp, a.ID, a.ID))
	}
}

// TestHorseFalls: hits on a rider hurt the horse, not the rider; the hit
// that empties it throws the rider off (Down) and the horse cannot be
// summoned again until the cooldown ends; it heals meanwhile and comes back.
func TestHorseFalls(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	b := addTestClient(t, g, 1, "vanguard", 121.5, 60)
	r := &rider{g: g, c: a}
	r.mountUp(t)
	e, foe := r.e(), g.ents[b.ID].actor
	hp, max := e.actor.HP, e.horse.num.MaxHP
	g.eng.ApplyHit(g.nowMs, foe, e.actor, g.m.Skills["basic_melee"])
	g.step()
	if e.actor.HP != hp || e.actor.HorseHP >= max || !e.body.Mounted {
		t.Fatalf("hit on the rider: hp %d horse %d mounted %v", e.actor.HP, e.actor.HorseHP, e.body.Mounted)
	}
	var hm map[string]any
	for _, m := range cp.msgs(b.ID, "hit") {
		if m["dst"] == float64(a.ID) {
			hm = m
		}
	}
	if hm == nil || hm["horse"] != true {
		t.Fatalf("hit message %v", hm)
	}
	// the falling hit
	e.actor.HorseHP = 1
	r.hold(0, 10)
	g.eng.ApplyHit(g.nowMs, foe, e.actor, g.m.Skills["basic_melee"])
	g.step()
	if e.body.Mounted || e.actor.State != combat.Down || e.actor.HP != hp || lastHorseEv(cp, b.ID, a.ID) != "down" {
		t.Fatalf("fall: mounted %v state %v hp %d evs %v", e.body.Mounted, e.actor.State, e.actor.HP, horseEvs(cp, b.ID, a.ID))
	}
	if e.horse.falls != 1 {
		t.Fatalf("falls %d", e.horse.falls)
	}
	// down: refused until the cooldown ends (the combat lock ends first)
	cool := g.m.Tuning.Horse.FallCooldownMs
	r.hold(0, int(g.m.Tuning.Horse.CombatLockMs*30/1000)+5)
	r.press(sim.BtnMount, 0)
	if lastHorseEv(cp, a.ID, a.ID) != "fail:down" {
		t.Fatalf("summoned a fallen horse: %v", horseEvs(cp, a.ID, a.ID))
	}
	mid := e.actor.HorseHP
	r.hold(0, int(cool*30/1000))
	if e.actor.HorseHP <= mid || e.actor.HorseHP < max*9/10 {
		t.Fatalf("no regen while down: %d -> %d of %d", mid, e.actor.HorseHP, max)
	}
	r.mountUp(t)
}

// TestRiderCannotAttack: a skill press while mounted gets off and casts
// nothing; casts are refused for dismount_cast_lock_ms, then work. Mining
// (crouch), a second mount press, death and building get off too.
func TestRiderCannotAttack(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	b := addTestClient(t, g, 1, "vanguard", 150, 60)
	r := &rider{g: g, c: a}
	r.mountUp(t)
	cp.reset()
	slot := slotOf(a, "basic_melee")
	r.press(sim.BtnCast, slot)
	if r.e().body.Mounted || cp.count(b.ID, "cast") != 0 || cp.last(a.ID, "castFail")["reason"] != "mounted" {
		t.Fatalf("cast while mounted: mounted %v casts %d fail %v", r.e().body.Mounted, cp.count(b.ID, "cast"), cp.last(a.ID, "castFail"))
	}
	r.press(0, 0)
	r.press(sim.BtnCast, slot)
	if cp.count(a.ID, "cast") != 0 || cp.last(a.ID, "castFail")["reason"] != "dismount" {
		t.Fatalf("cast right after getting off: %v", cp.last(a.ID, "castFail"))
	}
	r.hold(0, 15)
	r.press(sim.BtnCast, slot)
	if cp.count(a.ID, "cast") != 1 {
		t.Fatalf("no cast after the lock: %v", cp.last(a.ID, "castFail"))
	}
	// the other ways off
	for _, c := range []struct {
		name string
		off  func()
	}{
		{"mount key", func() { r.press(sim.BtnMount, 0) }},
		{"crouch", func() { r.press(sim.BtnCrouch, 0) }},
		{"death", func() { g.eng.Kill(g.nowMs, r.e().actor); g.step() }},
	} {
		r.hold(0, 200) // out of the combat lock
		if r.e().actor.Dead {
			stepUntil(t, g, 40*30, func() bool { return !r.e().actor.Dead })
			r.hold(0, 200)
		}
		r.mountUp(t)
		c.off()
		if r.e().body.Mounted || r.e().actor.Mounted {
			t.Errorf("%s: still mounted", c.name)
		}
	}
}

// TestHorseGearFromTicket: the ticket's gear sets the horse's numbers (an
// unknown id falls back to the slot's starter); the welcome and the player
// message carry them.
func TestHorseGearFromTicket(t *testing.T) {
	g, _ := newTestGame(t)
	h := g.newHorse(map[string]string{"saddle": "saddle_light", "barding": "barding_iron", "shoes": "nope"})
	if h.set["shoes"] != "shoes_plain" || h.num.MaxHP != int(math.Round(500*0.9*1.45)) || h.num.MountCastMs != 1005 {
		t.Fatalf("%+v", h)
	}
	if math.Abs(float64(h.ride.Speed)-0.95) > 1e-6 || math.Abs(float64(h.ride.Accel)-0.85) > 1e-6 {
		t.Fatalf("ride %+v", h.ride)
	}
	w := g.horseWelcome(map[string]string{"reins": "reins_quick"})
	if w == nil || w.Set["reins"] != "reins_quick" || w.RideAccel != 1.2 || w.MaxHP != 500 {
		t.Fatalf("welcome %+v", w)
	}
}
