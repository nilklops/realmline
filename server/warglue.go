package main

import (
	"cmp"
	"errors"
	"log"
	"math"
	"slices"
	"strconv"

	"ryoiki/build"
	"ryoiki/combat"
	"ryoiki/econ"
	"ryoiki/war"
)

// Economy and building glue (Task 12): econ.Ledger (Task 10) and
// build.Site (Task 11) driven from the game loop. Practice has neither.
//
// Per tick (see Game doc for the whole order):
//   - EvHit on a player: Ledger.Interrupt (mining stops on an accepted hit).
//   - EvKill of a player: Ledger.OnKill(killer, victim) — killer is the
//     credited player (a building or dummy gives no credit); a building
//     kill is not a player death (building actors are not entities).
//   - siteStep: Site.Tick after eng.Tick; EvDisplaced moves the sim body;
//     building/box changes mark the list and boxes messages.
//   - econStep: every player's econ.Player is synced from its actor in ID
//     order (Alive, feet, Crouch — false while offline —, Moving, Busy);
//     crouching players mine at the nearest node in range (MineTick; HealHP
//     to combat, capped); item regens (ItemTick) go to combat HP/Pw.
//   - runRequests: queued C->S requests in arrival order (summon and
//     unsummon: summon.go).
//   - sendEconAndBuildings: econ{held,budget,warehouse} to each player whose
//     values changed, nodes{left} to everyone when a node reserve changed
//     (and to each player that has not had it since joining), observeBuildings (seen.go) then each player's
//     building list (sendBuildings), boxes to everyone when they changed.

// nodePos is a crystal node with its ground point (as the Ledger has it).
type nodePos struct {
	id      string
	x, y, z float64
}

// request is one queued C->S command (session goroutine -> tick).
type request struct {
	c       *Client
	kind    string // build | trade | tradeAccept | tradeDecline | warehouse | item | summon | unsummon
	req     string
	typ     string
	x, z    float64
	rot     int
	peer    uint32 // trade: to; tradeAccept/tradeDecline: from (0 = latest offer with req)
	n       int
	deposit bool
	seq     uint32
	item    string // item: the item ID; summon: the summon ID
}

// --- messages ----------------------------------------------------------

// econMsg is S->C econ{held, budget, warehouse}: crystals carried, item
// budget left this war, the own team's warehouse stock.
type econMsg struct {
	T         string `json:"t"`
	Held      int    `json:"held"`
	Budget    int    `json:"budget"`
	Warehouse int    `json:"warehouse"`
}

// nodesMsg is S->C nodes{left}: every crystal node's remaining reserve by
// node ID (client presentation: cluster size, empty nodes).
type nodesMsg struct {
	T    string         `json:"t"`
	Left map[string]int `json:"left"`
}

// reqResultMsg answers build/trade/tradeAccept/warehouse/summon/unsummon
// (to the sender).
type reqResultMsg struct {
	T    string `json:"t"`
	Op   string `json:"op"`
	Req  string `json:"req"`
	OK   bool   `json:"ok"`
	Code string `json:"code,omitempty"`
	ID   uint32 `json:"id,omitempty"` // build: the building ID
}

type tradeOfferMsg struct {
	T    string `json:"t"`
	Req  string `json:"req"`
	From uint32 `json:"from"`
	N    int    `json:"n"`
}

type tradeAnswerMsg struct {
	T    string `json:"t"`
	Req  string `json:"req"`
	To   uint32 `json:"to"`
	OK   bool   `json:"ok"`
	Code string `json:"code,omitempty"`
}

type itemResultMsg struct {
	T           string `json:"t"`
	Seq         uint32 `json:"seq"`
	ID          string `json:"id"`
	OK          bool   `json:"ok"`
	Code        string `json:"code,omitempty"`
	LockUntilMs int64  `json:"lockUntilMs,omitempty"`
}

