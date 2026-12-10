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

// railJump gallops a horse at top speed from (x, z) along the unit direction (ux, uz), presses Jump once the
// rider is within jd m of the plane at distance face along the direction, and reports whether the body ended
// more than 1 m past it (within 2.5 s); with onY > 0, past it standing at height onY (onto a deck).
func railJump(w *sim.World, p *sim.Params, x, z, y, ux, uz, face, jd, onY float32) bool {
	yaw := float32(math.Atan2(float64(-ux), float64(-uz)))
	b := &sim.Body{X: x, Z: z, Y: y, OnGround: true}
	b.Mount(yaw)
	b.RideV = p.Speed * p.RideSpeedMul
	jumped := false
	for i := 0; i < 75; i++ {
		btn := uint16(sim.BtnFwd)
		along := (b.X-x)*ux + (b.Z-z)*uz
		if !jumped && face-along <= jd {
			btn |= sim.BtnJump
			jumped = true
		}
		sim.Step(b, sim.Input{Buttons: btn, Yaw: yaw}, w, sim.NormalMods, p)
		if onY > 0 && b.OnGround && (b.X-x)*ux+(b.Z-z)*uz > face+0.5 && math.Abs(float64(b.Y-onY)) < 0.05 {
			return true
		}
	}
	return onY <= 0 && (b.X-x)*ux+(b.Z-z)*uz > face+1
}

// railJumps reports whether any takeoff (jd 0.25..maxJd in 0.25 m steps) gets the horse over.
func railJumps(w *sim.World, p *sim.Params, x, z, y, ux, uz, face, maxJd, onY float32) bool {
	for jd := float32(0.25); jd <= maxJd; jd += 0.25 {
		if railJump(w, p, x, z, y, ux, uz, face, jd, onY) {
			return true
		}
	}
	return false
}

