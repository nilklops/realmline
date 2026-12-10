package combat

import (
	"math"
	"sort"

	"ryoiki/sim"
)

// Geometry helpers (GDD §5.4). Conventions match package sim: metres, Y up,
// yaw 0 faces -Z and +X is to the right (three.js); pitch > 0 aims up.
//
// Every actor is hit as a vertical cylinder: radius HitRadius (default
// tuning capsule_radius), feet at Y, height HitHeight (default
// capsule_height). Shapes are tested against that cylinder ("distance to
// the centre minus the radius"), except the cone, which is measured to the
// target's centre (see coneHits). Actors with Boxes (buildings) are hit as
// those boxes instead (building.go).

type vec3 [3]float64

func (a vec3) add(b vec3) vec3             { return vec3{a[0] + b[0], a[1] + b[1], a[2] + b[2]} }
func (a vec3) sub(b vec3) vec3             { return vec3{a[0] - b[0], a[1] - b[1], a[2] - b[2]} }
func (a vec3) mul(k float64) vec3          { return vec3{a[0] * k, a[1] * k, a[2] * k} }
func (a vec3) lerp(b vec3, s float64) vec3 { return a.add(b.sub(a).mul(s)) }

// geomEps absorbs float error at exact shape edges (3.0 m on a 3.0 m cone).
const geomEps = 1e-9

// forwardXZ is the unit horizontal facing for yaw.
func forwardXZ(yaw float64) (fx, fz float64) {
	s, c := math.Sincos(yaw)
	return -s, -c
}

// aimDir is the unit 3D direction for yaw and pitch.
func aimDir(yaw, pitch float64) vec3 {
	fx, fz := forwardXZ(yaw)
	sp, cp := math.Sincos(pitch)
	return vec3{fx * cp, sp, fz * cp}
}

func finite(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }

// sweepCylinder returns the smallest s in [0,1] at which a+s(b-a) is inside
// the vertical cylinder centred on (cx, cz) with radius r spanning y in
// [ylo, yhi] (boundary inclusive).
func sweepCylinder(a, b vec3, cx, cz, r, ylo, yhi float64) (float64, bool) {
	lo, hi := 0.0, 1.0
	d := b.sub(a)
	ox, oz := a[0]-cx, a[2]-cz
	A := d[0]*d[0] + d[2]*d[2]
	B := 2 * (ox*d[0] + oz*d[2])
	C := ox*ox + oz*oz - r*r
	if A < 1e-12 {
		if C > geomEps {
			return 0, false
		}
	} else {
		disc := B*B - 4*A*C
		if disc < 0 {
			return 0, false
		}
		sq := math.Sqrt(disc)
		lo = math.Max(lo, (-B-sq)/(2*A))
		hi = math.Min(hi, (-B+sq)/(2*A))
	}
	if math.Abs(d[1]) < 1e-12 {
		if a[1] < ylo-geomEps || a[1] > yhi+geomEps {
			return 0, false
		}
	} else {
		t1, t2 := (ylo-a[1])/d[1], (yhi-a[1])/d[1]
		if t1 > t2 {
			t1, t2 = t2, t1
		}
		lo, hi = math.Max(lo, t1), math.Min(hi, t2)
	}
	if lo > hi+geomEps {
		return 0, false
	}
	return lo, true
}

// segBox returns the fraction at which segment a→b enters the box. A
// segment starting inside the box is not blocked by it (an actor's eye
// inside a low deck can still shoot out), and grazing a face does not count.
func segBox(a, b vec3, bx *sim.Box) (float64, bool) {
	t0, t1 := math.Inf(-1), math.Inf(1)
	for k := 0; k < 3; k++ {
		lo, hi := float64(bx.Min[k]), float64(bx.Max[k])
		d := b[k] - a[k]
		if math.Abs(d) < 1e-12 {
			if a[k] <= lo || a[k] >= hi {
				return 0, false
			}
			continue
		}
		u, v := (lo-a[k])/d, (hi-a[k])/d
		if u > v {
			u, v = v, u
		}
		t0, t1 = math.Max(t0, u), math.Min(t1, v)
	}
	if t0 >= t1 || t1 <= 0 || t0 > 1 || t0 < 0 {
		return 0, false
	}
	return t0, true
}

