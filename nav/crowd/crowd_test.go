package crowd_test

import (
	"math"
	"testing"

	"ryoiki/nav/crowd"
	"ryoiki/nav/detour"
)

func walker(flags uint8) *crowd.AgentParams {
	return &crowd.AgentParams{
		Radius: 0.3, Height: 1.8, MaxAcceleration: 8, MaxSpeed: 3,
		CollisionQueryRange: 0.3 * 12, PathOptimizationRange: 0.3 * 30, SeparationWeight: 2,
		UpdateFlags: flags,
	}
}

const allFlags = crowd.AnticipateTurns | crowd.ObstacleAvoidance | crowd.Separation | crowd.OptimizeVis | crowd.OptimizeTopo

func TestCrowdReachesTarget(t *testing.T) {
	e := newNavEnv(t)
	c, err := crowd.NewCrowd(8, 0.3, e.nav)
	if err != nil {
		t.Fatal(err)
	}
	a := c.AddAgent([3]float32{4, 0.25, 12}, walker(allFlags))
	b := c.AddAgent([3]float32{12, 0.25, 12}, walker(allFlags))
	if a != 0 || b != 1 {
		t.Fatalf("indices %d %d", a, b)
	}
	if ag := c.Agent(a); !ag.Active || ag.State != crowd.AgentStateWalking || ag.Index() != a {
		t.Fatalf("agent %+v", ag)
	}
	// Swap places: both go around the wall through the gap.
	ext := c.QueryHalfExtents()
	ra, pa, _, _ := e.q.FindNearestPoly([3]float32{4, 0.25, 12}, ext, c.Filter(0))
	rb, pb, _, _ := e.q.FindNearestPoly([3]float32{12, 0.25, 12}, ext, c.Filter(0))
	if !c.RequestMoveTarget(a, rb, pb) || !c.RequestMoveTarget(b, ra, pa) {
		t.Fatal("request failed")
	}
	if c.RequestMoveTarget(a, 0, pb) {
		t.Error("request with ref 0 accepted")
	}
	minDist := math.Inf(1)
	for i := 0; i < 400; i++ {
		c.Update(0.05, nil)
		pa, pb := c.Agent(a).NPos, c.Agent(b).NPos
		minDist = math.Min(minDist, dist2D(pa, pb))
		// Nobody walks through the wall.
		for _, p := range [][3]float32{pa, pb} {
			if p[0] > 7.6 && p[0] < 8.4 && p[2] > 2 {
				t.Fatalf("tick %d: agent inside the wall at %v", i, p)
			}
		}
	}
	if d := dist2D(c.Agent(a).NPos, pb); d > 0.5 {
		t.Errorf("agent a ended %v from its target", d)
	}
	if d := dist2D(c.Agent(b).NPos, pa); d > 0.5 {
		t.Errorf("agent b ended %v from its target", d)
	}
	if minDist < 0.45 {
		t.Errorf("agents came %v close (radius 0.3)", minDist)
	}
	if c.Agent(a).TargetState != crowd.TargetValid {
		t.Errorf("target state %d", c.Agent(a).TargetState)
	}
}

func TestCrowdRequests(t *testing.T) {
	e := newNavEnv(t)
	c, err := crowd.NewCrowd(2, 0.3, e.nav)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := crowd.NewCrowd(0, 0.3, e.nav); err == nil {
		t.Error("NewCrowd with 0 agents")
	}
	a := c.AddAgent([3]float32{4, 0.25, 4}, walker(0))
	c.AddAgent([3]float32{4, 0.25, 8}, walker(0))
	if c.AddAgent([3]float32{4, 0.25, 6}, walker(0)) != -1 {
		t.Error("added more agents than the pool holds")
	}
	if c.AgentCount() != 2 || len(c.ActiveAgents(nil)) != 2 {
		t.Error("agent count")
	}
	// Velocity control.
	c.RequestMoveVelocity(a, [3]float32{1, 0, 0})
	for i := 0; i < 20; i++ {
		c.Update(0.05, nil)
	}
	if p := c.Agent(a).NPos; p[0] < 4.5 || math.Abs(float64(p[2]-4)) > 0.01 {
		t.Errorf("velocity move ended at %v", p)
	}
	if c.Agent(a).Corridor.PathCount() != 1 {
		t.Error("velocity agent keeps a corridor")
	}
	// Reset stops it (it decelerates).
	c.ResetMoveTarget(a)
	for i := 0; i < 20; i++ {
		c.Update(0.05, nil)
	}
	if v := c.Agent(a).Vel; v != [3]float32{} {
		t.Errorf("velocity after reset %v", v)
	}
	c.RemoveAgent(a)
	if len(c.ActiveAgents(nil)) != 1 || c.Agent(a).Active {
		t.Error("remove")
	}
	if c.AddAgent([3]float32{4, 0.25, 6}, walker(0)) != a {
		t.Error("slot not reused")
	}
	// Off the navmesh: invalid state.
	c.RemoveAgent(a)
	if c.AddAgent([3]float32{40, 0, 40}, walker(0)) != a || c.Agent(a).State != crowd.AgentStateInvalid {
		t.Error("agent off the navmesh should be invalid")
	}
	if c.Agent(-1) != nil || c.Agent(2) != nil || c.Filter(16) != nil || c.ObstacleAvoidanceParams(8) != nil {
		t.Error("out of range accessors")
	}
	if c.Grid() == nil || c.PathQueue() == nil || c.NavMeshQuery() == nil {
		t.Error("accessors")
	}
}

func TestCrowdDebugInfo(t *testing.T) {
	e := newNavEnv(t)
	c, _ := crowd.NewCrowd(4, 0.3, e.nav)
	a := c.AddAgent([3]float32{4, 0.25, 12}, walker(allFlags))
	c.AddAgent([3]float32{4.8, 0.25, 12}, walker(allFlags))
	ref, pos := e.nearest(t, [3]float32{12, 0.25, 12})
	c.RequestMoveTarget(a, ref, pos)
	dbg := &crowd.AgentDebugInfo{Idx: a, Vod: crowd.NewObstacleAvoidanceDebugData(512)}
	for i := 0; i < 3; i++ {
		c.Update(0.05, dbg)
	}
	if dbg.Vod.SampleCount() == 0 || dbg.OptStart == ([3]float32{}) || c.VelocitySampleCount() == 0 {
		t.Errorf("no debug data: %d samples, opt %v", dbg.Vod.SampleCount(), dbg.OptStart)
	}
	if n := c.Agent(a).NNeis; n != 1 {
		t.Errorf("%d neighbours", n)
	}
	var _ detour.PolyRef = c.Agent(a).Corridor.FirstPoly()
}
