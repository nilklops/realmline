package devbot

import "math"

// Answering a human's radio call (bot-brain round). The server relays a
// team radio line (data/radio.json) to every online player of the team,
// the bots included: radio{from, line, x, z}. A call from a human teammate
// is a time-limited bonus to the bot's own choice, not an order that
// overrides it:
//
//   - help, gather, attack, defend: a front bot within pingRangeM of the
//     caller's spot that is not on its way to summon, takes the spot as
//     its place for pingTicks (plus up to pingSpan): it walks there (its
//     style's depth short of it, seen from where it comes), takes on
//     enemies near the spot first (pingTargetM, a target score bonus) and
//     its leash is the spot's. It still dodges, retreats when hurt and
//     breaks off when its army falls back.
//   - heal: a healer within pingHealM goes to the caller and mends it
//     first (mender.go: the caller's HP counts as lower).
//
// Only a few answer (pingCap, the healers pingHealCap): a bot answers only
// if fewer suitable allies it can see stand nearer the spot than itself;
// so the answer comes from the nearest few without anyone counting
// heads. A bot answers with a chance from its teamwork (personality.go),
// after a reaction time (pingReactMs and up). A call from a bot (their
// names end in the bot mark) is not answered.
type ping struct {
	line       string
	from       uint32
	x, z       float64
	at, until  int // brain ticks: answered from at, over at until
	heal, held bool
}

// Ping heuristics (bot behaviour).
const (
	pingRangeM   = 90.0
	pingHealM    = 110.0
	pingCap      = 4
	pingHealCap  = 2
	pingTicks    = 360 // 12 s
	pingSpan     = 90  // plus up to 3 s
	pingReactMs  = 350.0
	pingTargetM  = 15.0
	pingTargetW  = 8.0
	pingLeashM   = 20.0
	pingHealBias = 0.25 // the caller's HP share counts this much lower
)

// pingLines: the lines a bot answers.
var pingLines = map[string]bool{"help": true, "gather": true, "attack": true, "defend": true, "heal": true}

// Pings counts radio calls a bot heard from humans and answered (stats).
type Pings struct {
	Heard, Answered int
}

// notePing takes a radio line (wire.go).
func (br *brain) notePing(from uint32, line string, x, z float64) {
	b := br.b
	if !pingLines[line] || from == b.id || !b.haveSelf || b.dead() || b.phase != "active" || b.summon != "" {
		return
	}
	pi, known := b.players[from]
	if !known || pi.team != b.team {
		return
	}
	if _, bot := IndexOfName(pi.name); bot {
		return
	}
	b.stats.Pings.Heard++
	// a healer answers help and heal by healing; heal only healers; the
	// rest only front bots
	mender := b.style == MenderStyle
	heal := mender && (line == "help" || line == "heal")
	if line == "heal" && !mender || !heal && b.stats.Role != RoleFront {
		return
	}
	rng, cap := pingRangeM, pingCap
	if heal {
		rng, cap = pingHealM, pingHealCap
	}
	d := b.dist(x, z)
	if d > rng {
		return
	}
	nearer := 0
	for _, a := range b.allies() {
		if a.kind != KindInfantry || a.id == from || math.Hypot(a.x-x, a.z-z) >= d {
			continue
		}
		if heal != (a.style == MenderStyle) {
			continue
		}
		if !heal {
			if i, bot := IndexOfName(a.name); bot && RoleIn(i, b.rules.Mode.PlayersPerTeam) != RoleFront {
				continue
			}
		}
		nearer++
	}
	if nearer >= cap || b.rand() > 0.55+0.45*br.tr.team {
		return
	}
	react := int((pingReactMs + br.reactionMs()) * 30 / 1000)
	br.ping = ping{line: line, from: from, x: x, z: z, at: br.ticks + react, heal: heal}
	br.ping.until = br.ping.at + pingTicks + int(b.rand()*pingSpan)
	b.stats.Pings.Answered++
}

// pingNow is the call the bot answers this tick (nil: none). A help or
// heal call follows the caller while it is in sight, and ends when it
// died.
func (br *brain) pingNow() *ping {
	p := &br.ping
	if p.line == "" || br.ticks < p.at {
		return nil
	}
	if br.ticks >= p.until {
		p.line = ""
		return nil
	}
	if p.line == "help" || p.line == "heal" {
		if e := br.b.ents[p.from]; e != nil && e.tick != 0 { // seen in a snapshot
			if e.state == StateDead || e.hp <= 0 {
				p.line = ""
				return nil
			}
			p.x, p.z = e.x, e.z
		}
	}
	return p
}

// pingOrder turns the bot's order (or its own front) toward the call this
// tick: the spot becomes its place and the centre of its leash. It
// reports whether a call is answered.
func (br *brain) pingOrder() bool {
	p := br.pingNow()
	if p == nil || p.heal && br.b.style != MenderStyle {
		return false
	}
	b := br.b
	o := &br.ord
	if o.ok && o.retreat {
		return false // the army breaks off: so does the bot
	}
	u := unit(p.x-b.pos[0], p.z-b.pos[2])
	if b.dist(p.x, p.z) < 8 {
		u, _, _ = br.baseAxis()
	}
	if o.ok {
		o.front, o.u = [2]float64{p.x, p.z}, u
		o.lateral, o.form, o.hold, o.frontL, o.frontR = 0, false, false, 0, 0
		o.leash = pingLeashM
	} else {
		br.lateral = math.Max(-4, math.Min(4, br.lateral)) // close round the spot
	}
	br.frontAt, br.haveFront, br.frontSeen = [2]float64{p.x, p.z}, true, br.ticks
	return true
}

// pingBonus is the target score bonus (to subtract) of e: an enemy near
// the spot of a help, attack or defend call the bot answers.
func (br *brain) pingBonus(e *entity) float64 {
	p := br.pingNow()
	if p == nil || p.heal || p.line == "gather" {
		return 0
	}
	if math.Hypot(e.x-p.x, e.z-p.z) <= pingTargetM {
		return pingTargetW
	}
	return 0
}
