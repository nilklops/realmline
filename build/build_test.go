package build

import (
	"errors"
	"math"
	"testing"

	"ryoiki/combat"
	"ryoiki/data"
	"ryoiki/econ"
	"ryoiki/mapdata"
	"ryoiki/sim"
	"ryoiki/war"
)

const (
	mapSize = 250.0
	ground  = 10.0
)

var (
	baseA = mapdata.Vec2{X: 40, Z: 125}
	baseB = mapdata.Vec2{X: 210, Z: 125}
)

func loadRules(t *testing.T) (*data.Master, *data.Rules) {
	t.Helper()
	m, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.Rules("war_5")
	if err != nil {
		t.Fatal(err)
	}
	return m, r
}

// synthMap: 250 m, flat ground at 10 m except two ramps along +X:
// 21° over x 100–140, z 20–60 and 19° over x 100–140, z 70–110.
// Every cell is Playable/Territory; Buildable except cells i,j in 180..190.
func synthMap() *mapdata.Map {
	n := mapdata.Grid + 1
	cell := mapSize / mapdata.Grid
	h := make([]float32, n*n)
	for j := 0; j < n; j++ {
		for i := 0; i < n; i++ {
			x, z := float64(i)*cell, float64(j)*cell
			y := ground
			if x >= 100 && x <= 140 {
				switch {
				case z >= 20 && z <= 60:
					y += (x - 100) * math.Tan(21*math.Pi/180)
				case z >= 70 && z <= 110:
					y += (x - 100) * math.Tan(19*math.Pi/180)
				}
			}
			h[j*n+i] = float32(y)
		}
	}
	w := &sim.World{Size: float32(mapSize), Cell: float32(cell), N: n, H: h}
	full := func() mapdata.Bitset {
		b := mapdata.NewBitset()
		for i := range b {
			b[i] = ^uint64(0)
		}
		return b
	}
	bld := mapdata.NewBitset()
	for j := 0; j < mapdata.Grid; j++ {
		for i := 0; i < mapdata.Grid; i++ {
			if !(i >= 180 && i <= 190 && j >= 180 && j <= 190) {
				bld.Set(i, j)
			}
		}
	}
	return &mapdata.Map{World: w, Size: mapSize, Cell: cell,
		Masks: mapdata.Masks{Playable: full(), Territory: full(), Buildable: bld, Water: mapdata.NewBitset(), Spawn: mapdata.NewBitset()},
		Bases: [2]mapdata.Vec2{baseA, baseB}}
}

type fixture struct {
	m    *data.Master
	r    *data.Rules
	mp   *mapdata.Map
	war  *war.War
	eng  *combat.Engine
	led  *econ.Ledger
	site *Site
	tick int64
	evs  []Event
}

func (f *fixture) now() int64 { return f.tick * 1000 / 30 }

// step runs one server tick: combat, war, then the site.
func (f *fixture) step() {
	f.tick++
	now := f.now()
	f.eng.Tick(now)
	f.war.Tick(now, [2]int64{})
	f.evs = append(f.evs, f.site.Tick(now)...)
}

// runTo steps until nowMs >= ms (the tick that processes events due at ms).
func (f *fixture) runTo(ms int64) {
	for f.now() < ms {
		f.step()
	}
}

// runBefore steps while the next tick's nowMs is still < ms.
func (f *fixture) runBefore(ms int64) {
	for (f.tick+1)*1000/30 < ms {
		f.step()
	}
}

func newFixture(t *testing.T, active bool) *fixture {
	t.Helper()
	m, r := loadRules(t)
	mp := synthMap()
	w := war.NewWar(r, mp)
	eng := combat.NewEngine(m)
	eng.World = mp.World
	led, err := econ.New(r, nil, [2]econ.Vec3{{X: baseA.X, Y: ground, Z: baseA.Z}, {X: baseB.X, Y: ground, Z: baseB.Z}})
	if err != nil {
		t.Fatal(err)
	}
	s, err := NewSite(r, mp, w, eng, led)
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{m: m, r: r, mp: mp, war: w, eng: eng, led: led, site: s}
	if active {
		w.SetPlayers(5, 5)
		for i := 0; i < 30*70 && w.Phase != war.Active; i++ {
			f.step()
		}
		if w.Phase != war.Active {
			t.Fatal("war did not start")
		}
	}
	return f
}

// player stands 4 m south of (x, z) on the ground.
func (f *fixture) player(id uint32, team int, held int, x, z float64) *econ.Player {
	p := &econ.Player{ID: id, Team: team, Alive: true, Held: held}
	f.move(p, x, z)
	return p
}

func (f *fixture) move(p *econ.Player, x, z float64) {
	p.X, p.Z = x, z+4
	p.Y = float64(f.mp.World.HeightAt(float32(p.X), float32(p.Z)))
}

// kill destroys a building through combat (a fixed hit from an enemy).
func (f *fixture) kill(b *Building) {
	enemy := &combat.Actor{ID: 999, Team: uint8(1 - b.Team), Kind: combat.KindDummy}
	if _, ok := f.eng.ApplyTowerHit(f.now(), enemy, b.Actor, 1<<30); !ok {
		panic("kill refused")
	}
}

