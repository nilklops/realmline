// Package build is construction (GDD §4.3, §2.3): the placeable building
// types (territory_tower, frontier_tower, guard_tower, wall, scaffold,
// siege_foundry, spirit_gate),
// placement validation, construction, completion effects (territory
// circles, collision boxes), destruction (war gauge loss) and the guard
// tower's automatic shot.
//
// A Site is not safe for concurrent use; the game loop owns it and calls it
// from the tick goroutine only (like combat.Engine, war.War and
// econ.Ledger, which it drives).
//
// Every building is also a combat actor (combat.KindBuilding) with the same
// ID, hit as its box (combat.Actor.Boxes), so skills damage it with the
// building target multiplier, friendly hits are refused by combat, and it
// is destroyed when combat kills it (HP <= 0).
package build

import (
	"errors"
	"fmt"
	"math"
	"sort"

	"ryoiki/combat"
	"ryoiki/data"
	"ryoiki/econ"
	"ryoiki/mapdata"
	"ryoiki/sim"
	"ryoiki/war"
)

// Placement errors. A rejected Place spends nothing and changes nothing.
var (
	ErrRange     = errors.New("build: too far from the player (or a non-finite point)")
	ErrMask      = errors.New("build: footprint not on buildable ground")
	ErrSlope     = errors.New("build: ground too steep")
	ErrOccupied  = errors.New("build: overlaps or is too close to another building")
	ErrCap       = errors.New("build: team limit for this type reached")
	ErrRule      = errors.New("build: placement rule not met (territory), or unknown/disabled type or rotation")
	ErrFunds     = errors.New("build: not enough crystals")
	ErrPerPlayer = errors.New("build: per-player limit for this war reached")
	ErrPhase     = errors.New("build: building is only allowed while the war is active")
	ErrDead      = errors.New("build: player is not alive")
)

// Types are the placeable building types (other master buildings are
// refused with ErrRule). The order is the build menu's key order (1..7).
var Types = []string{"territory_tower", "frontier_tower", "guard_tower", "wall", "scaffold", "siege_foundry", "spirit_gate"}

// IDBase is the first building ID. Building IDs are combat actor IDs and
// collision box IDs at once; the range stays clear of clients (from 1),
// bots (from 1<<29), dummies (from 1<<30), map props (1<<31|k) and base
// territory sources (MaxUint32-team).
const IDBase uint32 = 3 << 28

// Building is one placed building. HP mirrors the combat actor (synced by
// Place and Tick). DoneAtMs is the scheduled completion time; Done is set
// on the first Tick with nowMs >= DoneAtMs.
type Building struct {
	ID       uint32
	Type     string
	Team     int
	HP       int
	MaxHP    int
	DoneAtMs int64
	Done     bool
	X, Z     float64
	Rot      int

	Owner  uint32  // player ID that placed it
	Y      float64 // lowest ground under the footprint (corners and grid samples inside; actor feet)
	Box    sim.Box // collision / hit box (in World.Boxes once Done)
	Radius float64 // territory radius (m), 0 = none
	Actor  *combat.Actor

	// Cage pillars (cage.go): ExpireAtMs is when the pillar vanishes (0 =
	// never: a placed building); Cage is the cast it belongs to (nil for
	// placed buildings).
	ExpireAtMs int64
	Cage       *Cage

	nextShotMs int64 // guard tower: next shot time (DoneAtMs + k·interval)
}

// EventKind classifies a Site event.
type EventKind uint8

const (
	EvPlaced           EventKind = iota // a building was placed (construction started)
	EvComplete                          // construction finished
	EvDestroyed                         // destroyed by combat; Src = kill credit (0 if none), Amount = gauge loss in milli (0 if incomplete)
	EvRemoved                           // cleared by a war reset (not a destruction)
	EvBoxesChanged                      // World.Boxes changed: send Site.Boxes() to clients
	EvTerritoryChanged                  // a building circle was set or removed in war.Territory
	EvTowerShot                         // guard tower Building shot Dst for Amount; Hit = accepted by combat
	EvDisplaced                         // completion pushed actor Dst out of the new box: set its sim.Body feet to Pos
	EvExpired                           // a cage's lifetime ended with pillars still standing (once per cage): Building = one of them, Src = caster, Team = the caster's team, Pos = ring centre
)

// Event is one Site outcome for Task 12 to broadcast.
type Event struct {
	Kind     EventKind
	AtMs     int64
	Building uint32
	Type     string
	Team     int
	Src      uint32
	Dst      uint32
	Amount   int64
	Hit      bool
	Pos      [3]float64 // EvDisplaced: new feet position; EvExpired: ring centre
}

