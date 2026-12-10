package data

import (
	"fmt"
	"math"
)

// M14 「馬」: a
// horse every player can summon and ride in a war, with four gear slots.
//
//   - tuning.json "horse": the base horse. The movement keys (speed_mul,
//     accel, brake, turns, hop) are read by sim.ParamsFromJSON from the same
//     object, so the server and the browser build the same movement.
//   - crafting.json "horse_gear": one starter per slot (free, everybody has
//     it) and crafted sidegrades. Each gear multiplies a few horse stats;
//     "horse_gear_bounds" caps the product of any full set, so no set is far
//     ahead of the starter set in a war.
//
// PvE never makes a horse stronger: a gear recipe takes no PvE material and
// at least one core (cores come only from wars), and no PvE reward grants
// gear (TestHorseGearNotFromPvE).

// Horse is tuning.json "horse".
type Horse struct {
	SpeedMul           float64 `json:"speed_mul"`             // top speed = walk speed × this
	AccelMps2          float64 `json:"accel_mps2"`            // speeding up
	BrakeMps2          float64 `json:"brake_mps2"`            // slowing down (no input, or turning hard)
	TurnSlowDps        float64 `json:"turn_slow_dps"`         // turn rate standing (°/s)
	TurnFastDps        float64 `json:"turn_fast_dps"`         // turn rate at top speed (°/s)
	HopMul             float64 `json:"hop_mul"`               // a mounted jump is jump_velocity × this
	MaxHP              int     `json:"max_hp"`                // the horse's own HP (gear scales it)
	MountCastMs        int64   `json:"mount_cast_ms"`         // the mount cast (gear scales it); a hit cancels it
	CombatLockMs       int64   `json:"combat_lock_ms"`        // no mounting this long after being hit or attacking
	FallCooldownMs     int64   `json:"fall_cooldown_ms"`      // a fallen horse cannot be summoned this long
	RegenSharePerS     float64 `json:"regen_share_per_s"`     // a dismissed horse heals this share of its max HP per second
	ThrownStaggerMs    int64   `json:"thrown_stagger_ms"`     // the rider of a fallen horse is rooted this long
	DismountCastLockMs int64   `json:"dismount_cast_lock_ms"` // no cast this long after getting off
}

func (h *Horse) validate() []string {
	var errs []string
	pos := func(key string, v float64) {
		if !(v > 0) {
			errs = append(errs, fmt.Sprintf("tuning.horse.%s=%v, must be > 0", key, v))
		}
	}
	pos("speed_mul", h.SpeedMul)
	pos("accel_mps2", h.AccelMps2)
	pos("brake_mps2", h.BrakeMps2)
	pos("turn_slow_dps", h.TurnSlowDps)
	pos("turn_fast_dps", h.TurnFastDps)
	pos("hop_mul", h.HopMul)
	pos("max_hp", float64(h.MaxHP))
	pos("mount_cast_ms", float64(h.MountCastMs))
	pos("fall_cooldown_ms", float64(h.FallCooldownMs))
	pos("regen_share_per_s", h.RegenSharePerS)
	if h.CombatLockMs < 0 || h.ThrownStaggerMs < 0 || h.DismountCastLockMs < 0 {
		errs = append(errs, "tuning.horse: combat_lock_ms, thrown_stagger_ms, dismount_cast_lock_ms must be >= 0")
	}
	return errs
}

// Horse gear slots, in display order.
const (
	HorseSaddle  = "saddle"  // 鞍
	HorseShoes   = "shoes"   // 蹄鉄
	HorseBarding = "barding" // 馬鎧
	HorseReins   = "reins"   // 手綱
)

// HorseSlots lists the gear slots in display order.
var HorseSlots = []string{HorseSaddle, HorseShoes, HorseBarding, HorseReins}

