package mapdata

import (
	"fmt"
	"math"
	"math/rand/v2"
	"testing"

	"ryoiki/data"
	"ryoiki/sim"
)

const mapDir = "../maps/twin_river_5"

type fixture struct {
	m      *Map
	master *data.Master
	p      *sim.Params
}

var fx *fixture

func load(t *testing.T) *fixture {
	t.Helper()
	if fx != nil {
		return fx
	}
	ms, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	p, err := ms.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	m, err := Load(mapDir, ms.Maps["twin_river_5"], p)
	if err != nil {
		t.Fatal(err)
	}
	fx = &fixture{m, ms, p}
	return fx
}

func TestLoadTwinRiver(t *testing.T) {
	f := load(t)
	m := f.m
	if m.Size != 250 || m.World.N != 257 || len(m.World.H) != 257*257 {
		t.Fatalf("size=%v n=%d", m.Size, m.World.N)
	}
	if len(m.Bases) != 2 || m.Bases[0] != (Vec2{30, 125}) || m.Bases[1] != (Vec2{220, 125}) {
		t.Fatalf("bases %+v", m.Bases)
	}
	if len(m.Crystals) != 3 {
		t.Fatalf("crystals %+v", m.Crystals)
	}
	in := func(name string, x, z float64) {
		i, j := m.GridOf(x, z)
		if !m.Masks.Playable.Has(i, j) {
			t.Errorf("%s (%v,%v) not playable", name, x, z)
		}
		if !m.Masks.Territory.Has(i, j) {
			t.Errorf("%s not territory", name)
		}
	}
	for k, b := range m.Bases {
		in("base", b.X, b.Z)
		i, j := m.GridOf(b.X, b.Z)
		if !m.Masks.Spawn.Has(i, j) {
			t.Errorf("base %d not in spawn", k)
		}
	}
	for _, c := range m.Crystals {
		in(c.ID, c.X, c.Z)
	}
	if len(m.Props) == 0 || len(m.World.Boxes) != len(m.Props) {
		t.Fatalf("props %d boxes %d", len(m.Props), len(m.World.Boxes))
	}
	// Territory is Playable plus the extra (cliff) cells.
	for i := range m.Masks.Playable {
		if m.Masks.Playable[i]&^m.Masks.Territory[i] != 0 {
			t.Fatal("playable cell outside territory")
		}
	}
	if m.Masks.Territory.Count() <= m.Masks.Playable.Count() {
		t.Fatal("territoryExtra added nothing")
	}
}

func TestGridOf(t *testing.T) {
	m := load(t).m
	cases := []struct {
		x, z float64
		i, j int
	}{{0, 0, 0, 0}, {250, 250, 255, 255}, {-5, 300, 0, 255}, {125, 125, 128, 128}, {0.97, 0.98, 0, 1}}
	for _, c := range cases {
		if i, j := m.GridOf(c.x, c.z); i != c.i || j != c.j {
			t.Errorf("GridOf(%v,%v)=%d,%d want %d,%d", c.x, c.z, i, j, c.i, c.j)
		}
	}
}

// gp is the ground position (feet on the terrain) at (x, z).
func gp(m *Map, x, z float64) [3]float64 {
	return [3]float64{x, float64(m.World.HeightAt(float32(x), float32(z))), z}
}

func walk(t *testing.T, m *Map, a, b [2]float64) float64 {
	t.Helper()
	path, sec, ok := FindPath(m, gp(m, a[0], a[1]), gp(m, b[0], b[1]))
	if !ok || len(path) < 2 {
		t.Fatalf("no path %v -> %v", a, b)
	}
	return sec
}

