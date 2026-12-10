// Package econ is the war-crystal economy (GDD §4.1, §4.2, §7.2): mining,
// kill/death transfer, trade, the team warehouse, healing items with a
// per-war budget, and request_id idempotency.
//
// A Ledger is not safe for concurrent use; the game loop owns it and calls
// it from the tick goroutine only.
package econ

import (
	"errors"
	"fmt"
	"math"

	"ryoiki/data"
	"ryoiki/mapdata"
)

// Errors returned by Ledger operations (also stored for request_id replays).
var (
	ErrRequestID = errors.New("econ: empty request_id")
	ErrAmount    = errors.New("econ: bad amount")
	ErrDead      = errors.New("econ: not alive")
	ErrTeam      = errors.New("econ: different team")
	ErrTarget    = errors.New("econ: bad target")
	ErrRange     = errors.New("econ: out of range")
	ErrNotEnough = errors.New("econ: not enough crystals")
	ErrCap       = errors.New("econ: over the cap")
	ErrNoOffer   = errors.New("econ: no such trade offer")
	ErrCooldown  = errors.New("econ: warehouse withdraw cooldown")

	// Mining (MineResult.Reason).
	ErrStanding = errors.New("econ: not crouching")
	ErrMoving   = errors.New("econ: moving")
	ErrNoNode   = errors.New("econ: unknown crystal node")
	ErrDepleted = errors.New("econ: node depleted")
	ErrSelfCap  = errors.New("econ: too many held to mine")

	// Items.
	ErrItem     = errors.New("econ: unknown or disabled item")
	ErrBusy     = errors.New("econ: attacking or stunned")
	ErrStiff    = errors.New("econ: item use recovery")
	ErrBudget   = errors.New("econ: item budget exhausted")
	ErrSlotBusy = errors.New("econ: same-kind regen already running")
)

type Vec3 struct{ X, Y, Z float64 }

// Node is a crystal node. Y is the terrain height at (X, Z).
type Node struct {
	ID      string
	X, Y, Z float64
	Reserve int
}

// Player is the economy view of one player. The server keeps one per player
// for the whole war and syncs the "server sets" fields from combat.Actor
// every tick before calling into the Ledger; the "econ owns" fields are only
// written by the Ledger (the server reads Held for HUD/snapshots).
type Player struct {
	// Server sets (every tick).
	ID      uint32
	Team    int // 0 = A, 1 = B (index of the base)
	Alive   bool
	X, Y, Z float64 // feet position
	Crouch  bool
	Moving  bool // moved (or jumped/stepped) this tick
	Busy    bool // attacking (cast startup/active/recovery) or stunned

	// Econ owns.
	Held int // crystals carried

	MineNode   string // node of the running mining session
	MineMs     int    // mining progress toward Rules.MiningMs(Held)
	HealMs     int    // natural-regen progress toward heal_tick_ms
	MineLastMs int64  // nowMs of the last MineTick that progressed
	Mining     bool   // a mining session is running

	WithdrawReadyMs int64 // next warehouse withdraw allowed at nowMs >= this

	ItemSpent        int   // item budget used this war (never refunded)
	ItemLockUntilMs  int64 // item-use stiffness: no item until nowMs >= this
	HPRegen, PwRegen Regen

	owedHP, owedPw int // regen ticks settled inside UseItem, paid by the next ItemTick
}

// Ledger holds the shared economy state of one war: node reserves, the two
// team warehouses, pending trade offers and remembered request results.
type Ledger struct {
	r     *data.Rules
	cfg   *data.Config
	nodes map[string]*Node
	bases [2]Vec3
	// sheds: each team's warehouse building (SetWarehouses; ok false = none):
	// the warehouse is in reach near the base point or near the building
	sheds   [2]Vec3
	shedOK  [2]bool
	stock   [2]int
	offers  map[offerKey]offer
	pairs   map[[2]uint32]string // (from, to) -> reqID of the pending offer
	results map[uint32]*reqCache
	initial map[string]int // node reserves at the start of a war (Reset)
	window  int
	maxStep int64 // longest nowMs step between consecutive ticks
}

// New builds a ledger. bases[t] is team t's base (warehouse) position.
func New(r *data.Rules, nodes []Node, bases [2]Vec3) (*Ledger, error) {
	cfg := &r.Master().Config
	win := r.Master().Tuning.RequestIDWindow
	if win <= 0 || cfg.ServerTickHz <= 0 {
		return nil, fmt.Errorf("econ: request_id_window %d / server_tick_hz %d", win, cfg.ServerTickHz)
	}
	l := &Ledger{
		r: r, cfg: cfg, bases: bases,
		nodes:   map[string]*Node{},
		offers:  map[offerKey]offer{},
		pairs:   map[[2]uint32]string{},
		results: map[uint32]*reqCache{},
		initial: map[string]int{},
		window:  win,
		maxStep: int64((1000 + cfg.ServerTickHz - 1) / cfg.ServerTickHz),
	}
	for _, n := range nodes {
		if _, dup := l.nodes[n.ID]; dup || n.Reserve < 0 {
			return nil, fmt.Errorf("econ: bad node %q", n.ID)
		}
		c := n
		l.nodes[n.ID] = &c
		l.initial[n.ID] = n.Reserve
	}
	return l, nil
}

