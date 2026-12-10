package main

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"slices"
	"time"

	"ryoiki/devbot"
	"ryoiki/match"
	"ryoiki/war"
)

// Stand-in bots (battle rooms, -hold-seats).
//
// A room's player keeps its seat for the whole war (reconnect.go). When it
// is away too long, or leaves the war, a bot plays its seat instead so the
// teams stay at their size:
//
//   - offline for config seat_bot_grace_sec (60 s) while the war is in
//     Preparation or Active: a stand-in bot takes the character over (same
//     id, team, style, loadout, position and HP: the body goes on where the
//     player left it). The seat stays the player's: its fresh ticket (the
//     room's 「戦いに戻る」) or its reconnect token takes the character back
//     and the bot leaves.
//   - released (POST /internal/release {"acct"}: the player left the war in
//     its room, or went to another room): the seat is given up for good. The
//     player's session, if any, is closed (CloseLeft), a stand-in takes the
//     character at once, and the account's tickets of this war are refused.
//
// A stand-in is an in-process dev bot like a lobby fill bot (devbots.go:
// the team's ArmyHub commands it) that joins with the seat's token
// (Server.Join, standInConn). Its name plate is its own bot name with the
// BOT tag; the player's team reads 「○○が離脱、BOTが交代しました」 (seat
// message) and 「○○が戻りました」 when the player takes its seat back. A
// stand-in whose session ends while the war runs is replaced by another;
// after the war (Resolution, Queue) its character leaves like a fill bot's.

// CloseLeft closes the session of a player whose seat was released.
const CloseLeft = 10

// standRetryMs: a stand-in that has not bound by then is started again.
const standRetryMs = 10_000

// seatMsg is S->C seat{ev, name}: to the seat's team only. ev "bot": the
// player name left and a bot took its seat; "back": it came back.
type seatMsg struct {
	T    string `json:"t"`
	Ev   string `json:"ev"`
	ID   uint32 `json:"id"`
	Name string `json:"name"`
}

// standInConn is the session of a stand-in bot: Join binds it to the seat
// of seatToken or refuses it.
type standInConn interface {
	devBotConn
	seatToken() string
}

