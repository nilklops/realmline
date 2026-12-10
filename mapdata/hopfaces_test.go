package mapdata

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"testing"

	"ryoiki/data"
	"ryoiki/sim"
)

// hopFaceBins are the upper edges (m) of the rise bins of steep faces (the last bin is open).
var hopFaceBins = []float32{1.0, 1.25, 1.5, 2, 3}

// steepAt is sim's tooSteep (step.go): the terrain gradient over the body's diameter beyond MaxSlopeTan.
func steepAt(w *sim.World, p *sim.Params, x, z float32) bool {
	l := p.Radius
	gx := w.HeightAt(x+l, z) - w.HeightAt(x-l, z)
	gz := w.HeightAt(x, z+l) - w.HeightAt(x, z-l)
	lim := 2 * p.Radius * p.MaxSlopeTan
	return gx*gx+gz*gz > lim*lim
}

// hopFace is one crossing of a steep terrain face, walking uphill.
type hopFace struct {
	x, z, ux, uz float32 // the foot spot and the uphill direction
	rise         float32 // landing height above the foot
	run          float32 // horizontal distance from the foot spot to the first standable spot beyond the face
}

// climb modes: walking (the auto hop on), walking with the auto hop off, Space held (the auto hop off),
// mounted at top speed with Space held
const (
	climbWalk = iota
	climbNoHop
	climbJump
	climbRide
)

// climbs walks a body from the foot of f up the face for two seconds (mode: climbWalk, climbNoHop, climbJump) and
// reports whether it got onto the top (on the ground within 0.25 m of the landing height).
func climbs(w *sim.World, p *sim.Params, f hopFace, mode int) bool {
	b := &sim.Body{X: f.x, Z: f.z, Y: w.HeightAt(f.x, f.z), OnGround: true}
	top := b.Y + f.rise
	in := sim.Input{Buttons: sim.BtnFwd, Yaw: float32(math.Atan2(float64(-f.ux), float64(-f.uz)))}
	m := sim.NormalMods
	if mode != climbWalk {
		m.NoHop = true
	}
	if mode == climbJump || mode == climbRide {
		in.Buttons |= sim.BtnJump
	}
	if mode == climbRide {
		b.Mount(in.Yaw)
		b.RideV = p.Speed * p.RideSpeedMul
	}
	for i := 0; i < 60; i++ {
		sim.Step(b, in, w, m, p)
		if b.OnGround && b.Y >= top-0.25 {
			return true
		}
	}
	return false
}

// steepFaces walks the playable ground of m on a `step` m lattice in 8 directions: from each standable spot whose
// next spot (0.125 m on) is too steep, it crosses the steep run in 0.125 m samples (at most maxRun) to the first
// standable spot and keeps the uphill crossings (rise > StepUp). Weighted by face length: a long face is counted
// once per lattice spot along it.
func steepFaces(m *Map, p *sim.Params, step, maxRun float32) []hopFace {
	w := m.World
	var out []hopFace
	const ds = float32(0.125)
	for z := step / 2; z < w.Size; z += step {
		for x := step / 2; x < w.Size; x += step {
			if !m.Masks.Playable.Has(int(float64(x)/m.Cell), int(float64(z)/m.Cell)) || steepAt(w, p, x, z) {
				continue
			}
			h0 := w.HeightAt(x, z)
			for k := 0; k < 8; k++ {
				a := float64(k) * math.Pi / 4
				ux, uz := float32(math.Cos(a)), float32(math.Sin(a))
				if !steepAt(w, p, x+ux*ds, z+uz*ds) {
					continue
				}
				for d := 2 * ds; d <= maxRun; d += ds {
					px, pz := x+ux*d, z+uz*d
					if px < 0 || pz < 0 || px > w.Size || pz > w.Size {
						break
					}
					if steepAt(w, p, px, pz) {
						continue
					}
					if r := w.HeightAt(px, pz) - h0; r > p.StepUp && m.Masks.Playable.Has(int(float64(px)/m.Cell), int(float64(pz)/m.Cell)) {
						out = append(out, hopFace{x: x, z: z, ux: ux, uz: uz, rise: r, run: d})
					}
					break
				}
			}
		}
	}
	return out
}

func hopFaceBin(r float32) int {
	for i, e := range hopFaceBins {
		if r <= e {
			return i
		}
	}
	return len(hopFaceBins)
}

