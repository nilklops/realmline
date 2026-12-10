package combat

import (
	"math"

	"ryoiki/sim"
)

// Box actors (buildings, Task 11).
//
// An actor with Boxes is hit as those axis-aligned boxes instead of a
// cylinder:
//   - sweeps (line, projectile, dash): the segment against each box inflated
//     by the shape's radius on every axis; a segment starting inside counts
//     as contact at s=0. A projectile or line stopped by the building's own
//     collision box therefore strikes it (the inflated box is entered no
//     later than the box itself); a friendly building just stops it (it is
//     not in enemiesOf).
//   - areas (circle, ground, arc landing): horizontal distance from the
//     centre to the box's XZ rectangle <= r, and the centre's height within
//     hit_vertical_reach_m of the box's [Min.Y, Max.Y] span.
//   - cones: the box's XZ rectangle meets the cone's sector (closest point
//     of the rectangle within range and angle, or a sector edge crossing the
//     rectangle), with the same vertical rule measured from the caster's
//     feet.
//   - line of sight towards a box actor ignores its own boxes and succeeds
//     if either aim point of some box is visible: the point of the box
//     closest to the viewer, or that point raised to the box top.
//
// The engine keeps box ID → actor ID for registered actors (BoxOwner).

// BoxOwner returns the ID of the registered actor whose hit volume includes
// the box with this ID, or 0.
func (e *Engine) BoxOwner(boxID uint32) uint32 { return e.boxOwner[boxID] }

func (e *Engine) addBoxes(a *Actor) {
	for _, b := range a.Boxes {
		if b.ID != 0 {
			e.boxOwner[b.ID] = a.ID
		}
	}
}

func (e *Engine) dropBoxes(a *Actor) {
	for _, b := range a.Boxes {
		if e.boxOwner[b.ID] == a.ID {
			delete(e.boxOwner, b.ID)
		}
	}
}

// losTo reports whether actor t can be seen from `from`: its eye for a
// cylinder actor; for a box actor, an aim point of one of its boxes, with
// its own boxes not blocking.
func (e *Engine) losTo(from vec3, t *Actor) bool { return e.losSkip(from, t, 0) }

// losSkip is losTo also ignoring the boxes of actor `also` (0: none).
func (e *Engine) losSkip(from vec3, t *Actor, also uint32) bool {
	skip := func(id uint32) bool {
		o := e.boxOwner[id]
		return o != 0 && (o == t.ID || o == also)
	}
	if len(t.Boxes) == 0 {
		_, blocked := firstBlockSkip(e.World, from, e.eye(t), skip)
		return !blocked
	}
	for i := range t.Boxes {
		bx := &t.Boxes[i]
		p := clampBox(bx, from)
		for _, q := range [2]vec3{p, {p[0], float64(bx.Max[1]), p[2]}} {
			if _, blocked := firstBlockSkip(e.World, from, q, skip); !blocked {
				return true
			}
		}
	}
	return false
}

// CanSee reports whether dst is visible from src's eye (feet +
// cast_origin_h) under combat's line-of-sight rule; the boxes of src and
// dst themselves never block. Guard towers use it.
func (e *Engine) CanSee(src, dst *Actor) bool { return e.losSkip(e.eye(src), dst, src.ID) }

// CanSeeFrom is CanSee from an explicit point (e.g. a tower top); the boxes
// of src and dst never block.
func (e *Engine) CanSeeFrom(from [3]float64, src, dst *Actor) bool {
	return e.losSkip(vec3(from), dst, src.ID)
}

func clampBox(bx *sim.Box, p vec3) vec3 {
	var q vec3
	for k := 0; k < 3; k++ {
		q[k] = math.Max(float64(bx.Min[k]), math.Min(float64(bx.Max[k]), p[k]))
	}
	return q
}

