package main

import (
	"ryoiki/data"
	"ryoiki/war"
)

// The war layer glue (Task 9): head counts, phase changes, gauge feed,
// territory broadcast, mid-join admission and Preparation loadout changes.
//
// Practice (-practice) bypasses the war layer entirely: no phases, no
// gauges, no war/territory messages, no team cap, and loadout changes are
// accepted at any time.
//
// Wired here and in warglue.go/reconnect.go (Task 12): startWar resets the
// economy (crystals to initial_crystals, full item budget, nodes and
// warehouses refilled); build.Site completes/destroys buildings and feeds
// territory and building losses; disconnected players keep their slot for
// the reconnect reserve (admit counts reserved seats); teams are locked from
// Preparation on (no joins to the larger side, expired tokens keep their
// side until the war returns to Queue).
//
// Dev bots (-dev-bots, devbots.go) are ordinary joined clients, so they
// are counted like humans: by headCount for the phases (lobby.count
// replaces it in tests) and as joined clients for admission.
type lobby struct {
	war   *war.War      // nil in practice
	count func() [2]int // head count per team for Queue/Preparation; nil = headCount

	lastSec     int64  // Active: whole seconds since StartMs of the last periodic war message
	lastWar     warMsg // the last war message broadcast (dev stats compare clients with it)
	lastPlayers [2]int
	terrVer     uint64 // territory version last broadcast

	// under Game.mu
	loadReqs  []loadoutReq
	pubSize   int  // team capacity for Server.Join; 0 = no war (no cap)
	pubLocked bool // Preparation/Active/Resolution: teams locked, no joins to the larger side
}

type loadoutReq struct {
	c      *Client
	style  string
	skills []string
}

// warMsg is S→C `war` (see sim/protocol.go).
type warMsg struct {
	T            string      `json:"t"`
	Phase        string      `json:"phase"`
	PhaseUntilMs int64       `json:"phaseUntilMs"`
	NowMs        int64       `json:"nowMs"`
	Gauge        [2]float64  `json:"gauge"`
	Area         [2]float64  `json:"area"`
	Players      [2]int      `json:"players"`
	Need         int         `json:"need"`
	Notice       string      `json:"notice,omitempty"` // queue only: "cancelled_short" after a called-off preparation
	Result       *resultJSON `json:"result,omitempty"`
}

type resultJSON struct {
	Winner int8        `json:"winner"`
	Reason string      `json:"reason"`
	Lost   [2]lostJSON `json:"lost"`
	Stats  []statJSON  `json:"stats"`
}

// statJSON is one player's line in the result (players still on the field,
// including offline ones within their reserve; ascending ID).
type statJSON struct {
	ID      uint32 `json:"id"`
	Name    string `json:"name"`
	Team    int    `json:"team"`
	Kills   int    `json:"kills"`
	Assists int    `json:"assists"` // kill assists (assist.go)
	Deaths  int    `json:"deaths"`
	Builds  int    `json:"builds"`           // constructions started (EvPlaced)
	Mined   int    `json:"mined"`            // crystals mined at nodes
	Damage  int    `json:"damage"`           // direct damage dealt to the other team while Active
	Healed  int    `json:"healed,omitempty"` // HP the player's ally skills restored to its team while Active (the healer)
	// Score is the contribution score (data.RewardTable.ContributionScore,
	// the rule the lobby's rewards use)
	Score int `json:"score"`
}

type lostJSON struct {
	Territory float64 `json:"territory"`
	Death     float64 `json:"death"`
	Building  float64 `json:"building"`
}

// territoryMsg is S→C `territory` (see sim/protocol.go).
type territoryMsg struct {
	T    string     `json:"t"`
	Grid int        `json:"grid"`
	Area [2]float64 `json:"area"`
	Rows [][]int    `json:"rows"`
}

type loadoutAckMsg struct {
	T      string   `json:"t"`
	Style  string   `json:"style"`
	Skills []string `json:"skills"`
}