// boxJSON carries a sim.Box. The float32 coordinates are written as the
// float64 of the same value, so a JSON number parsed as a double (the
// browser) is exactly that float32 (Math.fround is the identity on it).
type boxJSON struct {
	Min [3]float64 `json:"min"`
	Max [3]float64 `json:"max"`
	ID  uint32     `json:"id"`
}

// boxesMsg is S->C boxes{boxes[]}: exactly World.Boxes (props then
// completed buildings, same order, float32-exact values). With keep > 0
// (M11: the war maps' dressing makes the prop list long, and it never
// changes in a game) the recipient keeps the first keep boxes it already
// has and boxes[] replace the rest. A join or reconnect gets the whole list
// (keep 0) before any broadcast of the same tick.
type boxesMsg struct {
	T     string    `json:"t"`
	Keep  int       `json:"keep,omitempty"`
	Boxes []boxJSON `json:"boxes"`
}

type buildingJSON struct {
	ID       uint32  `json:"id"`
	Type     string  `json:"type"`
	Team     int     `json:"team"`
	HP       int     `json:"hp"`
	MaxHP    int     `json:"maxHp"`
	X        float64 `json:"x"`
	Y        float64 `json:"y"`
	Z        float64 `json:"z"`
	Rot      int     `json:"rot"`
	Done     bool    `json:"done"`
	DoneAtMs int64   `json:"doneAtMs"`
	Owner    uint32  `json:"owner"`
	SeenAtMs int64   `json:"seenAtMs,omitempty"` // enemy: when the recipient's team last observed it (0 = never)
}

type buildingsMsg struct {
	T    string         `json:"t"`
	List []buildingJSON `json:"list"`
}

type towerShotMsg struct {
	T      string `json:"t"`
	ID     uint32 `json:"id"`
	Dst    uint32 `json:"dst"`
	Amount int64  `json:"amount"`
	Hit    bool   `json:"hit"`
}

func (g *Game) boxesMsg() boxesMsg { return g.boxesFrom(0) }

// boxesDelta is the boxes message after the map's props (they never change).
func (g *Game) boxesDelta() boxesMsg { return g.boxesFrom(min(len(g.mp.Props), len(g.mp.World.Boxes))) }

func (g *Game) boxesFrom(keep int) boxesMsg {
	bs := g.mp.World.Boxes[keep:]
	m := boxesMsg{T: "boxes", Keep: keep, Boxes: make([]boxJSON, len(bs))}
	for i, b := range bs {
		m.Boxes[i] = boxJSON{ID: b.ID}
		for k := 0; k < 3; k++ {
			m.Boxes[i].Min[k], m.Boxes[i].Max[k] = float64(b.Min[k]), float64(b.Max[k])
		}
	}
	return m
}

// buildingsMsg is the building list as recipient v may see it (seen.go):
// its own side's buildings and the neutral cage pillars live, every completed enemy building with its
// team's remembered HP and SeenAtMs (never observed: MaxHP, no SeenAtMs),
// and the enemy constructions its team remembers. Sorted by ID. v nil =
// all, live. It depends only on v's team (buildingsFor).
func (g *Game) buildingsMsg(v *entity) buildingsMsg {
	if v == nil {
		m := buildingsMsg{T: "buildings", List: []buildingJSON{}}
		for _, b := range g.site.BuildingsView() {
			m.List = append(m.List, buildingJSONOf(b))
		}
		return m
	}
	return buildingsMsg{T: "buildings", List: g.buildingsFor(v.actor.Team, nil)}
}

