package devbot

import (
	"math"

	"ryoiki/data"
	"ryoiki/sim"
)

// Human play (AIv2; AIv2Perfect turns it off). A v2 bot reacts like a
// decent human player rather than on the frame the server tells it
// something:
//
//   - Skill level: every bot has a stable level in [0, 1] (skillLevel:
//     its Index and Config.Seed, around Config.Difficulty), so a team has
//     a spread of good and mediocre players. It scales everything below.
//   - Reaction time (reactionMs): per event, a base of 180 ms (good) to
//     300 ms (poor) times a log-normal-ish factor, with an occasional slow
//     reaction (+250-600 ms). A dodge needs the reaction plus the step's
//     startup before the hit, so short wind-ups mostly land.
//   - Missing a cast (humanize): a chance to ignore it, higher when the
//     bot is busy (casting, other dangers pending, crowded) and much
//     higher when the caster is outside its view (more than viewHalfDeg
//     off its facing; half that for areas, whose ground marker shows
//     anyway); sometimes the step comes as soon as it reacts (too
//     early: the invincible window may close before the hit) or goes the
//     wrong way.
//   - Back-off: a ranged bot backs off from a melee enemy only a reaction
//     time after it came close (noticed); its hold distance is off by up
//     to holdJitter, redrawn with its band place.
//   - Aim: a little yaw and pitch jitter on each press, ground aims off by
//     up to a metre or so (jitterAim).
//
// All draws come from the bot's own generator: deterministic per seed.

// Human-play constants.
const (
	DefaultDifficulty = 0.5
	skillSpread       = 0.6   // levels spread ±skillSpread/2 around the difficulty
	viewHalfDeg       = 60.0  // the camera's half field of view (roughly)
	reactGoodMs       = 180.0 // base reaction at skill 1
	reactPoorMs       = 300.0 // at skill 0
	slowChance        = 0.06
	reactMinMs        = 150.0
	reactMaxMs        = 1200.0
	missGood          = 0.08 // ignore chance at skill 1 (in view, not busy)
	missPoor          = 0.25 // at skill 0
	missBusy          = 0.1  // more when busy
	missUnseen        = 0.3  // more when the caster is out of view
	missMax           = 0.95
	earlyGood         = 0.05 // too-early step chance
	earlyPoor         = 0.15
	wrongGood         = 0.05 // wrong-way chance (areas)
	wrongPoor         = 0.2
)

// skillLevel is bot index's level: a hash of index and seed, uniform over
// difficulty ± skillSpread/2, clamped to [0, 1].
func skillLevel(index int, seed uint64, difficulty float64) float64 {
	if difficulty <= 0 {
		difficulty = DefaultDifficulty
	}
	z := uint64(index)*0xBF58476D1CE4E5B9 + seed*0x94D049BB133111EB + 0x2545F4914F6CDD1D
	z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9
	z = (z ^ (z >> 27)) * 0x94D049BB133111EB
	z ^= z >> 31
	u := float64(z>>11) / (1 << 53)
	return math.Max(0, math.Min(1, difficulty+(u-0.5)*skillSpread))
}

// reactionMs draws a reaction time for skill level s.
func (br *brain) reactionMs() float64 {
	b := br.b
	base := reactPoorMs + (reactGoodMs-reactPoorMs)*br.skill
	g := b.rand() + b.rand() + b.rand() - 1.5 // about normal, sd 0.5
	ms := base * math.Exp(0.5*g)
	if b.rand() < slowChance {
		ms += 250 + 350*b.rand()
	}
	return math.Max(reactMinMs, math.Min(reactMaxMs, ms))
}

func lerpSkill(poor, good, s float64) float64 { return poor + (good-poor)*s }

// missChance is the chance to ignore a cast from e (area: an area
// skill, whose ground marker half makes up for an unseen caster).
func (br *brain) missChance(e *entity, area bool) float64 {
	b := br.b
	p := lerpSkill(missPoor, missGood, br.skill)
	busy := b.state != StateIdle
	pending := 0
	for i := range br.dangers {
		if br.dangers[i].at >= br.ticks && !br.dangers[i].ignore {
			pending++
		}
	}
	if pending > 0 || countWithin(b.enemies(), b.pos[0], b.pos[2], 8) >= 3 {
		busy = true
	}
	if busy {
		p += missBusy
	}
	if !br.inView(e.x, e.z) {
		p += missUnseen
		if area {
			p -= missUnseen / 2 // the marker on the ground around the bot shows anyway
		}
	}
	return math.Min(missMax, p)
}