// Site owns every building of one war.
type Site struct {
	r      *data.Rules
	m      *data.Master
	mp     *mapdata.Map
	war    *war.War
	eng    *combat.Engine
	ledger *econ.Ledger

	slopeTan float64
	rangeM   float64
	spacing  float64
	sink     float64
	guardMs  int64
	guardR   float64
	guardDmg int
	reach    float64

	nextID    uint32
	blds      map[uint32]*Building
	view      []*Building               // BuildingsView (nil: rebuild); reset on every change of blds
	placed    map[placedKey]int         // (team, type) -> placed this war (caps of non-rebuildable types)
	perPlayer map[uint32]map[string]int // player -> type -> placed this war
	byReq     map[reqKey]*Building
	startMs   int64 // war.StartMs the buildings belong to
	pending   []Event
}

type reqKey struct {
	player uint32
	req    string
}

// NewSite checks the data the building rules need and returns an empty
// site. eng.World must be mp.World (the site replaces its boxes through
// mp.BoxesWith).
func NewSite(r *data.Rules, mp *mapdata.Map, w *war.War, eng *combat.Engine, l *econ.Ledger) (*Site, error) {
	m := r.Master()
	c := &m.Config
	t := &m.Tuning
	if eng.World != mp.World {
		return nil, errors.New("build: engine World must be the map's World")
	}
	if c.BuildRotationStepDeg != 90 {
		return nil, fmt.Errorf("build: build_rotation_step_deg %d unsupported (footprints rotate in 90° steps)", c.BuildRotationStepDeg)
	}
	if c.ConstructionRangeM <= 0 || c.BuildMaxSlopeDeg <= 0 || c.BuildMaxSlopeDeg >= 90 || t.MinSpacingM < 0 || t.BuildingSinkM < 0 {
		return nil, errors.New("build: construction_range_m / build_max_slope_deg / min_spacing_m / building_sink_m out of range")
	}
	if c.GuardTowerIntervalMS <= 0 || c.GuardTowerRangeM <= 0 || c.GuardTowerDamage <= 0 {
		return nil, errors.New("build: guard_tower_* must be > 0")
	}
	// A body mantles a box top mid-air up to jump apex + step_up; a wall
	// must be taller or it does not block.
	mantle := t.JumpVelocity*t.JumpVelocity/(2*math.Abs(t.Gravity)) + t.StepUpM
	for _, id := range Types {
		def := m.Buildings[id]
		if def == nil {
			return nil, fmt.Errorf("build: master has no building %q", id)
		}
		fp, ok := t.Footprints[id]
		if !ok || fp[0] <= 0 || fp[1] <= 0 {
			return nil, fmt.Errorf("build: tuning footprints[%q] missing", id)
		}
		if t.BuildingHeights[id] <= 0 {
			return nil, fmt.Errorf("build: tuning building_heights[%q] missing", id)
		}
		if _, ok := r.Building(id); !ok {
			return nil, fmt.Errorf("build: rules have no building %q", id)
		}
	}
	if h := t.BuildingHeights["wall"]; h <= mantle {
		return nil, fmt.Errorf("build: wall height %.2f m must exceed the mantle reach %.2f m", h, mantle)
	}
	return &Site{
		r: r, m: m, mp: mp, war: w, eng: eng, ledger: l,
		slopeTan:  math.Tan(float64(c.BuildMaxSlopeDeg) * math.Pi / 180),
		rangeM:    float64(c.ConstructionRangeM),
		spacing:   t.MinSpacingM,
		sink:      t.BuildingSinkM,
		guardMs:   int64(c.GuardTowerIntervalMS),
		guardR:    float64(c.GuardTowerRangeM),
		guardDmg:  c.GuardTowerDamage,
		reach:     t.HitVerticalReachM,
		nextID:    IDBase,
		blds:      map[uint32]*Building{},
		placed:    map[placedKey]int{},
		perPlayer: map[uint32]map[string]int{},
		byReq:     map[reqKey]*Building{},
		startMs:   w.StartMs,
	}, nil
}

// Building returns the building with the ID, or nil.
func (s *Site) Building(id uint32) *Building { return s.blds[id] }

// BuildingsView is Buildings shared: the caller must not modify the
// slice, and it holds until the next building is added or removed.
func (s *Site) BuildingsView() []*Building {
	if s.view == nil {
		s.view = s.Buildings()
	}
	return s.view
}

