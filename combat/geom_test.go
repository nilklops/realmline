package combat

import (
	"math"
	"testing"

	"ryoiki/sim"
)

// ridgeWorld has 1 m cells and a one-vertex ridge of height h along x = rx.
func ridgeWorld(rx int, h float32) *sim.World {
	n := 101
	w := &sim.World{Size: 100, Cell: 1, N: n, H: make([]float32, n*n)}
	for j := 0; j < n; j++ {
		w.H[j*n+rx] = h
	}
	return w
}

func TestLOSRidgeNoTunnel(t *testing.T) {
	w := ridgeWorld(20, 10)
	for _, y := range []float64{0.5, 5, 7.6, 8, 9, 9.9, 9.99} {
		for _, x0 := range []float64{10, 10.1, 10.25, 10.33, 10.5, 10.75, 10.9} {
			for _, dz := range []float64{0, 0.37, 3.3, -7.71} {
				a, b := [3]float64{x0, y, 50}, [3]float64{x0 + 20, y, 50 + dz}
				if LineOfSight(w, a, b) || LineOfSight(w, b, a) {
					t.Fatalf("ray y=%v x0=%v dz=%v tunnels through the 10 m ridge", y, x0, dz)
				}
			}
		}
	}
	for _, x0 := range []float64{10, 10.25, 10.5} {
		if !LineOfSight(w, [3]float64{x0, 10.01, 50}, [3]float64{x0 + 20, 10.01, 53}) {
			t.Fatalf("ray above the ridge blocked (x0=%v)", x0)
		}
	}
	// The block point is exact on the slope: terrain at x=19.6 is 6.
	s, blocked := firstBlock(w, vec3{10.25, 6, 50}, vec3{30.25, 6, 50})
	if !blocked {
		t.Fatal("not blocked at y=6")
	}
	if x := 10.25 + 20*s; math.Abs(x-19.6) > 1e-3 {
		t.Fatalf("block at x=%v, want 19.6", x)
	}
}
