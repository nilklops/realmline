package mapdata

import (
	"container/heap"
	"encoding/json"
	"image/png"
	"math"
	"os"
	"testing"

	"ryoiki/data"
)

// M11 battlefield dressing: every war map carries groves, rocks, ruins,
// huts... inside the battlefield as "scenery" props (collision boxes the
// client draws as models) and decor cells (meta.json decor: low walk-through
// decor). The rules:
//   - an obstacle matches the masks: the cells it blocks (centre within the
//     body radius of its box) are neither playable nor buildable, and no cell
//     under its box is buildable;
//   - decor lies only on playable, unbuildable, dry ground: never on a spawn
//     cell, a paved lane (ground.png), near a crystal node (11 m) or a base
//     (22 m);
//   - between every two objectives (bases, crystal nodes) there is a clear way
//     that never steps on decor nor comes within 1.5 m of the dressing, at
//     most 3 % longer than the shortest walk;
//   - the dressing is rotate180-symmetric, model, look, variant and scale
//     included, its turn turned by two quarters.
var dressedMaps = []string{"twin_river_5", "shoro_15", "kirinuma_5", "shirakaba_5", "hoshimi_5", "akatsuchi_5", "yakeishi_5",
	"takane_30", "yatsuhashi_30", "chihiro_30", "homura_50", "shiramo_50", "amatsu_50", "sakaino_100"}

type sceneryJSON struct {
	Kind    string     `json:"kind"`
	Min     [3]float64 `json:"min"`
	Max     [3]float64 `json:"max"`
	Model   string     `json:"model"`
	Look    string     `json:"look"`
	Variant int        `json:"variant"`
	Turn    int        `json:"turn"`
	Scale   float64    `json:"scale"`
	At      []float64  `json:"at"`
}

