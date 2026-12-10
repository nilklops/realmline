package crowd_test

import (
	"fmt"
	"math"
	"testing"

	"ryoiki/nav/crowd"
	"ryoiki/nav/detour"
	"ryoiki/nav/internal/golden"
)

// floatTol is the tolerance for float results. On amd64 the port matches
// the C++ goldens bit for bit; the tolerance only absorbs FMA contraction on
// other architectures (where long runs may still drift apart).
const floatTol = 1e-3

type stats struct {
	floats, exactFloats int
	maxDiff             float64
}

// cmpF compares floats and returns a description of the first mismatch.
func (s *stats) cmpF(got []float32, want []golden.F32) string {
	if len(got) != len(want) {
		return fmt.Sprintf("%d floats, want %d", len(got), len(want))
	}
	for i := range got {
		g, w := float64(got[i]), float64(want[i])
		s.floats++
		if math.IsNaN(g) && math.IsNaN(w) || float32(g) == float32(w) {
			s.exactFloats++
			continue
		}
		d := math.Abs(g - w)
		if d > s.maxDiff || math.IsNaN(d) {
			s.maxDiff = d
		}
		if !(d <= floatTol) {
			return fmt.Sprintf("[%d] = %v, want %v", i, g, w)
		}
	}
	return ""
}

func v3(a []golden.F32) [3]float32 { return [3]float32{float32(a[0]), float32(a[1]), float32(a[2])} }

func agentParams(p *golden.CrowdAgentParams) *crowd.AgentParams {
	return &crowd.AgentParams{
		Radius:                float32(p.Radius),
		Height:                float32(p.Height),
		MaxAcceleration:       float32(p.MaxAcceleration),
		MaxSpeed:              float32(p.MaxSpeed),
		CollisionQueryRange:   float32(p.CollisionQueryRange),
		PathOptimizationRange: float32(p.PathOptimizationRange),
		SeparationWeight:      float32(p.SeparationWeight),
		UpdateFlags:           uint8(p.UpdateFlags),
		ObstacleAvoidanceType: uint8(p.ObstacleAvoidanceType),
		QueryFilterType:       uint8(p.QueryFilterType),
	}
}

func avoidanceParams(p *golden.AvoidanceParams) *crowd.ObstacleAvoidanceParams {
	return &crowd.ObstacleAvoidanceParams{
		VelBias:       float32(p.VelBias),
		WeightDesVel:  float32(p.WeightDesVel),
		WeightCurVel:  float32(p.WeightCurVel),
		WeightSide:    float32(p.WeightSide),
		WeightToi:     float32(p.WeightToi),
		HorizTime:     float32(p.HorizTime),
		GridSize:      uint8(p.GridSize),
		AdaptiveDivs:  uint8(p.AdaptiveDivs),
		AdaptiveRings: uint8(p.AdaptiveRings),
		AdaptiveDepth: uint8(p.AdaptiveDepth),
	}
}

func b2i(b bool) int64 {
	if b {
		return 1
	}
	return 0
}

// buildNav builds the navmesh of a golden scenario from scratch.
func buildNav(t testing.TB, name string) *detour.NavMesh {
	s, err := golden.Load(name)
	if err != nil {
		t.Fatal(err)
	}
	in, err := golden.LoadInput(s)
	if err != nil {
		t.Fatal(err)
	}
	nav, _, err := golden.BuildNavMesh(s, in)
	if err != nil {
		t.Fatal(err)
	}
	return nav
}

