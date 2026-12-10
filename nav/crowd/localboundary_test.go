package crowd_test

import (
	"math"
	"testing"

	"ryoiki/nav/crowd"
)

func segDistSqr(p [3]float32, s [6]float32) float32 {
	px, pz := float64(p[0]), float64(p[2])
	ax, az, bx, bz := float64(s[0]), float64(s[2]), float64(s[3]), float64(s[5])
	dx, dz := bx-ax, bz-az
	t := ((px-ax)*dx + (pz-az)*dz) / (dx*dx + dz*dz)
	t = math.Max(0, math.Min(1, t))
	ex, ez := ax+t*dx-px, az+t*dz-pz
	return float32(ex*ex + ez*ez)
}

func TestLocalBoundary(t *testing.T) {
	e := newNavEnv(t)
	b := crowd.NewLocalBoundary()
	if b.IsValid(e.q, e.filter) || b.SegmentCount() != 0 {
		t.Fatal("new boundary should be empty and invalid")
	}
	if c := b.Center(); c[0] != math.MaxFloat32 {
		t.Errorf("center %v", c)
	}

	// Next to the wall at x=8.
	ref, pos := e.nearest(t, [3]float32{7.2, 0.25, 10})
	const rng = 3
	b.Update(ref, pos, rng, e.q, e.filter)
	if !b.IsValid(e.q, e.filter) {
		t.Fatal("boundary not valid after update")
	}
	if b.Center() != pos {
		t.Errorf("center %v, want %v", b.Center(), pos)
	}
	n := b.SegmentCount()
	if n == 0 || n > 8 {
		t.Fatalf("%d segments", n)
	}
	prev := float32(-1)
	nearWall := false
	for i := 0; i < n; i++ {
		s := b.Segment(i)
		d := segDistSqr(pos, s)
		if d > rng*rng*1.0001 {
			t.Errorf("segment %d at %v, beyond range", i, math.Sqrt(float64(d)))
		}
		if d < prev*0.9999 {
			t.Errorf("segment %d closer than segment %d", i, i-1)
		}
		prev = d
		if math.Abs(float64(s[0]-s[3])) < 0.01 && s[0] > 7.3 && s[0] < 7.9 {
			nearWall = true
		}
	}
	if !nearWall {
		t.Errorf("no segment along the wall: %v", b.Segment(0))
	}

	// Disabling a poly of the boundary invalidates it.
	e.nav.SetPolyFlags(ref, 0)
	if b.IsValid(e.q, e.filter) {
		t.Error("boundary still valid after its poly was disabled")
	}
	e.nav.SetPolyFlags(ref, 1)

	b.Update(0, pos, rng, e.q, e.filter)
	if b.SegmentCount() != 0 || b.IsValid(e.q, e.filter) {
		t.Error("update with ref 0 should clear")
	}
	b.Update(ref, pos, rng, e.q, e.filter)
	b.Reset()
	if b.SegmentCount() != 0 || b.IsValid(e.q, e.filter) {
		t.Error("reset should clear")
	}
}

func TestLocalBoundaryKeepsClosest(t *testing.T) {
	e := newNavEnv(t)
	// In the middle of the floor, with a big range, there are more wall
	// segments than fit; the closest ones are kept.
	ref, pos := e.nearest(t, [3]float32{8.5, 0.25, 3})
	var b crowd.LocalBoundary
	b.Update(ref, pos, 20, e.q, e.filter)
	if b.SegmentCount() != 8 {
		t.Fatalf("%d segments, want 8", b.SegmentCount())
	}
	var small crowd.LocalBoundary
	small.Update(ref, pos, 1.5, e.q, e.filter)
	// Segments within the small range are the closest of the big one
	// (ties may come in another order).
	for i := 0; i < small.SegmentCount(); i++ {
		ds, db := segDistSqr(pos, small.Segment(i)), segDistSqr(pos, b.Segment(i))
		if math.Abs(float64(ds-db)) > 1e-4 {
			t.Errorf("segment %d at %v, want %v", i, ds, db)
		}
	}
}
