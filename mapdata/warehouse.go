package mapdata

import (
	"math"
	"strings"

	"ryoiki/data"
)

// The team warehouse (倉庫) as a building at each home base: a plank
// storehouse under a roof in the team's colours with a hanging sign, crates
// on one side and barrels on the other. Its place is derived at load time
// from the base and the terrain (no map file names it), so every war map —
// a new one included — gets one:
//
//   - candidates on rings of WarehouseRadii round the base, at angles off
//     the base→map-centre direction (WarehouseTurns, sides first: the way
//     out to the battle stays clear), the layout's front facing the base
//     (a quarter turn: the boxes stay axis-aligned);
//   - a candidate needs every cell under the layout (plus a margin)
//     Playable and dry, no prop within WarehouseClearM, ground within
//     WarehouseFlatM over the layout and within WarehouseRiseM of the base
//     (the same plateau), and a walkable straight line base→front;
//   - the first that keeps every path the base had (to the enemy base and
//     each crystal node) and slows none by more than WarehouseDetourSec is
//     taken (the navmesh is rebuilt with it to check).
//
// On a rotate180 map (meta symmetry, bases twins) team B's warehouse is the
// exact rotated twin of team A's. The pieces are appended to Props (kinds
// storehouse, crate, barrel; Look "team0"/"team1" for the colours; Face to
// the base), so they collide, the navmesh avoids them and clients get them
// as boxes and in welcome.mapInfo; the cells under them (and within
// WarehouseKeepBuildM) lose Buildable.

// Warehouse is a team's placed warehouse: the storehouse box's centre on
// the ground and the side its front faces.
type Warehouse struct {
	X, Y, Z float64
	Face    string
	// Props are the indices of its pieces in Map.Props.
	Props []int
}

var (
	// WarehouseRadii: rings round the base tried, nearest the preferred first.
	WarehouseRadii = []float64{11, 12.5, 9.5, 14, 16}
	// WarehouseTurns: degrees off the base→centre direction, in order.
	WarehouseTurns = []float64{100, -100, 80, -80, 125, -125, 145, -145, 60, -60, 165, -165, 180}
)

const (
	WarehouseClearM     = 1.5  // no prop this close to the layout
	WarehouseFlatM      = 0.9  // ground range under the layout
	WarehouseRiseM      = 2.0  // |ground − base ground|
	WarehouseDetourSec  = 1.0  // longest allowed slowdown of a base path
	WarehouseKeepBuildM = 0.75 // no building this close to a piece
	warehouseStepM      = 0.45 // walkable rise per 0.5 m on the line base→front
	whGrain             = 0.125
)

// whPiece is one box of the layout in its own frame: u along the front
// (right as seen from the base), v back from the front line; h tall over
// the highest ground under it.
type whPiece struct {
	kind           string
	u0, u1, v0, v1 float64
	h              float64
}

// whLayout: the storehouse (4.5 × 3 m), crates on its right, barrels on its left.
var whLayout = []whPiece{
	{"storehouse", -2.25, 2.25, 0, 3, 3.625},
	{"crate", 2.5, 3.5, 0.25, 1.25, 0.875},
	{"crate", 2.5, 3.625, 1.5, 2.625, 1.125},
	{"barrel", -3.25, -2.5, 0.375, 1.125, 1},
	{"barrel", -3.25, -2.5, 1.375, 2.125, 1},
	{"barrel", -4.125, -3.375, 0.75, 1.5, 1},
}

// faceVec is the unit vector a face looks along (n = −z, s = +z, w = −x, e = +x).
func faceVec(f string) (float64, float64) {
	switch f {
	case "n":
		return 0, -1
	case "s":
		return 0, 1
	case "w":
		return -1, 0
	}
	return 1, 0
}

var oppFace = map[string]string{"n": "s", "s": "n", "w": "e", "e": "w"}

// wantsWarehouse: war maps (mode war_*), not the practice range or the
// tutorial stage (its scripted points own the ground round its bases).
func wantsWarehouse(def *data.MapDef) bool {
	return def != nil && strings.HasPrefix(def.ModeID, "war_") && !def.Range && !def.Tutorial
}

// whRect is a piece's XZ rectangle in the world for a layout whose
// storehouse centre is (cx, cz) and whose front looks along face.
func whRect(p whPiece, cx, cz float64, face string) Rect {
	fx, fz := faceVec(face)
	ux, uz := -fz, fx // u: the front's right as seen from the base (facing −face)
	// the storehouse's centre is at v = 1.5: the front line is 1.5 m toward the base
	ox, oz := cx+1.5*fx, cz+1.5*fz
	pt := func(u, v float64) (float64, float64) { return ox + u*ux - v*fx, oz + u*uz - v*fz }
	ax, az := pt(p.u0, p.v0)
	bx, bz := pt(p.u1, p.v1)
	return Rect{math.Min(ax, bx), math.Min(az, bz), math.Max(ax, bx), math.Max(az, bz)}
}

