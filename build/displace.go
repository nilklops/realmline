package build

import (
	"math"
	"sort"

	"ryoiki/combat"
	"ryoiki/sim"
)

// displaceSkin is the numeric gap left between a pushed-out body and the
// box face (not a gameplay value: it only keeps the body strictly outside).
const displaceSkin = 0.01

// displace pushes every living non-building actor whose cylinder overlaps
// b's new box out of it (sim ignores a box a body starts inside, and line
// of sight from inside a box is not blocked, so leaving it there would let
// the body walk through a wall or shoot out of a shielding tower).
//
// Candidates are the four side positions edge + radius + skin away along
// X or Z from the actor's position, nearest first (ties: −X, +X, −Z, +Z),
// with feet at the terrain height. The first candidate inside the map whose
// cylinder overlaps no World box (props and completed buildings, including
// this one) is used; if none is free, the nearest candidate is. The actor's
// X/Y/Z are set and EvDisplaced{Dst, Pos} tells the glue to move the sim
// body. Completion itself is never refused or delayed.
func (s *Site) displace(now int64, b *Building) {
	bx := &b.Box
	for _, a := range s.eng.Actors() {
		if a.Dead || a.Kind == combat.KindBuilding {
			continue
		}
		r, h := s.body(a)
		if !cylBox(bx, a.X, a.Y, a.Z, r, h) {
			continue
		}
		type cand struct {
			x, z, d float64
		}
		cs := []cand{
			{float64(bx.Min[0]) - r - displaceSkin, a.Z, 0},
			{float64(bx.Max[0]) + r + displaceSkin, a.Z, 0},
			{a.X, float64(bx.Min[2]) - r - displaceSkin, 0},
			{a.X, float64(bx.Max[2]) + r + displaceSkin, 0},
		}
		for i := range cs {
			cs[i].d = math.Hypot(cs[i].x-a.X, cs[i].z-a.Z)
		}
		sort.SliceStable(cs, func(i, j int) bool { return cs[i].d < cs[j].d })
		pick := -1
		for i, c := range cs {
			if c.x < 0 || c.z < 0 || c.x > s.mp.Size || c.z > s.mp.Size {
				continue
			}
			if !s.blocked(c.x, s.height(c.x, c.z), c.z, r, h) {
				pick = i
				break
			}
		}
		if pick < 0 {
			pick = 0
		}
		c := cs[pick]
		a.X, a.Y, a.Z = c.x, s.height(c.x, c.z), c.z
		s.emit(Event{Kind: EvDisplaced, AtMs: now, Building: b.ID, Type: b.Type, Team: b.Team, Dst: a.ID, Pos: [3]float64{a.X, a.Y, a.Z}})
	}
}

// body is the actor's cylinder (HitRadius/HitHeight or the tuning capsule).
func (s *Site) body(a *combat.Actor) (r, h float64) {
	r, h = a.HitRadius, a.HitHeight
	if r <= 0 {
		r = s.m.Tuning.CapsuleRadius
	}
	if h <= 0 {
		h = s.m.Tuning.CapsuleHeight
	}
	return r, h
}

// blocked: a cylinder at feet (x, y, z) overlaps some World box.
func (s *Site) blocked(x, y, z, r, h float64) bool {
	for i := range s.mp.World.Boxes {
		if cylBox(&s.mp.World.Boxes[i], x, y, z, r, h) {
			return true
		}
	}
	return false
}

// cylBox: the vertical cylinder (feet y, height h, radius r) overlaps the
// box with positive volume.
func cylBox(bx *sim.Box, x, y, z, r, h float64) bool {
	dx := math.Max(0, math.Max(float64(bx.Min[0])-x, x-float64(bx.Max[0])))
	dz := math.Max(0, math.Max(float64(bx.Min[2])-z, z-float64(bx.Max[2])))
	return math.Hypot(dx, dz) < r && y < float64(bx.Max[1]) && y+h > float64(bx.Min[1])
}
