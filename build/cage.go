package build

import (
	"math"
	"slices"

	"ryoiki/combat"
	"ryoiki/sim"
	"ryoiki/war"
)

// The cage (crafting.json "cage", spec 「氷炎の檻」): a spawn skill raises
// Cage.Pillars neutral pillars on a ring at its target point. They take the
// building path — combat actors (KindBuilding, team combat.TeamNeutral, so
// both sides' hits land), collision boxes in World.Boxes (the boxes
// message carries them to client prediction), the building list — and
// differ only in that a skill spawns them and they expire:
//   - complete at once (no construction), no cost, no caps, no placement
//     rule, no war loss or territory when broken (destroy);
//   - one live cage per caster: a new cast removes the old pillars (no
//     EvExpired);
//   - Tick removes them at ExpireAtMs and reports EvExpired once per cage
//     if any of its pillars was still standing (the server's end slow).

// Cage is one cast of the cage skill; its pillars share it.
type Cage struct {
	Owner      uint32  // caster
	Team       int     // the caster's team (-1: caster unknown); its enemies get the end slow
	X, Z       float64 // ring centre
	ExpireAtMs int64
}

// SpawnCage raises owner's cage around (x, z) at nowMs and returns the
// pillars placed (sorted by ID). The owner's previous live cage is removed
// first. Pillar k stands at angle k·2π/n on the ring of radius
// RingRadiusM: a PillarSizeM square box from building_sink_m below the
// lowest ground under it to PillarHeightM above that ground, done at once,
// with PillarHP HP, expiring at nowMs + DurationMs. A pillar whose footprint
// leaves the map, whose ground is steeper than build_max_slope_deg, or that
// overlaps a standing building's box (any team, built or not, other
// pillars included) is skipped: the ring has a gap there. Actors inside a
// new pillar are pushed out (displace). Outside an Active war nothing is
// spawned (Preparation and Queue clear the site every tick).
func (s *Site) SpawnCage(nowMs int64, owner uint32, x, z float64) []*Building {
	s.sync(nowMs)
	cg := s.m.Crafting.Cage
	if s.war.Phase != war.Active || cg.Pillars <= 0 || !finite(x) || !finite(z) {
		return nil
	}
	boxes := s.removeCage(nowMs, owner)
	cage := &Cage{Owner: owner, Team: -1, X: x, Z: z, ExpireAtMs: nowMs + int64(cg.DurationMs)}
	if a := s.eng.Actor(owner); a != nil {
		cage.Team = int(a.Team)
	}
	half := cg.PillarSizeM / 2
	var out []*Building
	for k := 0; k < cg.Pillars; k++ {
		th := float64(k) * 2 * math.Pi / float64(cg.Pillars)
		px, pz := x+cg.RingRadiusM*math.Cos(th), z+cg.RingRadiusM*math.Sin(th)
		fr := rect{px - half, pz - half, px + half, pz + half}
		if fr.minX < 0 || fr.minZ < 0 || fr.maxX > s.mp.Size || fr.maxZ > s.mp.Size {
			continue
		}
		if s.slope(fr) > s.slopeTan+eps || s.boxTaken(fr) {
			continue
		}
		lo, _ := s.groundRange(fr)
		s.nextID++
		id := s.nextID
		box := sim.Box{
			Min: [3]float32{float32(fr.minX), float32(lo - s.sink), float32(fr.minZ)},
			Max: [3]float32{float32(fr.maxX), float32(lo + cg.PillarHeightM), float32(fr.maxZ)},
			ID:  id,
		}
		b := &Building{
			ID: id, Type: cg.PillarType, Team: int(combat.TeamNeutral), HP: cg.PillarHP, MaxHP: cg.PillarHP,
			DoneAtMs: nowMs, Done: true, X: px, Z: pz,
			Owner: owner, Y: lo, Box: box,
			ExpireAtMs: cage.ExpireAtMs, Cage: cage,
		}
		b.Actor = &combat.Actor{
			ID: id, Team: combat.TeamNeutral, Kind: combat.KindBuilding,
			HP: cg.PillarHP, MaxHP: cg.PillarHP,
			X: px, Y: lo, Z: pz,
			HitHeight: float64(box.Max[1]) - lo,
			Boxes:     []sim.Box{box},
		}
		s.eng.Add(b.Actor)
		s.blds[id] = b
		s.view = nil
		out = append(out, b)
	}
	if boxes || len(out) > 0 {
		s.applyBoxes(nowMs)
	}
	for _, b := range out {
		s.displace(nowMs, b)
	}
	return out
}

// CageCentre is the ring centre of owner's live cage.
func (s *Site) CageCentre(owner uint32) ([2]float64, bool) {
	for _, b := range s.Buildings() {
		if b.Cage != nil && b.Cage.Owner == owner {
			return [2]float64{b.Cage.X, b.Cage.Z}, true
		}
	}
	return [2]float64{}, false
}

// boxTaken: the footprint overlaps (positive area) a standing building's box.
func (s *Site) boxTaken(r rect) bool {
	for _, o := range s.blds {
		if r.minX < float64(o.Box.Max[0])-eps && float64(o.Box.Min[0]) < r.maxX-eps &&
			r.minZ < float64(o.Box.Max[2])-eps && float64(o.Box.Min[2]) < r.maxZ-eps {
			return true
		}
	}
	return false
}

// removeCage removes owner's standing pillars (a recast); it reports
// whether a box left the world. The caller re-applies the boxes.
func (s *Site) removeCage(now int64, owner uint32) bool {
	removed := false
	for _, b := range s.Buildings() {
		if b.Cage == nil || b.Cage.Owner != owner {
			continue
		}
		s.eng.Remove(b.ID)
		delete(s.blds, b.ID)
		s.view = nil
		s.emit(Event{Kind: EvRemoved, AtMs: now, Building: b.ID, Type: b.Type, Team: b.Team})
		removed = true
	}
	return removed
}

// expireCages removes the pillars whose lifetime is over (ID order) and
// emits one EvExpired per cage; it reports whether a box left the world.
func (s *Site) expireCages(now int64) bool {
	removed := false
	var told []*Cage
	for _, b := range s.Buildings() {
		if b.Cage == nil || b.ExpireAtMs <= 0 || now < b.ExpireAtMs {
			continue
		}
		s.eng.Remove(b.ID)
		delete(s.blds, b.ID)
		s.view = nil
		removed = true
		// pillars of one cage share ExpireAtMs, so they all go in this
		// pass: report the cage once
		if !slices.Contains(told, b.Cage) {
			told = append(told, b.Cage)
			s.emit(Event{Kind: EvExpired, AtMs: now, Building: b.ID, Type: b.Type, Team: b.Cage.Team,
				Src: b.Cage.Owner, Pos: [3]float64{b.Cage.X, s.height(b.Cage.X, b.Cage.Z), b.Cage.Z}})
		}
	}
	return removed
}
