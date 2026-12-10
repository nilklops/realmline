// Ported from recastnavigation DetourCrowd/Include/DetourProximityGrid.h and
// DetourCrowd/Source/DetourProximityGrid.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port.

package crowd

// ProximityGrid is a spatial hash of items with 2D bounds (dtProximityGrid).
// The crowd uses it to find neighbour agents.
type ProximityGrid struct {
	cellSize    float32
	invCellSize float32

	pool     []proximityItem
	poolHead int

	buckets []uint16

	bounds [4]int
}

type proximityItem struct {
	id   uint16
	x, y int16
	next uint16
}

func hashPos2(x, y, n int) int {
	return int((int32(x)*73856093)^(int32(y)*19349663)) & (n - 1)
}

// NewProximityGrid creates a grid holding up to poolSize item cells
// (dtProximityGrid::init). poolSize must be > 0 and cellSize > 0.
func NewProximityGrid(poolSize int, cellSize float32) *ProximityGrid {
	g := &ProximityGrid{}
	g.cellSize = cellSize
	g.invCellSize = 1.0 / g.cellSize

	// Allocate hashs buckets
	g.buckets = make([]uint16, nextPow2(uint32(poolSize)))

	// Allocate pool of items.
	g.pool = make([]proximityItem, poolSize)
	g.poolHead = 0

	g.Clear()
	return g
}

// Clear removes all items.
func (g *ProximityGrid) Clear() {
	for i := range g.buckets {
		g.buckets[i] = 0xffff
	}
	g.poolHead = 0
	g.bounds[0] = 0xffff
	g.bounds[1] = 0xffff
	g.bounds[2] = -0xffff
	g.bounds[3] = -0xffff
}

// AddItem adds item id to every cell overlapping the bounds. Items that do
// not fit in the pool are dropped.
func (g *ProximityGrid) AddItem(id uint16, minx, miny, maxx, maxy float32) {
	iminx := int(floorf(minx * g.invCellSize))
	iminy := int(floorf(miny * g.invCellSize))
	imaxx := int(floorf(maxx * g.invCellSize))
	imaxy := int(floorf(maxy * g.invCellSize))

	g.bounds[0] = min(g.bounds[0], iminx)
	g.bounds[1] = min(g.bounds[1], iminy)
	g.bounds[2] = max(g.bounds[2], imaxx)
	g.bounds[3] = max(g.bounds[3], imaxy)

	for y := iminy; y <= imaxy; y++ {
		for x := iminx; x <= imaxx; x++ {
			if g.poolHead < len(g.pool) {
				h := hashPos2(x, y, len(g.buckets))
				idx := uint16(g.poolHead)
				g.poolHead++
				item := &g.pool[idx]
				item.x = int16(x)
				item.y = int16(y)
				item.id = id
				item.next = g.buckets[h]
				g.buckets[h] = idx
			}
		}
	}
}

// QueryItems writes the ids of the items in the cells overlapping the bounds
// to ids (each id once, at most len(ids)) and returns how many were written.
func (g *ProximityGrid) QueryItems(minx, miny, maxx, maxy float32, ids []uint16) int {
	iminx := int(floorf(minx * g.invCellSize))
	iminy := int(floorf(miny * g.invCellSize))
	imaxx := int(floorf(maxx * g.invCellSize))
	imaxy := int(floorf(maxy * g.invCellSize))

	n := 0
	maxIds := len(ids)

	for y := iminy; y <= imaxy; y++ {
		for x := iminx; x <= imaxx; x++ {
			h := hashPos2(x, y, len(g.buckets))
			idx := g.buckets[h]
			for idx != 0xffff {
				item := &g.pool[idx]
				if int(item.x) == x && int(item.y) == y {
					// Check if the id exists already.
					i := 0
					for i != n && ids[i] != item.id {
						i++
					}
					// Item not found, add it.
					if i == n {
						if n >= maxIds {
							return n
						}
						ids[n] = item.id
						n++
					}
				}
				idx = item.next
			}
		}
	}
	return n
}

// ItemCountAt returns the number of items in cell (x, y).
func (g *ProximityGrid) ItemCountAt(x, y int) int {
	n := 0
	h := hashPos2(x, y, len(g.buckets))
	idx := g.buckets[h]
	for idx != 0xffff {
		item := &g.pool[idx]
		if int(item.x) == x && int(item.y) == y {
			n++
		}
		idx = item.next
	}
	return n
}

// Bounds returns the cell bounds of the added items: minx, miny, maxx, maxy.
func (g *ProximityGrid) Bounds() [4]int { return g.bounds }

// CellSize returns the cell size.
func (g *ProximityGrid) CellSize() float32 { return g.cellSize }
