package build

import (
	"fmt"
	"math"

	"ryoiki/combat"
	"ryoiki/econ"
	"ryoiki/sim"
	"ryoiki/war"
)

const eps = 1e-9

// rect is a footprint in world XZ.
type rect struct{ minX, minZ, maxX, maxZ float64 }

func (s *Site) footprint(typeID string, x, z float64, rot int) rect {
	fp := s.m.Tuning.Footprints[typeID]
	w, d := fp[0], fp[1]
	if rot%2 == 1 {
		w, d = d, w
	}
	return rect{x - w/2, z - d/2, x + w/2, z + d/2}
}

// cells is the range of mask cells the rectangle overlaps with positive
// area: i in [i0, i1], j in [j0, j1].
func (s *Site) cells(r rect) (i0, j0, i1, j1 int) {
	c := s.mp.Cell
	return int(math.Floor(r.minX/c + eps)), int(math.Floor(r.minZ/c + eps)),
		int(math.Ceil(r.maxX/c-eps)) - 1, int(math.Ceil(r.maxZ/c-eps)) - 1
}

func (s *Site) height(x, z float64) float64 {
	return float64(s.mp.World.HeightAt(float32(x), float32(z)))
}

// Place validates and starts one construction for player p at (x, z) with
// rotation rot (multiples of build_rotation_step_deg = 90°: 0..3; odd
// values swap the footprint's width and depth).
//
// Idempotent per (player, reqID) within one war through econ.Ledger.Once
// (key "build:<war StartMs>:"+reqID in the player's request window): a replay returns the
// stored result (the same *Building on success) and changes nothing. An
// empty reqID is econ.ErrRequestID.
//
// Checks, in order (the first failure is returned; nothing is spent):
//  1. war phase Active, else ErrPhase;
//  2. type is one of Types, enabled in master, and rot in 0..3, else ErrRule;
//  3. the player is alive, else ErrDead;
//  4. x, z finite and the 3D distance from the player's feet to the ground
//     point (x, HeightAt, z) <= construction_range_m, else ErrRange;
//  5. the rotated footprint lies inside the map and every grid cell it
//     overlaps (with positive area) is Buildable, else ErrMask;
//  6. slope <= build_max_slope_deg (slopeTan), else ErrSlope;
//  7. no standing building (any team, built or not) shares a cell or has a
//     footprint gap (edge to edge) below min_spacing_m, else ErrOccupied;
//  8. the team's count of this type is below the mode cap (standing
//     buildings; every one placed this war for non-rebuildable types),
//     else ErrCap;
//  9. max_per_player_per_war (scaffold: 1) not reached, else ErrPerPlayer;
//  10. placement_rule at the centre point, else ErrRule;
//  11. p.Held >= the mode cost, else ErrFunds.
//
// On success the cost is taken from p.Held, the building starts with full
// HP as a combat actor, and it completes at nowMs + the mode build time.
// Requests are processed in call order, so of two overlapping requests in
// one tick the second gets ErrOccupied.
func (s *Site) Place(nowMs int64, reqID string, p *econ.Player, typeID string, x, z float64, rot int) (*Building, error) {
	if reqID == "" {
		return nil, econ.ErrRequestID
	}
	s.sync(nowMs)
	key := reqKey{p.ID, reqID}
	var out *Building
	err := s.ledger.Once(p.ID, fmt.Sprintf("build:%d:%s", s.startMs, reqID), func() error {
		b, err := s.place(nowMs, p, typeID, x, z, rot)
		if err == nil {
			s.byReq[key] = b
		}
		out = b
		return err
	})
	if err != nil {
		return nil, err
	}
	if out == nil {
		out = s.byReq[key]
	}
	return out, nil
}

// Seen reports whether a Place call with this request ID already ran (a
// replay returns the stored result without acting).
func (s *Site) Seen(p *econ.Player, reqID string) bool {
	return s.ledger.Seen(p.ID, fmt.Sprintf("build:%d:%s", s.startMs, reqID))
}

