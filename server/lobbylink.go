package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"slices"
	"sort"
	"sync"
	"time"

	"ryoiki/match"
	"ryoiki/war"
)

// The link to the lobby (-lobby-url).
//
// The match POSTs a match.Report (JSON) to -lobby-url: right away when the
// phase, the free seats or the seated accounts change (a join, a leave, an
// expired seat, a phase change), and every reportEvery (2 s) anyway, as a
// heartbeat (the lobby takes a match that is silent for 10 s for dead). The
// lobby answers 204 with no body, or 200 with a match.ReportAnswer (JSON)
// to a report carrying the result: the rewards of every seated ticket
// holder (repeated for every such report; the lobby grants once). The game
// sends each its own as a "rewards" message (sendRewards).
//
//	phase   the war phase ("queue", "preparation", "active", "resolution")
//	free    per team: team size minus the players on that team (humans,
//	        offline characters within their reserve and bots)
//	seated  the accounts that joined with a ticket of the current lobby war
//	        and still hold their seat (online, or offline within the
//	        reconnect reserve), sorted; never bots or direct joins. The
//	        current war is the newest one a ticket joined; once it has gone
//	        from Resolution back to Queue nobody is seated until a ticket of
//	        the next war joins.
//	result  only during Resolution: the winner and every player's acct,
//	        team, kills, deaths, bot flag and contribution (builds, mined,
//	        damage), fixed when Resolution starts
//	        (every report of the phase repeats it; the lobby keeps the first)
//
// Every phase change reaches the lobby in order; other changes within one
// phase may be merged into the newest report.
//
// Every report sent also carries the process's operation counters at the
// time it is sent (stats: sessions, bytes, tick p95, refusals;
// opstats.go). They are not part of the game's report, so a change in them
// sends nothing by itself: the heartbeat brings them at least every 2 s.

// reportEvery is the heartbeat: a report goes out at least this often.
const reportEvery = 2 * time.Second

// maxPendingReports bounds the reports waiting for the sender (one per
// phase change; a lobby that does not answer must not grow it).
const maxPendingReports = 16

// lobbyLink sends the game's reports to the lobby from its own goroutine
// (run): the game only publishes.
type lobbyLink struct {
	url    string
	secret string // -lobby-secret (match.SecretHeader)
	every  time.Duration
	hc     *http.Client

	mu      sync.Mutex
	latest  *match.Report  // the newest report published (the heartbeat repeats it)
	pending []match.Report // not sent yet, oldest first; one per phase
	kick    chan struct{}
	fails   int // failed reports in a row
	unknown int // 404 answers in a row (the lobby does not know this match)

	// onLost runs once when the lobby is gone: lostUnknown 404s in a row
	// (a restarted lobby that never started this match) or lostFails
	// failures in a row. main exits: an orphan match must not hold its
	// ports for ever.
	onLost func()
	lost   bool

	// stats (setStats): the operation counters each report carries at
	// send time; nil = none
	stats func() match.MatchStats
}

// setStats sets the counters every report sent carries (Report.Stats).
func (l *lobbyLink) setStats(f func() match.MatchStats) {
	l.mu.Lock()
	l.stats = f
	l.mu.Unlock()
}

const (
	lostUnknown = 3  // 404s in a row
	lostFails   = 30 // failed reports in a row (about a minute of heartbeats)
)

func newLobbyLink(url string) *lobbyLink {
	return &lobbyLink{url: url, every: reportEvery, hc: &http.Client{Timeout: 2 * time.Second}, kick: make(chan struct{}, 1)}
}

// publish takes the game's current report (game goroutine; never blocks).
// An unchanged report is dropped; a changed one is sent at once.
func (l *lobbyLink) publish(r match.Report) {
	l.mu.Lock()
	if l.latest != nil && sameReport(*l.latest, r) {
		l.mu.Unlock()
		return
	}
	l.latest = &r
	if n := len(l.pending); n > 0 && l.pending[n-1].Phase == r.Phase {
		l.pending[n-1] = r
	} else {
		l.pending = append(l.pending, r)
		if len(l.pending) > maxPendingReports {
			l.pending = slices.Delete(l.pending, 0, 1)
		}
	}
	l.mu.Unlock()
	select {
	case l.kick <- struct{}{}:
	default:
	}
}

func sameReport(a, b match.Report) bool {
	return a.Phase == b.Phase && a.Free == b.Free && a.Bots == b.Bots && slices.Equal(a.Seated, b.Seated) && a.Result == b.Result
}

// run sends the reports until ctx ends: the pending ones when kicked, the
// latest one again when every has passed since the last send.
func (l *lobbyLink) run(ctx context.Context) {
	t := time.NewTimer(l.every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-l.kick:
		case <-t.C:
		}
		l.flush(ctx)
		t.Reset(l.every)
	}
}

// flush sends the pending reports, or the latest one again when none is
// pending.
func (l *lobbyLink) flush(ctx context.Context) {
	l.mu.Lock()
	out := l.pending
	l.pending = nil
	if len(out) == 0 && l.latest != nil {
		out = []match.Report{*l.latest}
	}
	l.mu.Unlock()
	for _, r := range out {
		l.post(ctx, r)
	}
}

