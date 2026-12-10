package sim

import (
	"math"
	"math/rand"
	"testing"
)

// bigAndPaged returns a 2×2-page world over [0, 512]² and the unpaged 513² grid with the same samples
// (rolling hills, a cliff across the page border at x = 256, a ridge across z = 256).
func bigAndPaged() (big, paged *World) {
	const n = 2*PageM + 1
	big = &World{Size: 2 * PageM, Cell: 1, N: n, H: make([]float32, n*n)}
	for j := 0; j < n; j++ {
		for i := 0; i < n; i++ {
			v := 6*math.Sin(float64(i)*0.037)*math.Cos(float64(j)*0.029) + 0.7*math.Sin(float64(i+2*j)*0.31)
			if i >= 250 && i <= 262 {
				v += float64(i-250) * 1.5 // a cliff over the border
			} else if i > 262 {
				v += 18
			}
			if j >= 252 && j <= 260 {
				v += 3 - math.Abs(float64(j-256))*0.6
			}
			big.H[j*n+i] = float32(v)
		}
	}
	paged = NewPagedWorld([4]float32{0, 0, 2 * PageM, 2 * PageM})
	for pj := 0; pj < 2; pj++ {
		for pi := 0; pi < 2; pi++ {
			h := make([]float32, PageN*PageN)
			for jj := 0; jj < PageN; jj++ {
				for ii := 0; ii < PageN; ii++ {
					h[jj*PageN+ii] = big.H[(pj*PageM+jj)*n+pi*PageM+ii]
				}
			}
			if !paged.SetPage(pi, pj, h) {
				panic("SetPage")
			}
		}
	}
	return big, paged
}

func TestPagedEqualsBigGrid(t *testing.T) {
	big, paged := bigAndPaged()
	same := func(x, z float32) {
		t.Helper()
		a, b := big.HeightAt(x, z), paged.HeightAt(x, z)
		if math.Float32bits(a) != math.Float32bits(b) {
			t.Fatalf("HeightAt(%v, %v): big %v, paged %v", x, z, a, b)
		}
	}
	for j := 0; j <= 2*PageM; j++ {
		for i := 0; i <= 2*PageM; i++ {
			same(float32(i), float32(j))
		}
	}
	rng := rand.New(rand.NewSource(3))
	for k := 0; k < 200000; k++ {
		x, z := rng.Float32()*540-14, rng.Float32()*540-14 // also outside: clamped to the edge
		if k%4 == 0 {
			x = 256 + (rng.Float32()-0.5)*0.01 // at the page border
		}
		same(x, z)
	}
	for _, x := range []float32{0, 255.99998, 256, 256.00003, 511.9999, 512, 600, -1} {
		same(x, x)
		same(x, 100)
		same(100, x)
	}
}

// Bodies stepping across the page borders (cliff, ridge, boxes over the border) end bit for bit where the
// big grid puts them.
func TestPagedStepsLikeBigGrid(t *testing.T) {
	p := testParams(t)
	big, paged := bigAndPaged()
	rng := rand.New(rand.NewSource(5))
	var boxes []Box
	for k := 0; k < 300; k++ {
		x, z := 200+rng.Float32()*112, 200+rng.Float32()*112
		sx, sz := 0.3+rng.Float32()*4, 0.3+rng.Float32()*4
		y0 := big.HeightAt(x, z) - 1 + rng.Float32()*3
		h := []float32{0.2, 0.35, 0.6, 2, 8}[rng.Intn(5)]
		boxes = append(boxes, Box{Min: [3]float32{x, y0, z}, Max: [3]float32{x + sx, y0 + h, z + sz}, ID: uint32(k)})
	}
	big.SetBoxes(boxes)
	paged.SetBoxes(boxes)
	if paged.near.n == 0 {
		t.Fatal("no broad phase on the paged world")
	}
	moves := []uint16{BtnFwd, BtnFwd | BtnLeft, BtnBack, BtnRight, BtnFwd | BtnJump, BtnStepL, BtnFwd | BtnStepR, BtnFwd | BtnCrouch, 0}
	for b := 0; b < 300; b++ {
		x, z := 236+rng.Float32()*40, 236+rng.Float32()*40
		if b%10 == 0 {
			x, z = rng.Float32()*4, 508+rng.Float32()*4 // the world's edges
		}
		a := &Body{X: x, Z: z, Y: big.HeightAt(x, z) + rng.Float32()*2, OnGround: rng.Intn(2) == 0, Mounted: b%3 == 0}
		c := *a
		for tick := 0; tick < 400; tick++ {
			in := Input{Buttons: moves[(tick/25+b)%len(moves)], Yaw: float32(b)*0.37 + float32(tick/40)*1.3}
			Step(a, in, big, NormalMods, p)
			Step(&c, in, paged, NormalMods, p)
			if *a != c {
				t.Fatalf("body %d tick %d: big %+v, paged %+v", b, tick, *a, c)
			}
		}
	}
}