func TestSymmetry(t *testing.T) {
	m := load(t).m
	c3 := [2]float64{m.Crystals[2].X, m.Crystals[2].Z}
	ta := walk(t, m, [2]float64{m.Bases[0].X, m.Bases[0].Z}, c3)
	tb := walk(t, m, [2]float64{m.Bases[1].X, m.Bases[1].Z}, c3)
	t.Logf("A->c3 %.2fs  B->c3 %.2fs", ta, tb)
	if math.Abs(ta-tb) > 5 {
		t.Fatalf("front arrival differs by %.2fs", math.Abs(ta-tb))
	}
	// Own crystal symmetry too.
	t1 := walk(t, m, [2]float64{m.Bases[0].X, m.Bases[0].Z}, [2]float64{m.Crystals[0].X, m.Crystals[0].Z})
	t2 := walk(t, m, [2]float64{m.Bases[1].X, m.Bases[1].Z}, [2]float64{m.Crystals[1].X, m.Crystals[1].Z})
	if math.Abs(t1-t2) > 5 {
		t.Fatalf("own crystal %.2f vs %.2f", t1, t2)
	}
}

func TestCrossingTime(t *testing.T) {
	m := load(t).m
	a := [2]float64{m.Bases[0].X, m.Bases[0].Z}
	b := [2]float64{m.Bases[1].X, m.Bases[1].Z}
	sec := walk(t, m, a, b)
	back := walk(t, m, b, a)
	// The map was sized for 40..60 s at master's 5 m/s, i.e. a 200..300 m
	// route; tuning.movement_speed_mps (6.5) walks it faster.
	route := sec * float64(load(t).p.Speed)
	t.Logf("A->B %.2fs  B->A %.2fs  (%.1f m at %v m/s)", sec, back, route, load(t).p.Speed)
	if route < 200 || route > 300 {
		t.Fatalf("base to base %.1f m, want 200..300 m", route)
	}
	if math.Abs(sec-back) > 0.5 {
		t.Fatalf("asymmetric %.2f vs %.2f", sec, back)
	}
}

func TestElevation(t *testing.T) {
	m := load(t).m
	lo, hi := float32(math.MaxFloat32), float32(-math.MaxFloat32)
	for j := 0; j < 256; j++ {
		for i := 0; i < 256; i++ {
			if !m.Masks.Playable.Has(i, j) {
				continue
			}
			h := m.World.HeightAt(float32((float64(i)+0.5)*m.Cell), float32((float64(j)+0.5)*m.Cell))
			lo, hi = min(lo, h), max(hi, h)
		}
	}
	t.Logf("playable relief %.2f m (%.2f..%.2f)", hi-lo, lo, hi)
	if hi-lo < 6 {
		t.Fatalf("relief %.2f m < 6", hi-lo)
	}
	// c3 sits on high ground: at least 6 m above the bases.
	c3 := m.World.HeightAt(float32(m.Crystals[2].X), float32(m.Crystals[2].Z))
	ba := m.World.HeightAt(float32(m.Bases[0].X), float32(m.Bases[0].Z))
	if c3-ba < 6 {
		t.Fatalf("c3 %.2f not a plateau above base %.2f", c3, ba)
	}
}

func TestBuildableNearBases(t *testing.T) {
	f := load(t)
	m := f.m
	r, err := f.master.Rules("war_5")
	if err != nil {
		t.Fatal(err)
	}
	rad := r.Mode.BaseRadiusM
	for k, b := range m.Bases {
		tot, bld := 0, 0
		for j := 0; j < 256; j++ {
			for i := 0; i < 256; i++ {
				x, z := (float64(i)+0.5)*m.Cell, (float64(j)+0.5)*m.Cell
				if math.Hypot(x-b.X, z-b.Z) > rad {
					continue
				}
				tot++
				if m.Masks.Buildable.Has(i, j) {
					bld++
				}
			}
		}
		pct := 100 * float64(bld) / float64(tot)
		t.Logf("base %d buildable %.1f%%", k, pct)
		if pct < 30 {
			t.Fatalf("base %d buildable %.1f%% < 30%%", k, pct)
		}
	}
}