func TestWarMapsDressing(t *testing.T) {
	ms, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	p, err := ms.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	r := float64(p.Radius)
	for _, id := range dressedMaps {
		t.Run(id, func(t *testing.T) {
			dir := "../maps/" + id
			m, err := Load(dir, ms.Maps[id], p)
			if err != nil {
				t.Fatal(err)
			}
			var props []sceneryJSON
			var meta struct {
				Decor [][3]int `json:"decor"`
			}
			readJSONT(t, dir+"/props.json", &props)
			readJSONT(t, dir+"/meta.json", &meta)
			ground := readGround(t, dir+"/ground.png")
			cell := m.Cell
			centre := func(i, j int) (float64, float64) { return (float64(i) + 0.5) * cell, (float64(j) + 0.5) * cell }

			// the obstacles
			var dress []sceneryJSON
			for _, q := range props {
				if q.Kind != "scenery" {
					continue
				}
				dress = append(dress, q)
				if q.Model == "" || q.Turn < 0 || q.Turn > 3 || q.Scale < 0.8 || q.Scale > 1.2 || len(q.At) != 3 {
					t.Fatalf("scenery prop %+v", q)
				}
				if q.At[0] < q.Min[0]-1 || q.At[0] > q.Max[0]+1 || q.At[2] < q.Min[2]-1 || q.At[2] > q.Max[2]+1 || q.Max[1]-q.At[1] < 0.6 { // a leaning trunk sits off its anchor
					t.Fatalf("scenery %s anchor %v outside its box %v..%v", q.Model, q.At, q.Min, q.Max)
				}
				i0, j0 := m.GridOf(q.Min[0]-r, q.Min[2]-r)
				i1, j1 := m.GridOf(q.Max[0]+r, q.Max[2]+r)
				for j := j0; j <= j1; j++ {
					for i := i0; i <= i1; i++ {
						x, z := centre(i, j)
						in := x > q.Min[0]-r && x < q.Max[0]+r && z > q.Min[2]-r && z < q.Max[2]+r
						under := x > q.Min[0] && x < q.Max[0] && z > q.Min[2] && z < q.Max[2]
						if in && m.Masks.Playable.Has(i, j) {
							t.Fatalf("%s at %v blocks cell (%d,%d) but it is playable", q.Model, q.At, i, j)
						}
						if (in || under) && m.Masks.Buildable.Has(i, j) {
							t.Fatalf("%s at %v: cell (%d,%d) under it is buildable", q.Model, q.At, i, j)
						}
					}
				}
			}
			if len(dress) < 100 {
				t.Fatalf("only %d dressing obstacles", len(dress))
			}
			// symmetric, models and all
			type key struct {
				model, look string
				variant     int
				scale       float64
			}
			for _, a := range dress {
				ok := false
				for _, b := range dress {
					if (key{a.Model, a.Look, a.Variant, a.Scale}) == (key{b.Model, b.Look, b.Variant, b.Scale}) && b.Turn == (a.Turn+2)%4 &&
						math.Abs(a.At[0]+b.At[0]-m.Size) < 0.01 && math.Abs(a.At[2]+b.At[2]-m.Size) < 0.01 && a.At[1] == b.At[1] {
						ok = true
						break
					}
				}
				if !ok {
					t.Fatalf("%s at %v has no rotated twin", a.Model, a.At)
				}
			}

			// the decor cells
			decor := make([]bool, Grid*Grid)
			n := 0
			for _, run := range meta.Decor {
				for i := run[1]; i < run[2]; i++ {
					decor[run[0]*Grid+i] = true
					n++
				}
			}
			if n < 1000 {
				t.Fatalf("only %d decor cells", n)
			}
			for j := 0; j < Grid; j++ {
				for i := 0; i < Grid; i++ {
					if !decor[j*Grid+i] {
						continue
					}
					x, z := centre(i, j)
					switch {
					case !m.Masks.Playable.Has(i, j), m.Masks.Buildable.Has(i, j), m.Masks.Water.Has(i, j), m.Masks.Spawn.Has(i, j):
						t.Fatalf("decor cell (%d,%d): playable %v buildable %v water %v spawn %v", i, j,
							m.Masks.Playable.Has(i, j), m.Masks.Buildable.Has(i, j), m.Masks.Water.Has(i, j), m.Masks.Spawn.Has(i, j))
					case ground != nil && ground[j*Grid+i] != 0:
						t.Fatalf("decor cell (%d,%d) on a paved lane", i, j)
					case decor[(Grid-1-j)*Grid+Grid-1-i] != true:
						t.Fatalf("decor cell (%d,%d) has no rotated twin", i, j)
					}
					for _, c := range m.Crystals {
						if math.Hypot(x-c.X, z-c.Z) < 11 {
							t.Fatalf("decor cell (%d,%d) %.1f m from node %s", i, j, math.Hypot(x-c.X, z-c.Z), c.ID)
						}
					}
					for _, b := range m.Bases {
						if math.Hypot(x-b.X, z-b.Z) < 22 {
							t.Fatalf("decor cell (%d,%d) %.1f m from a base", i, j, math.Hypot(x-b.X, z-b.Z))
						}
					}
				}
			}

			// a clear way between every two objectives
			near := make([]bool, Grid*Grid) // within 1.5 m of the dressing
			for _, q := range dress {
				i0, j0 := m.GridOf(q.Min[0]-1.5, q.Min[2]-1.5)
				i1, j1 := m.GridOf(q.Max[0]+1.5, q.Max[2]+1.5)
				for j := j0; j <= j1; j++ {
					for i := i0; i <= i1; i++ {
						x, z := centre(i, j)
						dx := x - math.Max(q.Min[0], math.Min(x, q.Max[0]))
						dz := z - math.Max(q.Min[2], math.Min(z, q.Max[2]))
						if dx*dx+dz*dz < 1.5*1.5 {
							near[j*Grid+i] = true
						}
					}
				}
			}
			h := walkHeights(m)
			all := func(c int) bool { return m.Masks.Playable.Has(c%Grid, c/Grid) }
			clear := func(c int) bool { return all(c) && !decor[c] && !near[c] }
			pts := [][2]float64{{m.Bases[0].X, m.Bases[0].Z}, {m.Bases[1].X, m.Bases[1].Z}}
			for _, c := range m.Crystals {
				pts = append(pts, [2]float64{c.X, c.Z})
			}
			for a := range pts {
				i, j := m.GridOf(pts[a][0], pts[a][1])
				free := gridDijkstra(m, h, j*Grid+i, all)
				cl := gridDijkstra(m, h, j*Grid+i, func(c int) bool { return c == j*Grid+i || clear(c) || nearPt(m, c, pts, 12) && all(c) })
				for b := a + 1; b < len(pts); b++ {
					bi, bj := m.GridOf(pts[b][0], pts[b][1])
					d0, d1 := free[bj*Grid+bi], cl[bj*Grid+bi]
					if math.IsInf(d0, 1) {
						t.Fatalf("objective %d -> %d: no way at all", a, b)
					}
					if d1 > d0*1.03+cell {
						t.Errorf("objective %d -> %d: the clear way is %.0f m, the shortest %.0f m", a, b, d1, d0)
					}
				}
			}
		})
	}
}

