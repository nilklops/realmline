package data

import (
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"fmt"
	"math"
	"reflect"
)

// crafting.json is embedded: the server, devbots and loadtest all
// see the same bytes, and the protocol version carries their hash
// (Master.Version), as the client bundle's does (vite.config.ts).
//
//go:embed crafting.json
var craftingJSON []byte

// CraftingHash is the first 8 hex digits of sha256(crafting.json).
func CraftingHash() string { return craftingHash(craftingJSON) }

func craftingHash(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])[:8]
}

// SpawnCage is the only Skill.Spawn value: the skill raises the cage's
// pillars (CageSpec) at its target point.
const SpawnCage = "cage"

// Weapon is a crafted weapon: owning it unlocks its skills for its style
// (every battle-room ticket owns every weapon).
type Weapon struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Style    string   `json:"style"`
	Elements []string `json:"elements"`
	Skills   []string `json:"skills"`
	Look     string   `json:"look"` // the weapon's look (client weapon model id)
}

// CageSpec shapes the pillars a spawn "cage" skill raises.
type CageSpec struct {
	PillarType    string  `json:"pillar_type"`
	Pillars       int     `json:"pillars"`
	RingRadiusM   float64 `json:"ring_radius_m"`
	PillarSizeM   float64 `json:"pillar_size_m"`
	PillarHeightM float64 `json:"pillar_height_m"`
	PillarHP      int     `json:"pillar_hp"`
	DurationMs    int     `json:"duration_ms"`
	EndStatus     string  `json:"end_status"`
	EndMagnitude  float64 `json:"end_magnitude"`
}

// RewardTable is crafting.json "rewards": the contribution score rule.
type RewardTable struct {
	Score struct {
		Kill      int `json:"kill"`
		Build     int `json:"build"`
		MinedPer  int `json:"mined_per"`
		DamagePer int `json:"damage_per"`
		Cap       int `json:"cap"`
	} `json:"score"`
}

// ScoreParts is a player's contribution score of one war and what makes
// it up (each part already weighted): Raw is their sum, Total the score
// (Raw capped at score.cap).
type ScoreParts struct {
	Kills  int `json:"kills"`
	Builds int `json:"builds"`
	Mined  int `json:"mined"`
	Damage int `json:"damage"`
	Raw    int `json:"raw"`
	Total  int `json:"total"`
}

// ContributionScore is the one contribution score rule (crafting.json
// "rewards.score"): kill·kills + build·builds + ⌊mined/mined_per⌋ +
// ⌊damage/damage_per⌋, capped at cap. The match's result screen uses it;
// the client's scoreParts
// (hud/result.ts) is checked against it by a fixture. A nil table scores 0.
func (t *RewardTable) ContributionScore(kills, builds, mined, damage int) ScoreParts {
	if t == nil {
		return ScoreParts{}
	}
	sc := t.Score
	p := ScoreParts{Kills: sc.Kill * max(kills, 0), Builds: sc.Build * max(builds, 0), Mined: floorDiv(mined, sc.MinedPer), Damage: floorDiv(damage, sc.DamagePer)}
	p.Raw = p.Kills + p.Builds + p.Mined + p.Damage
	p.Total = min(p.Raw, sc.Cap)
	return p
}

// floorDiv is ⌊n/d⌋ (0 for d ≤ 0 or n ≤ 0).
func floorDiv(n, d int) int {
	if d <= 0 || n <= 0 {
		return 0
	}
	return n / d
}

// Crafting is crafting.json as merged into the Master. Its skills live in
// Master.Skills (RequiresWeapon set).
type Crafting struct {
	Weapons         []Weapon
	Cage            CageSpec
	Rewards         RewardTable
	HorseGear       []HorseGear
	HorseGearBounds HorseGearBounds
	Hash            string // CraftingHash of the bytes loaded

	skills    []*Skill
	dupSkills []string
}