// agentFrame flattens an agent like the harness does.
func agentFrame(ag *crowd.Agent) (n []uint32, f []float32) {
	n = []uint32{uint32(ag.Index()), uint32(ag.State), uint32(ag.TargetState), uint32(b2i(ag.Partial)),
		uint32(ag.NCorners), uint32(ag.NNeis), uint32(ag.Corridor.PathCount()),
		uint32(ag.Corridor.FirstPoly()), uint32(ag.Corridor.LastPoly()), uint32(ag.TargetRef)}
	for j := 0; j < ag.NCorners; j++ {
		n = append(n, uint32(ag.Corners[j].Flags))
	}
	for j := 0; j < ag.NCorners; j++ {
		n = append(n, uint32(ag.Corners[j].Ref))
	}
	for j := 0; j < ag.NNeis; j++ {
		n = append(n, uint32(ag.Neis[j].Idx))
	}
	f = append(f, ag.DesiredSpeed)
	tgt := ag.Corridor.Target()
	for _, v := range [][3]float32{ag.NPos, ag.Vel, ag.DVel, ag.NVel, tgt} {
		f = append(f, v[:]...)
	}
	for j := 0; j < ag.NCorners; j++ {
		f = append(f, ag.Corners[j].Pos[:]...)
	}
	return n, f
}

func applyEvent(t *testing.T, c *crowd.Crowd, nav *detour.NavMesh, removed **detour.TileData, e *golden.CrowdEvent) {
	t.Helper()
	tag := fmt.Sprintf("tick %d %s", e.Tick, e.Op)
	var got int64
	switch e.Op {
	case "add":
		got = int64(c.AddAgent(v3(e.Pos), agentParams(e.Params)))
	case "remove":
		c.RemoveAgent(e.Agent)
		return
	case "target":
		got = b2i(c.RequestMoveTarget(e.Agent, detour.PolyRef(e.Ref), v3(e.Pos)))
	case "velocity":
		got = b2i(c.RequestMoveVelocity(e.Agent, v3(e.Vel)))
	case "reset":
		got = b2i(c.ResetMoveTarget(e.Agent))
	case "params":
		c.UpdateAgentParameters(e.Agent, agentParams(e.Params))
		return
	case "polyFlags":
		st := detour.Success
		if err := nav.SetPolyFlags(detour.PolyRef(e.Ref), uint16(e.Flags)); err != nil {
			st = err.(detour.Status)
		}
		got = int64(st)
	case "removeTile":
		data, err := nav.RemoveTile(nav.TileRefAt(e.Tx, e.Ty, 0))
		st := detour.Success
		if err != nil {
			st = err.(detour.Status)
		}
		*removed = data
		got = int64(st)
	case "addTile":
		ref, err := nav.AddTile(*removed, 0, 0)
		st := detour.Success
		if err != nil {
			st = err.(detour.Status)
		}
		if uint32(ref) != e.Ref {
			t.Fatalf("%s: tile ref %d, want %d", tag, ref, e.Ref)
		}
		got = int64(st)
	default:
		t.Fatalf("%s: unknown op", tag)
	}
	if got != e.Result {
		t.Fatalf("%s: result %d, want %d", tag, got, e.Result)
	}
}