// The bounds clamp bodies (origin not at 0) and their edges are the map edge of the slide rule; a page not
// set reads 0 and HasPagesAround sees it.
func TestPagedBounds(t *testing.T) {
	p := testParams(t)
	w := NewPagedWorld([4]float32{4352, 2304, 4352 + 300, 2304 + 200}) // pages i 17..18, j 9..9
	if w.Bounds() != [4]float32{4352, 2304, 4652, 2504} || !w.Paged() {
		t.Fatal("bounds")
	}
	flat := make([]float32, PageN*PageN)
	for k := range flat {
		flat[k] = 5
	}
	if w.SetPage(16, 9, flat) || w.SetPage(17, 10, flat) || w.SetPage(17, 9, flat[:10]) {
		t.Fatal("SetPage accepted a page outside the bounds or a short page")
	}
	if !w.SetPage(17, 9, flat) {
		t.Fatal("SetPage")
	}
	if !w.HasPagesAround(4400, 2400, 10) || w.HasPagesAround(4620, 2400, 4) || w.HasPagesAround(4590, 2400, 30) || !w.HasPagesAround(4590, 2400, 10) {
		t.Fatal("HasPagesAround with page 18 missing")
	}
	if got := w.HeightAt(4400, 2400); got != 5 {
		t.Fatalf("height %v", got)
	}
	if got := w.HeightAt(4620, 2400); got != 0 {
		t.Fatalf("a missing page reads %v", got)
	}
	if !w.HasPage(17, 9) || w.HasPage(18, 9) {
		t.Fatal("HasPage")
	}
	w.SetPage(18, 9, flat)
	if !w.HasPagesAround(4600, 2400, 100) || !w.HasPagesAround(0, 0, 1) {
		t.Fatal("HasPagesAround with both pages") // (0, 0) clamps into the bounds
	}
	w.SetPage(18, 9, nil)
	if w.HasPage(18, 9) {
		t.Fatal("SetPage nil")
	}
	w.SetPage(18, 9, flat)
	// walk out of every side: clamped to the bounds
	for _, c := range []struct {
		yaw    float32
		x, z   float32
		axis   int
		expect float32
	}{
		{0, 4360, 2320, 2, 2304},           // yaw 0 walks -Z
		{math.Pi, 4400, 2496, 2, 2504},     // +Z
		{math.Pi / 2, 4360, 2400, 0, 4352}, // -X
		{-math.Pi / 2, 4645, 2400, 0, 4652},
	} {
		b := &Body{X: c.x, Z: c.z, Y: 5, OnGround: true}
		run(b, w, p, 400, BtnFwd, c.yaw)
		got := b.X
		if c.axis == 2 {
			got = b.Z
		}
		if got != c.expect {
			t.Fatalf("yaw %v: %v (%+v), want clamped to %v", c.yaw, got, *b, c.expect)
		}
	}
	// the slide rule: a face falling out of the bounds does not push a body out (it is the map edge)
	steep := make([]float32, PageN*PageN)
	for jj := 0; jj < PageN; jj++ {
		for ii := 0; ii < PageN; ii++ {
			steep[jj*PageN+ii] = 100 - float32(ii)*3 // falls toward +x at 3:1
		}
	}
	w.SetPage(18, 9, steep)
	if !slideGradient(w, p, 4640, 2400) {
		t.Fatal("not steep inside")
	}
	if slideGradient(w, p, 4652, 2400) {
		t.Fatal("the bounds edge must act as a wall for the slide")
	}
}

// The box broad phase over a paged world whose bounds do not start at 0 and are not square gives the
// same steps as scanning every box.
func TestPagedBoxGridOrigin(t *testing.T) {
	p := testParams(t)
	mk := func() *World {
		w := NewPagedWorld([4]float32{4352, 2304, 4352 + 300, 2304 + 140})
		for i := 17; i <= 18; i++ {
			h := make([]float32, PageN*PageN)
			for jj := 0; jj < PageN; jj++ {
				for ii := 0; ii < PageN; ii++ {
					h[jj*PageN+ii] = float32(2 * math.Sin(float64(ii+i*PageM)*0.05) * math.Cos(float64(jj)*0.07))
				}
			}
			w.SetPage(i, 9, h)
		}
		return w
	}
	rng := rand.New(rand.NewSource(9))
	var boxes []Box
	for k := 0; k < 500; k++ {
		x, z := 4350+rng.Float32()*304, 2302+rng.Float32()*144
		sx, sz := 0.3+rng.Float32()*3, 0.3+rng.Float32()*3
		y0 := rng.Float32()*5 - 2.5
		h := []float32{0.2, 0.35, 0.6, 2, 8}[rng.Intn(5)]
		boxes = append(boxes, Box{Min: [3]float32{x, y0, z}, Max: [3]float32{x + sx, y0 + h, z + sz}, ID: uint32(k)})
	}
	grid, scan := mk(), mk()
	grid.SetBoxes(boxes)
	scan.Boxes = append([]Box(nil), boxes...)
	g := &grid.near
	if g.n == 0 || g.ox != 4352 || g.oz != 2304 || g.nx == g.nz {
		t.Fatalf("grid %d at %v,%v %dx%d", g.n, g.ox, g.oz, g.nx, g.nz)
	}
	moves := []uint16{BtnFwd, BtnFwd | BtnLeft, BtnBack, BtnRight, BtnFwd | BtnJump, BtnStepL, 0}
	for b := 0; b < 200; b++ {
		x, z := 4352+rng.Float32()*300, 2304+rng.Float32()*140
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

// The unpaged World's broad phase is the old one: origin 0, a square grid of ceil(Size/8)+1 cells.
func TestUnpagedBoxGridUnchanged(t *testing.T) {
	w := flatWorld(0)
	var boxes []Box
	for k := 0; k < 30; k++ {
		boxes = append(boxes, Box{Min: [3]float32{float32(k * 2), 0, 3}, Max: [3]float32{float32(k*2 + 1), 1, 4}})
	}
	w.SetBoxes(boxes)
	g := &w.near
	if g.ox != 0 || g.oz != 0 || g.nx != 9 || g.nz != 9 || len(g.start) != 82 {
		t.Fatalf("grid %v,%v %dx%d %d", g.ox, g.oz, g.nx, g.nz, len(g.start))
	}
	if w.Paged() || w.Bounds() != [4]float32{0, 0, 64, 64} || !w.HasPagesAround(1, 1, 1) {
		t.Fatal("unpaged bounds")
	}
}