// rectDist is the horizontal distance from (x, z) to the box's XZ
// rectangle (0 inside).
func rectDist(bx *sim.Box, x, z float64) float64 {
	dx := math.Max(0, math.Max(float64(bx.Min[0])-x, x-float64(bx.Max[0])))
	dz := math.Max(0, math.Max(float64(bx.Min[2])-z, z-float64(bx.Max[2])))
	return math.Hypot(dx, dz)
}

// vertGap is how far y lies outside the box's [Min.Y, Max.Y] span.
func vertGap(bx *sim.Box, y float64) float64 {
	return math.Max(0, math.Max(float64(bx.Min[1])-y, y-float64(bx.Max[1])))
}

func boxesInArea(boxes []sim.Box, c vec3, r, reach float64) bool {
	for i := range boxes {
		bx := &boxes[i]
		if rectDist(bx, c[0], c[2]) <= r+geomEps && vertGap(bx, c[1]) <= reach+geomEps {
			return true
		}
	}
	return false
}

// boxesInCone: does the horizontal sector at the caster (facing fx,fz,
// half-angle half, radius rng) meet a box's rectangle, with the caster's
// feet within reach of the box's height span? The sector meets a convex
// rectangle iff the rectangle's closest point to the apex lies in the
// sector, or one of the two edge rays (length rng) crosses the rectangle.
func boxesInCone(boxes []sim.Box, a *Actor, fx, fz, half, rng, reach float64) bool {
	for i := range boxes {
		bx := &boxes[i]
		if vertGap(bx, a.Y) > reach+geomEps {
			continue
		}
		q := clampBox(bx, vec3{a.X, 0, a.Z})
		dx, dz := q[0]-a.X, q[2]-a.Z
		d := math.Hypot(dx, dz)
		if d > rng+geomEps {
			continue
		}
		if d <= geomEps {
			return true
		}
		if c := math.Max(-1, math.Min(1, (dx*fx+dz*fz)/d)); math.Acos(c) <= half+geomEps {
			return true
		}
		for _, sgn := range [2]float64{-1, 1} {
			s, c := math.Sincos(sgn * half)
			ex, ez := fx*c-fz*s, fx*s+fz*c
			if segRect(a.X, a.Z, a.X+ex*rng, a.Z+ez*rng, bx) {
				return true
			}
		}
	}
	return false
}

// segRect: does the 2D segment (x0,z0)→(x1,z1) touch the box's XZ
// rectangle (boundary inclusive)?
func segRect(x0, z0, x1, z1 float64, bx *sim.Box) bool {
	lo, hi := 0.0, 1.0
	for _, ax := range [2][4]float64{{x0, x1, float64(bx.Min[0]), float64(bx.Max[0])}, {z0, z1, float64(bx.Min[2]), float64(bx.Max[2])}} {
		p, d, mn, mx := ax[0], ax[1]-ax[0], ax[2], ax[3]
		if math.Abs(d) < 1e-12 {
			if p < mn-geomEps || p > mx+geomEps {
				return false
			}
			continue
		}
		u, v := (mn-p)/d, (mx-p)/d
		if u > v {
			u, v = v, u
		}
		lo, hi = math.Max(lo, u), math.Min(hi, v)
	}
	return lo <= hi+geomEps
}

// sweepBoxes returns the first s in [0,1] at which segment a→b touches one
// of the boxes inflated by r (a start inside counts as s=0).
func sweepBoxes(boxes []sim.Box, a, b vec3, r float64) (float64, bool) {
	best, hit := math.Inf(1), false
	for i := range boxes {
		bx := boxes[i]
		for k := 0; k < 3; k++ {
			bx.Min[k] -= float32(r)
			bx.Max[k] += float32(r)
		}
		inside := true
		for k := 0; k < 3; k++ {
			if a[k] < float64(bx.Min[k]) || a[k] > float64(bx.Max[k]) {
				inside = false
			}
		}
		if inside {
			return 0, true
		}
		if s, ok := segBox(a, b, &bx); ok && s < best {
			best, hit = s, true
		}
	}
	return best, hit
}