// buildingsFor appends team's building list (buildingsMsg) to list (nil:
// a new, non-nil list) and returns it.
func (g *Game) buildingsFor(team uint8, list []buildingJSON) []buildingJSON {
	if list == nil {
		list = []buildingJSON{}
	}
	mem := g.seen[team]
	listedSite := 0 // enemy buildings listed from the site (all done: never also in mem below)
	for _, b := range g.site.BuildingsView() {
		switch {
		case b.Team == int(team) || b.Team == int(combat.TeamNeutral): // own and neutral (cage pillars): live
			list = append(list, buildingJSONOf(b))
		case b.Done:
			j := buildingJSONOf(b)
			j.HP, j.SeenAtMs = b.MaxHP, 0
			if s := mem[b.ID]; s != nil && s.B.Done {
				j.HP, j.SeenAtMs = s.B.HP, s.B.SeenAtMs
			}
			list = append(list, j)
			listedSite++
		}
	}
	// remembered constructions: a mem entry is an enemy building, listed
	// above only when it is a done one on the site (then the entry is
	// skipped here); a !Done entry whose building is done now is listed
	// from the site, one whose building is still under construction or
	// gone is listed from memory
	for id, s := range mem {
		if s.B.Done {
			continue
		}
		if listedSite > 0 {
			if b := g.site.Building(id); b != nil && b.Done && b.Team != int(team) && b.Team != int(combat.TeamNeutral) {
				continue
			}
		}
		list = append(list, s.B)
	}
	slices.SortFunc(list, func(a, b buildingJSON) int { return cmp.Compare(a.ID, b.ID) })
	return list
}

// bldTeam is one team's building list of this tick (sendBuildings): its
// structure and value signatures and, once a member needs it, its JSON.
type bldTeam struct {
	list     []buildingJSON // reused
	sig, val string
	sb, vb   []byte      // reused signature buffers
	js       []byte      // this call's marshalled message (nil: not yet)
	bin      bldBinCache // this call's binary payloads (wirebin.go)
	gen      int64       // the sendBuildings call sig/val/list are of
}

// sendBuildings sends each online player its building list (join/rejoin:
// always). A change of the structure (IDs and completion) is sent at once;
// a change of the values only (remembered HP and SeenAtMs/5000 of enemy
// entries, live HP of own ones) at most every buildingsValueEveryMs, so a
// fight at a building does not resend the list every tick. The list
// depends only on the team: it is built, signed and marshalled once per
// team and tick, and only for teams with a member to compare it against.
func (g *Game) sendBuildings() {
	g.bldGen++
	for _, e := range g.order {
		if !e.online() {
			continue
		}
		t := g.bldTeamOf(e.actor.Team)
		structural := !e.bldOK || t.sig != e.bldSig
		if structural || (t.val != e.bldVal && g.nowMs-e.bldAtMs >= buildingsValueEveryMs) {
			full := !e.bldOK
			e.bldSig, e.bldVal, e.bldAtMs, e.bldOK = t.sig, t.val, g.nowMs, true
			g.sendPayload(e, g.buildingsPayload(e, t.list, full, t.json, &t.bin))
		}
	}
}

// json is t's JSON message (marshalled on first use).
func (t *bldTeam) json() []byte {
	if t.js == nil {
		t.js = mustJSON(buildingsMsg{T: "buildings", List: t.list})
	}
	return t.js
}

// bldTeamOf is team's building list of this sendBuildings call (built on
// first use).
func (g *Game) bldTeamOf(team uint8) *bldTeam {
	if g.bldTeams == nil {
		g.bldTeams = map[uint8]*bldTeam{}
	}
	t := g.bldTeams[team]
	if t == nil {
		t = &bldTeam{}
		g.bldTeams[team] = t
	}
	if t.gen == g.bldGen {
		return t
	}
	t.gen, t.js, t.bin = g.bldGen, nil, bldBinCache{}
	// the previous tick's js may still be queued for a recipient: a new
	// backing array, never the old one (bldW also keeps it as a binary
	// session's last list: wirebin.go)
	t.list = g.buildingsFor(team, make([]buildingJSON, 0, len(t.list)))
	t.sb, t.vb = t.sb[:0], t.vb[:0]
	for _, b := range t.list {
		t.sb = strconv.AppendUint(t.sb, uint64(b.ID), 10)
		t.sb = append(t.sb, ':')
		t.sb = strconv.AppendBool(t.sb, b.Done)
		t.sb = append(t.sb, ',')
		t.vb = strconv.AppendUint(t.vb, uint64(b.ID), 10)
		t.vb = append(t.vb, ':')
		t.vb = strconv.AppendInt(t.vb, int64(b.HP), 10)
		t.vb = append(t.vb, ':')
		t.vb = strconv.AppendInt(t.vb, b.SeenAtMs/buildingsValueEveryMs, 10)
		t.vb = append(t.vb, ',')
	}
	if string(t.sb) != t.sig { // unchanged: keep the old string (no allocation)
		t.sig = string(t.sb)
	}
	if string(t.vb) != t.val {
		t.val = string(t.vb)
	}
	return t
}

