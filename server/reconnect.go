package main

import (
	"ryoiki/combat"
	"ryoiki/war"
)

// Reconnect (GDD §3.2, Review Focus 2).
//
// A disconnect does not remove the character: it stays on the field
// "offline" (no inputs, so it stands still; it is hit, takes scheduled hits
// and projectiles, and dies normally) for config reconnect_reserve_sec
// (90 s) of game time, and its slot stays taken for admission. Engine.Remove
// is never called on disconnect, so a hit already scheduled on (or by) the
// leaver still resolves.
//
// Within the reserve, a join carrying the welcome token returns to the same
// character: same ID, team, HP/Pw, position, crystals, item budget and
// regens (the same combat.Actor and econ.Player); the new session is bound
// to it on the next tick. Every successful rejoin rotates the token (the
// rejoin welcome carries the new one; the old one is dead), so of two
// concurrent rejoins with one token only the first gets the character. A
// token whose character is still online takes the character over (the old
// session is closed). A wrong or expired token is an ordinary join.
//
// While offline the character is stepped every tick with an empty input
// (its own yaw, no buttons; a dead body rooted as usual), so a disconnect
// in mid-air or mid-step lands and ends normally.
//
// When the reserve runs out the character is removed (Engine.Remove), its
// crystals vanish (econ.Ledger.Leave) and the slot frees. During
// Preparation/Active/Resolution the expired token still remembers its team
// until the war returns to Queue, so a returning player cannot switch sides
// within one war (team lock).

// seat is a player's reconnect record, shared with session goroutines under
// Game.mu.
type seat struct {
	id      uint32
	team    int
	token   string
	style   string
	loadout []string
	c       *Client // the bound session
	online  bool    // false: disconnected (the slot is reserved)
	// from the ticket (ticket.go): kept for a rejoin, and acct is
	// reported as seated while the seat lives (lobbylink.go)
	acct    string
	war     int
	weapons combat.Owned      // owned crafted weapons (Client.Weapons), restored on a rejoin
	horse   map[string]string // the ticket's horse gear (Client.Horse)
	nation  int               // Client.Nation
	// stand-in bots (standin.go): name is the player's own (given back when
	// it returns); stand: the bound session is a stand-in bot; standAt:
	// when the last stand-in was started (game ms, 0 none); released: the
	// player left the war for good (acct cleared: no ticket finds it)
	name     string
	stand    bool
	standAt  int64
	released bool
}

// CloseReplaced is the close code of a session whose character was taken
// over by a rejoin with the same token.
const CloseReplaced = 6

// addSeat registers a newly admitted client's token (Server.Join, under
// the server's lock).
func (g *Game) addSeat(c *Client) {
	if c.Token == "" {
		return
	}
	g.mu.Lock()
	g.seats[c.Token] = &seat{id: c.ID, team: c.Team, token: c.Token, style: c.Style, loadout: append([]string(nil), c.Loadout...), c: c, online: true,
		acct: c.Acct, war: c.War, weapons: c.Weapons, horse: c.Horse, nation: c.Nation, name: c.Name}
	if c.Acct != "" && c.War > g.ticketWar {
		g.ticketWar = c.War // the lobby's newest war in this process
	}
	g.mu.Unlock()
}