// Every playable cell not covered by a prop is walkable under the sim's own
// slope rule (the generator and sim agree).
func TestPlayableMatchesSimSlope(t *testing.T) {
	f := load(t)
	m := f.m
	bad := 0
	for j := 0; j < 256; j++ {
		for i := 0; i < 256; i++ {
			if !m.Masks.Playable.Has(i, j) || m.underProp(i, j) {
				continue
			}
			x, z := float32((float64(i)+0.5)*m.Cell), float32((float64(j)+0.5)*m.Cell)
			if sim.TooSteep(m.World, f.p, x, z) {
				bad++
			}
		}
	}
	if bad > 0 {
		t.Fatalf("%d playable cells are too steep for sim", bad)
	}
	for j := 0; j < 256; j++ {
		for i := 0; i < 256; i++ {
			if m.Masks.Buildable.Has(i, j) && (!m.Masks.Playable.Has(i, j) || m.Masks.Water.Has(i, j)) {
				t.Fatalf("buildable cell %d,%d not dry playable", i, j)
			}
		}
	}
}

// 180° rotation about the centre maps every mask onto itself.
func TestMaskRotationSymmetry(t *testing.T) {
	m := load(t).m
	for name, b := range map[string]Bitset{"playable": m.Masks.Playable, "territory": m.Masks.Territory,
		"buildable": m.Masks.Buildable, "water": m.Masks.Water, "spawn": m.Masks.Spawn} {
		for j := 0; j < 256; j++ {
			for i := 0; i < 256; i++ {
				if b.Has(i, j) != b.Has(255-i, 255-j) {
					t.Fatalf("%s asymmetric at %d,%d", name, i, j)
				}
			}
		}
	}
}

// Rivers: water exists, and each bridge deck can be walked on and walked
// under (the riverbed below has head room).
func TestBridgesAndRivers(t *testing.T) {
	f := load(t)
	m := f.m
	if m.Masks.Water.Count() < 1000 {
		t.Fatalf("water cells %d", m.Masks.Water.Count())
	}
	decks := 0
	for _, pr := range m.Props {
		if pr.Kind != "bridge" {
			continue
		}
		decks++
		cx, cz := (pr.Min[0]+pr.Max[0])/2, (pr.Min[2]+pr.Max[2])/2
		g := m.World.HeightAt(cx, cz)
		if pr.Min[1]-g < f.p.Height+0.5 {
			t.Errorf("bridge %d: clearance %.2f", pr.ID, pr.Min[1]-g)
		}
		i, j := m.GridOf(float64(cx), float64(cz))
		if !m.Masks.Water.Has(i, j) {
			t.Errorf("bridge %d not over water", pr.ID)
		}
		// Walk along the riverbed under the deck (north-south).
		under := walk(t, m, [2]float64{float64(cx), float64(pr.Min[2]) - 6}, [2]float64{float64(cx), float64(pr.Max[2]) + 6})
		if under > (float64(pr.Max[2]-pr.Min[2])+12)/float64(f.p.Speed)*1.3 {
			t.Errorf("bridge %d: no direct underpass (%.1fs)", pr.ID, under)
		}
	}
	if decks != 2 {
		t.Fatalf("bridges %d, want 2", decks)
	}
}

// On open flat ground the path is close to the straight line, and an
// unreachable target (the top of a rock) is reported.
func TestFindPathQuality(t *testing.T) {
	f := load(t)
	m := f.m
	a, b := [2]float64{20, 110}, [2]float64{45, 140}
	path, sec, ok := FindPath(m, gp(m, a[0], a[1]), gp(m, b[0], b[1]))
	straight := math.Hypot(b[0]-a[0], b[1]-a[1]) / float64(f.p.Speed)
	if !ok || sec > straight*1.09 || sec < straight {
		t.Fatalf("open ground: %.2fs vs straight %.2fs (ok=%v)", sec, straight, ok)
	}
	if path[0] != a || path[len(path)-1] != b { // [x, z]
		t.Fatal("path must start at from and end at to")
	}
	for _, pr := range m.Props {
		if pr.Kind == "rock" {
			top := [3]float64{float64(pr.Min[0]+pr.Max[0]) / 2, float64(pr.Max[1]), float64(pr.Min[2]+pr.Max[2]) / 2}
			if _, _, ok := FindPath(m, gp(m, a[0], a[1]), top); ok {
				t.Fatalf("path onto rock %d", pr.ID)
			}
			break
		}
	}
}