// initLobby creates the war (called by NewGame).
func (g *Game) initLobby() {
	if g.rules == nil {
		return
	}
	w := war.NewWar(g.rules, g.mp)
	g.lobby.war = w
	g.lobby.terrVer = w.Terr.Version()
	g.initEconomy(w)
	g.mu.Lock()
	g.lobby.pubSize = w.TeamSize()
	g.mu.Unlock()
}

// disableWar turns the war layer off (practice).
func (g *Game) disableWar() {
	g.lobby.war = nil
	g.ledger, g.site = nil, nil
	for _, e := range g.order {
		e.econ = nil
	}
	g.mu.Lock()
	g.lobby.pubSize, g.lobby.pubLocked = 0, false
	g.mu.Unlock()
}

// headCount counts player actors (isPlayer) per team: joined clients, dev bots
// included (dummies and buildings are not players). Offline characters within their
// reconnect reserve count too (ruling: the slot is retained, GDD §3.2
// "切断者の枠は90秒保持"), so a disconnect neither cancels a Preparation
// nor lets the slot be refilled until the reserve expires.
func (g *Game) headCount() [2]int {
	var n [2]int
	for _, e := range g.order {
		if e.isPlayer() {
			n[e.actor.Team]++
		}
	}
	return n
}

// warStep runs the war for this tick (after inputs): head count, Tick (which
// applies this tick's deaths), phase-change effects and messages.
func (g *Game) warStep(now int64) {
	l := &g.lobby
	w := l.war
	if w == nil {
		return
	}
	n := g.headCount()
	if l.count != nil {
		n = l.count()
	}
	w.SetPlayers(n[0], n[1])
	prev := w.Phase
	g.tutWarHook(now)   // the tutorial starts or ends its war here (tutorial.go)
	g.rangeWarHook(now) // so does the practice range (practicerange.go)
	w.Tick(now, [2]int64{})
	if prev == war.Active && w.Phase != war.Active {
		// the war is over: every summon ends now, before any later war's
		// startWar (it must not carry a summon, or its cap slot, over)
		for _, e := range g.order {
			g.endSummon(now, e, nil)
		}
	}
	switch {
	case w.Phase != prev:
		if w.Phase == war.Active {
			g.startWar(now)
		}
		if w.Phase == war.Queue {
			g.clearPastTeams() // a new war: expired seats may join either side
			g.resetSeen()
			g.endLobbyWar() // over or called off (lobbylink.go)
		}
		l.lastSec = 0
		g.broadcastWar()
	case w.Phase == war.Active:
		if s := (now - w.StartMs) / 1000; s != l.lastSec {
			l.lastSec = s
			g.broadcastWar()
		}
	case n != l.lastPlayers:
		g.broadcastWar()
	}
	l.lastPlayers = n
	g.lobbyQueueWatch(now) // lobbylink.go
	if v := w.Terr.Version(); v != l.terrVer {
		l.terrVer = v
		g.broadcastTerritory() // wirebin.go: patches for binary sessions
	}
	g.mu.Lock()
	l.pubLocked = w.Phase != war.Queue
	g.mu.Unlock()
	g.reportStep(n, prev) // lobbylink.go
}