// buildingsValueEveryMs is the shortest gap between two building lists
// that differ only in values (HP, SeenAtMs), and the SeenAtMs granularity
// of that comparison.
const buildingsValueEveryMs = 5000

// errCode maps econ/build errors to wire codes.
func errCode(err error) string {
	codes := []struct {
		err  error
		code string
	}{
		{econ.ErrRequestID, "request_id"}, {econ.ErrAmount, "amount"}, {econ.ErrDead, "dead"},
		{econ.ErrTeam, "team"}, {econ.ErrTarget, "target"}, {econ.ErrRange, "range"},
		{econ.ErrNotEnough, "not_enough"}, {econ.ErrCap, "cap"}, {econ.ErrNoOffer, "no_offer"},
		{econ.ErrCooldown, "cooldown"}, {econ.ErrItem, "item"}, {econ.ErrBusy, "busy"},
		{econ.ErrStiff, "stiff"}, {econ.ErrBudget, "budget"}, {econ.ErrSlotBusy, "slot_busy"},
		{build.ErrRange, "range"}, {build.ErrMask, "mask"}, {build.ErrSlope, "slope"},
		{build.ErrOccupied, "occupied"}, {build.ErrCap, "cap"}, {build.ErrRule, "rule"},
		{build.ErrFunds, "funds"}, {build.ErrPerPlayer, "per_player"}, {build.ErrPhase, "phase"},
		{build.ErrDead, "dead"}, {errNoWar, "phase"},
		{errSumType, "type"}, {errSumPhase, "phase"}, {errSumDead, "dead"},
		{errSummoned, "summoned"}, {errSumStealth, "stealth"}, {errSumBusy, "busy"},
		{errSumFacility, "facility"}, {errSumPlace, "place"}, {errSumCap, "cap"},
		{errSumFunds, "funds"}, {errNotSummoned, "not_summoned"}, {errSumBlocked, "summoned"},
	}
	for _, c := range codes {
		if errors.Is(err, c.err) {
			return c.code
		}
	}
	return "error"
}

var errNoWar = errors.New("no war economy (practice)")

// sendNodes broadcasts nodes{left} when a reserve differs from the last
// one sent, else sends it to each online player that has not had it.
func (g *Game) sendNodes() {
	changed := len(g.nodesSent) != len(g.nodes)
	if changed {
		g.nodesSent = make([]int, len(g.nodes))
	}
	for i, n := range g.nodes {
		if l := g.ledger.NodeLeft(n.id); changed || l != g.nodesSent[i] {
			g.nodesSent[i], changed = l, true
		}
	}
	var m *nodesMsg
	msg := func() *nodesMsg {
		if m == nil {
			m = &nodesMsg{T: "nodes", Left: make(map[string]int, len(g.nodes))}
			for i, n := range g.nodes {
				m.Left[n.id] = g.nodesSent[i]
			}
		}
		return m
	}
	if changed {
		g.broadcast(msg())
	}
	for _, e := range g.order {
		if e.econ == nil || !e.online() {
			continue
		}
		if !changed && !e.nodesOK {
			g.send(e, msg())
		}
		e.nodesOK = true
	}
}

