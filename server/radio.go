package main

import (
	"ryoiki/data"
	"ryoiki/devbot"
)

// Team radio (quick comms, data/radio.json).
//
//	C->S radio{line, voice?}             a player says line (any time, dead too)
//	S->C radio{from, line, x, z, voice?} to the sender's team only, sender included
//
// The line must be a radio.json id (else ignored). Each player may send at
// most one line per min_gap_ms and window_max lines per window_ms; more are
// dropped without an answer (the client predicts the same limit and says
// 「少し待ってください」). x, z is the sender's position when the line ran.
// voice is the sender's chosen voice set (m1/f1; anything else is dropped
// and the client picks one from the player id). An enemy never gets a line:
// the only recipients are online players of the sender's team.
//
// A team's lines together pass a token bucket (team_burst tokens refilled
// at team_per_s): a 50-player team relays about one line a second at most,
// the rest are dropped. A bot's line needs team_bot_reserve tokens more than
// a human's, and the queued human lines run before the bots' on a tick, so
// the bots are the first to go when the team is busy.
//
// Fill bots (entity.bot) say help below bot_help_hp of their max HP, at most
// once per bot_help_gap_ms each and bot_team_gap_ms per team, and only when
// it can matter (botHelpWorth): a human or a mender ally is within
// bot_help_reach_m to come, and the enemies within bot_fight_m outnumber
// the bot's allies there.

// radioReq is one queued radio line (session goroutine -> tick).
type radioReq struct {
	c     *Client
	line  string
	voice string
}

// radioMsg is S->C radio.
type radioMsg struct {
	T     string  `json:"t"`
	From  uint32  `json:"from"`
	Line  string  `json:"line"`
	X     float64 `json:"x"`
	Z     float64 `json:"z"`
	Voice string  `json:"voice,omitempty"`
}

// radioState is a player's recent lines (send times, oldest first).
type radioState struct {
	times   []int64
	botHelp int64 // a fill bot's last help call (0 none)
}

// radioBucket is a team's shared radio budget (a token bucket).
type radioBucket struct {
	tokens float64
	at     int64 // last refill (ms); 0 = never used (full)
}

// refill brings the bucket up to now.
func (b *radioBucket) refill(now int64, r *data.Radio) {
	if b.at == 0 {
		b.tokens, b.at = r.TeamBurst, now
		return
	}
	if now > b.at {
		b.tokens = min(r.TeamBurst, b.tokens+float64(now-b.at)*r.TeamPerSec/1000)
		b.at = now
	}
}

// can reports whether a line (a bot's when bot) fits the team's budget at now.
func (b *radioBucket) can(now int64, r *data.Radio, bot bool) bool {
	if r.TeamPerSec <= 0 {
		return true // no team budget
	}
	b.refill(now, r)
	need := 1.0
	if bot {
		need += r.TeamBotReserve
	}
	return b.tokens >= need
}

// take spends one line of the budget (after can).
func (b *radioBucket) take(r *data.Radio) {
	if r.TeamPerSec > 0 {
		b.tokens--
	}
}

// botHelpWorth: a low bot's call for help is worth a line only when someone
// could answer it (helpers: humans or menders of its team within reach) and
// its side is losing the fight around it (more enemies than allies near).
func botHelpWorth(helpers, allies, enemies int) bool {
	return helpers > 0 && enemies > 0 && enemies > allies
}

// radioAllow reports whether a line may go at now after the earlier send
// times (oldest first; trimmed to the window and appended to when allowed).
func radioAllow(times []int64, now int64, r *data.Radio) ([]int64, bool) {
	k := 0
	for k < len(times) && now-times[k] >= r.WindowMs {
		k++
	}
	times = times[k:]
	if n := len(times); n > 0 && now-times[n-1] < r.MinGapMs || len(times) >= r.WindowMax {
		return times, false
	}
	return append(times, now), true
}