// FromMap builds a ledger from a loaded map; node and base heights are the
// terrain height at their (X, Z).
func FromMap(r *data.Rules, m *mapdata.Map) (*Ledger, error) {
	h := func(x, z float64) float64 { return float64(m.World.HeightAt(float32(x), float32(z))) }
	var nodes []Node
	for _, c := range m.Crystals {
		nodes = append(nodes, Node{ID: c.ID, X: c.X, Y: h(c.X, c.Z), Z: c.Z, Reserve: c.Reserve})
	}
	var bases [2]Vec3
	for t, b := range m.Bases {
		bases[t] = Vec3{b.X, h(b.X, b.Z), b.Z}
	}
	l, err := New(r, nodes, bases)
	if err != nil {
		return nil, err
	}
	for t := range m.Warehouses {
		if m.HasWarehouse(t) {
			w := m.Warehouses[t]
			l.SetWarehouse(t, Vec3{w.X, w.Y, w.Z})
		}
	}
	return l, nil
}

// SetWarehouse puts team's warehouse building at p (the ground under the
// storehouse's centre): from then on the warehouse is in reach within
// warehouse_range_m of the base point or of p.
func (l *Ledger) SetWarehouse(team int, p Vec3) {
	if team == 0 || team == 1 {
		l.sheds[team], l.shedOK[team] = p, true
	}
}

// AtWarehouse reports whether a body with its feet at (x, y, z) is in reach
// of team's warehouse (3D, warehouse_range_m): near the base point or near
// the warehouse building.
func (l *Ledger) AtWarehouse(team int, x, y, z float64) bool {
	if team < 0 || team > 1 {
		return false
	}
	r := float64(l.cfg.WarehouseRangeM)
	b := l.bases[team]
	if dist(x, y, z, b.X, b.Y, b.Z) <= r {
		return true
	}
	s := l.sheds[team]
	return l.shedOK[team] && dist(x, y, z, s.X, s.Y, s.Z) <= r
}

// NodeLeft returns a node's remaining reserve (0 if unknown).
func (l *Ledger) NodeLeft(id string) int {
	if n := l.nodes[id]; n != nil {
		return n.Reserve
	}
	return 0
}

// Depleted returns how many crystals have left the nodes since the last
// Reset (the sum over nodes of initial reserve minus reserve left). Mining is
// the only way crystals enter the economy during a war, so this is an
// independent count of everything mined (load test conservation check).
func (l *Ledger) Depleted() int {
	n := 0
	for id, nd := range l.nodes {
		n += l.initial[id] - nd.Reserve
	}
	return n
}

// Stock returns team t's warehouse stock.
func (l *Ledger) Stock(team int) int {
	if team < 0 || team > 1 {
		return 0
	}
	return l.stock[team]
}

// OnKill applies a death: the victim loses min(death_crystal_loss, Held),
// its item regens end without refund and its mining stops. A non-nil killer
// (other than the victim) gains kill_crystal_gain, capped at
// personal_crystal_cap (overflow is lost), even when the victim held 0.
// Lost crystals vanish. Pass killer == nil for a death without kill credit.
func (l *Ledger) OnKill(killer, victim *Player) {
	if victim != nil {
		victim.Held -= min(l.cfg.DeathCrystalLoss, victim.Held)
		l.StopRegens(victim)
		l.Interrupt(victim)
	}
	if killer != nil && killer != victim {
		killer.Held = min(l.cfg.PersonalCrystalCap, killer.Held+l.cfg.KillCrystalGain)
	}
}

// Leave removes a player who left the war: carried crystals vanish (they are
// not moved to the warehouse), effects end, pending offers from or to them
// are dropped and their remembered request results are forgotten.
func (l *Ledger) Leave(p *Player) {
	p.Held = 0
	l.StopRegens(p)
	l.Interrupt(p)
	for k, o := range l.offers {
		if k.from == p.ID || o.to == p.ID {
			l.dropOffer(k)
		}
	}
	delete(l.results, p.ID)
}

// Reset starts a new war: every node is back to its initial reserve, both
// warehouses are empty, pending offers are dropped and remembered request
// results are forgotten. Players are not touched (the server resets its
// Players at war start).
func (l *Ledger) Reset() {
	for id, n := range l.nodes {
		n.Reserve = l.initial[id]
	}
	l.stock = [2]int{}
	l.offers = map[offerKey]offer{}
	l.pairs = map[[2]uint32]string{}
	l.results = map[uint32]*reqCache{}
}

// Seen reports whether (playerID, reqID) already ran within the player's
// request window, i.e. whether Once would replay a stored result instead of
// running. The server uses it to act on a request's first execution only
// (e.g. notify a trade receiver once).
func (l *Ledger) Seen(playerID uint32, reqID string) bool {
	c := l.results[playerID]
	if c == nil {
		return false
	}
	_, ok := c.m[reqID]
	return ok
}

func dist(ax, ay, az, bx, by, bz float64) float64 {
	return math.Sqrt((ax-bx)*(ax-bx) + (ay-by)*(ay-by) + (az-bz)*(az-bz))
}

// Once runs fn for (playerID, reqID) unless that pair already ran within the
// last request_id_window requests of the player, in which case the stored
// result is returned and fn is not called. Results (nil or error) are
// stored either way. Task 11 (buildings) and Task 12 (summons) may share it
// so one request_id namespace covers every transaction of a player.
func (l *Ledger) Once(playerID uint32, reqID string, fn func() error) error {
	if reqID == "" {
		return ErrRequestID
	}
	c := l.results[playerID]
	if c == nil {
		c = &reqCache{m: map[string]error{}, ring: make([]string, l.window)}
		l.results[playerID] = c
	}
	if err, ok := c.m[reqID]; ok {
		return err
	}
	err := fn()
	if old := c.ring[c.next]; old != "" {
		delete(c.m, old)
	}
	c.ring[c.next] = reqID
	c.next = (c.next + 1) % len(c.ring)
	c.m[reqID] = err
	return err
}

type reqCache struct {
	m    map[string]error
	ring []string
	next int
}