// --- setup ---------------------------------------------------------------

// initEconomy builds the ledger and the building site (initLobby).
func (g *Game) initEconomy(w *war.War) {
	l, err := econ.FromMap(g.rules, g.mp)
	if err != nil {
		panic("NewGame: econ: " + err.Error())
	}
	s, err := build.NewSite(g.rules, g.mp, w, g.eng, l)
	if err != nil {
		panic("NewGame: build: " + err.Error())
	}
	g.ledger, g.site = l, s
	g.nodes = g.nodes[:0]
	for _, c := range g.mp.Crystals {
		g.nodes = append(g.nodes, nodePos{c.ID, c.X, float64(g.mp.World.HeightAt(float32(c.X), float32(c.Z))), c.Z})
	}
	for _, e := range g.order {
		g.attachEcon(e)
	}
}

// attachEcon gives a player entity its econ.Player (kept for its whole
// life, across reconnects).
func (g *Game) attachEcon(e *entity) {
	if g.ledger == nil || !e.isPlayer() || e.econ != nil {
		return
	}
	e.econ = &econ.Player{ID: e.id, Team: int(e.actor.Team)}
	g.syncEcon(e)
}

// resetEconomy is the war start: node reserves and warehouses back to the
// start, every player holds initial_crystals with the full item budget.
func (g *Game) resetEconomy() {
	if g.ledger == nil {
		return
	}
	g.ledger.Reset()
	g.flow = econFlow{}
	for _, e := range g.order {
		if e.econ != nil {
			held := g.rules.Mode.InitialCrystals
			if e.bot && g.devBotCrystals > 0 {
				held = min(g.devBotCrystals, g.m.Config.PersonalCrystalCap)
			}
			g.flow.Granted += held
			*e.econ = econ.Player{ID: e.id, Team: int(e.actor.Team), Held: held}
			g.syncEcon(e)
		}
	}
}

// --- per tick ----------------------------------------------------------------

// playerDied applies a death to the economy: victim loses crystals, the
// credited enemy player (if any) gains them.
func (g *Game) playerDied(victim *entity, src uint32) {
	if victim.econ == nil || g.ledger == nil || g.lobby.war == nil || g.lobby.war.Phase != war.Active {
		return // crystals and kill stats move only while the war is Active
	}
	var killer *econ.Player
	if k := g.ents[src]; k != nil && k != victim && k.econ != nil && k.actor.Team != victim.actor.Team {
		killer = k.econ
		k.kills++
	}
	vh := victim.econ.Held
	kh := 0
	if killer != nil {
		kh = killer.Held
	}
	g.ledger.OnKill(killer, victim.econ)
	g.flow.DeathLoss += vh - victim.econ.Held
	if killer != nil {
		g.flow.KillGain += killer.Held - kh
	}
}

func (g *Game) siteStep(now int64) {
	if g.site == nil {
		return
	}
	for _, ev := range g.site.Tick(now) {
		switch ev.Kind {
		case build.EvBoxesChanged:
			g.boxDirty = true
		case build.EvDestroyed:
			// summons made at this facility end on the spot (base summons,
			// Facility 0, are unaffected); a wind-up still running does not
			// restore a second time (endSummon is a no-op once restored)
			for _, e := range g.order {
				if e.summon != nil && e.summon.Facility != 0 && e.summon.Facility == ev.Building {
					g.endSummon(now, e, nil)
				}
			}
		case build.EvPlaced:
			if e := g.ents[ev.Src]; e != nil {
				e.builds++
			}
		case build.EvDisplaced:
			if e := g.ents[ev.Dst]; e != nil {
				e.body.X, e.body.Y, e.body.Z = float32(ev.Pos[0]), float32(ev.Pos[1]), float32(ev.Pos[2])
				e.body.VY = 0
				e.body.OnGround = true
				g.syncActor(e)
			}
		case build.EvExpired:
			g.stats.crafted.CagesExpired++
			if g.dev != nil {
				log.Printf("dev stats: cage of team %d at (%.1f, %.1f) expired", ev.Team, ev.Pos[0], ev.Pos[2])
			}
			g.cageEndSlow(now, ev)
		case build.EvTowerShot:
			g.noteTowerShot(ev, now)
			g.broadcastAbout(towerShotMsg{T: "towerShot", ID: ev.Building, Dst: ev.Dst, Amount: ev.Amount, Hit: ev.Hit}, g.actorPt(ev.Building), g.actorPt(ev.Dst))
		}
	}
}