func count(evs []Event, k EventKind, id uint32) int {
	n := 0
	for _, e := range evs {
		if e.Kind == k && (id == 0 || e.Building == id) {
			n++
		}
	}
	return n
}

func TestSameTickOverlap(t *testing.T) {
	f := newFixture(t, true)
	now := f.now()
	p1 := f.player(1, 0, 50, 40, 110)
	p2 := f.player(2, 0, 50, 42, 110)
	b1, err := f.site.Place(now, "r1", p1, "territory_tower", 40, 110, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.site.Place(now, "r1", p2, "territory_tower", 43, 110, 0); !errors.Is(err, ErrOccupied) {
		t.Fatalf("second overlapping tower: %v, want ErrOccupied", err)
	}
	if p1.Held != 40 || p2.Held != 50 {
		t.Fatalf("held %d / %d, want 40 / 50", p1.Held, p2.Held)
	}
	// Closer than min_spacing_m (gap 0.9 m) is occupied too; a 1.5 m gap is fine.
	f.move(p2, 46.9, 110)
	if _, err := f.site.Place(now, "r2", p2, "territory_tower", 46.9, 110, 0); !errors.Is(err, ErrOccupied) {
		t.Fatalf("0.9 m gap: %v", err)
	}
	f.move(p2, 47.5, 110)
	if _, err := f.site.Place(now, "r3", p2, "territory_tower", 47.5, 110, 0); err != nil {
		t.Fatalf("1.5 m gap: %v", err)
	}
	// request_id replay: same building, no second charge.
	again, err := f.site.Place(now, "r1", p1, "territory_tower", 40, 110, 0)
	if err != nil || again != b1 || p1.Held != 40 {
		t.Fatalf("replay: %v %v held %d", again, err, p1.Held)
	}
	// A replayed failure stays a failure.
	if _, err := f.site.Place(now, "r1", p2, "territory_tower", 43, 110, 0); !errors.Is(err, ErrOccupied) {
		t.Fatalf("replayed failure: %v", err)
	}
	if _, err := f.site.Place(now, "", p2, "territory_tower", 60, 140, 0); !errors.Is(err, econ.ErrRequestID) {
		t.Fatalf("empty request id: %v", err)
	}
}

func TestPlacementRules(t *testing.T) {
	f := newFixture(t, true)
	now := f.now()
	try := func(name string, want error, p *econ.Player, typ string, x, z float64, rot int) {
		t.Helper()
		held := p.Held
		_, err := f.site.Place(now, name, p, typ, x, z, rot)
		if !errors.Is(err, want) {
			t.Fatalf("%s: %v, want %v", name, err, want)
		}
		if want != nil && p.Held != held {
			t.Fatalf("%s: held %d -> %d on a rejection", name, held, p.Held)
		}
	}
	// 5.1 m away (flat ground): ErrRange; 5.0 m: fine.
	p := &econ.Player{ID: 1, Team: 0, Alive: true, Held: 50, X: 60, Y: ground, Z: 140}
	try("range", ErrRange, p, "territory_tower", 60, 145.1, 0)
	try("nan", ErrRange, p, "territory_tower", math.NaN(), 140, 0)
	try("range-ok", nil, p, "territory_tower", 60, 145, 0)
	// Outside Buildable (cells 180..190 ≈ 175.8–186.5 m).
	try("mask", ErrMask, f.player(2, 0, 50, 181, 181), "scaffold", 181, 181, 0)
	// Half outside the map.
	try("edge", ErrMask, f.player(3, 0, 50, 1, 120), "scaffold", 1, 120, 0)
	// 21° ramp: ErrSlope; 19°: fine (scaffold, rule "any").
	try("slope21", ErrSlope, f.player(4, 0, 50, 120, 40), "scaffold", 120, 40, 0)
	try("slope19", nil, f.player(5, 0, 50, 120, 90), "scaffold", 120, 90, 0)
	// own_exclusive inside the enemy base circle: ErrRule.
	try("rule", ErrRule, f.player(6, 0, 50, 210, 110), "territory_tower", 210, 110, 0)
	// Fifth territory tower of the team (one already at (60,145)): ErrCap.
	q := f.player(7, 0, 100, 0, 0)
	for k, x := range []float64{25, 35, 45} {
		f.move(q, x, 110)
		try("tower"+string(rune('a'+k)), nil, q, "territory_tower", x, 110, 0)
	}
	f.move(q, 25, 140)
	try("cap", ErrCap, q, "territory_tower", 25, 140, 0)
	// Second scaffold of one player: ErrPerPlayer.
	s := f.player(8, 0, 0, 60, 160)
	try("scaffold1", nil, s, "scaffold", 60, 160, 1)
	s.X = 62.5
	try("scaffold2", ErrPerPlayer, s, "scaffold", 65, 160, 0)
	// Not enough crystals.
	try("funds", ErrFunds, f.player(9, 0, 5, 40, 135), "frontier_tower", 40, 135, 0)
	// Unknown / disabled / P1-excluded type, bad rotation.
	try("type", ErrRule, f.player(10, 0, 50, 40, 135), "jammer", 40, 135, 0)
	try("rot", ErrRule, f.player(12, 0, 50, 40, 135), "frontier_tower", 40, 135, 4)
	dead := f.player(13, 0, 50, 40, 135)
	dead.Alive = false
	try("dead", ErrDead, dead, "frontier_tower", 40, 135, 0)
	// Rotation swaps the wall's 10×2 footprint: rot 1 is 2 wide along X.
	wp := f.player(14, 0, 50, 20, 135)
	b, err := f.site.Place(now, "wall", wp, "wall", 20, 135, 1)
	if err != nil {
		t.Fatal(err)
	}
	if b.Box.Max[0]-b.Box.Min[0] != 2 || b.Box.Max[2]-b.Box.Min[2] != 10 {
		t.Fatalf("rotated wall box %+v", b.Box)
	}
}

func TestPhaseGate(t *testing.T) {
	f := newFixture(t, false) // Queue
	p := f.player(1, 0, 50, 40, 110)
	if _, err := f.site.Place(f.now(), "q", p, "territory_tower", 40, 110, 0); !errors.Is(err, ErrPhase) {
		t.Fatalf("Queue: %v, want ErrPhase", err)
	}
	if p.Held != 50 {
		t.Fatal("charged in Queue")
	}
	f.war.SetPlayers(5, 5)
	f.step()
	if f.war.Phase != war.Preparation {
		t.Fatalf("phase %v", f.war.Phase)
	}
	if _, err := f.site.Place(f.now(), "p", p, "territory_tower", 40, 110, 0); !errors.Is(err, ErrPhase) {
		t.Fatalf("Preparation: %v, want ErrPhase", err)
	}
	for f.war.Phase != war.Active {
		f.step()
	}
	if _, err := f.site.Place(f.now(), "a", p, "territory_tower", 40, 110, 0); err != nil {
		t.Fatalf("Active: %v", err)
	}
}

func TestWar5Stats(t *testing.T) {
	f := newFixture(t, true)
	now := f.now()
	p := f.player(1, 0, 50, 40, 110)
	b, err := f.site.Place(now, "t", p, "territory_tower", 40, 110, 0)
	if err != nil {
		t.Fatal(err)
	}
	if p.Held != 40 || b.MaxHP != 6500 || b.HP != 6500 || b.Actor.HP != 6500 || b.DoneAtMs != now+15000 || b.Done {
		t.Fatalf("held %d building %+v", p.Held, b)
	}
	if b.Actor.Kind != combat.KindBuilding || f.eng.Actor(b.ID) != b.Actor {
		t.Fatal("building is not a combat actor")
	}
	f.runBefore(now + 15000)
	if b.Done {
		t.Fatal("done before 15000 ms")
	}
	f.step()
	if !b.Done || f.now() < b.DoneAtMs || f.now()-b.DoneAtMs >= 34 {
		t.Fatalf("done %v at %d (due %d)", b.Done, f.now(), b.DoneAtMs)
	}
	if count(f.evs, EvComplete, b.ID) != 1 || count(f.evs, EvPlaced, b.ID) != 1 {
		t.Fatal("events")
	}
	// Box in the world only once done.
	found := false
	for _, bx := range f.mp.World.Boxes {
		found = found || bx.ID == b.ID
	}
	if !found || count(f.evs, EvBoxesChanged, 0) == 0 {
		t.Fatal("completed box not in World.Boxes")
	}
}

func TestIncompleteNoLoss(t *testing.T) {
	f := newFixture(t, true)
	p := f.player(1, 0, 50, 40, 110)
	b, err := f.site.Place(f.now(), "a", p, "territory_tower", 40, 110, 0)
	if err != nil {
		t.Fatal(err)
	}
	f.runTo(f.now() + 5000)
	f.kill(b)
	f.step()
	if f.site.Building(b.ID) != nil || f.eng.Actor(b.ID) != nil || count(f.evs, EvDestroyed, b.ID) != 1 {
		t.Fatal("incomplete tower not removed")
	}
	if f.war.Lost[0].Building != 0 {
		t.Fatalf("incomplete tower cost %d milli", f.war.Lost[0].Building)
	}
	// Rebuild (no refund: 40 -> 30), complete, destroy: 375 display units.
	b2, err := f.site.Place(f.now(), "b", p, "territory_tower", 40, 110, 0)
	if err != nil || p.Held != 30 {
		t.Fatalf("rebuild: %v held %d", err, p.Held)
	}
	f.runTo(b2.DoneAtMs)
	if !b2.Done {
		t.Fatal("not done")
	}
	f.kill(b2)
	f.step()
	if f.war.Lost[0].Building != 375000 {
		t.Fatalf("building loss %d milli, want 375000", f.war.Lost[0].Building)
	}
	for _, e := range f.evs {
		if e.Kind == EvDestroyed && e.Building == b2.ID && (e.Amount != 375000 || e.Src != 999) {
			t.Fatalf("destroyed event %+v", e)
		}
	}
	f.step() // the war applies pending losses on its tick
	l := f.war.Lost[0]
	if want := f.war.Full() - l.Territory - l.Death - l.Building; f.war.Gauge[0] != want {
		t.Fatalf("gauge %d want %d", f.war.Gauge[0], want)
	}
	for _, bx := range f.mp.World.Boxes {
		if bx.ID == b2.ID {
			t.Fatal("destroyed box still in the world")
		}
	}
}

func TestTerritoryOnComplete(t *testing.T) {
	f := newFixture(t, true)
	a0, b0 := f.war.Terr.Area()
	p := f.player(1, 0, 50, 60, 125)
	b, err := f.site.Place(f.now(), "a", p, "territory_tower", 60, 125, 0)
	if err != nil {
		t.Fatal(err)
	}
	if want := 1.25 * mapSize / 8; math.Abs(b.Radius-want) > 1e-9 {
		t.Fatalf("radius %v want %v", b.Radius, want)
	}
	f.runBefore(b.DoneAtMs)
	if a, _ := f.war.Terr.Area(); a != a0 {
		t.Fatal("territory before completion")
	}
	f.step()
	a1, b1 := f.war.Terr.Area()
	if !(a1 > a0) || b1 != b0 || count(f.evs, EvTerritoryChanged, b.ID) != 1 {
		t.Fatalf("area %v -> %v (B %v -> %v)", a0, a1, b0, b1)
	}
	if own, _ := f.war.Terr.Owner(60+35, 125); !own {
		t.Fatal("tower circle does not reach 35 m")
	}
	f.kill(b)
	f.step()
	if a, bb := f.war.Terr.Area(); a != a0 || bb != b0 || count(f.evs, EvTerritoryChanged, b.ID) != 2 {
		t.Fatalf("after destruction area %v,%v want %v,%v", a, bb, a0, b0)
	}
	// A new war clears the site.
	b3, err := f.site.Place(f.now(), "c", p, "territory_tower", 60, 125, 0)
	if err != nil {
		t.Fatal(err)
	}
	f.runTo(b3.DoneAtMs)
	f.war.SetPlayers(0, 0)
	for f.war.Phase != war.Queue {
		f.step()
	}
	f.step()
	if len(f.site.Buildings()) != 0 || f.eng.Actor(b3.ID) != nil || len(f.mp.World.Boxes) != 0 || count(f.evs, EvRemoved, b3.ID) != 1 {
		t.Fatal("site not cleared after the war")
	}
}

func TestGuardTower(t *testing.T) {
	f := newFixture(t, true)
	p := f.player(1, 0, 50, 40, 100)
	g, err := f.site.Place(f.now(), "g", p, "guard_tower", 40, 100, 0)
	if err != nil {
		t.Fatal(err)
	}
	enemy := func(id uint32, x, z float64) *combat.Actor {
		a := &combat.Actor{ID: id, Team: 1, Kind: combat.KindInfantry, Style: f.m.Styles["vanguard"], X: x, Y: ground, Z: z}
		f.eng.Add(a)
		return a
	}
	in := enemy(101, 52, 100)       // exactly 12 m
	out := enemy(102, 40, 100+12.1) // 12.1 m
	hid := enemy(103, 45, 100)      // 5 m but stealthed
	f.runTo(g.DoneAtMs)
	if !g.Done {
		t.Fatal("guard tower not done")
	}
	if !f.eng.ApplyStatus(f.now(), hid, "stealth", 0) {
		t.Fatal("stealth")
	}
	full := in.MaxHP
	shot1 := g.DoneAtMs + int64(f.m.Config.GuardTowerIntervalMS)
	f.runTo(shot1 - 200)
	if !f.eng.ApplyStatus(f.now(), in, "snare", 0) {
		t.Fatal("snare")
	}
	f.runBefore(shot1)
	if in.HP != full {
		t.Fatal("shot early")
	}
	f.step()
	f.step() // the hit is reported by the next combat Tick
	if in.HP != full-60 {
		t.Fatalf("HP %d after the first shot, want %d", in.HP, full-60)
	}
	if in.Status("snare", f.now()) == nil {
		t.Fatal("tower shot broke snare")
	}
	if in.State == combat.Hitstun {
		t.Fatal("tower shot caused hitstun")
	}
	f.runBefore(shot1 + 10000)
	if in.HP != full-60 {
		t.Fatal("shot between intervals")
	}
	f.step()
	if in.HP != full-120 {
		t.Fatalf("HP %d after the second shot", in.HP)
	}
	if out.HP != out.MaxHP || hid.HP != hid.MaxHP {
		t.Fatalf("shot out of range (%d) or stealthed (%d)", out.HP, hid.HP)
	}
	// Overlap window: a hit 50 ms before the third shot makes it miss.
	shot3 := shot1 + 20000
	f.runTo(shot3 - 50)
	src := &combat.Actor{ID: 998, Team: 0, Kind: combat.KindDummy}
	f.eng.ApplyTowerHit(f.now(), src, in, 1)
	f.runTo(shot3)
	var last Event
	for _, e := range f.evs {
		if e.Kind == EvTowerShot {
			last = e
		}
	}
	if last.Dst != in.ID || last.Hit || in.HP != full-121 {
		t.Fatalf("third shot %+v HP %d", last, in.HP)
	}
	// With the 12 m target gone, only the 12.1 m and the stealthed enemy
	// remain: the fourth shot finds nobody.
	in.X = 100
	shots := count(f.evs, EvTowerShot, g.ID)
	f.runTo(shot1 + 30000)
	f.step()
	if count(f.evs, EvTowerShot, g.ID) != shots || out.HP != out.MaxHP || hid.HP != hid.MaxHP {
		t.Fatalf("fourth shot fired at an invalid target (out %d, hidden %d)", out.HP, hid.HP)
	}
}

func TestScaffoldStandable(t *testing.T) {
	f := newFixture(t, true)
	p := f.player(1, 0, 0, 80, 125)
	b, err := f.site.Place(f.now(), "s", p, "scaffold", 80, 125, 0)
	if err != nil {
		t.Fatal(err)
	}
	params, err := f.m.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	walk := func() (onTop bool) {
		body := sim.Body{X: 80, Y: ground, Z: 129, OnGround: true}
		in := sim.Input{Buttons: sim.BtnFwd | sim.BtnJump} // yaw 0 faces -Z
		for i := 0; i < 60; i++ {
			sim.Step(&body, in, f.mp.World, sim.NormalMods, params)
			if body.OnGround && math.Abs(float64(body.Y)-float64(b.Box.Max[1])) < 1e-4 {
				return true
			}
		}
		return false
	}
	if walk() {
		t.Fatal("stood on the scaffold before it was built")
	}
	f.runTo(b.DoneAtMs)
	if top := float64(b.Box.Max[1]) - ground; top != f.m.Tuning.BuildingHeights["scaffold"] && math.Abs(top-f.m.Tuning.BuildingHeights["scaffold"]) > 1e-5 {
		t.Fatalf("scaffold top %v above ground", top)
	}
	if !walk() {
		t.Fatal("cannot stand on the completed scaffold")
	}
}

func TestWallBlocks(t *testing.T) {
	f := newFixture(t, true)
	p := f.player(1, 0, 50, 60, 125)
	b, err := f.site.Place(f.now(), "w", p, "wall", 60, 125, 0) // 10 m along X, 2 m deep
	if err != nil {
		t.Fatal(err)
	}
	f.runTo(b.DoneAtMs)
	params, _ := f.m.SimParams()
	body := sim.Body{X: 60, Y: ground, Z: 129, OnGround: true}
	in := sim.Input{Buttons: sim.BtnFwd | sim.BtnJump}
	for i := 0; i < 300; i++ {
		sim.Step(&body, in, f.mp.World, sim.NormalMods, params)
		if body.Z < float32(b.Box.Max[2]) {
			t.Fatalf("crossed the wall at tick %d: %+v", i, body)
		}
	}
}

func TestDisplaceOnComplete(t *testing.T) {
	f := newFixture(t, true)
	// A prop right beside the tower's +X face blocks the nearest exit.
	f.mp.Props = []mapdata.Prop{{ID: mapdata.PropIDBase, Kind: "rock", Min: [3]float32{43.2, 0, 100}, Max: [3]float32{46, 20, 120}}}
	f.mp.World.SetBoxes(f.mp.BoxesWith(nil))
	p := f.player(1, 0, 50, 40, 110)
	tw, err := f.site.Place(f.now(), "t", p, "territory_tower", 40, 110, 0) // box x 37–43, z 107–113
	if err != nil {
		t.Fatal(err)
	}
	me := &combat.Actor{ID: 1, Team: 0, Kind: combat.KindInfantry, Style: f.m.Styles["vanguard"], X: 41, Y: ground, Z: 110}
	f.eng.Add(me)
	pw := f.player(2, 0, 50, 60, 125)
	wl, err := f.site.Place(f.now(), "w", pw, "wall", 60, 125, 0) // box x 55–65, z 124–126
	if err != nil {
		t.Fatal(err)
	}
	foe := &combat.Actor{ID: 2, Team: 1, Kind: combat.KindInfantry, Style: f.m.Styles["vanguard"], X: 60, Y: ground, Z: 125.5}
	f.eng.Add(foe)
	f.runTo(wl.DoneAtMs)
	if !tw.Done || !wl.Done {
		t.Fatal("not done")
	}
	r := f.m.Tuning.CapsuleRadius
	got := map[uint32][3]float64{}
	for _, e := range f.evs {
		if e.Kind == EvDisplaced {
			got[e.Dst] = e.Pos
		}
	}
	// +X is blocked by the prop; −Z and +Z tie at 1+r+skin: −Z wins.
	if pos, ok := got[1]; !ok || math.Abs(pos[2]-(107-r-displaceSkin)) > 1e-9 || pos[0] != 41 || pos[1] != ground {
		t.Fatalf("player in the tower: %v %v", pos, ok)
	}
	if pos, ok := got[2]; !ok || math.Abs(pos[2]-(126+r+displaceSkin)) > 1e-9 || pos[0] != 60 {
		t.Fatalf("enemy in the wall: %v %v", pos, ok)
	}
	for _, a := range []*combat.Actor{me, foe} {
		if f.site.blocked(a.X, a.Y, a.Z, r, f.m.Tuning.CapsuleHeight) {
			t.Fatalf("actor %d still inside a box at %v,%v,%v", a.ID, a.X, a.Y, a.Z)
		}
	}
	// The displaced enemy now cannot walk through the wall (yaw 0 = −Z).
	params, _ := f.m.SimParams()
	body := sim.Body{X: float32(foe.X), Y: float32(foe.Y), Z: float32(foe.Z), OnGround: true}
	for i := 0; i < 300; i++ {
		sim.Step(&body, sim.Input{Buttons: sim.BtnFwd | sim.BtnJump}, f.mp.World, sim.NormalMods, params)
		if body.Z < wl.Box.Max[2] {
			t.Fatalf("walked into the wall at tick %d", i)
		}
	}
}

func TestGuardTowerUphillAndLOS(t *testing.T) {
	f := newFixture(t, true)
	// Make the foot of the 19° ramp team A territory.
	f.war.Terr.SetCircle(0, 4242, 97, 90, 15)
	// A tall prop between (40,100) and an enemy 12 m south of it.
	f.mp.Props = []mapdata.Prop{{ID: mapdata.PropIDBase, Kind: "rock", Min: [3]float32{30, 0, 106}, Max: [3]float32{50, 30, 107}}}
	f.mp.World.SetBoxes(f.mp.BoxesWith(nil))
	p := f.player(1, 0, 50, 97, 90)
	up, err := f.site.Place(f.now(), "g1", p, "guard_tower", 97, 90, 0) // flat footprint at the ramp foot
	if err != nil {
		t.Fatal(err)
	}
	q := f.player(2, 0, 50, 40, 100)
	walled, err := f.site.Place(f.now(), "g2", q, "guard_tower", 40, 100, 0)
	if err != nil {
		t.Fatal(err)
	}
	gy := float64(f.mp.World.HeightAt(108, 90)) // 11 m east, up the ramp: ≈2.75 m above the tower base
	hill := &combat.Actor{ID: 101, Team: 1, Kind: combat.KindInfantry, Style: f.m.Styles["vanguard"], X: 108, Y: gy, Z: 90}
	hid := &combat.Actor{ID: 102, Team: 1, Kind: combat.KindInfantry, Style: f.m.Styles["vanguard"], X: 40, Y: ground, Z: 112}
	f.eng.Add(hill)
	f.eng.Add(hid)
	if gy-up.Y <= f.m.Tuning.HitVerticalReachM {
		t.Fatalf("test setup: uphill enemy only %v m above the tower base", gy-up.Y)
	}
	f.runTo(walled.DoneAtMs + int64(f.m.Config.GuardTowerIntervalMS))
	f.step()
	if hill.HP != hill.MaxHP-60 {
		t.Fatalf("uphill enemy HP %d, want %d", hill.HP, hill.MaxHP-60)
	}
	if hid.HP != hid.MaxHP || count(f.evs, EvTowerShot, walled.ID) != 0 {
		t.Fatal("tower shot through the prop")
	}
}

// finish runs the site until b is complete.
func (f *fixture) finish(t *testing.T, b *Building) {
	t.Helper()
	f.runTo(b.DoneAtMs + 100)
	if !b.Done {
		t.Fatal("building did not complete")
	}
}

func TestSiegeFoundryPlacement(t *testing.T) {
	f := newFixture(t, true)
	now := f.now()
	// Contested ground (the enemy holds a circle over our base edge): ErrRule.
	f.war.Terr.SetCircle(1, 7777, 60, 100, 10)
	q := f.player(2, 0, 50, 60, 100)
	if _, err := f.site.Place(now, "b", q, "siege_foundry", 60, 100, 0); !errors.Is(err, ErrRule) {
		t.Fatalf("contested: %v, want ErrRule", err)
	}
	// A spot only we control, inside our base: placed, 13 crystals paid (20 x 0.65).
	p := f.player(1, 0, 50, 40, 135)
	b, err := f.site.Place(now, "a", p, "siege_foundry", 40, 135, 0)
	if err != nil {
		t.Fatal(err)
	}
	if p.Held != 37 {
		t.Fatalf("held %d, want 37 (cost 13)", p.Held)
	}
	// A second one: ErrCap (cap 1) with the first standing.
	r := f.player(3, 0, 50, 40, 150)
	if _, err := f.site.Place(now, "c", r, "siege_foundry", 40, 150, 0); !errors.Is(err, ErrCap) {
		t.Fatalf("second: %v, want ErrCap", err)
	}
	// Destroyed after completion: placeable again.
	f.finish(t, b)
	f.kill(b)
	f.step()
	if f.site.Building(b.ID) != nil {
		t.Fatal("foundry still standing")
	}
	if _, err := f.site.Place(f.now(), "d", r, "siege_foundry", 40, 150, 0); err != nil {
		t.Fatalf("rebuild: %v", err)
	}
}

func TestSpiritGatePlacement(t *testing.T) {
	f := newFixture(t, true)
	now := f.now()
	radius := f.r.Mode.BaseRadiusM
	if radius != 31.25 {
		t.Fatalf("base radius %v", radius)
	}
	// 31.3 m from the base: ErrRule; 31.25 m: placed.
	far := f.player(1, 0, 50, baseA.X+31.3, baseA.Z)
	if _, err := f.site.Place(now, "far", far, "spirit_gate", baseA.X+31.3, baseA.Z, 0); !errors.Is(err, ErrRule) {
		t.Fatalf("31.3 m: %v, want ErrRule", err)
	}
	if far.Held != 50 {
		t.Fatal("charged on a rejection")
	}
	p := f.player(2, 0, 50, baseA.X+radius, baseA.Z)
	b, err := f.site.Place(now, "ok", p, "spirit_gate", baseA.X+radius, baseA.Z, 0)
	if err != nil {
		t.Fatal(err)
	}
	if p.Held != 37 {
		t.Fatalf("held %d, want 37 (cost 13)", p.Held)
	}
	// Destroyed after completion: not rebuildable this war.
	f.finish(t, b)
	f.kill(b)
	f.step()
	if f.site.Building(b.ID) != nil {
		t.Fatal("gate still standing")
	}
	again := f.player(3, 0, 50, 40, 150)
	if _, err := f.site.Place(f.now(), "again", again, "spirit_gate", 40, 150, 0); !errors.Is(err, ErrCap) {
		t.Fatalf("rebuild: %v, want ErrCap", err)
	}
	// A new war (Site.Reset) clears the count.
	f.site.Reset(f.now())
	if _, err := f.site.Place(f.now(), "new", again, "spirit_gate", 40, 150, 0); err != nil {
		t.Fatalf("after reset: %v", err)
	}
}

// --- the cage (spawned, expiring neutral pillars) ---------------------------

func cageEvents(evs []Event, k EventKind) []Event {
	var out []Event
	for _, e := range evs {
		if e.Kind == k {
			out = append(out, e)
		}
	}
	return out
}

func TestCageRingHasNoGapForABody(t *testing.T) {
	f := newFixture(t, true)
	cg := f.m.Crafting.Cage
	before := len(f.mp.World.Boxes)
	body := &combat.Actor{ID: 1, Team: 1, Kind: combat.KindInfantry, Style: f.m.Styles["vanguard"], X: 70, Y: ground, Z: 160}
	f.eng.Add(body)
	ps := f.site.SpawnCage(f.now(), 7, 70, 160)
	if len(ps) != cg.Pillars || cg.Pillars != 8 {
		t.Fatalf("%d pillars, want %d (8)", len(ps), cg.Pillars)
	}
	reach := f.m.Tuning.MantleReachM()
	for k, p := range ps {
		if p.Type != cg.PillarType || p.Team != int(combat.TeamNeutral) || !p.Done || p.HP != cg.PillarHP || p.MaxHP != cg.PillarHP ||
			p.ExpireAtMs != f.now()+int64(cg.DurationMs) || p.Owner != 7 || p.Cage == nil {
			t.Fatalf("pillar %d: %+v", k, p)
		}
		if p.Actor.Kind != combat.KindBuilding || p.Actor.Team != combat.TeamNeutral || len(p.Actor.Boxes) != 1 || f.eng.Actor(p.ID) != p.Actor {
			t.Fatalf("pillar %d actor %+v", k, p.Actor)
		}
		bx := p.Box
		if w, d := float64(bx.Max[0]-bx.Min[0]), float64(bx.Max[2]-bx.Min[2]); math.Abs(w-cg.PillarSizeM) > 1e-4 || math.Abs(d-cg.PillarSizeM) > 1e-4 {
			t.Fatalf("pillar %d footprint %v×%v", k, w, d)
		}
		if h := float64(bx.Max[1]) - ground; h <= reach || math.Abs(h-cg.PillarHeightM) > 1e-4 {
			t.Fatalf("pillar %d stands %v m above the ground (reach %v)", k, h, reach)
		}
		q := ps[(k+1)%len(ps)].Box
		gx := math.Max(float64(bx.Min[0]-q.Max[0]), float64(q.Min[0]-bx.Max[0]))
		gz := math.Max(float64(bx.Min[2]-q.Max[2]), float64(q.Min[2]-bx.Max[2]))
		if g := math.Max(gx, gz); g >= 2*f.m.Tuning.CapsuleRadius {
			t.Fatalf("gap %v m between pillars %d and %d lets a body through", g, k, (k+1)%len(ps))
		}
	}
	if len(f.mp.World.Boxes) != before+8 {
		t.Fatalf("world boxes %d, want %d", len(f.mp.World.Boxes), before+8)
	}
	f.step()
	if n := len(cageEvents(f.evs, EvDisplaced)); n != 0 || body.X != 70 || body.Z != 160 {
		t.Fatalf("body at the centre displaced (%d events, at %v,%v)", n, body.X, body.Z)
	}
	if c, ok := f.site.CageCentre(7); !ok || c != [2]float64{70, 160} {
		t.Fatalf("CageCentre %v %v", c, ok)
	}
	if _, ok := f.site.CageCentre(8); ok {
		t.Fatal("CageCentre of a caster without a cage")
	}
}

func TestCagePillarsBreakAndExpire(t *testing.T) {
	f := newFixture(t, true)
	before := append([]sim.Box(nil), f.mp.World.Boxes...)
	a := &combat.Actor{ID: 1, Team: 0, Kind: combat.KindInfantry, Style: f.m.Styles["vanguard"], X: 70, Y: ground, Z: 155}
	b := &combat.Actor{ID: 2, Team: 1, Kind: combat.KindInfantry, Style: f.m.Styles["vanguard"], X: 70, Y: ground, Z: 165}
	f.eng.Add(a)
	f.eng.Add(b)
	start := f.now()
	ps := f.site.SpawnCage(start, a.ID, 70, 160)
	if len(ps) != 8 {
		t.Fatalf("%d pillars", len(ps))
	}
	sk := f.eng.SkillDef("basic_melee")
	if ev, ok := f.eng.ApplyHit(f.now(), a, ps[0].Actor, sk); !ok || ev.Kind != combat.EvHit {
		t.Fatalf("team 0 hit on a pillar: %+v %v", ev, ok)
	}
	if ev, ok := f.eng.ApplyHit(f.now(), b, ps[1].Actor, sk); !ok || ev.Kind != combat.EvHit {
		t.Fatalf("team 1 hit on a pillar: %+v %v", ev, ok)
	}
	lost := f.war.Lost
	if _, ok := f.eng.ApplyTowerHit(f.now(), b, ps[2].Actor, 1<<30); !ok {
		t.Fatal("kill refused")
	}
	f.step()
	if d := cageEvents(f.evs, EvDestroyed); len(d) != 1 || d[0].Building != ps[2].ID || d[0].Amount != 0 {
		t.Fatalf("destroyed events %+v", d)
	}
	if f.war.Lost != lost {
		t.Fatalf("war loss changed by a pillar: %+v -> %+v", lost, f.war.Lost)
	}
	for _, bx := range f.mp.World.Boxes {
		if bx.ID == ps[2].ID {
			t.Fatal("broken pillar's box still in the world")
		}
	}
	if len(f.mp.World.Boxes) != len(before)+7 {
		t.Fatalf("boxes %d, want %d", len(f.mp.World.Boxes), len(before)+7)
	}
	f.runBefore(start + 4000)
	if len(f.site.Buildings()) != 7 || len(cageEvents(f.evs, EvExpired)) != 0 {
		t.Fatalf("expired early: %d standing", len(f.site.Buildings()))
	}
	f.step()
	if len(f.site.Buildings()) != 0 {
		t.Fatalf("%d pillars after the lifetime", len(f.site.Buildings()))
	}
	ex := cageEvents(f.evs, EvExpired)
	if len(ex) != 1 || ex[0].Src != a.ID || ex[0].Team != 0 || ex[0].Pos[0] != 70 || ex[0].Pos[2] != 160 {
		t.Fatalf("expired events %+v", ex)
	}
	if !sameBoxSet(f.mp.World.Boxes, before) {
		t.Fatalf("world boxes after expiry %d, want the %d from before", len(f.mp.World.Boxes), len(before))
	}
	for _, p := range ps {
		if f.eng.Actor(p.ID) != nil {
			t.Fatalf("pillar %d still a combat actor", p.ID)
		}
	}
	if _, ok := f.site.CageCentre(a.ID); ok {
		t.Fatal("CageCentre after expiry")
	}
	f.runTo(start + 6000)
	if n := len(cageEvents(f.evs, EvExpired)); n != 1 {
		t.Fatalf("%d EvExpired, want 1", n)
	}
}

func sameBoxSet(a, b []sim.Box) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestRecastReplacesCage(t *testing.T) {
	f := newFixture(t, true)
	first := f.site.SpawnCage(f.now(), 7, 70, 160)
	other := f.site.SpawnCage(f.now(), 8, 90, 160) // another caster's cage stays
	second := f.site.SpawnCage(f.now(), 7, 70, 180)
	if len(first) != 8 || len(second) != 8 || len(other) != 8 {
		t.Fatalf("pillars %d / %d / %d", len(first), len(second), len(other))
	}
	for _, p := range first {
		if f.site.Building(p.ID) != nil || f.eng.Actor(p.ID) != nil {
			t.Fatalf("old pillar %d still stands", p.ID)
		}
	}
	for _, p := range append(second, other...) {
		if f.site.Building(p.ID) == nil {
			t.Fatalf("pillar %d missing", p.ID)
		}
	}
	if len(f.site.Buildings()) != 16 || len(f.site.Boxes()) != 16 {
		t.Fatalf("%d buildings / %d boxes standing, want 16", len(f.site.Buildings()), len(f.site.Boxes()))
	}
	if c, ok := f.site.CageCentre(7); !ok || c != [2]float64{70, 180} {
		t.Fatalf("CageCentre %v %v", c, ok)
	}
	f.step()
	if n := len(cageEvents(f.evs, EvExpired)); n != 0 {
		t.Fatalf("a replaced cage reported %d EvExpired", n)
	}
}

func TestCageSkipsOccupiedSpots(t *testing.T) {
	f := newFixture(t, true)
	p := f.player(1, 0, 50, 60, 125)
	wl, err := f.site.Place(f.now(), "w", p, "wall", 60, 125, 0) // box x 55–65, z 124–126
	if err != nil {
		t.Fatal(err)
	}
	f.finish(t, wl)
	// Ring point 0 (angle 0, +X) is (60, 125), inside the wall.
	ps := f.site.SpawnCage(f.now(), 9, 57, 125)
	if len(ps) != 7 {
		t.Fatalf("%d pillars, want 7", len(ps))
	}
	for _, q := range ps {
		if math.Abs(q.X-60) < 1e-9 && math.Abs(q.Z-125) < 1e-9 {
			t.Fatal("pillar placed inside the wall")
		}
	}
	// Off the map and on a too-steep ramp: skipped too.
	if n := len(f.site.SpawnCage(f.now(), 10, 1, 160)); n == 0 || n >= 8 {
		t.Fatalf("cage at the map edge: %d pillars", n)
	}
	if n := len(f.site.SpawnCage(f.now(), 11, 120, 40)); n != 0 {
		t.Fatalf("cage on the 21° ramp: %d pillars", n)
	}
}