// groundRange: the lowest and highest terrain over r (0.25 m samples).
func (m *Map) groundRange(r Rect) (lo, hi float64) {
	lo, hi = math.Inf(1), math.Inf(-1)
	for x := r.MinX; x <= r.MaxX+1e-9; x += 0.25 {
		for z := r.MinZ; z <= r.MaxZ+1e-9; z += 0.25 {
			h := float64(m.World.HeightAt(float32(x), float32(z)))
			lo, hi = math.Min(lo, h), math.Max(hi, h)
		}
	}
	return lo, hi
}

// whFits: the cheap tests of a candidate (no navmesh).
func (m *Map) whFits(b Vec2, cx, cz float64, face string) bool {
	bg := float64(m.World.HeightAt(float32(b.X), float32(b.Z)))
	all := Rect{math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)}
	for _, p := range whLayout {
		r := whRect(p, cx, cz, face)
		all = Rect{math.Min(all.MinX, r.MinX), math.Min(all.MinZ, r.MinZ), math.Max(all.MaxX, r.MaxX), math.Max(all.MaxZ, r.MaxZ)}
	}
	// the margin round it: a body walks round it on playable, dry ground
	mg := WarehouseClearM
	if all.MinX-mg < 0 || all.MinZ-mg < 0 || all.MaxX+mg > m.Size || all.MaxZ+mg > m.Size {
		return false
	}
	i0, j0 := m.GridOf(all.MinX-mg, all.MinZ-mg)
	i1, j1 := m.GridOf(all.MaxX+mg, all.MaxZ+mg)
	for j := j0; j <= j1; j++ {
		for i := i0; i <= i1; i++ {
			if !m.Masks.Playable.Has(i, j) || m.Masks.Water.Has(i, j) {
				return false
			}
		}
	}
	free := true
	m.PropsIn(all.MinX-mg, all.MinZ-mg, all.MaxX+mg, all.MaxZ+mg, func(p *Prop) bool {
		free = float64(p.Max[0]) <= all.MinX-mg || float64(p.Min[0]) >= all.MaxX+mg || float64(p.Max[2]) <= all.MinZ-mg || float64(p.Min[2]) >= all.MaxZ+mg
		return free
	})
	if !free {
		return false
	}
	lo, hi := m.groundRange(Rect{all.MinX - 0.5, all.MinZ - 0.5, all.MaxX + 0.5, all.MaxZ + 0.5})
	if hi-lo > WarehouseFlatM || math.Abs(lo-bg) > WarehouseRiseM || math.Abs(hi-bg) > WarehouseRiseM {
		return false
	}
	// a walkable straight line from the base to the middle of the front (1 m out)
	fx, fz := faceVec(face)
	tx, tz := cx+2.5*fx, cz+2.5*fz
	d := math.Hypot(tx-b.X, tz-b.Z)
	n := int(math.Ceil(d / 0.5))
	prev := bg
	for k := 1; k <= n; k++ {
		t := float64(k) / float64(n)
		x, z := b.X+(tx-b.X)*t, b.Z+(tz-b.Z)*t
		i, j := m.GridOf(x, z)
		if !m.Masks.Playable.Has(i, j) || m.Masks.Water.Has(i, j) {
			return false
		}
		h := float64(m.World.HeightAt(float32(x), float32(z)))
		if math.Abs(h-prev) > warehouseStepM {
			return false
		}
		prev = h
	}
	return true
}

// whPieces makes the props of a layout (team's look) at (cx, cz).
func (m *Map) whPieces(team int, cx, cz float64, face string) []Prop {
	look := "team0"
	if team == 1 {
		look = "team1"
	}
	out := make([]Prop, 0, len(whLayout))
	for _, p := range whLayout {
		r := whRect(p, cx, cz, face)
		lo, hi := m.groundRange(r)
		bottom := lo - 0.25
		if p.kind != "storehouse" {
			bottom = lo
		}
		out = append(out, Prop{Kind: p.kind, Face: face, Look: look,
			Min: [3]float32{float32(r.MinX), float32(bottom), float32(r.MinZ)},
			Max: [3]float32{float32(r.MaxX), float32(hi + p.h), float32(r.MaxZ)}})
	}
	return out
}

// whCandidates lists the (centre, face) candidates of team's base in order.
func (m *Map) whCandidates(team int) [][2]float64 {
	b := m.Bases[team]
	a0 := math.Atan2(m.Size/2-b.Z, m.Size/2-b.X)
	var out [][2]float64
	for _, r := range WarehouseRadii {
		for _, deg := range WarehouseTurns {
			a := a0 + deg*math.Pi/180
			cx := math.Round((b.X+r*math.Cos(a))/whGrain) * whGrain
			cz := math.Round((b.Z+r*math.Sin(a))/whGrain) * whGrain
			out = append(out, [2]float64{cx, cz})
		}
	}
	return out
}

// whFace: the front faces the base (the larger axis of base − centre).
func whFace(b Vec2, cx, cz float64) string {
	dx, dz := b.X-cx, b.Z-cz
	if math.Abs(dx) >= math.Abs(dz) {
		if dx > 0 {
			return "e"
		}
		return "w"
	}
	if dz > 0 {
		return "s"
	}
	return "n"
}