// claimSeat binds c to the seat of token (Server.Join, under the server's
// lock): c takes the seat's ID, team, style and loadout, and the seat gets
// a fresh token (c.Token; the old token stops working). False if there is
// no such seat (wrong token, already rotated, or the reserve expired).
func (g *Game) claimSeat(token string, c *Client) bool {
	if token == "" {
		return false
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	st := g.seats[token]
	if st == nil || (st.released && !c.standIn) { // a seat given up for good is a stand-in's only
		return false
	}
	delete(g.seats, token)
	st.token = newToken()
	g.seats[st.token] = st
	st.c, st.online, st.stand = c, true, c.standIn
	if !c.standIn {
		st.standAt = 0
	}
	c.ID, c.Team, c.Token, c.rejoin = st.id, st.team, st.token, true
	c.Style, c.Loadout = st.style, append([]string(nil), st.loadout...)
	c.Acct, c.War, c.Weapons, c.Horse, c.Nation = st.acct, st.war, st.weapons, st.horse, st.nation
	return true
}

// seatOf is the seat bound to client c (nil for clients without a token).
func (g *Game) seatOf(c *Client) *seat {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.seats[c.Token]
}

// pastTeam is the team of an expired seat of the current war (team lock).
func (g *Game) pastTeam(token string) (int, bool) {
	if token == "" {
		return 0, false
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	t, ok := g.pastTeams[token]
	return t, ok
}

// reservedLocked counts disconnected seats per team (caller holds g.mu).
func (g *Game) reservedLocked() [2]int {
	var n [2]int
	for _, st := range g.seats {
		if !st.online && (st.team == 0 || st.team == 1) {
			n[st.team]++
		}
	}
	return n
}

// goOffline: the session of e ended; the character stays.
func (g *Game) goOffline(e *entity) {
	g.endSummon(g.nowMs, e, nil) // an offline body is never a summon; the cap slot frees now
	e.offline = true
	e.discAtMs = g.nowMs
	e.pending = e.pending[:0]
	e.credit = 0
	delete(g.direct, e)
	g.broadcastPlayer(e)
}

// rebind attaches a rejoined session to its character.
func (g *Game) rebind(e *entity, c *Client) {
	// a disconnect ends the summon (spec §5.1); a takeover may arrive before
	// goOffline ever ran, so the rejoined body is always back on foot
	g.endSummon(g.nowMs, e, nil)
	old := e.c
	if old != nil && !e.offline {
		go old.conn.Close(CloseReplaced, "別の接続が同じキャラクターで復帰しました")
	}
	e.c = c
	e.bot = c.Bot
	e.seat = g.seatOf(c)
	g.standInBound(e, old, c)
	e.offline, e.discAtMs = false, 0
	// the new session numbers its inputs and items from 1 again
	e.haveSeq, e.lastSeq, e.pending, e.credit, e.prevButtons = false, 0, e.pending[:0], 0, 0
	e.haveItemSeq, e.lastItemSeq = false, 0
	e.econOK, e.bldOK, e.nodesOK = false, false, false
	for _, o := range g.order {
		if o != e {
			g.send(e, g.playerMsgFor(o, e))
		}
	}
	g.broadcastPlayer(e)
	g.sendJoinState(e)
}

// sendJoinState gives a joiner or rejoiner the shared state: war, territory,
// World.Boxes, the building list and its own economy.
func (g *Game) sendJoinState(e *entity) {
	if t := g.tut; t != nil && t.player == e {
		t.sent = "" // the tutorial's step goes out again (tutSend)
	}
	if r := g.rng; r != nil && r.player == e {
		r.sent = "" // so does the range's state (rangeSend)
	}
	g.sendWarState(e)
	g.send(e, g.boxesMsg())
	e.bldOK = false                       // the building list and econ go out at the end of the tick
	if g.ledger != nil && e.econ != nil { // offers still pending for this player
		for _, o := range g.ledger.OffersTo(e.id) {
			g.send(e, tradeOfferMsg{T: "tradeOffer", Req: o.Req, From: o.From, N: o.N})
		}
	}
}

// expireSeats removes offline characters whose reserve ran out.
func (g *Game) expireSeats(now int64) {
	var gone []*entity
	for _, e := range g.order {
		if !e.offline || now < e.discAtMs+g.reserveMs {
			continue
		}
		g.mu.Lock()
		st := e.seat
		if g.heldLocked(st) {
			g.mu.Unlock()
			continue
		}
		claimed := st != nil && st.online                     // a rejoin is on its way (bound next tick)
		if !claimed && st != nil && g.seats[st.token] == st { // a released seat (fill bot, ticket) keeps no team lock
			delete(g.seats, st.token)
			if w := g.lobby.war; w != nil && w.Phase != war.Queue {
				g.pastTeams[st.token] = int(e.actor.Team)
			}
		}
		g.mu.Unlock()
		if !claimed {
			gone = append(gone, e)
		}
	}
	for _, e := range gone {
		if e.econ != nil && g.ledger != nil {
			g.flow.LeaveLoss += e.econ.Held
			g.ledger.Leave(e.econ)
		}
		g.remove(e)
		g.broadcast(leftMsg{T: "left", ID: e.id})
	}
}

// heldLocked: with HoldSeats, the seat of a lobby ticket holder never
// expires until its war is over (back in Queue: endedWar); caller holds
// g.mu. releaseSeat still drops it (a session that ends in Resolution).
func (g *Game) heldLocked(st *seat) bool {
	return g.HoldSeats && st != nil && st.acct != "" && g.seats[st.token] == st && st.war > g.endedWar
}

// ticketSeat is the token of the live seat account acct holds in lobby war
// warNo ("" none): with HoldSeats a fresh ticket of acct takes it back.
func (g *Game) ticketSeat(acct string, warNo int) string {
	if !g.HoldSeats || acct == "" {
		return ""
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if warNo <= g.endedWar {
		return ""
	}
	for tok, st := range g.seats {
		if st.acct == acct && st.war == warNo {
			return tok
		}
	}
	return ""
}

// clearPastTeams forgets expired seats' teams (the war is back in Queue).
func (g *Game) clearPastTeams() {
	g.mu.Lock()
	clear(g.pastTeams)
	for acct, w := range g.leftWars {
		if w <= g.endedWar {
			delete(g.leftWars, acct)
		}
	}
	g.mu.Unlock()
}

// updateSeat records a loadout change for a later rejoin's welcome.
func (g *Game) updateSeat(e *entity) {
	if e.seat == nil {
		return
	}
	lo := e.actor.Loadout
	if e.summon != nil { // the seat keeps the infantry values
		lo = e.summon.Stored.Loadout
	}
	g.mu.Lock()
	e.seat.style, e.seat.loadout = e.style, append([]string(nil), lo...)
	g.mu.Unlock()
}
