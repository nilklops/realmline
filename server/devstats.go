package main

import (
	"encoding/json"
	"maps"
	"net/http"
	"sort"
	"sync"
	"time"

	"ryoiki/war"
)

// Development-only statistics (server flag -dev-stats, default off): tick
// durations and a snapshot of the war and the economy, served as JSON at
// /debug/stats for cmd/loadtest. Without the flag Game.dev is nil, nothing
// is recorded and the route is not registered.
//
// The snapshot is taken by the tick goroutine at the end of a tick (after
// the econ and war messages of that tick were queued), so it is a
// consistent view of one tick; the HTTP goroutine only waits for it.

// econFlow counts every crystal that entered or left the players' hands
// and the warehouses since the war started (resetEconomy). Trades and
// warehouse transfers move crystals between them and are not flows. With
// no double acquisition:
//
//	Granted + Mined + KillGain − DeathLoss − LeaveLoss − Spent
//	  = Σ Held (every player, offline ones included) + both warehouses
//
// and Mined equals the nodes' depletion (econ.Ledger.Depleted).
type econFlow struct {
	Granted   int `json:"granted"`   // initial_crystals (dev bots: -dev-bot-crystals) handed out at the war start
	Mined     int `json:"mined"`     // Held gained by mining (MineTick)
	KillGain  int `json:"killGain"`  // kill bonuses actually added (after the personal cap)
	DeathLoss int `json:"deathLoss"` // crystals a victim lost
	LeaveLoss int `json:"leaveLoss"` // crystals that vanished when a reserve expired
	Spent     int `json:"spent"`     // building and summon costs paid
}

type devStats struct {
	mu   sync.Mutex
	durs []float32 // step() durations in ms, in order (≈ 1 MB per 70 h at 30 Hz)
	req  chan chan devSnapshot
}

func newDevStats() *devStats { return &devStats{req: make(chan chan devSnapshot, 16)} }

// EnableDevStats turns the statistics on (before Run).
func (g *Game) EnableDevStats() { g.dev = newDevStats() }

func (d *devStats) record(t time.Duration) {
	d.mu.Lock()
	d.durs = append(d.durs, float32(t.Seconds()*1000))
	d.mu.Unlock()
}

// serve answers pending snapshot requests (tick goroutine).
func (d *devStats) serve(g *Game) {
	for {
		select {
		case ch := <-d.req:
			ch <- g.devSnapshot()
		default:
			return
		}
	}
}

type devPlayer struct {
	ID      uint32 `json:"id"`
	Name    string `json:"name"`
	Team    int    `json:"team"`
	Held    int    `json:"held"`
	Budget  int    `json:"budget"`
	Offline bool   `json:"offline"`
	Mined   int    `json:"mined"`
	Kills   int    `json:"kills"`
	Assists int    `json:"assists"`
	Deaths  int    `json:"deaths"`
	Builds  int    `json:"builds"`
}

type devTicks struct {
	N      int     `json:"n"`
	P50    float64 `json:"p50Ms"`
	P95    float64 `json:"p95Ms"`
	P99    float64 `json:"p99Ms"`
	Max    float64 `json:"maxMs"`
	Over33 int     `json:"over33ms"` // ticks longer than one 30 Hz period
}

type devSnapshot struct {
	Tick      int64       `json:"tick"`
	NowMs     int64       `json:"nowMs"`
	Phase     string      `json:"phase"`
	LastWar   *warMsg     `json:"lastWar,omitempty"` // the last war message broadcast
	Players   []devPlayer `json:"players"`
	Warehouse [2]int      `json:"warehouse"`
	Flow      econFlow    `json:"flow"`
	Depleted  int         `json:"depleted"` // crystals gone from the nodes since the war start
	SumHeld   int         `json:"sumHeld"`
	// Balance = Granted + Mined + KillGain − DeathLoss − LeaveLoss − Spent
	// − (SumHeld + warehouses); 0 when no crystal was created or lost.
	Balance int          `json:"balance"`
	Ticks   devTicks     `json:"ticks"`
	Casts   int          `json:"casts"`
	Hits    int          `json:"hits"`
	Kills   int          `json:"kills"`
	Crafted craftedStats `json:"crafted"`
}

// craftedStats counts the crafted skills' accepted casts per skill and the
// cages raised (with their pillars) and run out (build.EvExpired; a cage
// whose pillars were all broken does not run out), since the server
// started (Game.stats, the crafting balance runs).
type craftedStats struct {
	Casts        map[string]int `json:"casts"`
	Cages        int            `json:"cages"`
	Pillars      int            `json:"pillars"`
	CagesExpired int            `json:"cagesExpired"`
}

func (g *Game) devSnapshot() devSnapshot {
	s := devSnapshot{Tick: g.tick, NowMs: g.nowMs, Players: []devPlayer{}, Flow: g.flow,
		Casts: g.stats.casts, Hits: g.stats.hits, Kills: g.stats.kills, Crafted: g.stats.crafted}
	s.Crafted.Casts = maps.Clone(g.stats.crafted.Casts) // the snapshot is read off the game goroutine
	if w := g.lobby.war; w != nil {
		s.Phase = w.Phase.String()
		if w.Phase != war.Queue || g.lobby.lastWar.T != "" {
			lw := g.lobby.lastWar
			s.LastWar = &lw
		}
	}
	if g.ledger != nil {
		s.Warehouse = [2]int{g.ledger.Stock(0), g.ledger.Stock(1)}
		s.Depleted = g.ledger.Depleted()
	}
	for _, e := range g.order {
		if e.econ == nil {
			continue
		}
		s.SumHeld += e.econ.Held
		s.Players = append(s.Players, devPlayer{ID: e.id, Name: e.name, Team: int(e.actor.Team), Held: e.econ.Held,
			Budget: max(0, g.rules.ItemBudget-e.econ.ItemSpent), Offline: e.offline,
			Mined: e.mined, Kills: e.kills, Assists: e.assists, Deaths: e.deaths, Builds: e.builds})
	}
	f := g.flow
	s.Balance = f.Granted + f.Mined + f.KillGain - f.DeathLoss - f.LeaveLoss - f.Spent - (s.SumHeld + s.Warehouse[0] + s.Warehouse[1])
	return s
}

// tickStats summarises the recorded tick durations.
func (d *devStats) tickStats() devTicks {
	d.mu.Lock()
	v := append([]float32(nil), d.durs...)
	d.mu.Unlock()
	t := devTicks{N: len(v)}
	if len(v) == 0 {
		return t
	}
	sort.Slice(v, func(i, j int) bool { return v[i] < v[j] })
	q := func(p float64) float64 { return float64(v[min(len(v)-1, int(p*float64(len(v))))]) }
	t.P50, t.P95, t.P99, t.Max = q(0.50), q(0.95), q(0.99), float64(v[len(v)-1])
	for _, x := range v {
		if x > 1000.0/30 {
			t.Over33++
		}
	}
	return t
}

// devStatsHandler serves /debug/stats (registered only with -dev-stats).
func devStatsHandler(g *Game) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ch := make(chan devSnapshot, 1)
		select {
		case g.dev.req <- ch:
		case <-time.After(2 * time.Second):
			http.Error(w, "busy", http.StatusServiceUnavailable)
			return
		}
		var s devSnapshot
		select {
		case s = <-ch:
		case <-time.After(2 * time.Second):
			http.Error(w, "game loop not running", http.StatusServiceUnavailable)
			return
		}
		s.Ticks = g.dev.tickStats()
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		json.NewEncoder(w).Encode(s)
	})
}
