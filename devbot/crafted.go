package devbot

import (
	"slices"

	"ryoiki/data"
)

// CraftedLoadout is the loadout a bot with Config.Crafted joins with (dev
// bots, cmd/devbot -crafted, cmd/loadtest -crafted; the server must own
// every weapon for it: -dev-crafted): the style's master default with the
// style's crafted skills appended, then non-crafted skills dropped from the
// end until it validates with every weapon owned (combat.ValidateLoadout
// with combat.AllOwned; the bot checks it on the static data like the
// browser's prep screen, since devbot does not import combat: fitsLoadout).
// The basic attack is never dropped, nor a self skill whose status a kept
// skill requires (a self skill granting a kept skill's required_effect). Deterministic: the
// same data gives the same slice. If nothing more can be dropped it returns
// the last try.
func CraftedLoadout(m *data.Master, style string) []string {
	lo := slices.Clone(m.Loadouts[style])
	crafted := map[string]bool{}
	if m.Crafting != nil {
		for _, w := range m.Crafting.Weapons {
			if w.Style != style {
				continue
			}
			for _, id := range w.Skills {
				crafted[id] = true
				if !slices.Contains(lo, id) {
					lo = append(lo, id)
				}
			}
		}
	}
	basic := basicAttack(m, style)
	for !fitsLoadout(m, lo) {
		drop := -1
		for i := len(lo) - 1; i >= 0 && drop < 0; i-- {
			id := lo[i]
			if !crafted[id] && id != basic && !grantsRequired(m, lo, id) {
				drop = i
			}
		}
		if drop < 0 {
			break
		}
		lo = slices.Delete(lo, drop, drop+1)
	}
	return lo
}

// basicAttack is the style's basic attack: the first skill of its master
// default loadout that costs no Pw and is not a self skill ("" if none).
func basicAttack(m *data.Master, style string) string {
	for _, id := range m.Loadouts[style] {
		if sk := m.Skills[id]; sk != nil && sk.PwCost == 0 && sk.Geometry != "self" {
			return id
		}
	}
	return ""
}

// grantsRequired: id is a self skill granting a status another skill of lo
// requires (required_effect).
func grantsRequired(m *data.Master, lo []string, id string) bool {
	return slices.ContainsFunc(lo, func(o string) bool {
		sk := m.Skills[o]
		return o != id && sk != nil && sk.RequiredEffect != "" && grants(m.Skills[id], sk.RequiredEffect)
	})
}

// fitsLoadout is the part of combat.ValidateLoadout a loadout built from
// the style's own default and crafted skills can fail (with every weapon
// owned): at most skill_slots skills, no duplicates, build points within
// loadout_budget, every required_effect granted by a self skill of another
// equipped skill. TestCraftedLoadoutValidForEveryStyle checks the result
// with the real combat.ValidateLoadout.
func fitsLoadout(m *data.Master, lo []string) bool {
	if len(lo) > m.Config.SkillSlots {
		return false
	}
	points := 0
	for k, id := range lo {
		sk := m.Skills[id]
		if sk == nil || slices.Contains(lo[:k], id) {
			return false
		}
		points += sk.BuildPoints
	}
	if points > m.Config.LoadoutBudget {
		return false
	}
	for _, id := range lo {
		if req := m.Skills[id].RequiredEffect; req != "" && !slices.ContainsFunc(lo, func(o string) bool { return o != id && grants(m.Skills[o], req) }) {
			return false
		}
	}
	return true
}

// grants: sk is a self skill whose effects include status st.
func grants(sk *data.Skill, st string) bool {
	if sk == nil || sk.Geometry != "self" {
		return false
	}
	for _, ef := range sk.Effects {
		if ef.StatusID == st {
			return true
		}
	}
	return false
}