// firstBlock returns the first fraction s in [0,1] at which segment a→b is
// blocked by terrain (terrainBlock) or by a box (exact segment-AABB). nil
// world: never blocked.
func firstBlock(w *sim.World, a, b vec3) (float64, bool) { return firstBlockSkip(w, a, b, nil) }

// firstBlockSkip is firstBlock ignoring every box for which skip(box ID)
// is true (nil: none).
func firstBlockSkip(w *sim.World, a, b vec3, skip func(uint32) bool) (float64, bool) {
	if w == nil {
		return 1, false
	}
	best := math.Inf(1)
	for i := range w.Boxes {
		if skip != nil && skip(w.Boxes[i].ID) {
			continue
		}
		if s, ok := segBox(a, b, &w.Boxes[i]); ok && s < best {
			best = s
		}
	}
	if ts, ok := terrainBlock(w, a, b, best); ok && ts < best {
		best = ts
	}
	if best <= 1 {
		return best, true
	}
	return 1, false
}

// terrainBlock finds the first s in [0, limit) where the segment a→b goes
// below the terrain. It walks the heightmap cell by cell (every crossing of
// a grid line on X or Z splits the segment). Inside one cell the bilinear
// height along a straight line is a quadratic in s, and so is terrain −
// ray height: it is fitted through the cell's entry, midpoint and exit and
// tested at the entry, the midpoint, the exit and its extremum, so a peak
// between samples (a ridge vertex) is never skipped. The crossing is then
// bisected between the entry (clear) and the earliest point found inside.
func terrainBlock(w *sim.World, a, b vec3, limit float64) (float64, bool) {
	f := func(s float64) float64 {
		p := a.lerp(b, s)
		return float64(w.HeightAt(float32(p[0]), float32(p[2]))) - p[1]
	}
	const eps = 1e-6
	cuts := []float64{0, 1}
	if cell := float64(w.Cell); cell > 0 {
		for _, k := range [...]int{0, 2} {
			d := b[k] - a[k]
			if math.Abs(d) < 1e-12 {
				continue
			}
			lo, hi := math.Min(a[k], b[k]), math.Max(a[k], b[k])
			for g := math.Ceil(lo / cell); g*cell <= hi; g++ {
				if s := (g*cell - a[k]) / d; s > 0 && s < 1 {
					cuts = append(cuts, s)
				}
			}
		}
	}
	sort.Float64s(cuts)
	for i := 0; i+1 < len(cuts); i++ {
		s0, s1 := cuts[i], cuts[i+1]
		if s0 >= limit {
			break
		}
		if s1-s0 < 1e-12 {
			continue
		}
		f0 := f(s0)
		if f0 > eps {
			return s0, true
		}
		sm := (s0 + s1) / 2
		fm, f1 := f(sm), f(s1)
		hit := math.Inf(1)
		if fm > eps {
			hit = sm
		} else if f1 > eps {
			hit = s1
		}
		// Extremum of the quadratic through (0,f0), (½,fm), (1,f1) in u.
		qa, qb := 2*f0-4*fm+2*f1, -3*f0+4*fm-f1
		if qa < 0 {
			if u := -qb / (2 * qa); u > 0 && u < 1 {
				if sv := s0 + u*(s1-s0); sv < hit && f(sv) > eps {
					hit = sv
				}
			}
		}
		if math.IsInf(hit, 1) {
			continue
		}
		lo, hi := s0, hit
		for k := 0; k < 40; k++ {
			mid := (lo + hi) / 2
			if f(mid) > eps {
				hi = mid
			} else {
				lo = mid
			}
		}
		return hi, true
	}
	return 1, false
}

// LineOfSight reports whether the segment a→b crosses neither terrain nor a
// box of w (GDD §5.4: shots never pass through the terrain). It is the
// server-side check from the character's origin; the client's camera ray is
// separate.
func LineOfSight(w *sim.World, a, b [3]float64) bool {
	_, blocked := firstBlock(w, a, b)
	return !blocked
}

