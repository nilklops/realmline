package mapdata

import (
	"container/heap"
	"math"
	"slices"
	"sync"

	"ryoiki/sim"
)

// navGraph holds the standable surfaces of every cell: the terrain (when
// the cell is Playable, not too steep under the sim's slope rule and not
// filled by a prop) and the tops of props over the cell centre with head
// room above them (bridge decks). Surfaces of cell c are
// h[start[c]:start[c+1]]. Only static props are considered.
type navGraph struct {
	start []int32
	h     []float32
	box   []bool // surface is a prop top (not terrain)
	cell  []int32
	// linked: the surface links to at least one neighbouring surface. nodeAt
	// only picks linked surfaces, so an isolated prop top (a rock) is never
	// a start or goal: a body there snaps to linked ground within the
	// height window, and a target on the rock top has none and fails.
	linked []bool
	// clear[c] is the free width around cell c (FindPathClear): the
	// distance in metres from its centre to the nearest cell with no linked
	// surface (not Playable, too steep, filled by a prop) or the map edge,
	// approximated on the grid (chamfer distance between centres, minus
	// half a cell). 0 for such a cell itself.
	clear []float32
	pool  sync.Pool
}

// scratch is the per-search state, pooled so concurrent FindPath calls on
// one Map neither allocate per call nor share buffers.
type scratch struct {
	cost []float64
	prev []int32
	done []bool
	q    pq
}

func buildNav(m *Map) *navGraph {
	p := m.params
	g := &navGraph{start: make([]int32, Grid*Grid+1)}
	// blocked: a prop would be inside the body standing at y.
	blocked := func(x, z, y float32) bool {
		hit := false
		r := p.Radius
		m.PropsIn(float64(x-r), float64(z-r), float64(x+r), float64(z+r), func(pr *Prop) bool {
			hit = overlapXZ(pr, x, z, p.Radius) && pr.Min[1] < y+p.Height && pr.Max[1] > y+p.StepUp
			return !hit
		})
		return hit
	}
	for j := 0; j < Grid; j++ {
		for i := 0; i < Grid; i++ {
			c := j*Grid + i
			g.start[c] = int32(len(g.h))
			x, z := m.cellCentre(i, j)
			gy := m.World.HeightAt(x, z)
			add := func(y float32, box bool) {
				for k := g.start[c]; k < int32(len(g.h)); k++ {
					if absf(g.h[k]-y) < 1e-3 {
						return
					}
				}
				g.h, g.box, g.cell = append(g.h, y), append(g.box, box), append(g.cell, int32(c))
			}
			if m.Masks.Playable.Has(i, j) && !sim.TooSteep(m.World, p, x, z) && !blocked(x, z, gy) {
				add(gy, false)
			}
			// the tops of the props over the cell centre, in prop order (each once)
			var over []int
			m.PropsIn(float64(x), float64(z), float64(x), float64(z), func(pr *Prop) bool {
				if x > pr.Min[0] && x < pr.Max[0] && z > pr.Min[2] && z < pr.Max[2] {
					k := int(pr.ID &^ PropIDBase)
					if !slices.Contains(over, k) {
						over = append(over, k)
					}
				}
				return true
			})
			slices.Sort(over)
			for _, k := range over {
				pr := &m.Props[k]
				top := pr.Max[1]
				if top > gy && !blocked(x, z, top) {
					add(top, true)
				}
			}
		}
	}
	g.start[Grid*Grid] = int32(len(g.h))
	m.nav = g
	g.linked = make([]bool, len(g.h))
	for a := range g.h {
		c := int(g.cell[a])
		ci, cj := c%Grid, c/Grid
		for dj := -1; dj <= 1 && !g.linked[a]; dj++ {
			for di := -1; di <= 1; di++ {
				ni, nj := ci+di, cj+dj
				if (di == 0 && dj == 0) || ni < 0 || nj < 0 || ni >= Grid || nj >= Grid {
					continue
				}
				nc := nj*Grid + ni
				for b := g.start[nc]; b < g.start[nc+1]; b++ {
					if m.link(int32(a), b, float32(m.Cell*math.Hypot(float64(di), float64(dj)))) {
						g.linked[a] = true
					}
				}
			}
		}
	}
	g.clear = clearance(g, m.Cell)
	n := len(g.h)
	g.pool.New = func() any {
		return &scratch{cost: make([]float64, n), prev: make([]int32, n), done: make([]bool, n)}
	}
	return g
}