// nearPt: cell c is within r m of one of pts (the objectives themselves: a node's surround may hold dressing
// beyond its keep-out, the way only needs to reach it)
func nearPt(m *Map, c int, pts [][2]float64, r float64) bool {
	x, z := (float64(c%Grid)+0.5)*m.Cell, (float64(c/Grid)+0.5)*m.Cell
	for _, p := range pts {
		if math.Hypot(x-p[0], z-p[1]) < r {
			return true
		}
	}
	return false
}

func readJSONT(t *testing.T, path string, v any) {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, v); err != nil {
		t.Fatalf("%s: %v", path, err)
	}
}

// readGround is ground.png (0 = unpaved), nil when the map has none.
func readGround(t *testing.T, path string) []uint8 {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	img, err := png.Decode(f)
	if err != nil {
		t.Fatal(err)
	}
	out := make([]uint8, Grid*Grid)
	for j := 0; j < Grid; j++ {
		for i := 0; i < Grid; i++ {
			r, _, _, _ := img.At(i, j).RGBA()
			out[j*Grid+i] = uint8(r >> 8)
		}
	}
	return out
}

// walkHeights is the height a body walks at in each cell: the terrain, or a bridge deck over it.
func walkHeights(m *Map) []float64 {
	h := make([]float64, Grid*Grid)
	for c := range h {
		x, z := (float64(c%Grid)+0.5)*m.Cell, (float64(c/Grid)+0.5)*m.Cell
		h[c] = float64(m.World.HeightAt(float32(x), float32(z)))
		for _, p := range m.Props {
			if p.Kind == "bridge" && x > float64(p.Min[0]) && x < float64(p.Max[0]) && z > float64(p.Min[2]) && z < float64(p.Max[2]) {
				h[c] = math.Max(h[c], float64(p.Max[1]))
			}
		}
	}
	return h
}

type dItem struct {
	c int
	d float64
}
type dHeap []dItem

func (h dHeap) Len() int           { return len(h) }
func (h dHeap) Less(i, j int) bool { return h[i].d < h[j].d }
func (h dHeap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *dHeap) Push(x any)        { *h = append(*h, x.(dItem)) }
func (h *dHeap) Pop() any          { o := *h; x := o[len(o)-1]; *h = o[:len(o)-1]; return x }

// gridDijkstra: walking distance (m) from cell s over the cells ok allows, 8-connected, a step allowed
// when the rise is within a 45° slope plus the step-up (as the generator's routes).
func gridDijkstra(m *Map, h []float64, s int, ok func(int) bool) []float64 {
	d := make([]float64, Grid*Grid)
	for k := range d {
		d[k] = math.Inf(1)
	}
	d[s] = 0
	q := &dHeap{{s, 0}}
	for q.Len() > 0 {
		it := heap.Pop(q).(dItem)
		if it.d > d[it.c] {
			continue
		}
		i, j := it.c%Grid, it.c/Grid
		for dj := -1; dj <= 1; dj++ {
			for di := -1; di <= 1; di++ {
				if di == 0 && dj == 0 {
					continue
				}
				ni, nj := i+di, j+dj
				if ni < 0 || nj < 0 || ni >= Grid || nj >= Grid {
					continue
				}
				c := nj*Grid + ni
				if !ok(c) {
					continue
				}
				step := m.Cell
				if di != 0 && dj != 0 {
					step *= math.Sqrt2
				}
				if math.Abs(h[c]-h[it.c]) > step+0.4 {
					continue
				}
				if nd := it.d + step; nd < d[c] {
					d[c] = nd
					heap.Push(q, dItem{c, nd})
				}
			}
		}
	}
	return d
}