type rawCrafting struct {
	Comment         string          `json:"comment"`
	Weapons         []Weapon        `json:"weapons"`
	Skills          []*Skill        `json:"skills"`
	Cage            CageSpec        `json:"cage"`
	HorseGear       []HorseGear     `json:"horse_gear"`
	HorseGearBounds HorseGearBounds `json:"horse_gear_bounds"`
	Rewards         RewardTable     `json:"rewards"`
}

func parseCrafting(b []byte) (*Crafting, error) {
	var raw rawCrafting
	if err := strictJSON(b, &raw); err != nil {
		return nil, fmt.Errorf("crafting: %w", err)
	}
	return &Crafting{
		Weapons:         raw.Weapons,
		Cage:            raw.Cage,
		Rewards:         raw.Rewards,
		HorseGear:       raw.HorseGear,
		HorseGearBounds: raw.HorseGearBounds,
		Hash:            craftingHash(b),
		skills:          raw.Skills,
	}, nil
}

// mergeCrafting adds the crafting skills (hit-scaled like master's) to
// m.Skills. A skill id that already exists is not overwritten; validate
// reports it.
func (m *Master) mergeCrafting(c *Crafting) {
	m.Crafting = c
	for _, s := range c.skills {
		if _, dup := m.Skills[s.ID]; dup {
			c.dupSkills = append(c.dupSkills, s.ID)
			continue
		}
		eff := m.Tuning.HitScale.Apply(*s)
		m.Skills[s.ID] = &eff
	}
}

// Weapon returns the crafting weapon with this id, or nil.
func (m *Master) Weapon(id string) *Weapon {
	if m.Crafting == nil {
		return nil
	}
	for i := range m.Crafting.Weapons {
		if m.Crafting.Weapons[i].ID == id {
			return &m.Crafting.Weapons[i]
		}
	}
	return nil
}

// WeaponIDs lists the crafting weapon ids in file order.
func (m *Master) WeaponIDs() []string {
	if m.Crafting == nil {
		return nil
	}
	out := make([]string, len(m.Crafting.Weapons))
	for i, w := range m.Crafting.Weapons {
		out[i] = w.ID
	}
	return out
}

// MantleReachM is how high a body can climb onto a box: jump apex + step up
// (build.NewSite checks walls against the same reach).
func (t *Tuning) MantleReachM() float64 {
	return t.JumpVelocity*t.JumpVelocity/(2*math.Abs(t.Gravity)) + t.StepUpM
}

var (
	skillGeometries = map[string]bool{"self": true, "cone": true, "circle": true, "line": true, "projectile": true, "arc": true, "ground": true, "dash": true}
	// pveGeometries: shapes only PvE skills use (dungeon M3)
	pveGeometries  = map[string]bool{"donut": true, "quake": true, "towers": true, "sequence": true, "tether": true}
	weaponElements = map[string]bool{"fire": true, "ice": true, "thunder": true, "poison": true}
)