// HorseStats are multipliers of the base horse (1 = unchanged). Speed: top
// speed; Accel: speeding up; Turn: both turn rates; HP: max HP; Cast: the
// mount cast time.
type HorseStats struct {
	Speed float64 `json:"speed,omitempty"`
	Accel float64 `json:"accel,omitempty"`
	Turn  float64 `json:"turn,omitempty"`
	HP    float64 `json:"hp,omitempty"`
	Cast  float64 `json:"cast,omitempty"`
}

// One is the unchanged horse.
var One = HorseStats{1, 1, 1, 1, 1}

// norm fills absent (0) multipliers with 1.
func (s HorseStats) norm() HorseStats {
	f := func(v float64) float64 {
		if v == 0 {
			return 1
		}
		return v
	}
	return HorseStats{f(s.Speed), f(s.Accel), f(s.Turn), f(s.HP), f(s.Cast)}
}

// Mul is the product of two stat sets.
func (s HorseStats) Mul(o HorseStats) HorseStats {
	a, b := s.norm(), o.norm()
	return HorseStats{a.Speed * b.Speed, a.Accel * b.Accel, a.Turn * b.Turn, a.HP * b.HP, a.Cast * b.Cast}
}

func (s HorseStats) fields() [5]float64 {
	n := s.norm()
	return [5]float64{n.Speed, n.Accel, n.Turn, n.HP, n.Cast}
}

// HorseStatNames names the fields of HorseStats in fields() order.
var HorseStatNames = [5]string{"speed", "accel", "turn", "hp", "cast"}

// HorseGear is one piece of horse gear (crafting.json "horse_gear").
type HorseGear struct {
	ID      string     `json:"id"`
	Name    string     `json:"name"`
	Slot    string     `json:"slot"`
	Desc    string     `json:"desc"`
	Starter bool       `json:"starter,omitempty"` // everybody's, no stat change
	Stats   HorseStats `json:"stats"`
}

// HorseGearBounds are the [min, max] of each stat's product over a full set.
type HorseGearBounds struct {
	Speed [2]float64 `json:"speed"`
	Accel [2]float64 `json:"accel"`
	Turn  [2]float64 `json:"turn"`
	HP    [2]float64 `json:"hp"`
	Cast  [2]float64 `json:"cast"`
}

func (b HorseGearBounds) fields() [5][2]float64 {
	return [5][2]float64{b.Speed, b.Accel, b.Turn, b.HP, b.Cast}
}

// HorseGear returns the gear with this id, or nil.
func (m *Master) HorseGear(id string) *HorseGear {
	if m.Crafting == nil {
		return nil
	}
	for i := range m.Crafting.HorseGear {
		if m.Crafting.HorseGear[i].ID == id {
			return &m.Crafting.HorseGear[i]
		}
	}
	return nil
}

// HorseStarter is the starter gear of a slot ("" when none).
func (m *Master) HorseStarter(slot string) string {
	if m.Crafting == nil {
		return ""
	}
	for _, g := range m.Crafting.HorseGear {
		if g.Slot == slot && g.Starter {
			return g.ID
		}
	}
	return ""
}

// HorseSet resolves a slot → gear id map (a ticket's, or an account's) to a
// full set: an unknown id, one in the wrong slot or a missing slot falls back
// to the slot's starter. The result has every slot of HorseSlots.
func (m *Master) HorseSet(equip map[string]string) map[string]string {
	out := make(map[string]string, len(HorseSlots))
	for _, slot := range HorseSlots {
		id := equip[slot]
		if g := m.HorseGear(id); g == nil || g.Slot != slot {
			id = m.HorseStarter(slot)
		}
		out[slot] = id
	}
	return out
}

// HorseSetStats is the product of the stats of a set's gear (HorseSet first).
func (m *Master) HorseSetStats(set map[string]string) HorseStats {
	s := One
	for _, slot := range HorseSlots {
		if g := m.HorseGear(set[slot]); g != nil {
			s = s.Mul(g.Stats)
		}
	}
	return s
}