// follow steers a sim body (feet at from) along FindPath's route to `to`
// and returns the predicted and simulated seconds; it fails the test if the
// body does not arrive.
func follow(t *testing.T, f *fixture, from, to [3]float64) (pred, got float64) {
	t.Helper()
	pred, got, err := tryFollow(f, from, to)
	if err != nil {
		t.Fatal(err)
	}
	return pred, got
}

// tryFollow is follow without the test: the body must end within 1 m (x, z)
// and 0.5 m (y) of `to` within 1.2× the predicted time plus 2 s.
func tryFollow(f *fixture, from, to [3]float64) (pred, got float64, err error) {
	m := f.m
	path, sec, ok := FindPath(m, from, to)
	if !ok {
		return 0, 0, fmt.Errorf("no path %v -> %v", from, to)
	}
	b := &sim.Body{X: float32(from[0]), Y: float32(from[1]), Z: float32(from[2]), OnGround: true}
	k, ticks := 1, 0
	limit := int(sec*1.2*float64(f.p.Hz)) + 60
	for ; ticks < limit; ticks++ {
		for k < len(path)-1 && math.Hypot(path[k][0]-float64(b.X), path[k][1]-float64(b.Z)) < 0.6 {
			k++
		}
		dx, dz := path[k][0]-float64(b.X), path[k][1]-float64(b.Z)
		if k == len(path)-1 && math.Hypot(dx, dz) < 0.3 {
			break
		}
		yaw := float32(math.Atan2(-dx, -dz))
		sim.Step(b, sim.Input{Buttons: sim.BtnFwd, Yaw: yaw}, m.World, sim.NormalMods, f.p)
	}
	got = float64(ticks) / float64(f.p.Hz)
	if d := math.Hypot(to[0]-float64(b.X), to[2]-float64(b.Z)); d > 1 || math.Abs(float64(b.Y)-to[1]) > 0.5 {
		return sec, got, fmt.Errorf("%v -> %v: sim body stuck at (%.2f,%.2f,%.2f), %.1f m from goal", from, to, b.X, b.Y, b.Z, d)
	}
	return sec, got, nil
}

// A sim body steering along FindPath's route actually arrives, in about the
// predicted time (the path rules match the movement rules).
func TestSimFollowsPath(t *testing.T) {
	f := load(t)
	m := f.m
	a, b := gp(m, m.Bases[0].X, m.Bases[0].Z), gp(m, m.Bases[1].X, m.Bases[1].Z)
	c3 := gp(m, m.Crystals[2].X, m.Crystals[2].Z)
	for _, r := range [][2][3]float64{{a, b}, {a, c3}} {
		pred, got := follow(t, f, r[0], r[1])
		t.Logf("%v -> %v: predicted %.2fs, sim %.2fs", r[0], r[1], pred, got)
	}
}

// Bridges: a body on the deck pressed against either railing paths over
// the deck (not down into the riverbed), and a body in the riverbed walks
// under each bridge.
func TestSimFollowsBridges(t *testing.T) {
	f := load(t)
	m := f.m
	r := float64(f.p.Radius)
	for _, pr := range m.Props {
		if pr.Kind != "bridge" {
			continue
		}
		top := float64(pr.Max[1])
		cx, cz := float64(pr.Min[0]+pr.Max[0])/2, float64(pr.Min[2]+pr.Max[2])/2
		// railings are 0.3 m thick at the deck's z edges
		for _, z := range []float64{float64(pr.Min[2]) + 0.3 + r + 0.01, float64(pr.Max[2]) - 0.3 - r - 0.01} {
			from := [3]float64{cx - 3, top, z}
			for _, to := range [][3]float64{gp(m, float64(pr.Min[0])-4, cz), gp(m, float64(pr.Max[0])+4, cz)} {
				pred, got := follow(t, f, from, to)
				if pred > 4 {
					t.Errorf("bridge %d deck %v -> %v: %.1fs, expected a walk along the deck", pr.ID, from, to, pred)
				}
				_ = got
			}
		}
		lo, hi := gp(m, cx, float64(pr.Min[2])-6), gp(m, cx, float64(pr.Max[2])+6)
		pred, _ := follow(t, f, lo, hi)
		follow(t, f, hi, lo)
		if pred > (hi[2]-lo[2])/float64(f.p.Speed)*1.3 {
			t.Errorf("bridge %d: underpass %.1fs", pr.ID, pred)
		}
	}
}