// The auto hop height against the war maps' steep faces (the practice maps included). The steep (non-walkable)
// uphill terrain faces are binned by rise, and from each one's foot a body walks up it with the auto hop, without
// it, and with Space held. hop_max_m (1.25) makes the small banks hoppable while the plateau edges and ravine walls
// (2 m and up) stay barriers: there the auto hop climbs no face the first 1.0 m hop did not. The Space-jump relation is TestAutoHopWithinSpaceReach (sim).
// `go test ./mapdata -run HopFace -v` prints the survey.
func TestHopFaceHistogram(t *testing.T) {
	ms, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	p, err := ms.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	ids := []string{"twin_river_5", "shoro_15", "takane_30", "yatsuhashi_30", "chihiro_30", "homura_50", "shiramo_50", "amatsu_50", "sakaino_100"}
	nb := len(hopFaceBins) + 1
	total, props := make([]int, nb), make([]int, nb)
	tried, byHop, byWalk, byJump, byOld := make([]int, nb), make([]int, nb), make([]int, nb), make([]int, nb), make([]int, nb)
	byRide, byRideOld := make([]int, nb), make([]int, nb)
	// the first mounted jump (M14): ×0.6, apex 0.32 m
	oldRide := *p
	oldRide.RideHopMul = 0.6
	// the first auto hop (0e5df13): 1.0 m, probing 1.5 m
	old := *p
	old.HopMax, old.HopProbe = 1, 1.5
	runs := make([][]float64, nb)
	var lines []string
	for _, id := range ids {
		m, err := Load("../maps/"+id, ms.Maps[id], p)
		if err != nil {
			t.Fatal(err)
		}
		fs := steepFaces(m, p, 0.5, 8)
		c := make([]int, nb)
		for k, f := range fs {
			bin := hopFaceBin(f.rise)
			c[bin]++
			runs[bin] = append(runs[bin], float64(f.run))
			if bin == nb-1 && k%10 != 0 {
				continue // the tall cliffs: a tenth of them are walked at
			}
			tried[bin]++
			for mode, n := range [][]int{byHop, byWalk, byJump} {
				if climbs(m.World, p, f, mode) {
					n[bin]++
				}
			}
			if climbs(m.World, &old, f, climbWalk) {
				byOld[bin]++
			}
			if climbs(m.World, p, f, climbRide) {
				byRide[bin]++
			}
			if climbs(m.World, &oldRide, f, climbRide) {
				byRideOld[bin]++
			}
		}
		for i := range c {
			total[i] += c[i]
		}
		lines = append(lines, fmt.Sprintf("%-14s %.2f %s", id, m.Cell, binRow(c)))
		// the props: box tops above the ground at their centre (rocks, ruins; decks seen from below are skipped)
		for _, pr := range m.Props {
			g := m.World.HeightAt((pr.Min[0]+pr.Max[0])/2, (pr.Min[2]+pr.Max[2])/2)
			if pr.Min[1] > g+p.StepUp || pr.Max[1]-g <= p.StepUp {
				continue // overhead, or walked onto
			}
			props[hopFaceBin(pr.Max[1]-g)]++
		}
	}
	lines = append(lines, fmt.Sprintf("%-14s      %s", "all faces", binRow(total)))
	lines = append(lines, fmt.Sprintf("%-14s      %s", "prop boxes", binRow(props)))
	var cl []string
	pct := func(a, b int) float64 { return 100 * float64(a) / math.Max(1, float64(b)) }
	for i := range tried {
		sort.Float64s(runs[i])
		r := runs[i]
		run := ""
		if len(r) > 0 {
			run = fmt.Sprintf("run median %.2f m p90 %.2f m", r[len(r)/2], r[len(r)*9/10])
		}
		cl = append(cl, fmt.Sprintf("%-9s %5d walked at: auto hop %5.1f%% (1.0 m hop %5.1f%%)  no hop %5.1f%%  Space %5.1f%%  mounted Space %5.1f%% (×0.6 hop %5.1f%%)  %s", binName(i), tried[i],
			pct(byHop[i], tried[i]), pct(byOld[i], tried[i]), pct(byWalk[i], tried[i]), pct(byJump[i], tried[i]),
			pct(byRide[i], tried[i]), pct(byRideOld[i], tried[i]), run))
	}
	t.Logf("steep uphill faces and prop boxes by rise (m), hop_max_m %v hop_probe_m %v:\n%-19s %s\n%s\nclimbed from the foot:\n%s",
		p.HopMax, p.HopProbe, "map cell", binHead(), strings.Join(lines, "\n"), strings.Join(cl, "\n"))
	// plateau edges and ravine walls (2 m and up): the higher hop adds no climb to the first one's (which, like
	// walking, gets a few onto the top by sliding up a face's foot or round its corner)
	for i := 0; i < nb; i++ {
		if (i == nb-1 || hopFaceBins[i] > 2) && byHop[i] > byOld[i] {
			t.Errorf("%s m faces: the auto hop climbs %d, the 1.0 m hop %d", binName(i), byHop[i], byOld[i])
		}
	}
	// the small banks (1.0–1.25 m): most are hopped
	if pct(byHop[1], tried[1]) < 75 {
		t.Errorf("1.0–1.25 m faces: the auto hop climbs only %.1f%%", pct(byHop[1], tried[1]))
	}
}

func binName(i int) string {
	if i == 0 {
		return fmt.Sprintf("≤%.2g", hopFaceBins[0])
	}
	if i == len(hopFaceBins) {
		return fmt.Sprintf(">%.2g", hopFaceBins[i-1])
	}
	return fmt.Sprintf("%.3g–%.3g", hopFaceBins[i-1], hopFaceBins[i])
}

func binHead() string {
	var b strings.Builder
	for i := 0; i <= len(hopFaceBins); i++ {
		fmt.Fprintf(&b, "%-11s", binName(i))
	}
	return b.String()
}

func binRow(c []int) string {
	n := 0
	for _, v := range c {
		n += v
	}
	var b strings.Builder
	for _, v := range c {
		fmt.Fprintf(&b, "%5d %3.0f%%  ", v, 100*float64(v)/math.Max(1, float64(n)))
	}
	return b.String()
}
