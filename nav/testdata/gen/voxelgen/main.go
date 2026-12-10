// Command voxelgen writes the small voxel test terrain used by the nav
// golden tests: voxel.txt (solid spans per column). The tests and the C++
// harness also turn these voxels into triangles (voxelTriangles). Run from
// the repo root:
//
//	go run ./nav/testdata/gen/voxelgen nav/testdata
package main

import (
	"bufio"
	"fmt"
	"os"
	"path/filepath"
)

const (
	W, D   = 96, 96
	size   = 0.25 // xz size of a voxel
	height = 0.25 // y size of a voxel
	base   = 8
)

type span struct{ y0, y1 int }

func columns(x, z int) []span {
	h := base
	if x >= 40 && x < 72 && z >= 10 && z < 60 {
		h = 20 // plateau with 3m cliffs
	}
	if x >= 28 && x < 40 && z >= 30 && z < 38 {
		h = base + (x - 28) // 1-voxel stairs up to the plateau
	}
	if x >= 5 && x < 15 && z >= 40 && z < 50 && (x+z)%3 == 0 {
		h = base + 1 // rough ground
	}
	if (x == 10 && z == 10) || (x == 14 && z == 12) || (x == 12 && z == 20) {
		h = 16 // pillars
	}
	ravine := z >= 66 && z < 74
	if ravine {
		h = 2
	}
	out := []span{{0, h}}
	if ravine && x >= 20 && x < 26 {
		out = append(out, span{7, 8}) // bridge slab at ground level
	}
	if x >= 76 && x < 90 && z >= 70 && z < 88 {
		wall := x == 76 || x == 89 || z == 70 || z == 87
		door := z == 70 && x >= 81 && x < 84
		if wall && !door {
			out = []span{{0, base + 16}}
		} else {
			out = append(out, span{base + 14, base + 16}) // roof
		}
	}
	return out
}

func main() {
	dir := "."
	if len(os.Args) > 1 {
		dir = os.Args[1]
	}
	ft, err := os.Create(filepath.Join(dir, "voxel.txt"))
	if err != nil {
		panic(err)
	}
	defer ft.Close()
	t := bufio.NewWriter(ft)
	defer t.Flush()

	fmt.Fprintf(t, "voxels %d %d %g %g\n", W, D, size, height)
	for z := 0; z < D; z++ {
		for x := 0; x < W; x++ {
			for _, s := range columns(x, z) {
				fmt.Fprintf(t, "%d %d %d %d\n", x, z, s.y0, s.y1)
			}
		}
	}
}
