package botnav

import (
	"fmt"
	"math"
	"math/rand/v2"
	"sync"
	"testing"
	"time"

	"ryoiki/data"
	"ryoiki/mapdata"
	"ryoiki/sim"
)

type fixture struct {
	m *mapdata.Map
	p *sim.Params
}

var (
	fxMu sync.Mutex
	fxs  = map[string]*fixture{}
)

func load(t testing.TB, id string) *fixture {
	t.Helper()
	fxMu.Lock()
	defer fxMu.Unlock()
	if f := fxs[id]; f != nil {
		return f
	}
	ms, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	p, err := ms.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	def := ms.Maps[id]
	if def == nil { // the lobby is not in master: a stand-in def
		def = &data.MapDef{ID: id, SizeM: 256, Bases: []data.BasePos{{Team: "A", X: 128, Z: 128}, {Team: "B", X: 128, Z: 128}}}
	}
	m, err := mapdata.Load("../maps/"+id, def, p)
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{m, p}
	fxs[id] = f
	return f
}

func gp(m *mapdata.Map, x, z float64) [3]float64 {
	return [3]float64{x, float64(m.World.HeightAt(float32(x), float32(z))), z}
}

// follow steers a sim body from `from` toward `to` with a Walker (as the
// bots do: re-plan when off the corridor) and fails unless it ends within
// 1 m (x, z) and 0.6 m (y) of the route's end in 1.25× the walk time + 2 s.
func follow(f *fixture, v *Version, from, to [3]float64) (sec float64, partial bool, err error) {
	q := v.NewQuery()
	w := NewWalker(q)
	if !w.Plan(from, to) {
		return 0, false, fmt.Errorf("no route %v -> %v", from, to)
	}
	pts, _, _ := q.Path(from, to)
	l := 0.0
	for i := 1; i < len(pts); i++ {
		l += math.Hypot(float64(pts[i][0]-pts[i-1][0]), float64(pts[i][2]-pts[i-1][2]))
	}
	end := w.End()
	b := &sim.Body{X: float32(from[0]), Y: float32(from[1]), Z: float32(from[2]), OnGround: true}
	limit := int((l/float64(f.p.Speed)*1.25+2)*float64(f.p.Hz)) + 1
	ticks, replans, far := 0, 0, 0
	for ; ticks < limit; ticks++ {
		pos := [3]float64{float64(b.X), float64(b.Y), float64(b.Z)}
		s := w.Steer(pos)
		if s.Far {
			far++
		} else {
			far = 0
		}
		if s.Off || far > 30 {
			far = 0
			replans++
			if replans > 20 || !w.Plan(pos, to) {
				break
			}
			continue
		}
		if s.Done {
			break
		}
		dx, dz := float64(s.Next[0])-pos[0], float64(s.Next[2])-pos[2]
		yaw := float32(math.Atan2(-dx, -dz))
		sim.Step(b, sim.Input{Buttons: sim.BtnFwd, Yaw: yaw}, f.m.World, sim.NormalMods, f.p)
	}
	sec = float64(ticks) / float64(f.p.Hz)
	if d := math.Hypot(float64(end[0]-b.X), float64(end[2]-b.Z)); d > 1 || math.Abs(float64(b.Y-end[1])) > 0.6 {
		return sec, w.Partial(), fmt.Errorf("%v -> %v: sim body stuck at (%.2f,%.2f,%.2f), %.1f m from the route end (%.2f,%.2f,%.2f), %d replans",
			from, to, b.X, b.Y, b.Z, d, end[0], end[1], end[2], replans)
	}
	return sec, w.Partial(), nil
}