// A body touching any face of any rock still gets a path.
func TestPathFromRockFaces(t *testing.T) {
	f := load(t)
	m := f.m
	goal := gp(m, m.Crystals[2].X, m.Crystals[2].Z)
	off := float64(f.p.Radius) + 0.01
	n := 0
	for _, pr := range m.Props {
		if pr.Kind != "rock" {
			continue
		}
		x0, x1, z0, z1 := float64(pr.Min[0]), float64(pr.Max[0]), float64(pr.Min[2]), float64(pr.Max[2])
		mx, mz := (x0+x1)/2, (z0+z1)/2
		for _, p := range [][2]float64{{x0 - off, mz}, {x1 + off, mz}, {mx, z0 - off}, {mx, z1 + off}} {
			n++
			if _, _, ok := FindPath(m, gp(m, p[0], p[1]), goal); !ok {
				t.Errorf("rock %d: no path from (%.2f,%.2f)", pr.ID, p[0], p[1])
			}
		}
	}
	if n != 40 {
		t.Fatalf("checked %d rock faces, want 40", n)
	}
}

func TestBoxesWith(t *testing.T) {
	m := load(t).m
	extra := []sim.Box{{Min: [3]float32{1, 1, 1}, Max: [3]float32{2, 2, 2}, ID: 7}}
	bs := m.BoxesWith(extra)
	if len(bs) != len(m.Props)+1 || bs[len(bs)-1].ID != 7 || bs[0].ID != m.Props[0].ID {
		t.Fatalf("BoxesWith: %d boxes", len(bs))
	}
}

func TestFindPathConcurrent(t *testing.T) {
	m := load(t).m
	a, b := gp(m, m.Bases[0].X, m.Bases[0].Z), gp(m, m.Bases[1].X, m.Bases[1].Z)
	_, want, _ := FindPath(m, a, b)
	done := make(chan float64)
	for k := 0; k < 4; k++ {
		go func() { _, s, _ := FindPath(m, a, b); done <- s }()
	}
	for k := 0; k < 4; k++ {
		if s := <-done; s != want {
			t.Fatalf("concurrent result %.3f != %.3f", s, want)
		}
	}
}

// reachable marks every surface connected to base A's surface (links are
// symmetric, so these are exactly the surfaces with a path to base A).
func reachable(t *testing.T, m *Map) []bool {
	t.Helper()
	g := m.nav
	s, ok := m.nodeAt(gp(m, m.Bases[0].X, m.Bases[0].Z), false)
	if !ok {
		t.Fatal("base A has no surface")
	}
	seen := make([]bool, len(g.h))
	seen[s] = true
	stack := []int32{s}
	for len(stack) > 0 {
		a := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		c := int(g.cell[a])
		ci, cj := c%Grid, c/Grid
		for dj := -1; dj <= 1; dj++ {
			for di := -1; di <= 1; di++ {
				ni, nj := ci+di, cj+dj
				if (di == 0 && dj == 0) || ni < 0 || nj < 0 || ni >= Grid || nj >= Grid {
					continue
				}
				nc := nj*Grid + ni
				for b := g.start[nc]; b < g.start[nc+1]; b++ {
					if seen[b] || !m.link(a, b, float32(m.Cell*math.Hypot(float64(di), float64(dj)))) {
						continue
					}
					if di != 0 && dj != 0 && !(m.via(a, b, cj*Grid+ni) && m.via(a, b, nj*Grid+ci)) {
						continue
					}
					seen[b] = true
					stack = append(stack, b)
				}
			}
		}
	}
	return seen
}