// surfaceY is the highest walkable surface at (x, z): terrain or the top of
// a box covering the point. Ground-targeted skills land there.
func surfaceY(w *sim.World, x, z float64) float64 {
	if w == nil {
		return 0
	}
	y := float64(w.HeightAt(float32(x), float32(z)))
	for i := range w.Boxes {
		bx := &w.Boxes[i]
		if x >= float64(bx.Min[0]) && x <= float64(bx.Max[0]) && z >= float64(bx.Min[2]) && z <= float64(bx.Max[2]) {
			y = math.Max(y, float64(bx.Max[1]))
		}
	}
	return y
}

// body returns the actor's hit cylinder radius and height.
func (e *Engine) body(a *Actor) (r, h float64) {
	r, h = a.HitRadius, a.HitHeight
	if r <= 0 {
		r = e.m.Tuning.CapsuleRadius
	}
	if h <= 0 {
		h = e.m.Tuning.CapsuleHeight
	}
	return r, h
}

// eye is the actor's line-of-sight / projectile origin: feet + cast_origin_h
// (capped at the top of its hit cylinder).
func (e *Engine) eye(a *Actor) vec3 {
	_, h := e.body(a)
	return vec3{a.X, a.Y + math.Min(e.m.Tuning.CastOriginH, h), a.Z}
}

// los is LineOfSight against the engine's world.
func (e *Engine) los(a, b vec3) bool {
	_, blocked := firstBlock(e.World, a, b)
	return !blocked
}

// enemiesOf lists the living actors src may hit (not itself; other teams
// unless friendly_fire), sorted by ID so every geometry is deterministic.
func (e *Engine) enemiesOf(src *Actor, team uint8) []*Actor {
	var out []*Actor
	for _, a := range e.actors {
		if a.Dead || (src != nil && a.ID == src.ID) || (!e.cfg.FriendlyFire && a.Team == team) {
			continue
		}
		out = append(out, a)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// swept is a target with the path fraction where a sweep first touches it.
type swept struct {
	a *Actor
	s float64
}

// sortSwept orders by first contact, then ID.
func sortSwept(v []swept) {
	sort.SliceStable(v, func(i, j int) bool {
		if v[i].s != v[j].s {
			return v[i].s < v[j].s
		}
		return v[i].a.ID < v[j].a.ID
	})
}

// sweepTargets returns the candidates whose cylinder (inflated by r) the
// segment a→b touches at or before maxS, ordered along the segment.
func (e *Engine) sweepTargets(cands []*Actor, a, b vec3, r, maxS float64) []swept {
	var out []swept
	for _, t := range cands {
		if len(t.Boxes) > 0 {
			if s, ok := sweepBoxes(t.Boxes, a, b, r); ok && s <= maxS+geomEps {
				out = append(out, swept{t, s})
			}
			continue
		}
		tr, th := e.body(t)
		if t.Statuses["brace"] != nil && inFront(t, a[0], a[2], e.m.Tuning.MassWar.BraceHalfDeg) {
			// a braced shield catches bolts a little wide of its body (a line of them is a wall)
			tr += e.m.Tuning.MassWar.BraceCatchM
		}
		s, ok := sweepCylinder(a, b, t.X, t.Z, r+tr, t.Y-r, t.Y+th+r)
		if ok && s <= maxS+geomEps {
			out = append(out, swept{t, s})
		}
	}
	sortSwept(out)
	return out
}

// areaTargets returns the candidates inside a vertical-cylinder area of
// radius r around centre (feet level c[1]): horizontal distance to the
// target's centre minus its radius <= r, |dy| <= hit_vertical_reach_m, and a
// clear line from `from` to the target's eye. Box actors (buildings): see
// boxesInArea and losTo.
func (e *Engine) areaTargets(cands []*Actor, c vec3, r float64, from vec3) []*Actor {
	var out []*Actor
	for _, t := range cands {
		if len(t.Boxes) > 0 {
			if boxesInArea(t.Boxes, c, r, e.m.Tuning.HitVerticalReachM) && e.losTo(from, t) {
				out = append(out, t)
			}
			continue
		}
		tr, _ := e.body(t)
		if math.Hypot(t.X-c[0], t.Z-c[2])-tr > r+geomEps {
			continue
		}
		if math.Abs(t.Y-c[1]) > e.m.Tuning.HitVerticalReachM+geomEps {
			continue
		}
		if !e.losTo(from, t) {
			continue
		}
		out = append(out, t)
	}
	return out
}