// cageEndSlow: a cage that ran its full time (build.EvExpired) leaves
// every living enemy of the caster's team (players, bots, summons) within
// ring_radius_m (horizontal) of its centre with the cage's end status.
func (g *Game) cageEndSlow(now int64, ev build.Event) {
	cg := g.m.Crafting.Cage
	if ev.Team < 0 {
		return
	}
	r2 := cg.RingRadiusM * cg.RingRadiusM
	for _, e := range g.order {
		a := e.actor
		if a.Dead || int(a.Team) == ev.Team || a.Team == combat.TeamNeutral {
			continue
		}
		if dx, dz := a.X-ev.Pos[0], a.Z-ev.Pos[2]; dx*dx+dz*dz <= r2 {
			g.eng.ApplyStatus(now, a, cg.EndStatus, cg.EndMagnitude)
		}
	}
}

// busy: attacking (startup/active/recovery), stunned (hitstun, stun,
// down) or in the unsummon wind-up — items are refused then (GDD §7.2).
func busy(s combat.State) bool {
	return s.Attacking() || s == combat.Hitstun || s == combat.Stun || s == combat.Down || s == combat.Unsummon
}

// itemLocked: within item_use_recovery_ms of an item use.
func (g *Game) itemLocked(e *entity, now int64) bool {
	return e.econ != nil && now < e.econ.ItemLockUntilMs
}

func (g *Game) syncEcon(e *entity) {
	p, a := e.econ, e.actor
	p.Alive = !a.Dead
	p.X, p.Y, p.Z = a.X, a.Y, a.Z
	p.Crouch = a.Crouch && !e.offline && e.summon == nil // offline characters and summons do not mine
	p.Moving = e.body.X != e.px || e.body.Y != e.py || e.body.Z != e.pz || e.body.Stepping() || !e.body.OnGround
	p.Busy = busy(a.State)
}

func (g *Game) econStep(now int64) {
	if g.ledger == nil {
		return
	}
	r2 := float64(g.m.Config.MiningRangeM)
	r2 *= r2
	for _, e := range g.order { // ascending ID
		p := e.econ
		if p == nil {
			continue
		}
		g.syncEcon(e)
		a := e.actor
		if p.Crouch && p.Alive {
			best, node := math.Inf(1), ""
			for _, n := range g.nodes {
				dx, dy, dz := p.X-n.x, p.Y-n.y, p.Z-n.z
				if d := dx*dx + dy*dy + dz*dz; d <= r2 && d < best {
					best, node = d, n.id
				}
			}
			if node != "" {
				held := p.Held
				res := g.ledger.MineTick(now, p, node)
				if p.Mining {
					g.eng.BreakStealth(now, a) // every tick: hiding mid-mine ends too
				}
				g.flow.Mined += p.Held - held
				if res.Mined {
					e.mined++
				}
				if res.HealHP > 0 {
					a.HP = min(a.MaxHP, a.HP+res.HealHP)
				}
			} else if p.Mining {
				g.ledger.Interrupt(p)
			}
		} else if p.Mining {
			g.ledger.Interrupt(p)
		}
		if hp, pw := g.ledger.ItemTick(now, p); !a.Dead {
			a.HP = min(a.MaxHP, a.HP+hp)
			a.Pw = min(a.MaxPw, a.Pw+pw)
		}
	}
}