// clearance computes navGraph.clear: a two-pass chamfer distance transform
// (steps 1 and √2 cells) from the cells without a linked surface, the
// cells outside the map counting as such.
func clearance(g *navGraph, cell float64) []float32 {
	const inf = math.MaxFloat32
	d := make([]float32, Grid*Grid)
	for c := range d {
		d[c] = 0
		for s := g.start[c]; s < g.start[c+1]; s++ {
			if g.linked[s] {
				d[c] = inf // free; the passes below measure it
				break
			}
		}
	}
	const diag = float32(math.Sqrt2)
	at := func(i, j int) float32 {
		if i < 0 || j < 0 || i >= Grid || j >= Grid {
			return 0
		}
		return d[j*Grid+i]
	}
	for j := 0; j < Grid; j++ {
		for i := 0; i < Grid; i++ {
			c := j*Grid + i
			d[c] = min(d[c], at(i-1, j)+1, at(i, j-1)+1, at(i-1, j-1)+diag, at(i+1, j-1)+diag)
		}
	}
	for j := Grid - 1; j >= 0; j-- {
		for i := Grid - 1; i >= 0; i-- {
			c := j*Grid + i
			d[c] = min(d[c], at(i+1, j)+1, at(i, j+1)+1, at(i+1, j+1)+diag, at(i-1, j+1)+diag)
		}
	}
	for c := range d {
		d[c] = max(0, (d[c]-0.5)*float32(cell))
	}
	return d
}

func absf(v float32) float32 {
	if v < 0 {
		return -v
	}
	return v
}

// link reports whether a body can walk between surfaces a and b of
// neighbouring cells dist metres apart: terrain to terrain within the slope
// limit (each end already passed the sim's gradient rule) and with no
// too-steep rise at the quarter points between the centres, anything
// involving a prop top within the step-up height.
func (m *Map) link(a, b int32, dist float32) bool {
	g, p := m.nav, m.params
	dh := absf(g.h[a] - g.h[b])
	if !g.box[a] && !g.box[b] {
		if dh > dist*p.MaxSlopeTan+p.StepUp {
			return false
		}
		// a steep sliver between the two centres blocks the sim's walk
		// (it probes every Radius/2) even though both ends are walkable
		ca, cb := int(g.cell[a]), int(g.cell[b])
		ax, az := m.cellCentre(ca%Grid, ca/Grid)
		bx, bz := m.cellCentre(cb%Grid, cb/Grid)
		for k := 1; k < 4; k++ {
			f := float32(k) / 4
			x, z := ax+(bx-ax)*f, az+(bz-az)*f
			if m.World.HeightAt(x, z) > min(g.h[a], g.h[b]) && sim.TooSteep(m.World, p, x, z) {
				return false
			}
		}
		return true
	}
	return dh <= p.StepUp
}

type pqItem struct {
	node int32
	f    float64
}
type pq []pqItem

func (q pq) Len() int           { return len(q) }
func (q pq) Less(i, j int) bool { return q[i].f < q[j].f }
func (q pq) Swap(i, j int)      { q[i], q[j] = q[j], q[i] }
func (q *pq) Push(x any)        { *q = append(*q, x.(pqItem)) }
func (q *pq) Pop() any          { o := *q; it := o[len(o)-1]; *q = o[:len(o)-1]; return it }

// snapCells is how far (in cells) a position may be from the surface it is
// mapped to: a body touching a rock or a railing has its centre over a cell
// whose own surfaces it cannot stand on.
const snapCells = 3

// nodeAt maps a body position (x, feet y, z) to a surface: among linked
// surfaces within snapCells cells, the one nearest in 3D whose height is at
// most StepUp above the feet and at most Height below them. For a start
// (drop = true) any depth below is allowed, since a body can always walk
// or slide down (off a rock top, off a ledge in a cliff face); a goal keeps
// the window, so a rock top or a point in the air cannot be reached.
func (m *Map) nodeAt(pos [3]float64, drop bool) (int32, bool) {
	g, p := m.nav, m.params
	ci, cj := m.GridOf(pos[0], pos[2])
	best, bd := int32(-1), math.Inf(1)
	for dj := -snapCells; dj <= snapCells; dj++ {
		for di := -snapCells; di <= snapCells; di++ {
			i, j := ci+di, cj+dj
			if i < 0 || j < 0 || i >= Grid || j >= Grid {
				continue
			}
			c := j*Grid + i
			x, z := m.cellCentre(i, j)
			dxz := math.Hypot(float64(x)-pos[0], float64(z)-pos[2])
			for s := g.start[c]; s < g.start[c+1]; s++ {
				dy := pos[1] - float64(g.h[s])
				if !g.linked[s] || dy < -float64(p.StepUp) || (!drop && dy > float64(p.Height)) {
					continue
				}
				if d := dxz*dxz + dy*dy; d < bd {
					best, bd = s, d
				}
			}
		}
	}
	return best, best >= 0
}

// FindPath finds the shortest walk from `from` to `to` ([x, feet y, z] in
// metres) by A* over the Grid×Grid cells (8-connected, no corner cutting).
// Terrain cells must be Playable and pass the sim's slope rule; prop tops
// (bridge decks) are walkable at their height and terrain under them stays
// walkable when there is head room, so y decides whether a position over a
// bridge is on the deck or in the riverbed; a start may lie above its
// surface (a body can drop), a goal may not. path runs from `from` through
// the cell centres to `to` (x, z); walkSec is its horizontal length at the
// walking speed (config.movement_speed_mps). Buildings are not considered.
// Safe for concurrent use.
func FindPath(m *Map, from, to [3]float64) (path [][2]float64, walkSec float64, ok bool) {
	return FindPathClear(m, from, to, 0)
}