// Buildings returns every standing building (under construction or done)
// sorted by ID.
func (s *Site) Buildings() []*Building {
	out := make([]*Building, 0, len(s.blds))
	for _, b := range s.blds {
		out = append(out, b)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// Boxes returns the collision boxes of the completed buildings sorted by
// ID (what World.Boxes holds after the map props). This is the `boxes`
// payload for clients' prediction.
func (s *Site) Boxes() []sim.Box {
	var out []sim.Box
	for _, b := range s.Buildings() {
		if b.Done {
			out = append(out, b.Box)
		}
	}
	return out
}

func (s *Site) emit(ev Event) { s.pending = append(s.pending, ev) }

func (s *Site) applyBoxes(now int64) {
	s.mp.World.SetBoxes(s.mp.BoxesWith(s.Boxes()))
	s.emit(Event{Kind: EvBoxesChanged, AtMs: now})
}

// sync clears the site when its buildings belong to an earlier war: the
// war went back to Queue/Preparation, or a new Active began
// (War.startActive resets the territory to the bases).
func (s *Site) sync(now int64) {
	stale := s.war.Phase == war.Queue || s.war.Phase == war.Preparation ||
		(s.war.Phase == war.Active && s.war.StartMs != s.startMs)
	if !stale {
		return
	}
	if s.war.Phase == war.Active {
		s.startMs = s.war.StartMs
	}
	s.Reset(now)
}

// Reset removes every building without gauge loss (a new war), and clears
// the per-war counters. Task 12 may call it directly; Place and Tick call
// it automatically when the war moves on.
func (s *Site) Reset(now int64) {
	hadBoxes := false
	for _, b := range s.Buildings() {
		if b.Radius > 0 && b.Done {
			s.war.Terr.Remove(b.ID)
		}
		hadBoxes = hadBoxes || b.Done
		s.eng.Remove(b.ID)
		delete(s.blds, b.ID)
		s.view = nil
		s.emit(Event{Kind: EvRemoved, AtMs: now, Building: b.ID, Type: b.Type, Team: b.Team})
	}
	if hadBoxes {
		s.applyBoxes(now)
	}
	s.placed = map[placedKey]int{}
	s.perPlayer = map[uint32]map[string]int{}
	s.byReq = map[reqKey]*Building{}
}

// Tick advances the site to nowMs and returns the events since the last
// Tick (including those of Place calls in between). Call it every server
// tick after combat.Engine.Tick (so this tick's kills are seen). In order,
// for buildings sorted by ID:
//  1. dead combat actors are destroyed (gauge loss if Done; territory and
//     box removed; no refund; a cage pillar costs neither side anything);
//     cage pillars with nowMs >= ExpireAtMs are removed (EvExpired once
//     per cage, cage.go);
//  2. buildings with nowMs >= DoneAtMs complete (territory circle, box);
//     living actors inside a new box are pushed out (displace.go);
//  3. guard towers shoot (guard.go).
func (s *Site) Tick(nowMs int64) []Event {
	s.sync(nowMs)
	boxes := false
	for _, b := range s.Buildings() {
		b.HP = b.Actor.HP
		if b.Actor.Dead {
			boxes = s.destroy(nowMs, b) || boxes
		}
	}
	boxes = s.expireCages(nowMs) || boxes
	var done []*Building
	for _, b := range s.Buildings() {
		if !b.Done && nowMs >= b.DoneAtMs {
			s.complete(nowMs, b)
			done = append(done, b)
			boxes = true
		}
	}
	if boxes {
		s.applyBoxes(nowMs)
	}
	for _, b := range done {
		s.displace(nowMs, b)
	}
	for _, b := range s.Buildings() {
		if b.Done && b.Type == "guard_tower" {
			s.guardShot(nowMs, b)
		}
	}
	out := s.pending
	s.pending = nil
	return out
}

func (s *Site) complete(now int64, b *Building) {
	b.Done = true
	if b.Radius > 0 {
		s.war.Terr.SetCircle(b.Team, b.ID, b.X, b.Z, b.Radius)
		s.emit(Event{Kind: EvTerritoryChanged, AtMs: now, Building: b.ID, Type: b.Type, Team: b.Team})
	}
	b.nextShotMs = b.DoneAtMs + s.guardMs
	s.emit(Event{Kind: EvComplete, AtMs: now, Building: b.ID, Type: b.Type, Team: b.Team})
}

// destroy removes a building killed by combat; it reports whether a box
// left the world.
func (s *Site) destroy(now int64, b *Building) bool {
	var loss int64
	if b.Done && b.Cage == nil { // a cage pillar is nobody's loss and holds no territory
		if wgt := s.m.Buildings[b.Type].DestructionWeight; wgt > 0 {
			before := s.war.Lost[b.Team].Building
			s.war.AddBuildingLoss(b.Team, wgt)
			loss = s.war.Lost[b.Team].Building - before
		}
		if b.Radius > 0 {
			s.war.Terr.Remove(b.ID)
			s.emit(Event{Kind: EvTerritoryChanged, AtMs: now, Building: b.ID, Type: b.Type, Team: b.Team})
		}
	}
	s.eng.Remove(b.ID)
	delete(s.blds, b.ID)
	s.view = nil
	s.emit(Event{Kind: EvDestroyed, AtMs: now, Building: b.ID, Type: b.Type, Team: b.Team, Src: b.Actor.LastAttacker, Amount: loss})
	return b.Done
}