// Request queues a C->S economy/building command (session goroutine);
// it runs on the next tick. Beyond tuning requests_per_tick_max per client
// per tick a request is not queued but answered right away with code
// "busy" (the client's Queue is safe to use from any goroutine).
func (g *Game) Request(r request) {
	g.mu.Lock()
	n := 0
	for i := range g.reqs {
		if g.reqs[i].c == r.c {
			n++
		}
	}
	ok := n < g.m.Tuning.RequestsPerTickMax
	if ok {
		g.reqs = append(g.reqs, r)
	}
	g.mu.Unlock()
	if !ok {
		r.c.SendJSON(busyReply(&r))
	}
}

// busyReply answers a request that was not run.
func busyReply(r *request) any {
	if r.kind == "item" {
		return itemResultMsg{T: "itemResult", Seq: r.seq, ID: r.item, Code: "busy"}
	}
	return reqResultMsg{T: "reqResult", Op: r.kind, Req: r.req, Code: "busy"}
}

func (g *Game) runRequests(now int64) {
	g.mu.Lock()
	reqs := g.reqs
	g.reqs = nil
	g.mu.Unlock()
	for i := range reqs {
		r := &reqs[i]
		e := g.ents[r.c.ID]
		if e == nil || e.c != r.c || e.offline {
			// a session that is no longer (or not yet) bound to the
			// character: tell it the request did not run
			g.sendJSON(r.c, mustJSON(busyReply(r)))
			continue
		}
		g.runRequest(e, r, now)
	}
}