// No trap anywhere: a body placed on any inner cell whose centre is
// walkable ground under the sim's slope rule and pushed in each of 8
// directions (2 s, then settling) always ends where FindPath to base A
// succeeds, or from where walking some direction gets it there. Cells near steep ground are
// pushed even when they are connected, since that is where a body can slide
// into a pocket.
func TestNoTrappedPockets(t *testing.T) {
	f := load(t)
	m := f.m
	reach := reachable(t, m)
	escapes := func(x, y, z float32) bool {
		s, ok := m.nodeAt([3]float64{float64(x), float64(y), float64(z)}, true)
		return ok && reach[s]
	}
	// push walks a body in direction d (×45°) for 2 s, then lets it settle.
	push := func(b sim.Body, d int) sim.Body {
		in := sim.Input{Buttons: sim.BtnFwd, Yaw: float32(d) * math.Pi / 4}
		for k := 0; k < 60; k++ {
			sim.Step(&b, in, m.World, sim.NormalMods, f.p)
		}
		for k := 0; k < 90 && !b.OnGround; k++ {
			sim.Step(&b, sim.Input{Yaw: in.Yaw}, m.World, sim.NormalMods, f.p)
		}
		return b
	}
	// anyEscape: walking some direction from b reaches the connected area
	// (a body that merely stopped against a wall is not trapped).
	anyEscape := func(b sim.Body) bool {
		for d := 0; d < 8; d++ {
			if e := push(b, d); escapes(e.X, e.Y, e.Z) {
				return true
			}
		}
		return false
	}
	steep := make([]bool, Grid*Grid)
	for j := 0; j < Grid; j++ {
		for i := 0; i < Grid; i++ {
			x, z := m.cellCentre(i, j)
			steep[j*Grid+i] = sim.TooSteep(m.World, f.p, x, z)
		}
	}
	nearSteep := func(i, j int) bool {
		for dj := -3; dj <= 3; dj++ {
			for di := -3; di <= 3; di++ {
				a, b := i+di, j+dj
				if a >= 0 && b >= 0 && a < Grid && b < Grid && steep[b*Grid+a] {
					return true
				}
			}
		}
		return false
	}
	rim := 10.0 // the outer cliff rim (its flat top is out of bounds)
	bad, pushed := 0, 0
	for j := 0; j < Grid; j++ {
		for i := 0; i < Grid; i++ {
			x, z := m.cellCentre(i, j)
			e := math.Min(math.Min(float64(x), float64(z)), math.Min(m.Size-float64(x), m.Size-float64(z)))
			if e < rim || steep[j*Grid+i] || m.underProp(i, j) {
				continue
			}
			y := m.World.HeightAt(x, z)
			if escapes(x, y, z) && !nearSteep(i, j) {
				continue
			}
			pushed++
			for d := 0; d < 8; d++ {
				b := push(sim.Body{X: x, Y: y, Z: z, OnGround: true}, d)
				if !escapes(b.X, b.Y, b.Z) && !anyEscape(b) {
					bad++
					if bad <= 10 {
						t.Errorf("trap: from cell (%d,%d) (%.1f,%.1f) pushed %d° ends at (%.2f,%.2f,%.2f)", i, j, x, z, d*45, b.X, b.Y, b.Z)
					}
				}
			}
		}
	}
	t.Logf("pushed from %d cells", pushed)
	if bad > 0 {
		t.Fatalf("%d trapped pushes", bad)
	}
}

// 300 seeded random pairs of walkable points: a sim body following each
// FindPath route arrives.
func TestRandomPairsFollow(t *testing.T) {
	f := load(t)
	m := f.m
	reach := reachable(t, m)
	var pts [][3]float64
	for s := range m.nav.h {
		if reach[s] && !m.nav.box[s] {
			c := int(m.nav.cell[s])
			x, z := m.cellCentre(c%Grid, c/Grid)
			pts = append(pts, [3]float64{float64(x), float64(m.nav.h[s]), float64(z)})
		}
	}
	rng := rand.New(rand.NewPCG(4, 2026))
	fails := 0
	for k := 0; k < 300; k++ {
		a, b := pts[rng.IntN(len(pts))], pts[rng.IntN(len(pts))]
		if _, _, err := tryFollow(f, a, b); err != nil {
			fails++
			if fails <= 10 {
				t.Errorf("pair %d: %v", k, err)
			}
		}
	}
	if fails > 0 {
		t.Fatalf("%d/300 pairs failed", fails)
	}
}