func (s *Site) place(now int64, p *econ.Player, typeID string, x, z float64, rot int) (*Building, error) {
	s.sync(now)
	if s.war.Phase != war.Active {
		return nil, ErrPhase
	}
	def := s.m.Buildings[typeID]
	stats, ok := s.r.Building(typeID)
	if !ok || def == nil || !def.Enabled || !isType(typeID) || rot < 0 || rot > 3 || (p.Team != 0 && p.Team != 1) {
		return nil, ErrRule
	}
	if !p.Alive {
		return nil, ErrDead
	}
	if !finite(x) || !finite(z) {
		return nil, ErrRange
	}
	gy := s.height(x, z)
	if math.Sqrt((p.X-x)*(p.X-x)+(p.Y-gy)*(p.Y-gy)+(p.Z-z)*(p.Z-z)) > s.rangeM+eps {
		return nil, ErrRange
	}
	fr := s.footprint(typeID, x, z, rot)
	if fr.minX < 0 || fr.minZ < 0 || fr.maxX > s.mp.Size || fr.maxZ > s.mp.Size {
		return nil, ErrMask
	}
	i0, j0, i1, j1 := s.cells(fr)
	for j := j0; j <= j1; j++ {
		for i := i0; i <= i1; i++ {
			if !s.mp.Masks.Buildable.Has(i, j) {
				return nil, ErrMask
			}
		}
	}
	if s.slope(fr) > s.slopeTan+eps {
		return nil, ErrSlope
	}
	for _, o := range s.blds {
		if s.overlaps(fr, o) {
			return nil, ErrOccupied
		}
	}
	if s.count(p.Team, typeID, def.Rebuildable) >= stats.Cap {
		return nil, ErrCap
	}
	if lim := def.MaxPerPlayerPerWar; lim > 0 && s.perPlayer[p.ID][typeID] >= lim {
		return nil, ErrPerPlayer
	}
	if !s.ruleOK(def.PlacementRule, p.Team, x, z) {
		return nil, ErrRule
	}
	if p.Held < stats.Cost {
		return nil, ErrFunds
	}

	// Commit.
	p.Held -= stats.Cost
	s.nextID++
	id := s.nextID
	lo, hi := s.groundRange(fr)
	h := s.m.Tuning.BuildingHeights[typeID]
	box := sim.Box{
		Min: [3]float32{float32(fr.minX), float32(lo - s.sink), float32(fr.minZ)},
		Max: [3]float32{float32(fr.maxX), float32(hi + h), float32(fr.maxZ)},
		ID:  id,
	}
	b := &Building{
		ID: id, Type: typeID, Team: p.Team, HP: stats.HP, MaxHP: stats.HP,
		DoneAtMs: now + int64(stats.BuildMs), X: x, Z: z, Rot: rot,
		Owner: p.ID, Y: lo, Box: box,
		Radius: def.TerritoryRadiusBlk * s.mp.Size / 8,
	}
	b.Actor = &combat.Actor{
		ID: id, Team: uint8(p.Team), Kind: combat.KindBuilding,
		HP: stats.HP, MaxHP: stats.HP,
		X: x, Y: lo, Z: z,
		HitHeight: float64(box.Max[1]) - lo,
		Boxes:     []sim.Box{box},
	}
	s.eng.Add(b.Actor)
	s.blds[id] = b
	s.view = nil
	s.placed[placedKey{p.Team, typeID}]++
	if s.perPlayer[p.ID] == nil {
		s.perPlayer[p.ID] = map[string]int{}
	}
	s.perPlayer[p.ID][typeID]++
	s.emit(Event{Kind: EvPlaced, AtMs: now, Building: id, Type: typeID, Team: p.Team, Src: p.ID})
	return b, nil
}

func isType(id string) bool {
	for _, t := range Types {
		if t == id {
			return true
		}
	}
	return false
}

func finite(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }

// slope is the tangent of the footprint's steepest ground, from the terrain
// heights at its four corners: the larger of the gradient of the plane
// through the corners (|∇h| from the mean edge differences; exact for a
// planar slope in any direction) and (max − min) / diagonal (catches a
// twisted footprint whose plane fit is flat).
func (s *Site) slope(r rect) float64 {
	h00, h10 := s.height(r.minX, r.minZ), s.height(r.maxX, r.minZ)
	h01, h11 := s.height(r.minX, r.maxZ), s.height(r.maxX, r.maxZ)
	w, d := r.maxX-r.minX, r.maxZ-r.minZ
	gu := ((h10 - h00) + (h11 - h01)) / (2 * w)
	gv := ((h01 - h00) + (h11 - h10)) / (2 * d)
	lo := math.Min(math.Min(h00, h10), math.Min(h01, h11))
	hi := math.Max(math.Max(h00, h10), math.Max(h01, h11))
	return math.Max(math.Hypot(gu, gv), (hi-lo)/math.Hypot(w, d))
}

// groundRange is the lowest and highest terrain under the footprint
// (corners and every grid sample inside): the box sinks building_sink_m
// below the lowest and rises building_heights[type] above the highest.
func (s *Site) groundRange(r rect) (lo, hi float64) {
	lo, hi = math.Inf(1), math.Inf(-1)
	c := s.mp.Cell
	xs := []float64{r.minX, r.maxX}
	for v := math.Ceil(r.minX / c); v*c < r.maxX; v++ {
		xs = append(xs, v*c)
	}
	zs := []float64{r.minZ, r.maxZ}
	for v := math.Ceil(r.minZ / c); v*c < r.maxZ; v++ {
		zs = append(zs, v*c)
	}
	for _, x := range xs {
		for _, z := range zs {
			h := s.height(x, z)
			lo, hi = math.Min(lo, h), math.Max(hi, h)
		}
	}
	return lo, hi
}

// overlaps: the footprints share a grid cell, or the edge-to-edge gap
// between the two rectangles is below min_spacing_m.
func (s *Site) overlaps(a rect, o *Building) bool {
	b := rect{float64(o.Box.Min[0]), float64(o.Box.Min[2]), float64(o.Box.Max[0]), float64(o.Box.Max[2])}
	ai0, aj0, ai1, aj1 := s.cells(a)
	bi0, bj0, bi1, bj1 := s.cells(b)
	if ai0 <= bi1 && bi0 <= ai1 && aj0 <= bj1 && bj0 <= aj1 {
		return true
	}
	gx := math.Max(0, math.Max(a.minX-b.maxX, b.minX-a.maxX))
	gz := math.Max(0, math.Max(a.minZ-b.maxZ, b.minZ-a.maxZ))
	return math.Hypot(gx, gz) < s.spacing-eps
}

type placedKey struct {
	team int
	typ  string
}

// count is the team's standing buildings of the type, or (non-rebuildable
// types) every one placed this war.
func (s *Site) count(team int, typeID string, rebuildable bool) int {
	if !rebuildable {
		return s.placed[placedKey{team, typeID}]
	}
	n := 0
	for _, b := range s.blds {
		if b.Team == team && b.Type == typeID {
			n++
		}
	}
	return n
}

// ruleOK applies the master placement_rule at the centre point (GDD §4.3).
func (s *Site) ruleOK(rule string, team int, x, z float64) bool {
	a, b := s.war.Terr.Owner(x, z)
	own, enemy := a, b
	if team == 1 {
		own, enemy = b, a
	}
	switch rule {
	case "own_exclusive":
		return own && !enemy
	case "own_including_overlap":
		return own
	case "base_only":
		if team != 0 && team != 1 {
			return false
		}
		bp := s.mp.Bases[team]
		return math.Hypot(x-bp.X, z-bp.Z) <= s.r.Mode.BaseRadiusM+eps
	case "any":
		return true
	}
	return false
}