func (g *Game) runRequest(e *entity, r *request, now int64) {
	l := g.ledger
	answer := func(op string, err error, id uint32) {
		m := reqResultMsg{T: "reqResult", Op: op, Req: r.req, OK: err == nil, ID: id}
		if err != nil {
			m.Code = errCode(err)
		}
		g.send(e, m)
	}
	if l == nil || e.econ == nil {
		if r.kind == "item" {
			g.send(e, itemResultMsg{T: "itemResult", Seq: r.seq, ID: r.item, Code: errCode(errNoWar)})
		} else {
			answer(r.kind, errNoWar, 0)
		}
		return
	}
	p := e.econ
	switch r.kind {
	case "build":
		if !g.summonAllows(e, true) {
			answer("build", errSumBlocked, 0)
			return
		}
		held := p.Held
		first := !g.site.Seen(p, r.req)
		b, err := g.site.Place(now, r.req, p, r.typ, r.x, r.z, r.rot)
		g.flow.Spent += held - p.Held
		var id uint32
		if err == nil {
			id = b.ID
			g.tutBuilt(e, r.typ)
			if first {
				g.eng.BreakStealth(now, e.actor)
			}
			g.horseOff(e, now, "action") // building gets off the horse (M14)
		}
		answer("build", err, id)
	case "trade":
		if !g.summonAllows(e, false) {
			answer("trade", errSumBlocked, 0)
			return
		}
		to := g.ents[r.peer]
		if to == nil || to.econ == nil {
			answer("trade", econ.ErrTarget, 0)
			return
		}
		first := !l.Seen(p.ID, r.req)
		err := l.Trade(r.req, p, to.econ, r.n)
		answer("trade", err, 0)
		if err == nil && first { // a replayed request does not notify or break stealth again
			g.eng.BreakStealth(now, e.actor)
			g.send(to, tradeOfferMsg{T: "tradeOffer", Req: r.req, From: e.id, N: r.n})
		}
	case "tradeAccept", "tradeDecline":
		from := r.peer
		if from == 0 { // the pending offer with this req (lowest sender ID if several)
			for _, o := range l.OffersTo(e.id) {
				if o.Req == r.req {
					from = o.From
					break
				}
			}
		}
		src := g.ents[from]
		if src == nil || src.econ == nil {
			answer(r.kind, econ.ErrNoOffer, 0)
			return
		}
		if r.kind == "tradeAccept" && !g.summonAllows(e, false) {
			answer("tradeAccept", errSumBlocked, 0) // the offer stays pending
			return
		}
		if r.kind == "tradeDecline" {
			// only a real pending offer is answered (no forged declines)
			if l.Decline(r.req, src.econ, p) {
				g.send(src, tradeAnswerMsg{T: "tradeAnswer", Req: r.req, To: e.id, Code: "declined"})
			}
			return
		}
		first := !l.Seen(p.ID, econ.AcceptKey(from, r.req))
		err := l.Accept(r.req, src.econ, p)
		answer("tradeAccept", err, 0)
		if first && err == nil {
			g.eng.BreakStealth(now, e.actor)
		}
		if first {
			m := tradeAnswerMsg{T: "tradeAnswer", Req: r.req, To: e.id, OK: err == nil}
			if err != nil {
				m.Code = errCode(err)
			}
			g.send(src, m)
		}
	case "warehouse":
		if !g.summonAllows(e, false) {
			answer("warehouse", errSumBlocked, 0)
			return
		}
		first := !l.Seen(p.ID, r.req)
		err := l.Warehouse(r.req, p, r.n, r.deposit, now)
		answer("warehouse", err, 0)
		if first && err == nil {
			g.eng.BreakStealth(now, e.actor)
		}
	case "item":
		if e.haveItemSeq && r.seq <= e.lastItemSeq {
			return // duplicate or old (GDD §10: UseItem is idempotent by seq)
		}
		e.haveItemSeq, e.lastItemSeq = true, r.seq
		if e.summon != nil { // a summon's body is not healed by items
			g.send(e, itemResultMsg{T: "itemResult", Seq: r.seq, ID: r.item, Code: errCode(errSumBlocked)})
			return
		}
		eff, err := l.UseItem(now, p, r.item)
		m := itemResultMsg{T: "itemResult", Seq: r.seq, ID: r.item, OK: err == nil}
		if err != nil {
			m.Code = errCode(err)
		} else {
			g.tutItem(e)
			m.LockUntilMs = eff.LockUntilMs
			g.horseOff(e, now, "action") // using an item gets off the horse (M14)
			a := e.actor
			if eff.Resource == "HP" {
				a.HP = min(a.MaxHP, a.HP+eff.Instant)
			} else {
				a.Pw = min(a.MaxPw, a.Pw+eff.Instant)
			}
		}
		g.send(e, m)
	case "summon", "unsummon":
		// one request_id namespace with trade/warehouse: a replayed req
		// returns the stored result (an error too) and does nothing
		err := l.Once(p.ID, r.req, func() error {
			if r.kind == "summon" {
				return g.summon(now, e, r.item)
			}
			return g.unsummon(now, e)
		})
		answer(r.kind, err, 0)
	}
}

// sendEconAndBuildings sends the per-player econ messages that changed and
// the building list and boxes if they changed this tick.
func (g *Game) sendEconAndBuildings() {
	if g.site != nil {
		g.observeBuildings()
		g.sendBuildings()
	}
	if g.boxDirty {
		g.broadcast(g.boxesDelta())
	}
	g.boxDirty = false
	if g.ledger == nil {
		return
	}
	g.sendNodes()
	for _, e := range g.order {
		if e.econ == nil || !e.online() {
			continue
		}
		m := econMsg{T: "econ", Held: e.econ.Held, Budget: max(0, g.rules.ItemBudget-e.econ.ItemSpent), Warehouse: g.ledger.Stock(int(e.actor.Team))}
		if !e.econOK || m != e.econSent {
			e.econSent, e.econOK = m, true
			g.send(e, m)
		}
	}
}