// startWar is the start of Active: every player is back at their own base
// with full HP/Pw (eng.Respawn: statuses cleared, casts cancelled, respawn
// invulnerability), and the death count for the respawn timer restarts.
// The gauges and territory were reset by War.Tick.
func (g *Game) startWar(now int64) {
	cx, cz := g.mp.Size/2, g.mp.Size/2
	for _, e := range g.order {
		if !e.isPlayer() {
			continue
		}
		e.deaths, e.kills, e.assists, e.builds, e.mined, e.damage, e.healed, e.respawnAt = 0, 0, 0, 0, 0, 0, 0, 0
		clear(e.touch)
		x, z := g.spawnPoint(int(e.actor.Team), e.id)
		g.placeBody(e, x, z, cx-x, cz-z)
		// eng.Respawn also grants respawn_invulnerability_ms (2.5 s): that is
		// what neutralises hits and projectiles still in flight from before
		// Active (scheduled hits are not tied to the caster). Keep it.
		g.eng.Respawn(now, e.actor)
		g.releaseForm(e)
		g.broadcast(spawnMsg{T: "spawn", ID: e.id, Pos: [3]float64{e.actor.X, e.actor.Y, e.actor.Z}})
	}
	// GDD §3.2: resources to initial_crystals (0), full item budget, node
	// reserves and warehouses back to the start.
	g.resetEconomy()
	g.resetSeen()
	if g.rng == nil && g.tut == nil {
		// the styles were each team's own until now (styleSecret): the
		// battle shows them, so everyone gets every player's style
		for _, e := range g.order {
			if e.isPlayer() {
				g.broadcast(g.playerMsg(e))
			}
		}
	}
}

// broadcastWar sends the current war message to everyone and remembers it.
func (g *Game) broadcastWar() {
	m := g.warMsg()
	g.lobby.lastWar = m
	g.broadcast(m)
}

func (g *Game) warMsg() warMsg {
	w := g.lobby.war
	a, b := w.Terr.Area()
	m := warMsg{
		T: "war", Phase: w.Phase.String(), PhaseUntilMs: w.PhaseUntilMs, NowMs: g.nowMs,
		Gauge:   [2]float64{war.DisplayUnits(w.Gauge[0]), war.DisplayUnits(w.Gauge[1])},
		Area:    [2]float64{a, b},
		Players: w.Players(),
		Need:    w.TeamSize(),
	}
	if w.Phase == war.Queue {
		m.Notice = w.Notice
	}
	if w.Phase == war.Resolution {
		r := &resultJSON{Winner: w.Result.Winner, Reason: w.Result.Reason}
		for k, l := range w.Lost {
			r.Lost[k] = lostJSON{war.DisplayUnits(l.Territory), war.DisplayUnits(l.Death), war.DisplayUnits(l.Building)}
		}
		r.Stats = []statJSON{}
		for _, e := range g.order {
			if e.isPlayer() {
				r.Stats = append(r.Stats, statJSON{ID: e.id, Name: e.name, Team: int(e.actor.Team), Kills: e.kills, Assists: e.assists, Deaths: e.deaths, Builds: e.builds, Mined: e.mined,
					Damage: e.damage, Healed: e.healed, Score: g.contributionScore(e)})
			}
		}
		m.Result = r
	}
	return m
}

func (g *Game) territoryMsg() territoryMsg {
	t := g.lobby.war.Terr
	a, b := t.Area()
	rows := t.Rows()
	return territoryMsg{T: "territory", Grid: len(rows), Area: [2]float64{a, b}, Rows: rows}
}

// sendWarState gives a joiner the current war and territory.
func (g *Game) sendWarState(e *entity) {
	if g.lobby.war == nil {
		return
	}
	g.send(e, g.warMsg())
	g.send(e, g.territoryMsg())
}

// contributionScore is e's score of the war (crafting.json rewards.score).
func (g *Game) contributionScore(e *entity) int {
	var t *data.RewardTable
	if g.m.Crafting != nil {
		t = &g.m.Crafting.Rewards
	}
	return t.ContributionScore(e.kills, e.builds, e.mined, e.effort()).Total
}