// inView: (x, z) is within viewHalfDeg of the bot's facing.
func (br *brain) inView(x, z float64) bool {
	b := br.b
	dx, dz := x-b.pos[0], z-b.pos[2]
	l := math.Hypot(dx, dz)
	if l < 1 {
		return true
	}
	fx, fz := -math.Sin(float64(br.yaw)), -math.Cos(float64(br.yaw))
	return (dx*fx+dz*fz)/l >= math.Cos(viewHalfDeg*math.Pi/180)
}

// humanize sets dg's reaction tick and mistakes for a cast by e.
func (br *brain) humanize(dg *danger, e *entity) {
	b := br.b
	dg.react = br.ticks + int(math.Ceil(br.reactionMs()*30/1000))
	dg.ignore = b.rand() < br.missChance(e, dg.area)
	dg.early = b.rand() < lerpSkill(earlyPoor, earlyGood, br.skill)
	dg.wrong = dg.area && b.rand() < lerpSkill(wrongPoor, wrongGood, br.skill)
}

// noticed turns an instant "a melee enemy is close" into the bot's
// reaction: true only a reaction time after it became true.
func (br *brain) noticed(close bool) bool {
	if !br.human {
		return close
	}
	if !close {
		br.closeAt = 0
		return false
	}
	if br.closeAt == 0 {
		br.closeAt = br.ticks
		br.closeWait = int(br.reactionMs() * 30 / 1000)
	}
	return br.ticks-br.closeAt >= br.closeWait
}

// holdJitter is the largest offset of the ranged hold share for level s.
func holdJitter(s float64) float64 { return lerpSkill(0.12, 0.03, s) }

// aimJitterDeg is the yaw/pitch jitter (degrees, at most) for level s;
// groundJitterM the ground aim's.
func aimJitterDeg(s float64) float64  { return lerpSkill(1.5, 0.5, s) }
func groundJitterM(s float64) float64 { return lerpSkill(0.8, 0.3, s) }

// jitterAim spoils the aim of a press a little.
func (br *brain) jitterAim(sk *data.Skill, in *sim.InputRec) {
	b := br.b
	j := aimJitterDeg(br.skill) * math.Pi / 180
	in.Yaw += float32((2*b.rand() - 1) * j)
	in.Pitch += float32((2*b.rand() - 1) * j * 0.5)
	if sk.Geometry == "ground" || sk.Geometry == "arc" {
		g := groundJitterM(br.skill)
		in.GX += float32((2*b.rand() - 1) * g)
		in.GZ += float32((2*b.rand() - 1) * g)
	}
}

// --- dodge rate (Stats.Dodge) ---------------------------------------------

// Dodge classes (Stats.Dodge index).
const (
	DodgeArea      = iota // ground or circle areas
	DodgeAimedSlow        // aimed skills with a wind-up of slowWindupMs or more
	DodgeAimedFast        // the quicker ones
	dodgeClasses
)

const (
	slowWindupMs = 400
	stateStep    = 4 // combat.Step on the wire
)

// DodgeStat counts the direct enemy skill hits that reached the bot:
// Dodged ones were blocked while it was stepping (the step's invincible
// window), Hit ones did damage.
type DodgeStat struct{ Dodged, Hit int }

// noteDodge books a hit message on the bot (any AI) for Stats.Dodge.
func (b *Bot) noteDodge(skill string, amount int, status string, blocked bool) {
	sk := b.m.Skills[skill]
	if sk == nil || b.summon != "" {
		return
	}
	c := DodgeAimedFast
	switch {
	case sk.Geometry == "ground" || sk.Geometry == "circle":
		c = DodgeArea
	case sk.StartupMs >= slowWindupMs:
		c = DodgeAimedSlow
	}
	switch {
	case blocked && b.state == stateStep:
		b.stats.Dodge[c].Dodged++
	case !blocked && amount > 0 && status == "":
		b.stats.Dodge[c].Hit++
	}
}