// The mounted jump against the war maps' bridge railings (1.1–1.2 m above the deck): galloping square at a
// railing at top speed, from the deck (a run-up across it from the other railing) and from the ground outside
// (10 m out), the horse gets over it with a well-timed Space (hop_mul 1.1: apex ~1.16 m in the 30 Hz sim, plus the
// step-up in the air onto the railing's top, so box tops up to ~1.56 m). The railing's height above the takeoff
// ground decides the outside: from banks below a bridge (1.75 m and up) it stays a wall, as do tenkai_ruins'
// 1.7 m railings from the deck. `go test ./mapdata -run RideJumpRailings -v`
// prints the survey.
func TestRideJumpRailings(t *testing.T) {
	ms, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	p, err := ms.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	apex := p.JumpVel * p.RideHopMul * p.JumpVel * p.RideHopMul / (-2 * p.Gravity)
	ids := make([]string, 0, len(ms.Maps))
	for id := range ms.Maps {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	bins := []float32{1.25, 1.5, 1.75, 2}
	binOf := func(h float32) int {
		for i, e := range bins {
			if h <= e {
				return i
			}
		}
		return len(bins)
	}
	nb := len(bins) + 1
	outTried, outOver, outOld := make([]int, nb), make([]int, nb), make([]int, nb)
	old := *p
	old.RideHopMul = 0.6 // the first mounted jump (M14): apex 0.32 m
	deckTried, deckOver := 0, 0
	var lines []string
	for _, id := range ids {
		m, err := Load("../maps/"+id, ms.Maps[id], p)
		if err != nil {
			continue // a map def without files here
		}
		w := m.World
		nr, dOver, dTried := 0, 0, 0
		for _, r := range m.Props {
			if r.Kind != "railing" {
				continue
			}
			nr++
			// the long axis and the outward normal (away from the deck under the railing's inner side)
			alongX := r.Max[0]-r.Min[0] > r.Max[2]-r.Min[2]
			var deck *Prop
			for k := range m.Props {
				d := &m.Props[k]
				if d.Kind == "bridge" && math.Abs(float64(d.Max[1]-r.Min[1])) < 0.01 &&
					d.Min[0] <= r.Min[0] && d.Max[0] >= r.Max[0] && d.Min[2] <= r.Min[2] && d.Max[2] >= r.Max[2] {
					deck = d
				}
			}
			if deck == nil {
				continue
			}
			var nx, nz, faceIn, faceOut, deckIn float32 // normal pointing out; railing faces along it
			if alongX {
				if (r.Min[2]+r.Max[2])/2 > (deck.Min[2]+deck.Max[2])/2 {
					nz, faceIn, faceOut, deckIn = 1, r.Min[2], r.Max[2], deck.Min[2]
				} else {
					nz, faceIn, faceOut, deckIn = -1, -r.Max[2], -r.Min[2], -deck.Max[2]
				}
			} else {
				if (r.Min[0]+r.Max[0])/2 > (deck.Min[0]+deck.Max[0])/2 {
					nx, faceIn, faceOut, deckIn = 1, r.Min[0], r.Max[0], deck.Min[0]
				} else {
					nx, faceIn, faceOut, deckIn = -1, -r.Max[0], -r.Min[0], -deck.Max[0]
				}
			}
			lo, hi := r.Min[0], r.Max[0]
			if !alongX {
				lo, hi = r.Min[2], r.Max[2]
			}
			for s := lo + 1; s <= hi-1; s += 2 {
				pt := func(n float32) (float32, float32) { // the point s along, n along the outward normal
					if alongX {
						return s, n * nz
					}
					return n * nx, s
				}
				// from the deck: start at the far railing's inner face (+ radius), gallop out
				n0 := deckIn + 0.3 + p.Radius + 0.05
				x, z := pt(n0)
				dTried++
				if railJumps(w, p, x, z, r.Min[1], nx, nz, faceIn-p.Radius-n0, faceIn-n0, 0) {
					dOver++
				}
				// from outside: 10 m out on the ground, gallop in; h = the railing top above the highest ground
				// of the last 6 m before it (where the horse takes off)
				fx, fz := pt(faceOut + 0.5)
				g := w.HeightAt(fx, fz)
				if deck.Min[1] >= g+p.Height {
					continue // a high deck: ridden under
				}
				for d := float32(0.5); d <= 6; d += 0.25 {
					gx, gz := pt(faceOut + d)
					g = max(g, w.HeightAt(gx, gz))
				}
				h := r.Max[1] - g
				x, z = pt(faceOut + 10)
				if x < 1 || z < 1 || x > w.Size-1 || z > w.Size-1 || h <= 0 || m.Masks.Water.Has(m.GridOf(float64(fx), float64(fz))) {
					continue
				}
				i, j := m.GridOf(float64(x), float64(z))
				if !m.Masks.Playable.Has(i, j) || sim.TooSteep(w, p, x, z) {
					continue
				}
				bn := binOf(h)
				outTried[bn]++
				if railJumps(w, p, x, z, w.HeightAt(x, z), -nx, -nz, 10-p.Radius, 6, r.Min[1]) {
					outOver[bn]++
				}
				if railJumps(w, &old, x, z, w.HeightAt(x, z), -nx, -nz, 10-p.Radius, 6, r.Min[1]) {
					outOld[bn]++ // from higher ground beside a bridge end the deck is ridden onto without a jump
				}
			}
		}
		if nr > 0 {
			lines = append(lines, fmt.Sprintf("%-14s %2d railings, from the deck over %d/%d", id, nr, dOver, dTried))
		}
		deckOver += dOver
		deckTried += dTried
	}
	var ob []string
	for i := 0; i < nb; i++ {
		name := fmt.Sprintf(">%.2f", bins[nb-2])
		if i < len(bins) {
			name = fmt.Sprintf("≤%.2f", bins[i])
		}
		ob = append(ob, fmt.Sprintf("%s m: %d/%d (×0.6 hop %d)", name, outOver[i], outTried[i], outOld[i]))
	}
	t.Logf("mounted jump apex %.3f m (v²/2|g|; the 30 Hz tick peaks ~0.12 m lower) (hop ×%.2f) + step-up %.2f m\n%s\nfrom outside (land, 10 m run-up), by railing top above the takeoff ground: %s",
		apex, p.RideHopMul, p.StepUp, strings.Join(lines, "\n"), strings.Join(ob, ", "))
	if deckTried == 0 || float64(deckOver) < 0.95*float64(deckTried) {
		t.Errorf("from the deck: over %d/%d", deckOver, deckTried)
	}
	if n, o := outTried[0]+outTried[1], outOver[0]+outOver[1]; n > 0 && float64(o) < 0.9*float64(n) {
		t.Errorf("from outside, railing ≤ 1.5 m above the ground: over %d/%d", o, n)
	}
	if outOver[nb-1] > outOld[nb-1] {
		t.Errorf("from outside, railing > 2 m above the ground: over %d/%d (the ×0.6 hop %d)", outOver[nb-1], outTried[nb-1], outOld[nb-1])
	}
}