// HorseNumbers are a set's effective horse: base tuning × gear.
type HorseNumbers struct {
	SpeedMul, AccelMul, TurnMul float64 // the sim's ride multipliers
	MaxHP                       int
	MountCastMs                 int64
}

// HorseFor is the effective horse of a gear set.
func (m *Master) HorseFor(set map[string]string) HorseNumbers {
	s := m.HorseSetStats(set).norm()
	h := m.Tuning.Horse
	return HorseNumbers{
		SpeedMul:    s.Speed,
		AccelMul:    s.Accel,
		TurnMul:     s.Turn,
		MaxHP:       max(1, int(math.Round(float64(h.MaxHP)*s.HP))),
		MountCastMs: int64(math.Round(float64(h.MountCastMs) * s.Cast)),
	}
}

// validateHorseGear checks the gear list: slots, one starter per slot with
// no stats; other gear is a sidegrade (some stat up and some down); every
// full set stays within the bounds.
func (m *Master) validateHorseGear() []string {
	c := m.Crafting
	if c == nil {
		return nil
	}
	var errs []string
	add := func(format string, a ...any) { errs = append(errs, fmt.Sprintf(format, a...)) }
	slotOK := map[string]bool{}
	for _, s := range HorseSlots {
		slotOK[s] = true
	}
	ids := map[string]bool{}
	starters := map[string]int{}
	bySlot := map[string][]HorseGear{}
	for _, g := range c.HorseGear {
		what := fmt.Sprintf("crafting horse_gear %q", g.ID)
		if g.ID == "" || g.Name == "" {
			add("crafting horse_gear: id and name required (%q)", g.ID)
		}
		if ids[g.ID] {
			add("%s: duplicate id", what)
		}
		ids[g.ID] = true
		if !slotOK[g.Slot] {
			add("%s: slot %q is not saddle|shoes|barding|reins", what, g.Slot)
			continue
		}
		bySlot[g.Slot] = append(bySlot[g.Slot], g)
		f := g.Stats.fields()
		for i, v := range f {
			if !(v > 0) {
				add("%s: stat %s=%v must be > 0", what, HorseStatNames[i], v)
			}
		}
		if g.Starter {
			starters[g.Slot]++
			if f != One.fields() {
				add("%s: a starter changes no stat", what)
			}
			continue
		}
		up, down := false, false
		for i, v := range f {
			if HorseStatNames[i] == "cast" {
				v = 1 / v // a shorter cast is the better one
			}
			up = up || v > 1
			down = down || v < 1
		}
		if !up || !down {
			add("%s: crafted gear must trade one stat for another (a sidegrade)", what)
		}
	}
	for _, s := range HorseSlots {
		if starters[s] != 1 {
			add("crafting horse_gear: slot %q has %d starters, want 1", s, starters[s])
		}
	}
	if len(errs) > 0 {
		return errs
	}
	// every full set (one gear per slot) within the bounds
	bounds := c.HorseGearBounds.fields()
	for i, b := range bounds {
		if !(b[0] > 0 && b[0] <= 1 && b[1] >= 1) {
			add("crafting horse_gear_bounds.%s=%v: want 0 < min <= 1 <= max", HorseStatNames[i], b)
		}
	}
	var walk func(k int, s HorseStats, names []string)
	walk = func(k int, s HorseStats, names []string) {
		if k == len(HorseSlots) {
			f := s.fields()
			for i, v := range f {
				if v < bounds[i][0]-1e-9 || v > bounds[i][1]+1e-9 {
					add("crafting horse_gear: set %v has %s ×%.3f, outside %v", names, HorseStatNames[i], v, bounds[i])
				}
			}
			return
		}
		for _, g := range bySlot[HorseSlots[k]] {
			walk(k+1, s.Mul(g.Stats), append(names, g.ID))
		}
	}
	walk(0, One, nil)
	return errs
}
