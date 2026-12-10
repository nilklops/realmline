package sim

import (
	"math"
	"math/rand"
	"testing"
)

// M11: the broad phase over World.Boxes changes nothing: bodies stepped
// through a world with hundreds of boxes (trunks, rocks, walls, decks, low
// slabs to step onto, overhangs) end bit for bit where the full scan puts
// them.
func TestBoxGridSameSteps(t *testing.T) {
	p := testParams(t)
	rng := rand.New(rand.NewSource(11))
	const n = 65
	mk := func() *World {
		w := &World{Size: 128, Cell: 2, N: n, H: make([]float32, n*n)}
		for j := 0; j < n; j++ {
			for i := 0; i < n; i++ {
				w.H[j*n+i] = float32(3*math.Sin(float64(i)*0.21)*math.Cos(float64(j)*0.17) + 0.4*math.Sin(float64(i+j)*0.9))
			}
		}
		return w
	}
	var boxes []Box
	for k := 0; k < 600; k++ {
		x, z := rng.Float32()*130-1, rng.Float32()*130-1
		sx, sz := 0.3+rng.Float32()*3, 0.3+rng.Float32()*3
		if k%40 == 0 {
			sx = 6 + rng.Float32()*20 // a deck or a wall
		}
		y0 := rng.Float32()*6 - 3
		h := []float32{0.2, 0.35, 0.6, 2, 8}[rng.Intn(5)]
		if k%7 == 0 {
			y0 += 2.2 // overhead
		}
		boxes = append(boxes, Box{Min: [3]float32{x, y0, z}, Max: [3]float32{x + sx, y0 + h, z + sz}, ID: uint32(k)})
	}
	grid, scan := mk(), mk()
	grid.SetBoxes(boxes)
	scan.Boxes = append([]Box(nil), boxes...) // assigned directly: no broad phase
	if grid.near.n == 0 {
		t.Fatal("no broad phase built")
	}
	if _, all := scan.boxesNear(10, 10, p.Radius); !all {
		t.Fatal("a directly assigned box list must be scanned in full")
	}
	moves := []uint16{BtnFwd, BtnFwd | BtnLeft, BtnBack, BtnRight, BtnFwd | BtnJump, BtnStepL, BtnFwd | BtnStepR, 0}
	for b := 0; b < 200; b++ {
		x, z := rng.Float32()*128, rng.Float32()*128
		a := &Body{X: x, Z: z, Y: grid.HeightAt(x, z) + rng.Float32()*3, OnGround: rng.Intn(2) == 0}
		c := *a
		for tick := 0; tick < 300; tick++ {
			in := Input{Buttons: moves[(tick/20+b)%len(moves)], Yaw: float32(b)*0.37 + float32(tick/45)*1.1}
			Step(a, in, grid, NormalMods, p)
			Step(&c, in, scan, NormalMods, p)
			if *a != c {
				t.Fatalf("body %d tick %d: broad phase %+v, scan %+v", b, tick, *a, c)
			}
		}
	}
}

// BoxesInRect: every box whose XZ rectangle overlaps the query is among the candidates, which are
// ascending and unique (a world without a broad phase lists every box).
func TestBoxesInRect(t *testing.T) {
	rng := rand.New(rand.NewSource(12))
	w := NewPagedWorld([4]float32{64, 64, 1088, 1088})
	var boxes []Box
	for k := 0; k < 3000; k++ {
		x, z := 50+rng.Float32()*1050, 50+rng.Float32()*1050
		sx, sz := 0.3+rng.Float32()*4, 0.3+rng.Float32()*4
		if k%50 == 0 {
			sx = 10 + rng.Float32()*40
		}
		boxes = append(boxes, Box{Min: [3]float32{x, 0, z}, Max: [3]float32{x + sx, 2, z + sz}, ID: uint32(k)})
	}
	w.SetBoxes(boxes)
	bare := &World{Boxes: boxes[:10]}
	if got := bare.BoxesInRect(nil, 0, 0, 1, 1); len(got) != 10 {
		t.Fatalf("no broad phase: %d candidates", len(got))
	}
	var dst []int32
	for q := 0; q < 400; q++ {
		cx, cz := 40+rng.Float32()*1070, 40+rng.Float32()*1070
		r := 1 + rng.Float32()*30
		dst = w.BoxesInRect(dst[:0], cx-r, cz-r, cx+r, cz+r)
		for i := 1; i < len(dst); i++ {
			if dst[i] <= dst[i-1] {
				t.Fatalf("candidates not ascending/unique at %d: %v", i, dst[i-1:i+1])
			}
		}
		in := map[int32]bool{}
		for _, k := range dst {
			in[k] = true
		}
		for k, b := range w.Boxes {
			if b.Max[0] >= cx-r && b.Min[0] <= cx+r && b.Max[2] >= cz-r && b.Min[2] <= cz+r && !in[int32(k)] {
				t.Fatalf("query %d: box %d overlaps but is no candidate", q, k)
			}
		}
	}
}
