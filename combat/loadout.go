package combat

import (
	"errors"
	"fmt"

	"ryoiki/data"
)

// ErrLoadout wraps every ValidateLoadout failure.
var ErrLoadout = errors.New("combat: invalid loadout")

// Owned is the set of crafted weapons an account owns (weapon id -> owned).
// A nil Owned owns nothing.
type Owned map[string]bool

// OwnedOf builds an Owned set from weapon ids.
func OwnedOf(ids []string) Owned {
	o := make(Owned, len(ids))
	for _, id := range ids {
		o[id] = true
	}
	return o
}

// AllOwned owns every crafting weapon of the master (dev flags).
func AllOwned(m *data.Master) Owned { return OwnedOf(m.WeaponIDs()) }

// ValidateLoadout checks a skill selection for a style (GDD §5.2):
//   - the style exists and is offered in this phase (tuning offered_styles);
//   - at most config skill_slots skills, no duplicates, all known, enabled
//     and belonging to the style (skill style_ids);
//   - a crafted skill (requires_weapon) only with that weapon in owned;
//   - total build_points <= config loadout_budget;
//   - every required_effect is granted by a geometry "self" effect of
//     another equipped skill (e.g. ambush needs hide for stealth).
func ValidateLoadout(m *data.Master, style string, skills []string, owned Owned) error {
	return ValidateLoadoutBudget(m, style, skills, owned, m.Config.LoadoutBudget)
}

// NoBudget is ValidateLoadoutBudget's budget without a build-point limit
// (the practice range: every skill can be tried).
const NoBudget = -1

// ValidateLoadoutBudget is ValidateLoadout with budget in place of config
// loadout_budget (NoBudget: no limit).
func ValidateLoadoutBudget(m *data.Master, style string, skills []string, owned Owned, budget int) error {
	fail := func(format string, args ...any) error {
		return fmt.Errorf("%w: %s", ErrLoadout, fmt.Sprintf(format, args...))
	}
	st := m.Styles[style]
	if st == nil || !st.Enabled {
		return fail("unknown style %q", style)
	}
	offered := false
	for _, s := range m.Tuning.OfferedStyles {
		if s == style {
			offered = true
		}
	}
	if !offered {
		return fail("style %q is not offered", style)
	}
	if len(skills) > m.Config.SkillSlots {
		return fail("%d skills exceed skill_slots %d", len(skills), m.Config.SkillSlots)
	}
	seen := map[string]bool{}
	producers := map[string][]string{} // status -> self skills granting it
	points := 0
	for _, id := range skills {
		sk := m.Skills[id]
		if sk == nil || !sk.Enabled {
			return fail("unknown skill %q", id)
		}
		if seen[id] {
			return fail("duplicate skill %q", id)
		}
		seen[id] = true
		mine := false
		for _, s := range sk.StyleIDs {
			if s == style {
				mine = true
			}
		}
		if !mine {
			return fail("skill %q does not belong to style %q", id, style)
		}
		if sk.RequiresWeapon != "" && !owned[sk.RequiresWeapon] {
			return fail("skill %q needs weapon %q", id, sk.RequiresWeapon)
		}
		points += sk.BuildPoints
		if sk.Geometry == "self" {
			for _, ef := range sk.Effects {
				producers[ef.StatusID] = append(producers[ef.StatusID], id)
			}
		}
	}
	if budget != NoBudget && points > budget {
		return fail("build points %d exceed loadout_budget %d", points, budget)
	}
	for _, id := range skills {
		req := m.Skills[id].RequiredEffect
		if req == "" {
			continue
		}
		ok := false
		for _, p := range producers[req] {
			ok = ok || p != id
		}
		if !ok {
			return fail("skill %q needs a skill that grants %q", id, req)
		}
	}
	return nil
}