// validateCrafting checks crafting.json against the master (statuses and
// effects of crafting skills are checked with master's skills in validate).
func (m *Master) validateCrafting() []string {
	c := m.Crafting
	if c == nil {
		return nil
	}
	var errs []string
	add := func(format string, a ...any) { errs = append(errs, fmt.Sprintf(format, a...)) }

	// One id namespace: master and crafting skills, weapons.
	for _, id := range c.dupSkills {
		add("crafting skill %q: duplicate id", id)
	}
	seen := map[string]string{}
	for id := range m.Skills {
		seen[id] = "skill"
	}
	craftSkill := map[string]*Skill{}
	for _, s := range c.skills {
		if craftSkill[s.ID] == nil {
			craftSkill[s.ID] = s
		}
	}
	claim := func(kind, id string) {
		if id == "" {
			add("crafting %s: empty id", kind)
			return
		}
		if prev, dup := seen[id]; dup {
			add("crafting %s %q: duplicate id (already a %s)", kind, id, prev)
			return
		}
		seen[id] = kind
	}

	offered := map[string]bool{}
	for _, st := range m.Tuning.OfferedStyles {
		offered[st] = true
	}
	listedBy := map[string][]string{}
	for _, w := range c.Weapons {
		claim("weapon", w.ID)
		if w.Name == "" || w.Look == "" {
			add("crafting weapon %q: name and look required", w.ID)
		}
		if _, ok := m.Styles[w.Style]; !ok || !offered[w.Style] {
			add("crafting weapon %q: style %q is not an offered master style", w.ID, w.Style)
		}
		if len(w.Elements) == 0 {
			add("crafting weapon %q: no elements", w.ID)
		}
		for _, el := range w.Elements {
			if !weaponElements[el] {
				add("crafting weapon %q: element %q is not fire|ice|thunder|poison", w.ID, el)
			}
		}
		if len(w.Skills) == 0 {
			add("crafting weapon %q: no skills", w.ID)
		}
		for _, id := range w.Skills {
			listedBy[id] = append(listedBy[id], w.ID)
			s := craftSkill[id]
			if s == nil {
				add("crafting weapon %q: skill %q is not a crafting skill", w.ID, id)
				continue
			}
			if !reflect.DeepEqual(s.StyleIDs, []string{w.Style}) {
				add("crafting skill %q: style_ids %v must be [%q], the style of weapon %q it belongs to", id, s.StyleIDs, w.Style, w.ID)
			}
		}
	}

	for _, s := range c.skills {
		switch ws := listedBy[s.ID]; {
		case len(ws) != 1:
			add("crafting skill %q: listed by %d weapons %v, want exactly 1", s.ID, len(ws), ws)
		case s.RequiresWeapon != ws[0]:
			add("crafting skill %q: requires_weapon %q, but weapon %q lists it", s.ID, s.RequiresWeapon, ws[0])
		}
		if !skillGeometries[s.Geometry] {
			add("crafting skill %q: unknown geometry %q", s.ID, s.Geometry)
		}
		switch s.Spawn {
		case "":
		case SpawnCage:
			if s.Geometry != "ground" || s.Power != 0 || len(s.Effects) > 0 {
				add("crafting skill %q: spawn %q needs geometry ground, power 0 and no effects", s.ID, s.Spawn)
			}
		default:
			add("crafting skill %q: unknown spawn %q", s.ID, s.Spawn)
		}
	}

	cg := c.Cage
	if cg.PillarType == "" {
		add("crafting.cage.pillar_type required")
	}
	if cg.Pillars < 3 {
		add("crafting.cage.pillars=%d, must be >= 3", cg.Pillars)
	}
	for _, kv := range []struct {
		key string
		v   float64
	}{{"ring_radius_m", cg.RingRadiusM}, {"pillar_size_m", cg.PillarSizeM}, {"pillar_height_m", cg.PillarHeightM}, {"pillar_hp", float64(cg.PillarHP)}, {"duration_ms", float64(cg.DurationMs)}} {
		if !(kv.v > 0) {
			add("crafting.cage.%s=%v, must be > 0", kv.key, kv.v)
		}
	}
	if reach := m.Tuning.MantleReachM(); !(cg.PillarHeightM > reach) {
		add("crafting.cage.pillar_height_m=%v must exceed the mantle reach %.3f m", cg.PillarHeightM, reach)
	}
	if _, ok := m.Statuses[cg.EndStatus]; !ok {
		add("crafting.cage.end_status: unknown status %q", cg.EndStatus)
	}
	if cg.EndMagnitude < 0 {
		add("crafting.cage.end_magnitude=%v, must be >= 0", cg.EndMagnitude)
	}

	r := c.Rewards
	if r.Score.MinedPer <= 0 || r.Score.DamagePer <= 0 {
		add("crafting.rewards.score: mined_per and damage_per must be > 0")
	}
	return errs
}