func TestCrowdGoldens(t *testing.T) {
	for _, name := range golden.CrowdNames {
		t.Run(name, func(t *testing.T) {
			cs, err := golden.LoadCrowd(name)
			if err != nil {
				t.Fatal(err)
			}
			nav := buildNav(t, cs.Nav)
			c, err := crowd.NewCrowd(cs.MaxAgents, float32(cs.MaxAgentRadius), nav)
			if err != nil {
				t.Fatal(err)
			}
			for i := range cs.Avoidance {
				c.SetObstacleAvoidanceParams(i, avoidanceParams(&cs.Avoidance[i]))
			}
			var removed *detour.TileData
			var st stats
			ev := 0
			agents := 0
			var active []*crowd.Agent
			for tick := 0; tick < cs.Ticks; tick++ {
				for ev < len(cs.Events) && cs.Events[ev].Tick == tick {
					applyEvent(t, c, nav, &removed, &cs.Events[ev])
					ev++
				}
				c.Update(float32(cs.Dt), nil)

				want := &cs.Frames[tick]
				if c.VelocitySampleCount() != want.Vsc {
					t.Errorf("tick %d: velocity samples %d, want %d", tick, c.VelocitySampleCount(), want.Vsc)
				}
				active = c.ActiveAgents(active[:0])
				if len(active) != len(want.A) {
					t.Fatalf("tick %d: %d active agents, want %d", tick, len(active), len(want.A))
				}
				for i, ag := range active {
					w := &want.A[i]
					n, f := agentFrame(ag)
					agents++
					okN := len(n) == len(w.N)
					for j := 0; okN && j < len(n); j++ {
						okN = n[j] == w.N[j]
					}
					if !okN {
						t.Fatalf("tick %d agent %d: ints %v, want %v", tick, ag.Index(), n, w.N)
					}
					if msg := st.cmpF(f, w.F); msg != "" {
						t.Fatalf("tick %d agent %d: floats %s\n got  %v\n want %v", tick, ag.Index(), msg, f, w.F)
					}
				}
			}
			t.Logf("%d ticks, %d agent states, %d/%d floats bit-exact, max diff %g",
				cs.Ticks, agents, st.exactFloats, st.floats, st.maxDiff)
		})
	}
}

func TestObstacleAvoidanceGoldens(t *testing.T) {
	cases, err := golden.LoadAvoidanceCases()
	if err != nil {
		t.Fatal(err)
	}
	var st stats
	q := crowd.NewObstacleAvoidanceQuery(6, 8)
	dbg := crowd.NewObstacleAvoidanceDebugData(2048)
	for k := range cases {
		cs := &cases[k]
		q.Reset()
		for _, cir := range cs.Circles {
			q.AddCircle(v3(cir.P), float32(cir.Rad), v3(cir.Vel), v3(cir.DVel))
		}
		for _, seg := range cs.Segments {
			q.AddSegment(v3(seg.P), v3(seg.Q))
		}
		params := avoidanceParams(&cs.Params)
		for mode := 0; mode < 2; mode++ {
			want := &cs.Grid
			var d *crowd.ObstacleAvoidanceDebugData
			if k < 8 { // the harness records debug samples of the first 8 cases
				d = dbg
			}
			var nvel [3]float32
			var ns int
			if mode == 0 {
				nvel, ns = q.SampleVelocityGrid(v3(cs.Pos), float32(cs.Rad), float32(cs.Vmax), v3(cs.Vel), v3(cs.DVel), params, d)
			} else {
				want = &cs.Adaptive
				nvel, ns = q.SampleVelocityAdaptive(v3(cs.Pos), float32(cs.Rad), float32(cs.Vmax), v3(cs.Vel), v3(cs.DVel), params, d)
			}
			tag := fmt.Sprintf("case %d mode %d", k, mode)
			if ns != want.Ns {
				t.Errorf("%s: %d samples, want %d", tag, ns, want.Ns)
			}
			if msg := st.cmpF(nvel[:], want.NVel); msg != "" {
				t.Errorf("%s: nvel %s", tag, msg)
			}
			if d != nil {
				if d.SampleCount() != len(want.Dbg) {
					t.Errorf("%s: %d debug samples, want %d", tag, d.SampleCount(), len(want.Dbg))
					continue
				}
				for i := 0; i < d.SampleCount(); i++ {
					v := d.SampleVelocity(i)
					row := []float32{v[0], v[2], d.SampleSize(i), d.SamplePenalty(i), d.SampleDesiredVelocityPenalty(i),
						d.SampleCurrentVelocityPenalty(i), d.SampleCollisionTimePenalty(i)}
					if msg := st.cmpF(row, want.Dbg[i]); msg != "" {
						t.Errorf("%s: debug sample %d %s", tag, i, msg)
						break
					}
				}
			}
		}
	}
	t.Logf("%d cases, %d/%d floats bit-exact, max diff %g", len(cases), st.exactFloats, st.floats, st.maxDiff)
}