// Radio queues a line from a session (any goroutine). Unknown lines are
// ignored here already; the rest are checked on the tick.
func (g *Game) Radio(c *Client, line, voice string) {
	if g.radio == nil || !g.radio.HasLine(line) {
		return
	}
	if !g.radio.HasVoice(voice) {
		voice = ""
	}
	g.mu.Lock()
	if len(g.radioQ) < 256 {
		g.radioQ = append(g.radioQ, radioReq{c: c, line: line, voice: voice})
	}
	g.mu.Unlock()
}

// runRadio relays the queued lines and the bots' calls (tick).
func (g *Game) runRadio(now int64) {
	if g.radio == nil {
		return
	}
	g.mu.Lock()
	q := g.radioQ
	g.radioQ = nil
	g.mu.Unlock()
	for _, r := range q {
		e := g.ents[r.c.ID]
		if e == nil || e.c != r.c || e.offline || !e.isPlayer() {
			continue
		}
		g.sayRadio(e, r.line, r.voice, now)
	}
	g.botRadio(now)
}

// sayRadio sends line from e to its team if the team's budget and e's rate
// limit allow it.
func (g *Game) sayRadio(e *entity, line, voice string, now int64) bool {
	team := e.actor.Team
	if int(team) >= len(g.radioBudget) {
		return false
	}
	b := &g.radioBudget[team]
	if !b.can(now, g.radio, e.bot) {
		g.radioDropped++
		return false
	}
	var ok bool
	e.radio.times, ok = radioAllow(e.radio.times, now, g.radio)
	if !ok {
		return false
	}
	b.take(g.radio)
	m := radioMsg{T: "radio", From: e.id, Line: line, X: round1(e.actor.X), Z: round1(e.actor.Z), Voice: voice}
	for _, v := range g.order {
		if v.online() && v.isPlayer() && v.actor.Team == team {
			g.send(v, m)
		}
	}
	return true
}

// botRadio: a fill bot low on HP calls for help (rarely; see the top).
func (g *Game) botRadio(now int64) {
	r := g.radio
	if r.BotHelpHP <= 0 {
		return
	}
	for _, e := range g.order {
		if !e.bot || !e.isPlayer() || e.respawnAt > 0 || e.actor.MaxHP <= 0 {
			continue
		}
		team := e.actor.Team
		if float64(e.actor.HP) >= r.BotHelpHP*float64(e.actor.MaxHP) || e.actor.HP <= 0 {
			continue
		}
		if e.radio.botHelp > 0 && now-e.radio.botHelp < r.BotHelpGapMs {
			continue
		}
		if t := g.botRadioAt[team]; t > 0 && now-t < r.BotTeamGapMs {
			continue
		}
		if !g.radioBudget[team].can(now, r, true) || !botHelpWorth(g.botHelpNear(e)) {
			continue
		}
		if g.sayRadio(e, "help", "", now) {
			e.radio.botHelp = now
			g.botRadioAt[team] = now
		}
	}
}

// botHelpNear counts around a bot e: the humans and menders of its team
// within bot_help_reach_m (alive, not e), and its allies and the enemy
// players (alive) within bot_fight_m.
func (g *Game) botHelpNear(e *entity) (helpers, allies, enemies int) {
	r := g.radio
	x, z, team := e.actor.X, e.actor.Z, e.actor.Team
	reach2, fight2 := r.BotHelpReachM*r.BotHelpReachM, r.BotFightM*r.BotFightM
	for _, v := range g.order {
		if v == e || !v.isPlayer() || v.respawnAt > 0 || v.actor.HP <= 0 {
			continue
		}
		dx, dz := v.actor.X-x, v.actor.Z-z
		d2 := dx*dx + dz*dz
		if v.actor.Team != team {
			if d2 <= fight2 {
				enemies++
			}
			continue
		}
		if d2 <= fight2 {
			allies++
		}
		if d2 <= reach2 && (v.online() && !v.bot || v.style == devbot.MenderStyle) {
			helpers++
		}
	}
	return
}
