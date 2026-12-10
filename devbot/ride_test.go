package devbot

import (
	"math"
	"testing"

	"ryoiki/sim"
)

// TestRideDecisions (M14): a bot walking toward a far goal, quiet and on
// the ground, presses the mount key once and stands through the cast;
// mounted, it keeps riding toward a far goal and gets off near the goal,
// near an enemy, or when it wants to cast (the cast press is held back a
// tick); it does not mount when hurt lately, with an enemy close, with
// the horse down, or with riding switched off.
func TestRideDecisions(t *testing.T) {
	d := newDriver(t, 0, 0, 100, 100)
	b := d.b
	br := b.br
	b.horseHP, b.horseMax = 500, 500
	b.cfg.Path = PathGrid // the decisions alone (rideGovern's navmesh rays: TestRideGovern)
	br.ticks = 1000
	walk := func(goalM float64, press bool) (sim.InputRec, bool) {
		br.ticks++
		br.nav.have, br.nav.walkTick = true, br.ticks
		br.nav.goal = [2]float64{b.pos[0], b.pos[2] - goalM}
		in := sim.InputRec{Buttons: sim.BtnFwd}
		br.rideTick(&in, &press)
		return in, press
	}
	mountKey := func(in sim.InputRec) bool { return in.Buttons&sim.BtnMount != 0 }

	// near goal: walks on foot
	if in, _ := walk(40, false); mountKey(in) {
		t.Fatal("mounted for a 40 m walk")
	}
	in, _ := walk(150, false)
	if !mountKey(in) || in.Buttons&sim.BtnFwd != 0 || b.stats.Ride.Mounts != 1 {
		t.Fatalf("far goal: buttons %b, mounts %d", in.Buttons, b.stats.Ride.Mounts)
	}
	// the cast runs: no key, no walk
	b.horseFlags = sim.HorseCasting
	for i := 0; i < 5; i++ {
		if in, _ := walk(150, false); mountKey(in) || in.Buttons&sim.BtnFwd != 0 {
			t.Fatalf("during the cast: %b", in.Buttons)
		}
	}
	b.horseFlags, b.mounted, b.rideV = 0, true, 11
	for i := 0; i < 5; i++ {
		if in, _ := walk(150, false); mountKey(in) || in.Buttons&sim.BtnFwd == 0 {
			t.Fatalf("riding to a far goal: %b", in.Buttons)
		}
	}
	if b.stats.Ride.Mounted != 1 || b.stats.Ride.Ticks != 5 {
		t.Fatalf("ride stats %+v", b.stats.Ride)
	}
	// near the goal: get off
	if in, _ := walk(20, false); !mountKey(in) || b.stats.Ride.Offs != 1 {
		t.Fatalf("near the goal: %b offs %d", in.Buttons, b.stats.Ride.Offs)
	}
	// wants to cast: the press is held back, the key gets off
	walk(150, false) // key up
	if in, press := walk(150, true); !mountKey(in) || press {
		t.Fatalf("cast while riding: %b press %v", in.Buttons, press)
	}
	walk(150, false)
	// an enemy close: get off
	b.ents[900] = &entity{id: 900, team: 1, kind: KindInfantry, x: b.pos[0] + 30, z: b.pos[2], hp: 100, maxHP: 100}
	if in, _ := walk(150, false); !mountKey(in) {
		t.Fatalf("enemy at 30 m: still riding %b", in.Buttons)
	}
	walk(150, false)
	// on foot again: no mount with the enemy close, hurt lately, horse down, or NoRide
	b.mounted, b.rideV = false, 0
	br.mountTry = 0
	for i := 0; i < 200; i++ {
		if in, _ := walk(150, false); mountKey(in) {
			t.Fatalf("mounted with an enemy at 30 m")
		}
	}
	delete(b.ents, 900)
	b.hp--
	for i := 0; i < 100; i++ {
		if in, _ := walk(150, false); mountKey(in) {
			t.Fatal("mounted right after a hit")
		}
	}
	b.horseFlags = sim.HorseDown
	for i := 0; i < 200; i++ {
		if in, _ := walk(150, false); mountKey(in) {
			t.Fatal("mounted a fallen horse")
		}
	}
	if b.stats.Ride.Falls != 1 {
		t.Fatalf("falls %d", b.stats.Ride.Falls)
	}
	b.horseFlags = 0
	b.cfg.NoRide = true
	for i := 0; i < 100; i++ {
		if in, _ := walk(150, false); mountKey(in) {
			t.Fatal("NoRide mounted")
		}
	}
	b.cfg.NoRide = false
	if in, _ := walk(150, false); !mountKey(in) {
		t.Fatal("never mounted again")
	}
}

// TestRideGovern (M14 fix): a bot galloping at the plateau's cliff of the
// switchback brakes in time (the look-ahead grows with the speed) and never
// rides off it; held at the edge with nowhere to go it gives the ride up
// (gets off). The same gallop with room to stop is left alone.
func TestRideGovern(t *testing.T) {
	mp := switchback(t)
	east := float32(-math.Pi / 2) // yaw: the move is (-sin, -cos)
	ride := func(x float64) (*driver, func() (sim.InputRec, bool)) {
		d := newDriverOn(t, mp, x, 30)
		if d.p.RideBrake <= 0 {
			t.Fatal("no ride params")
		}
		d.body.Mount(east)
		d.body.RideV = d.p.Speed * d.p.RideSpeedMul
		br := d.b.br
		br.ticks = 100
		if br.meshVersion() == nil {
			t.Fatal("no navmesh")
		}
		return d, func() (sim.InputRec, bool) {
			br.ticks++
			d.b.mounted, d.b.rideV, d.b.rideYaw = true, d.body.RideV, d.body.RideYaw
			in := sim.InputRec{Yaw: east, Buttons: sim.BtnFwd}
			off := br.rideGovern(&in)
			sim.Step(&d.body, sim.Input{Buttons: in.Buttons, Yaw: in.Yaw}, mp.World, sim.NormalMods, d.p)
			d.sync()
			return in, off
		}
	}
	// 40 m of plateau... the cliff is at x = 18: from x = 2 at a gallop the
	// first tick keeps the keys (16 m is room enough to stop)
	if _, tick := ride(-20); true {
		if in, _ := tick(); in.Buttons&sim.BtnFwd == 0 {
			t.Fatal("braked with 38 m of plateau ahead")
		}
	}
	d, tick := ride(4)
	gaveUp := false
	for i := 0; i < 240 && !gaveUp; i++ {
		var in sim.InputRec
		in, gaveUp = tick()
		if testing.Verbose() {
			t.Logf("%d x %.2f y %.2f v %.2f btn %b", i, d.body.X, d.body.Y, d.body.RideV, in.Buttons)
		}
		if d.body.Y < 11 || d.body.X > 18.5 {
			t.Fatalf("tick %d: rode off the plateau at x %.2f y %.2f v %.2f", i, d.body.X, d.body.Y, d.body.RideV)
		}
	}
	if !gaveUp {
		t.Fatalf("held at the cliff, never gave the ride up (x %.2f v %.2f)", d.body.X, d.body.RideV)
	}
	if d.b.stats.Ride.Brakes == 0 || d.b.stats.Ride.Blocked != 1 {
		t.Fatalf("stats %+v", d.b.stats.Ride)
	}
}
