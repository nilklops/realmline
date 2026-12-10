package crowd_test

import (
	"slices"
	"testing"

	"ryoiki/nav/crowd"
)

func TestProximityGrid(t *testing.T) {
	g := crowd.NewProximityGrid(32, 1)
	g.AddItem(1, 0.1, 0.1, 0.9, 0.9)   // cell (0,0)
	g.AddItem(2, 0.5, 0.5, 1.5, 1.5)   // cells (0..1, 0..1)
	g.AddItem(3, -3.2, 5.5, -3.1, 5.6) // cell (-4,5)

	ids := make([]uint16, 8)
	n := g.QueryItems(0, 0, 0.5, 0.5, ids)
	got := slices.Sorted(slices.Values(ids[:n]))
	if !slices.Equal(got, []uint16{1, 2}) {
		t.Errorf("query cell (0,0): %v", got)
	}
	// Item 2 covers four cells but is reported once.
	n = g.QueryItems(0, 0, 1.9, 1.9, ids)
	if n != 2 {
		t.Errorf("query (0..1): %v", ids[:n])
	}
	n = g.QueryItems(-4, 5, -3, 5, ids)
	if n != 1 || ids[0] != 3 {
		t.Errorf("query (-4,5): %v", ids[:n])
	}
	if n := g.QueryItems(10, 10, 11, 11, ids); n != 0 {
		t.Errorf("empty query: %v", ids[:n])
	}
	// Results are cut at len(ids).
	if n := g.QueryItems(0, 0, 1.9, 1.9, ids[:1]); n != 1 {
		t.Errorf("limited query: %d", n)
	}
	if c := g.ItemCountAt(1, 1); c != 1 {
		t.Errorf("count at (1,1) = %d", c)
	}
	if c := g.ItemCountAt(0, 0); c != 2 {
		t.Errorf("count at (0,0) = %d", c)
	}
	if b := g.Bounds(); b != [4]int{-4, 0, 1, 5} {
		t.Errorf("bounds %v", b)
	}
	if g.CellSize() != 1 {
		t.Errorf("cell size %v", g.CellSize())
	}

	g.Clear()
	if n := g.QueryItems(-10, -10, 10, 10, ids); n != 0 {
		t.Errorf("after clear: %v", ids[:n])
	}
	if b := g.Bounds(); b != [4]int{0xffff, 0xffff, -0xffff, -0xffff} {
		t.Errorf("bounds after clear %v", b)
	}
}

func TestProximityGridPoolFull(t *testing.T) {
	g := crowd.NewProximityGrid(4, 1)
	g.AddItem(1, 0, 0, 2.5, 0.5) // 3 cells
	g.AddItem(2, 0, 0, 1.5, 0.5) // only 1 more cell fits
	ids := make([]uint16, 8)
	n := g.QueryItems(1, 0, 1, 0, ids)
	if n != 1 || ids[0] != 1 {
		t.Errorf("cell (1,0): %v, want only item 1 (pool full)", ids[:n])
	}
	n = g.QueryItems(0, 0, 0, 0, ids)
	if n != 2 {
		t.Errorf("cell (0,0): %v", ids[:n])
	}
}
