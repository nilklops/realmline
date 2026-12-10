package devbot

import "math"

// Personality (bot-brain round): three traits per bot, drawn apart from
// its skill (human.go) the way shooter bot profiles keep aggression and
// teamwork beside reaction and aim. Each is 0..1 (0.5 the old behaviour);
// they shift the bot's utilities a little, so a crowd of bots of one style
// does not move as one:
//
//   - aggression: how far it chases from its place (leash), how close a
//     ranged bot stands (its hold), how long it fights on hurt;
//   - caution: when it retreats and regroups (HP, being outnumbered);
//   - teamwork: how much it joins the allies' target (focus fire) and how
//     readily it answers a human's radio call (radio.go).
type traits struct {
	aggr, caution, team float64
}

// traitsOf draws bot index's traits from a hash of index and seed (not
// the bot's generator: its draws stay as they were).
func traitsOf(index int, seed uint64) traits {
	h := func(k uint64) float64 {
		z := uint64(index)*0x9E3779B97F4A7C15 + seed*0xBF58476D1CE4E5B9 + k*0x94D049BB133111EB + 0x7F4A7C159E3779B9
		z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9
		z = (z ^ (z >> 27)) * 0x94D049BB133111EB
		z ^= z >> 31
		return float64(z>>11) / (1 << 53)
	}
	// about normal around 0.5 (most bots near the middle, a few strong
	// characters)
	tri := func(a, b float64) float64 { return math.Max(0, math.Min(1, (a+b)/2+(a-b)*0.25)) }
	return traits{aggr: tri(h(1), h(2)), caution: tri(h(3), h(4)), team: tri(h(5), h(6))}
}

// Trait scales (bot behaviour).
const (
	aggrLeashM   = 8.0  // leash ± half this across aggression
	aggrHold     = 0.16 // ranged hold share ± half this (aggressive: closer)
	cautionHP    = 12.0 // retreat HP % ± half this across caution
	cautionRatio = 0.5  // outnumbered ratio ± half this (cautious: sooner)
	teamFocus    = 0.8  // focus-fire weight × (1 ± half this)
)

// leashAdj is the leash change for the bot's aggression.
func (br *brain) leashAdj() float64 { return (br.tr.aggr - 0.5) * aggrLeashM }

// holdAdj is the ranged hold change (negative: closer).
func (br *brain) holdAdj() float64 { return -(br.tr.aggr - 0.5) * aggrHold }

// hpAdj is the retreat HP change (%): cautious bots leave sooner,
// aggressive ones later.
func (br *brain) hpAdj() int {
	return int(math.Round((br.tr.caution - 0.5 - 0.5*(br.tr.aggr-0.5)) * cautionHP))
}

// outnumbered is the bot's regroup ratio.
func (br *brain) outnumbered() float64 { return outnumberedRatio - (br.tr.caution-0.5)*cautionRatio }

// focusW scales the allies-on-it terms of the target score.
func (br *brain) focusW() float64 { return 1 + (br.tr.team-0.5)*teamFocus }