// warRunning: the lobby war is in Preparation or Active and not over
// (stand-ins play then).
func (g *Game) warRunning() bool {
	w := g.lobby.war
	if w == nil || (w.Phase != war.Preparation && w.Phase != war.Active) {
		return false
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.ticketWar > g.endedWar
}

// standInStep starts a stand-in for every offline seat that is due (game
// goroutine, after expireSeats).
func (g *Game) standInStep(now int64) {
	if g.standIn == nil || !g.HoldSeats || !g.warRunning() {
		return
	}
	type job struct {
		team         int
		style, token string
	}
	var jobs []job
	g.mu.Lock()
	for _, e := range g.order {
		st := e.seat
		if !e.offline || st == nil || !e.isPlayer() || st.online || g.seats[st.token] != st || (st.acct == "" && !st.released) {
			continue
		}
		due := st.released || (g.standGraceMs > 0 && now >= e.discAtMs+g.standGraceMs)
		if !due || (st.standAt != 0 && now < st.standAt+standRetryMs) {
			continue
		}
		st.standAt = now
		jobs = append(jobs, job{int(e.actor.Team), e.style, st.token})
	}
	g.mu.Unlock()
	for _, j := range jobs {
		log.Printf("stand-in: a bot takes a seat of team %d (%s)", j.team, j.style)
		g.standIn(j.team, j.style, j.token)
	}
}

// standInBound is rebind's part: c (a stand-in, or the player back) now
// plays e, which old played. The name plate and the team's line follow.
func (g *Game) standInBound(e *entity, old, c *Client) {
	st := e.seat
	if st == nil {
		return
	}
	g.mu.Lock()
	name := st.name
	g.mu.Unlock()
	switch {
	case c.standIn:
		e.name = c.Name
		if old == nil || !old.standIn { // a stand-in after a stand-in says nothing new
			g.teamSend(int(e.actor.Team), seatMsg{T: "seat", Ev: "bot", ID: e.id, Name: name})
		}
	case old != nil && old.standIn:
		if name != "" {
			e.name = name
		}
		g.teamSend(int(e.actor.Team), seatMsg{T: "seat", Ev: "back", ID: e.id, Name: e.name})
	}
}

// standInLeft: the session of stand-in e ended. While the war runs another
// stand-in takes the seat at once; after it the character leaves.
func (g *Game) standInLeft(e *entity) {
	if g.warRunning() && e.seat != nil {
		g.mu.Lock()
		e.seat.standAt = 0
		g.mu.Unlock()
		e.discAtMs = g.nowMs - g.standGraceMs
		return
	}
	g.releaseSeat(e)
	e.discAtMs = g.nowMs - g.reserveMs
}

// teamSend sends v to team's online players.
func (g *Game) teamSend(team int, v any) {
	for _, o := range g.order {
		if o.isPlayer() && o.online() && int(o.actor.Team) == team {
			g.send(o, v)
		}
	}
}

// ReleaseAcct gives acct's seat of the current lobby war up for good (any
// goroutine): its tickets of that war are refused from now on, its session
// is closed, and a stand-in takes the character on the next tick. False
// when acct holds no seat here (it is still barred from the war).
func (g *Game) ReleaseAcct(acct string) bool {
	if acct == "" {
		return false
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.ticketWar <= g.endedWar {
		return false
	}
	g.leftWars[acct] = g.ticketWar
	for _, st := range g.seats {
		if st.acct != acct || st.war != g.ticketWar {
			continue
		}
		st.acct, st.released = "", true
		if st.online && st.c != nil && !st.stand {
			c := st.c
			go c.conn.Close(CloseLeft, "戦場を離れました（BOTが交代しました）")
		}
		return true
	}
	return false
}

// leftWar: acct left lobby war warNo for good (ReleaseAcct).
func (g *Game) leftWar(acct string, warNo int) bool {
	if acct == "" {
		return false
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	w, ok := g.leftWars[acct]
	return ok && w == warNo
}

// releaseHandler serves POST /internal/release {"acct":...} to loopback
// callers carrying the lobby secret (as /internal/fill): 204 always (an
// account without a seat here is barred all the same).
func releaseHandler(g *Game, secret string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host, _, err := net.SplitHostPort(r.RemoteAddr)
		if ip := net.ParseIP(host); err != nil || ip == nil || !ip.IsLoopback() ||
			(secret != "" && !match.SameSecret(secret, r.Header.Get(match.SecretHeader))) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		if r.Method != http.MethodPost {
			http.Error(w, "POST only", http.StatusMethodNotAllowed)
			return
		}
		var req struct {
			Acct string `json:"acct"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req); err != nil || req.Acct == "" {
			http.Error(w, `want {"acct":"..."}`, http.StatusBadRequest)
			return
		}
		had := g.ReleaseAcct(req.Acct)
		log.Printf("release: %s left the war (seat here: %v)", req.Acct, had)
		w.WriteHeader(http.StatusNoContent)
	})
}

// standInBotConn is a stand-in bot's session (memConn).
type standInBotConn struct {
	*memConn
	token string
}

func (s *standInBotConn) seatToken() string { return s.token }

// standIn starts a stand-in bot of style for the seat of token on team
// (never blocks: the game goroutine calls it). It is dropped with the fill
// bots at the end of the war.
func (f *botFiller) standIn(team int, style, token string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.ctx.Err() != nil {
		return
	}
	idx := 2*f.next[team] + team
	f.next[team]++
	ctx, cancel := context.WithCancel(f.ctx)
	sc := &standInBotConn{memConn: newMemConn(), token: token}
	b := &fillBot{cancel: cancel, done: make(chan struct{})}
	f.stands = slices.DeleteFunc(f.stands, func(o *fillBot) bool {
		select {
		case <-o.done:
			return true
		default:
			return false
		}
	})
	f.stands = append(f.stands, b)
	go func() {
		defer close(b.done)
		defer cancel()
		served := make(chan struct{})
		go func() {
			defer close(served)
			f.s.runSession(sc.ctx, sc, sc.srv, recvFrom(sc.toSrv, sc.ctx), time.Now().Add(joinTimeout))
		}()
		bot := devbot.New(devbot.Config{Index: idx, Style: style, Master: f.bd.master, Map: f.bd.mp, Mode: f.bd.mode, AI: f.bd.ai, AITeams: f.bd.aiTeams, Difficulty: f.bd.difficulty, Army: f.bd.army, Logf: log.Printf})
		err := devbot.Run(ctx, bot, sc.client())
		sc.Close(CloseBye, "bot stopped")
		<-served
		if ctx.Err() == nil {
			log.Printf("stand-in %s (team %d) left: %v", bot.Name(), team, err)
		}
	}()
}