// Every spot a body can stand on (TooSteep false, sampled every 0.25 m away
// from the rim and props) maps to a surface connected to base A, so
// FindPath works from anywhere a body can come to rest: no pocket in a
// cliff or ramp notch.
func TestNoStrandedSpots(t *testing.T) {
	f := load(t)
	m := f.m
	reach := reachable(t, m)
	const step = 0.25
	bad := 0
	for z := 10.0; z <= m.Size-10; z += step {
		for x := 10.0; x <= m.Size-10; x += step {
			i, j := m.GridOf(x, z)
			cx, cz := m.cellCentre(i, j)
			if m.Masks.Playable.Has(i, j) && !sim.TooSteep(m.World, f.p, cx, cz) {
				continue // ordinary ground: its own cell surface
			}
			x32, z32 := float32(x), float32(z)
			if sim.TooSteep(m.World, f.p, x32, z32) || m.underProp(i, j) {
				continue
			}
			pos := [3]float64{x, float64(m.World.HeightAt(x32, z32)), z}
			if s, ok := m.nodeAt(pos, true); !ok || !reach[s] {
				bad++
				if bad <= 10 {
					t.Errorf("stranded spot (%.2f,%.2f,%.2f)", pos[0], pos[1], pos[2])
				}
			}
		}
	}
	if bad > 0 {
		t.Fatalf("%d stranded spots", bad)
	}
}

// Regression: the notch pocket between the narrow ramp and the plateau
// (reported at (112.26, 106.4) and its rotation) is gone: a body there
// paths to base A and the sim gets it there.
func TestNotchPocketRegression(t *testing.T) {
	f := load(t)
	m := f.m
	for _, p := range [][2]float64{{112.26, 106.4}, {m.Size - 112.26, m.Size - 106.4}} {
		follow(t, f, gp(m, p[0], p[1]), gp(m, m.Bases[0].X, m.Bases[0].Z))
	}
}

// withPlayable is a copy of m whose Playable mask is exactly the cells for
// which keep(i, j) is true (the terrain, props and params stay), with its own
// nav graph (clearance included).
func withPlayable(m *Map, keep func(i, j int) bool) *Map {
	c := *m
	c.Masks.Playable = NewBitset()
	for j := 0; j < Grid; j++ {
		for i := 0; i < Grid; i++ {
			if keep(i, j) && m.Masks.Playable.Has(i, j) {
				c.Masks.Playable.Set(i, j)
			}
		}
	}
	buildNav(&c)
	return &c
}