// basePaths: the walk time from team's base to the enemy base and to each
// crystal node (-1: no path).
func (m *Map) basePaths(team int) []float64 {
	b := m.Bases[team]
	from := [3]float64{b.X, float64(m.World.HeightAt(float32(b.X), float32(b.Z))), b.Z}
	var goals [][2]float64
	e := m.Bases[1-team]
	goals = append(goals, [2]float64{e.X, e.Z})
	for _, c := range m.Crystals {
		goals = append(goals, [2]float64{c.X, c.Z})
	}
	out := make([]float64, len(goals))
	for k, g := range goals {
		to := [3]float64{g[0], float64(m.World.HeightAt(float32(g[0]), float32(g[1]))), g[1]}
		if _, s, ok := FindPath(m, from, to); ok {
			out[k] = s
		} else {
			out[k] = -1
		}
	}
	return out
}

// placeWarehouses puts both teams' warehouses on m (Load: after the props
// and bases, with the navmesh built; it rebuilds it). symmetric: the map is
// a rotate180 twin, so team B's is team A's rotated.
func (m *Map) placeWarehouses(symmetric bool) {
	n0 := len(m.Props)
	before := [2][]float64{m.basePaths(0), m.basePaths(1)}
	ok := func(team int) bool {
		front := m.Warehouses[team]
		fx, fz := faceVec(front.Face)
		b := m.Bases[team]
		from := [3]float64{b.X, float64(m.World.HeightAt(float32(b.X), float32(b.Z))), b.Z}
		tx, tz := front.X+2.5*fx, front.Z+2.5*fz
		if _, _, reach := FindPath(m, from, [3]float64{tx, float64(m.World.HeightAt(float32(tx), float32(tz))), tz}); !reach {
			return false
		}
		after := m.basePaths(team)
		for k, s := range before[team] {
			if s >= 0 && (after[k] < 0 || after[k] > s+WarehouseDetourSec) {
				return false
			}
		}
		return true
	}
	add := func(team int, ps []Prop, cx, cz float64, face string) {
		w := Warehouse{X: cx, Z: cz, Y: float64(m.World.HeightAt(float32(cx), float32(cz))), Face: face}
		for _, p := range ps {
			w.Props = append(w.Props, len(m.Props))
			m.Props = append(m.Props, p)
		}
		m.Warehouses[team] = w
	}
	// twin: team A's pieces turned 180° about the centre (exact: every value is a multiple of 1/8 m)
	twin := func(ps []Prop) []Prop {
		S := float32(m.Size)
		out := make([]Prop, len(ps))
		for k, p := range ps {
			out[k] = Prop{Kind: p.Kind, Face: oppFace[p.Face], Look: "team1",
				Min: [3]float32{S - p.Max[0], p.Min[1], S - p.Max[2]},
				Max: [3]float32{S - p.Min[0], p.Max[1], S - p.Min[2]}}
		}
		return out
	}
	undo := func(n int) {
		m.Props = m.Props[:n]
		m.indexProps()
	}
	m.Warehouses = [2]Warehouse{}
	teams := []int{0, 1}
	if symmetric {
		teams = []int{0}
	}
	for _, team := range teams {
		b := m.Bases[team]
		for _, c := range m.whCandidates(team) {
			face := whFace(b, c[0], c[1])
			if !m.whFits(b, c[0], c[1], face) {
				continue
			}
			n := len(m.Props)
			ps := m.whPieces(team, c[0], c[1], face)
			add(team, ps, c[0], c[1], face)
			if symmetric {
				add(1, twin(ps), m.Size-c[0], m.Size-c[1], oppFace[face])
			}
			m.indexProps()
			buildNav(m)
			if ok(team) && (!symmetric || ok(1)) {
				break
			}
			undo(n)
			m.Warehouses[team] = Warehouse{}
			if symmetric {
				m.Warehouses[1] = Warehouse{}
			}
		}
	}
	if len(m.Props) == n0 {
		buildNav(m)
		return
	}
	// no building on or right by the pieces (the client clears the same cells: welcome.mapInfo)
	for _, p := range m.Props[n0:] {
		m.ClearBuildable(p)
	}
	m.indexProps()
	buildNav(m)
}

// ClearBuildable takes Buildable off every cell whose centre lies within
// WarehouseKeepBuildM of p's XZ rectangle.
func (m *Map) ClearBuildable(p Prop) {
	k := WarehouseKeepBuildM
	x0, z0 := float64(p.Min[0])-k, float64(p.Min[2])-k
	x1, z1 := float64(p.Max[0])+k, float64(p.Max[2])+k
	i0, j0 := m.GridOf(x0, z0)
	i1, j1 := m.GridOf(x1, z1)
	for j := j0; j <= j1; j++ {
		for i := i0; i <= i1; i++ {
			x, z := (float64(i)+0.5)*m.Cell, (float64(j)+0.5)*m.Cell
			if x > x0 && x < x1 && z > z0 && z < z1 {
				m.Masks.Buildable.Clear(i, j)
			}
		}
	}
}

// HasWarehouse reports whether team has a placed warehouse.
func (m *Map) HasWarehouse(team int) bool {
	return team >= 0 && team < 2 && len(m.Warehouses[team].Props) > 0
}