// admit chooses a joiner's team under the war's cap (Server.Join, holding
// the server's lock; humans = joined clients per team). Disconnected
// players within their reconnect reserve keep their slot. From Preparation
// on (teams locked) a join asking for the strictly larger side is refused
// (GDD §3.2: mid-join only into a vacancy, never onto the larger side). on
// is false when there is no war (practice): the caller picks the team as
// before.
func (g *Game) admit(hint int, humans [2]int) (team int, ok, on bool) {
	g.mu.Lock()
	size, locked := g.lobby.pubSize, g.lobby.pubLocked
	res := g.reservedLocked()
	g.mu.Unlock()
	if g.tut != nil {
		locked = false // the tutorial's final fight brings its bots in mid-war, one side first
	}
	if size == 0 {
		return 0, true, false
	}
	n := [2]int{humans[0] + res[0], humans[1] + res[1]}
	if locked && (hint == 0 || hint == 1) && n[hint] > n[1-hint] {
		return hint, false, true
	}
	team, ok = war.AdmitTeam(size, hint, n)
	return team, ok, true
}

// RequestLoadout queues a C→S `loadout` (applied on the next tick). Only
// the last request of each client per tick is kept, so the queue is bounded
// by the number of clients.
func (g *Game) RequestLoadout(c *Client, style string, skills []string) {
	r := loadoutReq{c, style, append([]string(nil), skills...)}
	g.mu.Lock()
	defer g.mu.Unlock()
	for i := range g.lobby.loadReqs {
		if g.lobby.loadReqs[i].c == c {
			g.lobby.loadReqs[i] = r
			return
		}
	}
	g.lobby.loadReqs = append(g.lobby.loadReqs, r)
}

// applyLoadouts handles queued loadout changes: in Queue and Preparation
// (GDD: changeable up to the war's preparation; any time in practice). They
// run at the start of a tick, before warStep, so a request that arrives
// during the last Preparation tick is still applied (then startWar refills
// HP/Pw anyway), validated like a join (combat.ValidateLoadout; empty
// skills = the style's default). On success the actor gets the new style
// and skills and full HP/Pw of the new style; the client gets
// loadout{style,skills} and everyone an updated player message. Failures:
// error{code:"phase"} or error{code:"loadout"} (the session stays open).
func (g *Game) applyLoadouts() {
	g.mu.Lock()
	reqs := g.lobby.loadReqs
	g.lobby.loadReqs = nil
	g.mu.Unlock()
	for _, r := range reqs {
		e := g.ents[r.c.ID]
		if e == nil || e.c != r.c {
			continue
		}
		if g.rng == nil && g.warActive() && g.tut == nil {
			g.restyle(e, r, g.nowMs) // during a war: at the home base only (restyle.go)
			continue
		}
		if w := g.lobby.war; w != nil && g.rng == nil && w.Phase != war.Queue && w.Phase != war.Preparation {
			g.send(e, errorMsg{T: "error", Code: "phase", Msg: "スタイルとスキルは開戦前（準備中まで）か、開戦中は自軍の本拠地でだけ変更できます"})
			continue
		}
		st, lo, err := g.ResolveLoadout(r.style, r.skills, r.c.Weapons)
		if g.rng != nil { // the practice range: any time, every crafted skill, no budget
			st, lo, err = g.rangeLoadout(r.style, r.skills)
		}
		if err != nil {
			g.send(e, errorMsg{T: "error", Code: "loadout", Msg: "スタイルかスキルの組み合わせが使えません: " + truncRunes(err.Error(), 120)})
			continue
		}
		a := e.actor
		e.style = st
		a.Style, a.Loadout = g.m.Styles[st], lo
		// Accepted: in -practice (no war) a loadout change refills HP/Pw at
		// any time, i.e. a free full heal. Practice has no stakes; in a war
		// this is only allowed in Queue/Preparation and startWar refills
		// everyone anyway.
		a.MaxHP, a.MaxPw = 0, 0
		if !a.Dead {
			a.HP = 0 // eng.Add refills HP/Pw from the new style
		}
		g.eng.Add(a)
		g.updateSeat(e)
		g.send(e, loadoutAckMsg{T: "loadout", Style: st, Skills: lo})
		g.broadcastPlayer(e)
	}
}