// TestFindPathClear: on the open ground west of the river, two rooms joined
// by a 2-cell (≈2 m) corridor (the 8-cell detour runs south of it). A 0.4 m clearance walks the corridor, 1.8 m
// cannot; with an 8-cell detour added, 1.8 m takes the detour (never a
// corridor cell) and 0.4 m the shorter corridor, unless an avoided rect
// (FindPathAvoid) closes the corridor. clearM 0 is FindPath.
func TestFindPathClear(t *testing.T) {
	f := load(t)
	m := f.m
	cell := func(v float64) int { return int(v / m.Cell) }
	roomA := func(i, j int) bool { return i >= cell(18) && i < cell(26) && j >= cell(108) && j < cell(142) }
	roomB := func(i, j int) bool { return i >= cell(42) && i < cell(50) && j >= cell(108) && j < cell(142) }
	nj := cell(125)
	narrow := func(i, j int) bool { return i >= cell(26) && i < cell(42) && (j == nj || j == nj+1) }
	wide := func(i, j int) bool { return i >= cell(26) && i < cell(42) && j >= cell(110) && j < cell(110)+8 } // south of the corridor: team A's warehouse stands north of it
	a, b := gp(m, 22, 125.5), gp(m, 46, 125.5)

	only := withPlayable(m, func(i, j int) bool { return roomA(i, j) || roomB(i, j) || narrow(i, j) })
	if _, _, ok := FindPathClear(only, a, b, 0.4); !ok {
		t.Fatal("0.4 m: the 2 m corridor must be usable")
	}
	if p, _, ok := FindPathClear(only, a, b, 1.8); ok {
		t.Fatalf("1.8 m through a 2 m corridor: %v", p)
	}

	both := withPlayable(m, func(i, j int) bool { return roomA(i, j) || roomB(i, j) || narrow(i, j) || wide(i, j) })
	pn, sn, ok := FindPathClear(both, a, b, 0.4)
	if !ok {
		t.Fatal("0.4 m: no path")
	}
	pw, sw, ok := FindPathClear(both, a, b, 1.8)
	if !ok {
		t.Fatal("1.8 m: the 8-cell detour must be usable")
	}
	for _, p := range pw[1 : len(pw)-1] {
		if i, j := both.GridOf(p[0], p[1]); narrow(i, j) {
			t.Fatalf("1.8 m path uses the narrow corridor at (%.1f, %.1f)", p[0], p[1])
		}
	}
	if sw <= sn {
		t.Fatalf("detour %.2fs not longer than the corridor %.2fs", sw, sn)
	}
	usesNarrow := false
	for _, p := range pn {
		if i, j := both.GridOf(p[0], p[1]); narrow(i, j) {
			usesNarrow = true
		}
	}
	if !usesNarrow {
		t.Fatal("0.4 m path does not take the short corridor")
	}
	// a rect over the corridor (a building the caller knows of) sends even 0.4 m round
	block := []Rect{{MinX: 30, MinZ: 120, MaxX: 36, MaxZ: 131}}
	pa, _, ok := FindPathAvoid(both, a, b, 0.4, block)
	if !ok {
		t.Fatal("avoid: no path")
	}
	for _, p := range pa[1 : len(pa)-1] {
		if i, j := both.GridOf(p[0], p[1]); narrow(i, j) {
			t.Fatalf("avoid: path enters the blocked corridor at (%.1f, %.1f)", p[0], p[1])
		}
	}

	// clearM 0 = FindPath, on the real map
	rng := rand.New(rand.NewPCG(7, 11))
	for k := 0; k < 40; k++ {
		from := gp(m, 10+rng.Float64()*(m.Size-20), 10+rng.Float64()*(m.Size-20))
		to := gp(m, 10+rng.Float64()*(m.Size-20), 10+rng.Float64()*(m.Size-20))
		p1, s1, ok1 := FindPath(m, from, to)
		p2, s2, ok2 := FindPathClear(m, from, to, 0)
		if ok1 != ok2 || s1 != s2 || fmt.Sprint(p1) != fmt.Sprint(p2) {
			t.Fatalf("%v -> %v: FindPath %v %.3f, FindPathClear(0) %v %.3f", from, to, ok1, s1, ok2, s2)
		}
	}
}

// Regression: a 0.25 m steep sliver between two walkable cell centres (here
// near (148.9, 156.3)) blocked the sim at 6.5 m/s (two probes per tick land
// on it; one probe per tick at 5 m/s happened to stride over). link now
// rejects terrain links that climb a steep sample between the centres, so
// the route avoids it at any walk speed.
func TestSteepSliverRoute(t *testing.T) {
	f := load(t)
	from := [3]float64{146.97265625, 9.251999855041504, 170.41015625}
	to := [3]float64{75.68359375, 5.5, 7.32421875}
	for _, speed := range []float32{5, f.p.Speed} {
		p := *f.p
		p.Speed = speed
		g := *f
		g.p = &p
		if _, _, err := tryFollow(&g, from, to); err != nil {
			t.Errorf("speed %v: %v", speed, err)
		}
	}
}