// post sends one report; failures are logged (the first, then every 30th).
func (l *lobbyLink) post(ctx context.Context, r match.Report) {
	l.mu.Lock()
	stats := l.stats
	l.mu.Unlock()
	if stats != nil {
		st := stats()
		r.Stats = &st
	}
	b, err := json.Marshal(r)
	if err != nil {
		log.Printf("lobby link: marshal: %v", err)
		return
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, l.url, bytes.NewReader(b))
	if err != nil {
		log.Printf("lobby link: %v", err)
		return
	}
	req.Header.Set("Content-Type", "application/json")
	if l.secret != "" {
		req.Header.Set(match.SecretHeader, l.secret)
	}
	resp, err := l.hc.Do(req)
	notFound := false
	if err == nil {
		io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<20))
		resp.Body.Close()
		if resp.StatusCode/100 != 2 {
			err = fmt.Errorf("lobby answered %s", resp.Status)
			notFound = resp.StatusCode == http.StatusNotFound
		}
	}
	if err != nil {
		if ctx.Err() != nil {
			return
		}
		if l.fails++; l.fails == 1 || l.fails%30 == 0 {
			log.Printf("lobby link: report to %s: %v (%d failures)", l.url, err, l.fails)
		}
		if notFound {
			l.unknown++
		} else {
			l.unknown = 0
		}
		if (l.unknown >= lostUnknown || l.fails >= lostFails) && !l.lost && l.onLost != nil {
			l.lost = true
			log.Printf("lobby link: the lobby at %s is gone or does not know this match; giving up", l.url)
			l.onLost()
		}
		return
	}
	l.fails, l.unknown = 0, 0
}

// reportStep publishes this tick's report (end of warStep; n is the head
// count the war used, prev the phase before this tick).
func (g *Game) reportStep(n [2]int, prev war.Phase) {
	if g.link == nil {
		return
	}
	w := g.lobby.war
	if w.Phase != prev {
		g.linkResult = nil
		if w.Phase == war.Resolution {
			g.linkResult = g.lobbyResult()
		}
	}
	size := w.TeamSize()
	var bots [2]int
	for _, e := range g.order {
		if e.isPlayer() && e.c != nil && e.c.dropOnLeave && !e.offline {
			bots[e.actor.Team]++
		}
	}
	g.link.publish(match.Report{
		Phase:  w.Phase.String(),
		Free:   [2]int{max(0, size-n[0]), max(0, size-n[1])},
		Bots:   bots,
		Seated: g.seated(),
		Result: g.linkResult,
	})
}

// endLobbyWar: the war went back to Queue, from Resolution (over) or from
// Preparation (called off), or lobbyQueueWatch gave up on it. Its ticket
// holders are no longer seated (their tickets are refused from now on),
// the offline ones lose their reserved seats at once (the next war's
// tickets need the room), and the lobby fill bots leave.
func (g *Game) endLobbyWar() {
	g.mu.Lock()
	g.endedWar = g.ticketWar
	for tok, st := range g.seats {
		if st.acct != "" && !st.online {
			delete(g.seats, tok)
		}
	}
	g.mu.Unlock()
	for _, e := range g.order {
		if e.offline && e.acct != "" {
			e.discAtMs = g.nowMs - g.reserveMs // expireSeats removes it (unless a rejoin claimed it)
		}
	}
	g.lobbyQueueSince = 0
	if g.onWarEnd != nil {
		g.onWarEnd()
	}
}

// endedLobbyWar is the newest lobby war that is over.
func (g *Game) endedLobbyWar() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.endedWar
}

// lobbyQueueMax is how long a lobby war may wait in Queue once its first
// ticket holder joined. The lobby replaces every missing ticket holder
// with a fill bot within about a ticket's TTL (60 s), so a war still
// short after this never starts: it is called off (war{queue,
// cancelled_short}, the clients go back to the lobby) instead of keeping
// its players waiting for ever.
const lobbyQueueMax = 120 * time.Second

// lobbyQueueWatch runs at the end of warStep: it calls a lobby war that has
// waited in Queue for lobbyQueueMaxMs off.
func (g *Game) lobbyQueueWatch(now int64) {
	w := g.lobby.war
	g.mu.Lock()
	pending := g.ticketWar > g.endedWar
	g.mu.Unlock()
	if w.Phase != war.Queue || !pending {
		g.lobbyQueueSince = 0
		return
	}
	if g.lobbyQueueSince == 0 {
		g.lobbyQueueSince = now
		return
	}
	if now-g.lobbyQueueSince < g.lobbyQueueMaxMs {
		return
	}
	log.Printf("lobby war %d: still short after %v in Queue; called off", g.ticketWar, time.Duration(g.lobbyQueueMaxMs)*time.Millisecond)
	w.Notice = war.NoticeCancelled
	g.endLobbyWar()
	g.broadcastWar()
}

// seated lists the accounts holding a seat of the current lobby war.
func (g *Game) seated() []string {
	g.mu.Lock()
	var out []string
	if g.ticketWar > g.endedWar {
		for _, st := range g.seats {
			if st.acct != "" && st.war == g.ticketWar {
				out = append(out, st.acct)
			}
		}
	}
	g.mu.Unlock()
	sort.Strings(out)
	return slices.Compact(out)
}

// lobbyResult is the result of the war that just ended, for the lobby.
func (g *Game) lobbyResult() *match.Result {
	w := g.lobby.war
	r := &match.Result{Winner: int(w.Result.Winner), Players: []match.PlayerResult{}}
	for _, e := range g.order {
		if e.isPlayer() {
			r.Players = append(r.Players, match.PlayerResult{Acct: e.acct, Team: int(e.actor.Team), Kills: e.kills, Deaths: e.deaths, Bot: e.bot,
				Builds: e.builds, Mined: e.mined, Damage: e.effort()})
		}
	}
	return r
}