// FindPathClear is FindPath for a wider body: besides the start and the
// goal surfaces, it uses no surface whose cell has less than clearM metres
// of free width around it (navGraph.clear: the distance to a cell that is
// not Playable, too steep or filled by a prop). clearM 0 is FindPath.
func FindPathClear(m *Map, from, to [3]float64, clearM float64) (path [][2]float64, walkSec float64, ok bool) {
	return FindPathAvoid(m, from, to, clearM, nil)
}

// Rect is an axis-aligned area of the ground (x, z in metres).
type Rect struct{ MinX, MinZ, MaxX, MaxZ float64 }

func (r Rect) has(x, z float32) bool {
	return float64(x) >= r.MinX && float64(x) <= r.MaxX && float64(z) >= r.MinZ && float64(z) <= r.MaxZ
}

// FindPathAvoid is FindPathClear that also keeps out of the cells whose
// centre lies in one of avoid (buildings the caller knows of: the map's
// nav graph is static). The goal cell is never avoided.
func FindPathAvoid(m *Map, from, to [3]float64, clearM float64, avoid []Rect) (path [][2]float64, walkSec float64, ok bool) {
	g := m.nav
	start, ok1 := m.nodeAt(from, true)
	goal, ok2 := m.nodeAt(to, false)
	if !ok1 || !ok2 {
		return nil, 0, false
	}
	gc := int(g.cell[goal])
	gi, gj := gc%Grid, gc/Grid
	hx := func(c int32) float64 {
		di, dj := float64(int(c)%Grid-gi), float64(int(c)/Grid-gj)
		return math.Sqrt(di*di+dj*dj) * m.Cell
	}
	sc := g.pool.Get().(*scratch)
	defer g.pool.Put(sc)
	cost, prev, done := sc.cost, sc.prev, sc.done
	for k := range cost {
		cost[k], prev[k], done[k] = math.Inf(1), -1, false
	}
	sc.q = sc.q[:0]
	q := &sc.q
	cost[start] = 0
	heap.Push(q, pqItem{start, hx(g.cell[start])})
	found := false
	for q.Len() > 0 {
		a := heap.Pop(q).(pqItem).node
		if done[a] {
			continue
		}
		done[a] = true
		if a == goal {
			found = true
			break
		}
		c := int(g.cell[a])
		ci, cj := c%Grid, c/Grid
		for dj := -1; dj <= 1; dj++ {
			for di := -1; di <= 1; di++ {
				if di == 0 && dj == 0 {
					continue
				}
				ni, nj := ci+di, cj+dj
				if ni < 0 || nj < 0 || ni >= Grid || nj >= Grid {
					continue
				}
				nc := nj*Grid + ni
				step := m.Cell
				if di != 0 && dj != 0 {
					step *= math.Sqrt2
				}
				if nc != gc && ((clearM > 0 && float64(g.clear[nc]) < clearM) || avoided(m, avoid, ni, nj)) {
					continue
				}
				for b := g.start[nc]; b < g.start[nc+1]; b++ {
					if done[b] || !m.link(a, b, float32(step)) {
						continue
					}
					if di != 0 && dj != 0 && !(m.via(a, b, cj*Grid+ni) && m.via(a, b, nj*Grid+ci)) {
						continue
					}
					if nc2 := cost[a] + step; nc2 < cost[b] {
						cost[b], prev[b] = nc2, a
						heap.Push(q, pqItem{b, nc2 + hx(g.cell[b])})
					}
				}
			}
		}
	}
	if !found {
		return nil, 0, false
	}
	var nodes []int32
	for k := goal; k >= 0; k = prev[k] {
		nodes = append(nodes, k)
	}
	path = append(path, [2]float64{from[0], from[2]})
	for k := len(nodes) - 1; k >= 0; k-- {
		c := int(g.cell[nodes[k]])
		x, z := m.cellCentre(c%Grid, c/Grid)
		path = append(path, [2]float64{float64(x), float64(z)})
	}
	path = append(path, [2]float64{to[0], to[2]})
	l := 0.0
	for k := 1; k < len(path); k++ {
		l += math.Hypot(path[k][0]-path[k-1][0], path[k][1]-path[k-1][1])
	}
	return path, l / float64(m.params.Speed), true
}

func avoided(m *Map, avoid []Rect, i, j int) bool {
	if len(avoid) == 0 {
		return false
	}
	x, z := m.cellCentre(i, j)
	for _, r := range avoid {
		if r.has(x, z) {
			return true
		}
	}
	return false
}

// via reports whether orthogonal cell c has a surface linking both a and b
// (so a diagonal move from a to b does not cut a corner).
func (m *Map) via(a, b int32, c int) bool {
	g := m.nav
	for s := g.start[c]; s < g.start[c+1]; s++ {
		if m.link(a, s, float32(m.Cell)) && m.link(s, b, float32(m.Cell)) {
			return true
		}
	}
	return false
}
