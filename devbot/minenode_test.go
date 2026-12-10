package devbot

import (
	"fmt"
	"testing"

	"ryoiki/mapdata"
)

// mineNode spreads miners over the crystal nodes on their own half
// (nearest first, by index); with none on the own half it takes the
// nearest node.
func TestMineNode(t *testing.T) {
	own, enemy := [2]float64{50, 225}, [2]float64{400, 225}
	nodes := []mapdata.CrystalNode{
		{ID: "c1", X: 102, Z: 185}, {ID: "c2", X: 348, Z: 265}, {ID: "c3", X: 225, Z: 225},
		{ID: "c4", X: 179, Z: 372}, {ID: "c5", X: 271, Z: 78},
	}
	want := []string{"102,185", "179,372", "102,185"}
	for k, w := range want {
		at, ok := mineNode(nodes, own, enemy, k)
		if !ok || fmtAt(at) != w {
			t.Fatalf("k=%d: %v %v, want %s", k, at, ok, w)
		}
	}
	// every node on the enemy's half or the centre: the nearest
	at, ok := mineNode(nodes[1:3], own, enemy, 3)
	if !ok || fmtAt(at) != "225,225" {
		t.Fatalf("fallback %v %v", at, ok)
	}
	if _, ok := mineNode(nil, own, enemy, 0); ok {
		t.Fatal("no nodes: ok")
	}
}

func fmtAt(a [2]float64) string {
	return fmt.Sprintf("%d,%d", int(a[0]), int(a[1]))
}
