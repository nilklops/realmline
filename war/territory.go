package war

import (
	"math"
	"math/bits"

	"ryoiki/mapdata"
)

// Territory is the per-team control map (GDD §2.3): a mapdata.Grid ×
// mapdata.Grid cell grid over the map, one bitset per team. Sources are
// circles (bases, territory/frontier towers) keyed by an ID; a cell belongs
// to a circle when its centre lies inside it (distance <= r). Overlapping
// circles of one team count once (the team bitset is their OR); cells held
// by both teams are kept in both bitsets (Owner reports both) but count for
// neither team's area. The area denominator is the number of cells in the
// map's Territory mask; only cells inside it count.
//
// The bitsets are rebuilt only when a source is set or removed (a building
// completes or is destroyed); Area and Counts are cached.
type Territory struct {
	mp    *mapdata.Map
	mask  mapdata.Bitset
	total int

	src map[uint32]circle
	own [2]mapdata.Bitset

	onlyA, onlyB int
	ver          uint64
}

type circle struct {
	team    int
	x, z, r float64
}

// BaseID is the source ID of team's base circle. Building IDs (combat actor
// IDs: clients from 1, dummies from 1<<30) never reach this range.
func BaseID(team int) uint32 { return math.MaxUint32 - uint32(team) }

// NewTerritory makes an empty territory over mp (its Cell, GridOf and
// Masks.Territory).
func NewTerritory(mp *mapdata.Map) *Territory {
	t := &Territory{mp: mp, mask: mp.Masks.Territory, total: mp.Masks.Territory.Count(), src: map[uint32]circle{}}
	t.own[0], t.own[1] = mapdata.NewBitset(), mapdata.NewBitset()
	return t
}

// SetCircle adds or moves source id (team 0 = A, 1 = B). Setting an
// identical circle again changes nothing.
func (t *Territory) SetCircle(team int, id uint32, x, z, r float64) {
	if team != 0 && team != 1 {
		return
	}
	c := circle{team, x, z, r}
	if old, ok := t.src[id]; ok && old == c {
		return
	}
	t.src[id] = c
	t.rebuild()
}

// Remove drops source id (no-op if unknown).
func (t *Territory) Remove(id uint32) {
	if _, ok := t.src[id]; !ok {
		return
	}
	delete(t.src, id)
	t.rebuild()
}

// Reset removes every source.
func (t *Territory) Reset() {
	if len(t.src) == 0 {
		return
	}
	clear(t.src)
	t.rebuild()
}

func (t *Territory) rebuild() {
	clear(t.own[0])
	clear(t.own[1])
	for _, c := range t.src {
		t.fill(t.own[c.team], c)
	}
	t.onlyA, t.onlyB = 0, 0
	for k, m := range t.mask {
		a, b := t.own[0][k], t.own[1][k]
		t.onlyA += bits.OnesCount64(a &^ b & m)
		t.onlyB += bits.OnesCount64(b &^ a & m)
	}
	t.ver++
}

// fill sets every cell whose centre is inside c.
func (t *Territory) fill(dst mapdata.Bitset, c circle) {
	cell := t.mp.Cell
	i0, j0 := t.mp.GridOf(c.x-c.r, c.z-c.r)
	i1, j1 := t.mp.GridOf(c.x+c.r, c.z+c.r)
	r2 := c.r * c.r
	for j := j0; j <= j1; j++ {
		dz := (float64(j)+0.5)*cell - c.z
		for i := i0; i <= i1; i++ {
			dx := (float64(i)+0.5)*cell - c.x
			if dx*dx+dz*dz <= r2 {
				dst.Set(i, j)
			}
		}
	}
}

// Counts returns the mask cells held by A only, by B only, and the mask size.
func (t *Territory) Counts() (a, b, total int) { return t.onlyA, t.onlyB, t.total }

// Area returns each team's controlled share of the Territory mask (0..1),
// contested cells excluded.
func (t *Territory) Area() (a, b float64) {
	if t.total == 0 {
		return 0, 0
	}
	return float64(t.onlyA) / float64(t.total), float64(t.onlyB) / float64(t.total)
}

// Owner reports whether A and B hold the cell containing (x, z) (both may;
// the mask is not applied).
func (t *Territory) Owner(x, z float64) (a, b bool) {
	i, j := t.mp.GridOf(x, z)
	return t.own[0].Has(i, j), t.own[1].Has(i, j)
}

// Version increases whenever the bitsets are rebuilt.
func (t *Territory) Version() uint64 { return t.ver }

// Rows run-length encodes the grid, one row per z cell j (0..Grid-1). Each
// row is [v0, n0, v1, n1, ...] covering i = 0..Grid-1 left to right, where
// v is 0 none, 1 A, 2 B, 3 both (contested) and n > 0 is the run length;
// consecutive runs have different values. The Territory mask is not applied
// (the client has masks.png).
func (t *Territory) Rows() [][]int {
	rows := make([][]int, mapdata.Grid)
	for j := range rows {
		var row []int
		for i := 0; i < mapdata.Grid; i++ {
			v := 0
			if t.own[0].Has(i, j) {
				v |= 1
			}
			if t.own[1].Has(i, j) {
				v |= 2
			}
			if n := len(row); n > 0 && row[n-2] == v {
				row[n-1]++
			} else {
				row = append(row, v, 1)
			}
		}
		rows[j] = row
	}
	return rows
}
