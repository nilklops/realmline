package crowd_test

import (
	"math"
	"testing"

	"ryoiki/nav/crowd"
)

func defaultAvoidance() *crowd.ObstacleAvoidanceParams {
	return &crowd.ObstacleAvoidanceParams{
		VelBias: 0.4, WeightDesVel: 2, WeightCurVel: 0.75, WeightSide: 0.75, WeightToi: 2.5, HorizTime: 2.5,
		GridSize: 33, AdaptiveDivs: 7, AdaptiveRings: 2, AdaptiveDepth: 5,
	}
}

func dist2D(a, b [3]float32) float64 {
	return math.Hypot(float64(a[0]-b[0]), float64(a[2]-b[2]))
}

func TestObstacleAvoidanceFree(t *testing.T) {
	q := crowd.NewObstacleAvoidanceQuery(6, 8)
	pos := [3]float32{0, 0, 0}
	dvel := [3]float32{2, 0, 0}
	p := defaultAvoidance()
	nvel, ns := q.SampleVelocityAdaptive(pos, 0.5, 2, dvel, dvel, p, nil)
	if ns == 0 || dist2D(nvel, dvel) > 0.1 {
		t.Errorf("adaptive without obstacles: %v (%d samples), want ~%v", nvel, ns, dvel)
	}
	nvel, ns = q.SampleVelocityGrid(pos, 0.5, 2, dvel, dvel, p, nil)
	if ns == 0 || dist2D(nvel, dvel) > 0.2 {
		t.Errorf("grid without obstacles: %v (%d samples), want ~%v", nvel, ns, dvel)
	}
	// Grid samples lie inside the vmax circle: ~π/4 of 33×33.
	if ns < 700 || ns > 33*33 {
		t.Errorf("grid samples %d", ns)
	}
}

func TestObstacleAvoidanceCircle(t *testing.T) {
	q := crowd.NewObstacleAvoidanceQuery(6, 8)
	pos := [3]float32{0, 0, 0}
	dvel := [3]float32{2, 0, 0}
	// An agent coming head on.
	q.AddCircle([3]float32{2, 0, 0}, 0.5, [3]float32{-2, 0, 0}, [3]float32{-2, 0, 0})
	if q.ObstacleCircleCount() != 1 {
		t.Fatal("circle not added")
	}
	dbg := crowd.NewObstacleAvoidanceDebugData(512)
	nvel, _ := q.SampleVelocityAdaptive(pos, 0.5, 2, dvel, dvel, defaultAvoidance(), dbg)
	if math.Abs(float64(nvel[2])) < 0.2 {
		t.Errorf("velocity %v does not steer aside", nvel)
	}
	if dbg.SampleCount() == 0 {
		t.Fatal("no debug samples")
	}
	// The chosen velocity is the sample with the lowest penalty.
	best := 0
	for i := 1; i < dbg.SampleCount(); i++ {
		if dbg.SamplePenalty(i) < dbg.SamplePenalty(best) {
			best = i
		}
	}
	dbg.NormalizeSamples()
	for i := 0; i < dbg.SampleCount(); i++ {
		for _, v := range []float32{dbg.SamplePenalty(i), dbg.SampleDesiredVelocityPenalty(i),
			dbg.SampleCurrentVelocityPenalty(i), dbg.SamplePreferredSidePenalty(i), dbg.SampleCollisionTimePenalty(i)} {
			if v < 0 || v > 1 {
				t.Fatalf("normalized penalty %v out of range", v)
			}
		}
	}
	if dbg.SamplePenalty(best) != 0 {
		t.Errorf("best sample has normalized penalty %v", dbg.SamplePenalty(best))
	}
	_ = dbg.SampleVelocity(best)
	_ = dbg.SampleSize(best)

	q.Reset()
	if q.ObstacleCircleCount() != 0 || q.ObstacleSegmentCount() != 0 {
		t.Error("reset")
	}
	for i := 0; i < 10; i++ {
		q.AddCircle(pos, 1, dvel, dvel)
		q.AddSegment(pos, dvel)
	}
	if q.ObstacleCircleCount() != 6 || q.ObstacleSegmentCount() != 8 {
		t.Errorf("capacity: %d circles, %d segments", q.ObstacleCircleCount(), q.ObstacleSegmentCount())
	}
}

func TestObstacleAvoidanceWall(t *testing.T) {
	q := crowd.NewObstacleAvoidanceQuery(6, 8)
	pos := [3]float32{0, 0, 0}
	// A wall 0.6 ahead across the desired direction.
	q.AddSegment([3]float32{0.6, 0, -3}, [3]float32{0.6, 0, 3})
	dvel := [3]float32{2, 0, 0}
	nvel, _ := q.SampleVelocityGrid(pos, 0.3, 2, [3]float32{}, dvel, defaultAvoidance(), nil)
	if nvel[0] > 1.5 {
		t.Errorf("velocity %v runs into the wall", nvel)
	}
	if s := q.ObstacleSegment(0); s.Touch {
		t.Error("segment 0.6 away marked as touching")
	}
	// Standing on a segment: moving to its open side (+x for this
	// orientation) is free, moving through it is an immediate collision.
	q.Reset()
	q.AddSegment([3]float32{0, 0, -1}, [3]float32{0, 0, 1})
	nvel, _ = q.SampleVelocityAdaptive(pos, 0.3, 2, [3]float32{}, [3]float32{2, 0, 0}, defaultAvoidance(), nil)
	if !q.ObstacleSegment(0).Touch {
		t.Error("touching segment not detected")
	}
	if nvel[0] < 1 {
		t.Errorf("velocity %v, want away from the touching wall", nvel)
	}
	nvel, _ = q.SampleVelocityAdaptive(pos, 0.3, 2, [3]float32{}, [3]float32{-2, 0, 0}, defaultAvoidance(), nil)
	if nvel[0] < -0.5 {
		t.Errorf("velocity %v goes through the touching wall", nvel)
	}
	// vmax 0: nothing to sample but zero.
	nvel, _ = q.SampleVelocityAdaptive(pos, 0.3, 0, [3]float32{}, [3]float32{}, defaultAvoidance(), nil)
	if nvel != [3]float32{} {
		t.Errorf("vmax 0: %v", nvel)
	}
}