func base(t testing.TB, f *fixture) *Version {
	t.Helper()
	v, err := For(f.m, 0).Version(nil)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

// The whole map builds; logs the build times.
func TestBuildTimes(t *testing.T) {
	for _, id := range []string{"twin_river_5"} {
		f := load(t, id)
		m := NewMesh(f.m, f.p.Radius, DefaultConfig)
		t0 := time.Now()
		v, err := m.Version(nil)
		if err != nil {
			t.Fatal(err)
		}
		st := m.Stats()
		polys := 0
		nm := v.NavMesh()
		for i := 0; i < nm.MaxTiles(); i++ {
			if tl := nm.Tile(i); tl.Header != nil {
				polys += int(tl.Header.PolyCount)
			}
		}
		t.Logf("%s: %d tiles, %d polys; wall %v, tile CPU %v (%.2f ms/tile), link %v",
			id, st.Tiles, polys, time.Since(t0).Round(time.Millisecond), st.TileTime.Round(time.Millisecond),
			float64(st.TileTime.Microseconds())/1000/float64(st.Tiles), st.LinkTime.Round(time.Microsecond))
	}
}

// Summon clearances (separate meshes eroded by the hit radius) build, and
// a wider one never allows a route a narrower one does not.
func TestWideMeshes(t *testing.T) {
	f := load(t, "twin_river_5")
	m := f.m
	a, b := gp(m, m.Bases[0].X, m.Bases[0].Z), gp(m, m.Bases[1].X, m.Bases[1].Z)
	for _, r := range []float32{0.7, 0.9, 1.8} {
		mesh := NewMesh(m, r, DefaultConfig)
		t0 := time.Now()
		v, err := mesh.Version(nil)
		if err != nil {
			t.Fatal(err)
		}
		pts, partial, ok := v.NewQuery().Path(a, b)
		t.Logf("radius %.1f: built in %v; base to base: ok %v partial %v, %d corners", r, time.Since(t0).Round(time.Millisecond), ok, partial, len(pts))
		if !ok || partial {
			t.Errorf("radius %.1f: no route between the bases", r)
		}
	}
}

// A sim body follows the navmesh route between the bases and to a crystal.
func TestSimFollowsNavmesh(t *testing.T) {
	f := load(t, "twin_river_5")
	v := base(t, f)
	m := f.m
	a, b := gp(m, m.Bases[0].X, m.Bases[0].Z), gp(m, m.Bases[1].X, m.Bases[1].Z)
	c := gp(m, m.Crystals[2].X, m.Crystals[2].Z)
	for _, r := range [][2][3]float64{{a, b}, {b, a}, {a, c}} {
		sec, partial, err := follow(f, v, r[0], r[1])
		if err != nil || partial {
			t.Fatalf("%v (partial %v)", err, partial)
		}
		t.Logf("%v -> %v: %.1fs", r[0], r[1], sec)
	}
}

// Bridges: from the deck next to either railing a body walks along the deck
// to either bank (not down into the riverbed), and a body in the riverbed
// walks under each bridge.
func TestSimFollowsNavmeshBridges(t *testing.T) {
	f := load(t, "twin_river_5")
	v := base(t, f)
	m := f.m
	r := float64(f.p.Radius)
	n := 0
	for _, pr := range m.Props {
		if pr.Kind != "bridge" {
			continue
		}
		n++
		top := float64(pr.Max[1])
		cx, cz := float64(pr.Min[0]+pr.Max[0])/2, float64(pr.Min[2]+pr.Max[2])/2
		for _, z := range []float64{float64(pr.Min[2]) + 0.3 + r + 0.01, float64(pr.Max[2]) - 0.3 - r - 0.01} {
			from := [3]float64{cx - 3, top, z}
			for _, to := range [][3]float64{gp(m, float64(pr.Min[0])-4, cz), gp(m, float64(pr.Max[0])+4, cz)} {
				sec, partial, err := follow(f, v, from, to)
				if err != nil || partial {
					t.Fatalf("bridge %d: %v (partial %v)", pr.ID, err, partial)
				}
				t.Logf("bridge %d deck %v -> %v: %.1fs", pr.ID&0xff, from, to, sec)
				if sec > 4 {
					t.Errorf("bridge %d deck %v -> %v: %.1fs, expected a walk along the deck", pr.ID, from, to, sec)
				}
			}
		}
		lo, hi := gp(m, cx, float64(pr.Min[2])-6), gp(m, cx, float64(pr.Max[2])+6)
		for _, e := range [][2][3]float64{{lo, hi}, {hi, lo}} {
			sec, partial, err := follow(f, v, e[0], e[1])
			if err != nil || partial {
				t.Fatalf("bridge %d underpass: %v (partial %v)", pr.ID, err, partial)
			}
			t.Logf("bridge %d underpass %v -> %v: %.1fs", pr.ID&0xff, e[0], e[1], sec)
			if want := (hi[2] - lo[2]) / float64(f.p.Speed) * 1.3; sec > want {
				t.Errorf("bridge %d: underpass %.1fs > %.1fs", pr.ID, sec, want)
			}
		}
	}
	if n == 0 {
		t.Fatal("no bridges")
	}
}

// randomPoints samples ground points a body can stand on: Playable cells,
// not too steep, not under a prop, with a full (not partial) route to base
// A.
func randomPoints(t *testing.T, f *fixture, v *Version, rng *rand.Rand, n int, to [3]float64) [][3]float64 {
	m := f.m
	q := v.NewQuery()
	var pts [][3]float64
	for tries := 0; len(pts) < n && tries < n*50; tries++ {
		x, z := 2+rng.Float64()*(m.Size-4), 2+rng.Float64()*(m.Size-4)
		i, j := m.GridOf(x, z)
		if !m.Masks.Playable.Has(i, j) || sim.TooSteep(m.World, f.p, float32(x), float32(z)) {
			continue
		}
		under := false
		for _, pr := range m.Props {
			if float32(x) > pr.Min[0]-1 && float32(x) < pr.Max[0]+1 && float32(z) > pr.Min[2]-1 && float32(z) < pr.Max[2]+1 {
				under = true
				break
			}
		}
		if under {
			continue
		}
		p := gp(m, x, z)
		if r, ok := q.Plan(p, to); !ok || r.Partial {
			continue
		}
		// and a goal the navmesh reaches (a point on a steep map-edge bank under the walk slope
		// can start a route but is not on the navmesh as a goal)
		if r, ok := q.Plan(to, p); !ok || r.Partial {
			continue
		}
		pts = append(pts, p)
	}
	return pts
}

// 300 seeded random pairs of standing points (twin_river_5):
// a sim body following each navmesh route arrives.
func TestNavmeshRandomPairsFollow(t *testing.T) {
	for _, c := range []struct {
		id string
		n  int
	}{{"twin_river_5", 300}} {
		f := load(t, c.id)
		v := base(t, f)
		m := f.m
		rng := rand.New(rand.NewPCG(4, 2026))
		hub := gp(m, m.Bases[0].X, m.Bases[0].Z)
		pts := randomPoints(t, f, v, rng, 400, hub)
		if len(pts) < 100 {
			t.Fatalf("%s: only %d points", c.id, len(pts))
		}
		fails := 0
		var total float64
		for k := 0; k < c.n; k++ {
			a, b := pts[rng.IntN(len(pts))], pts[rng.IntN(len(pts))]
			sec, partial, err := follow(f, v, a, b)
			total += sec
			if err == nil && partial {
				err = fmt.Errorf("%v -> %v: partial", a, b)
			}
			if err != nil {
				fails++
				if fails <= 10 {
					t.Errorf("%s pair %d: %v", c.id, k, err)
				}
			}
		}
		t.Logf("%s: %d pairs, %d failed, %.0f s walked", c.id, c.n, fails, total)
		if fails > 0 {
			t.Fatalf("%s: %d/%d pairs failed", c.id, fails, c.n)
		}
	}
}

// A building (an extra box) cuts the navmesh: a route that went straight
// through its footprint goes around it, only the tiles it touches are
// rebuilt, and the version without it is unchanged.
func TestBuildingRebuild(t *testing.T) {
	f := load(t, "twin_river_5")
	m := f.m
	mesh := NewMesh(m, f.p.Radius, DefaultConfig)
	v0, err := mesh.Version(nil)
	if err != nil {
		t.Fatal(err)
	}
	l := func(p [][3]float32) float64 {
		s := 0.0
		for i := 1; i < len(p); i++ {
			s += math.Hypot(float64(p[i][0]-p[i-1][0]), float64(p[i][2]-p[i-1][2]))
		}
		return s
	}
	// an open spot near base A: a straight 24 m route along x through it
	var cx, cz float64
	var from, to [3]float64
	var pts0 [][3]float32
	found := false
	for k := 0; k < 400 && !found; k++ {
		cx, cz = m.Bases[0].X+float64(k%20)*3-20, m.Bases[0].Z+float64(k/20)*3-30
		if cx-12 < 2 || cx+12 > m.Size-2 || cz < 2 || cz > m.Size-2 {
			continue
		}
		from, to = gp(m, cx-12, cz), gp(m, cx+12, cz)
		var partial, ok bool
		pts0, partial, ok = v0.NewQuery().Path(from, to)
		found = ok && !partial && l(pts0) < 24.5
	}
	if !found {
		t.Fatal("no open spot for the wall")
	}
	gy := m.World.HeightAt(float32(cx), float32(cz))
	wall := sim.Box{Min: [3]float32{float32(cx) - 1, gy - 1, float32(cz) - 8}, Max: [3]float32{float32(cx) + 1, gy + 6, float32(cz) + 8}, ID: 7}
	before := mesh.Stats().Tiles
	t0 := time.Now()
	v1, err := mesh.Version([]sim.Box{wall})
	if err != nil {
		t.Fatal(err)
	}
	rebuilt := mesh.Stats().Tiles - before
	t.Logf("wall: %d tiles rebuilt in %v", rebuilt, time.Since(t0).Round(time.Microsecond))
	if rebuilt < 1 || rebuilt > 6 {
		t.Errorf("rebuilt %d tiles", rebuilt)
	}
	pts1, partial, ok := v1.NewQuery().Path(from, to)
	if !ok || partial {
		t.Fatalf("no route around the wall")
	}
	if l(pts1) < l(pts0)+2 {
		t.Errorf("route with the wall %.1f m, without %.1f m: not around it", l(pts1), l(pts0))
	}
	for _, p := range pts1 {
		if p[0] > wall.Min[0]-f.p.Radius && p[0] < wall.Max[0]+f.p.Radius && p[2] > wall.Min[2]-f.p.Radius && p[2] < wall.Max[2]+f.p.Radius {
			t.Errorf("corner %v inside the wall", p)
		}
	}
	// a goal inside the wall is not reachable: the route is partial
	if r, ok := v1.NewQuery().Plan(from, gp(m, cx, cz)); !ok || !r.Partial {
		t.Errorf("goal in the wall: ok %v partial %v", ok, r.Partial)
	}
	// a sim body with the wall in its world gets around it
	w := *m.World
	w.Boxes = append(append([]sim.Box(nil), m.World.Boxes...), wall)
	fw := &fixture{&mapdata.Map{}, f.p}
	*fw.m = *m
	fw.m.World = &w
	if _, _, err := follow(fw, v1, from, to); err != nil {
		t.Fatal(err)
	}
	// the old version still answers the old way; same box set = same version
	if pts, _, _ := v0.NewQuery().Path(from, to); l(pts) != l(pts0) {
		t.Errorf("version 0 changed")
	}
	if v, _ := mesh.Version([]sim.Box{wall}); v != v1 {
		t.Errorf("same boxes, new version")
	}
}

// Many goroutines query one version while new versions are built.
func TestConcurrentQueries(t *testing.T) {
	f := load(t, "twin_river_5")
	m := f.m
	mesh := For(m, 0)
	v, err := mesh.Version(nil)
	if err != nil {
		t.Fatal(err)
	}
	a, b := gp(m, m.Bases[0].X, m.Bases[0].Z), gp(m, m.Bases[1].X, m.Bases[1].Z)
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			q := v.NewQuery()
			for k := 0; k < 20; k++ {
				if _, partial, ok := q.Path(a, b); !ok || partial {
					t.Errorf("goroutine %d: no path", g)
					return
				}
				if k%5 == 0 {
					x := float32(60 + g*10 + k)
					box := sim.Box{Min: [3]float32{x, 0, 60}, Max: [3]float32{x + 2, 40, 62}, ID: uint32(100 + g*100 + k)}
					nv, err := mesh.Version([]sim.Box{box})
					if err != nil {
						t.Error(err)
						return
					}
					q.Retarget(nv)
				}
			}
		}(g)
	}
	wg.Wait()
}

func BenchmarkPath(b *testing.B) {
	f := load(b, "twin_river_5")
	v := base(b, f)
	m := f.m
	q := v.NewQuery()
	a, c := gp(m, m.Bases[0].X, m.Bases[0].Z), gp(m, m.Bases[1].X, m.Bases[1].Z)
	for b.Loop() {
		q.Path(a, c)
	}
}
