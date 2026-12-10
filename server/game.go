package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"maps"
	"math"
	"slices"
	"sort"
	"sync"
	"time"

	"ryoiki/build"
	"ryoiki/combat"
	"ryoiki/data"
	"ryoiki/econ"
	"ryoiki/mapdata"
	"ryoiki/match"
	"ryoiki/sim"
	"ryoiki/war"
)

// Game is the authoritative simulation: one goroutine (Run) owns everything
// below mu; sessions hand clients over through AddClient/RemoveClient.
//
// One tick (step), in this order:
//  1. tick++, nowMs = tick*1000/hz; pending joins (new players and rejoins
//     by token) and leaves (the character stays on the field, offline) are
//     applied; offline characters whose reconnect reserve ran out are
//     removed (reconnect.go).
//  2. Every body is copied into its combat actor (position, StepMs, Crouch),
//     then eng.Tick(nowMs) runs everything due (hits, state ends, regen,
//     projectiles).
//  3. Tick events are turned into JSON messages; EvMove (dash) moves the
//     sim body; EvKill starts the respawn timer and feeds the war gauge and
//     the economy (player deaths only; warglue.go) and ends a summon;
//     EvUnsummoned restores the infantry form (summon.go); EvSpawn raises
//     the cage's pillars (build.Site.SpawnCage); an accepted hit
//     interrupts mining. Due respawns run.
//     Then the building site ticks (build.Site.Tick, after eng.Tick so this
//     tick's building kills are seen): destruction, completion (boxes,
//     territory, displaced bodies), guard tower shots.
//  4. Practice dummies act.
//  5. For each client in ascending ID order, the new input records (Seq >
//     the last applied Seq, each once, in Seq order) are applied: sim.Step
//     with the combat Mods, then a BtnCast rising edge casts the record's
//     slot, and a held BtnCast casts it again once the actor is free
//     (holdcast.go). One record per tick is consumed in steady state; a short
//     backlog is caught up through a credit of at most tuning
//     input_catchup_max records per tick. Whatever is still queued beyond
//     tuning input_backlog_max after that is dropped, oldest first (see
//     applyInputs), so server-side input latency stays bounded.
//  6. Bodies are copied into actors again (for the next tick's targeting),
//     then the economy view of every player is synced from its actor in ID
//     order and mining and item regen advance (warglue.go).
//     Then queued C->S requests (build, trade, tradeAccept, tradeDecline,
//     warehouse, item, summon, unsummon) run in arrival order (warglue.go).
//  7. The war layer (lobby.go): head count, War.Tick (this tick's deaths
//     and territory damage, aggregated), phase-change effects, war and
//     territory messages.
//  8. Per-player econ messages (on change), the building list and boxes
//     (on change), the team radar lists (near_radar_hz partials, a full
//     list every round(hz/radar_far_hz) ticks; radar.go), snapshots
//     (replicate.go), then this tick's JSON
//     messages; events about enemies beyond tuning enemy_visible_m are not
//     sent to that recipient (see flush).
//
// Queued loadout changes (Preparation) are applied right after the joins
// and leaves of step 1.
type Game struct {
	// HoldSeats (server -hold-seats, battle rooms): a lobby ticket holder's
	// seat is held for the whole war, not for the reconnect reserve, and a
	// fresh ticket of its account takes it back (reconnect.go).
	HoldSeats bool

	m      *data.Master
	rules  *data.Rules
	mp     *mapdata.Map
	params *sim.Params
	eng    *combat.Engine
	hz     int64

	tick  int64
	nowMs int64

	// evTap (measurement tests only, nil otherwise) sees every tick's
	// combat events before handleEvents.
	evTap func(now int64, evs []combat.Event)

	mu     sync.Mutex
	joins  []*Client
	leaves []*Client

	ents  map[uint32]*entity
	order []*entity // ascending ID
	// spawnSeq counts each team's spawns on a map with spawn gates (spawnPoint)
	spawnSeq [2]uint32

	// MapID names the map directory served at /maps/<MapID>/ (set by main).
	MapID string

	practice    bool
	nextDummyID uint32

	statusIDs []string // sorted master status IDs: bit k of statusBits
	statusBit map[string]uint32
	simTuning string
	simConfig string

	bcast     []outMsg             // this tick's JSON for everyone (maybe culled per recipient)
	direct    map[*entity][][]byte // this tick's JSON for one client
	flushCS   [2]teamSight         // each team's radar and sources during flush (secret points)
	flushOK   [2]bool
	obsSight  teamSight        // observeBuildings' sight (reused)
	radarCS   []radarCircle    // sendRadar's circles (reused)
	radarList []radarEntryJSON // sendRadar's list (reused)

	// economy and buildings (warglue.go); nil in practice
	ledger    *econ.Ledger
	site      *build.Site
	nodes     []nodePos
	nodesSent []int                       // node reserves last sent in nodes{left} (by g.nodes index)
	boxDirty  bool                        // World.Boxes changed this tick
	seen      [2]map[uint32]*seenBuilding // per team: last observed enemy buildings (seen.go)
	bldTeams  map[uint8]*bldTeam          // per team: the building list of the last sendBuildings call
	bldGen    int64                       // sendBuildings calls
	reserveMs int64
	// stand-in bots (standin.go): standIn starts one for a seat (nil: none,
	// set by main with the fill bots); standGraceMs: config seat_bot_grace_sec
	standIn      func(team int, style, token string)
	standGraceMs int64

	// under mu: reconnect seats by token (reconnect.go), queued requests
	seats     map[string]*seat
	pastTeams map[string]int // token -> team of an expired seat in this war (team lock)
	reqs      []request
	radioQ    []radioReq     // team radio lines (radio.go)
	ticketWar int            // the newest lobby war a ticket joined (seat.war); lobbylink.go
	endedWar  int            // the newest lobby war that is over (back in Queue); its tickets are refused
	leftWars  map[string]int // acct -> the lobby war it left for good (standin.go): its tickets are refused

	// game goroutine only: when the current lobby war's Queue began
	// (lobbyQueueWatch); 0 = not waiting
	lobbyQueueSince int64
	lobbyQueueMaxMs int64

	// lobby link (lobbylink.go): reports to the lobby; nil without -lobby-url
	link       *lobbyLink
	linkResult *match.Result // this Resolution's result (fixed when it starts)
	// onWarEnd runs (on the game goroutine, must not block) when a war
	// goes from Resolution back to Queue: the lobby fill bots leave.
	onWarEnd func()

	inBuf []sim.InputRec
	snap  []candidate
	repl  replState // replicate's per-tick working set
	// entity slots (replicate.go sentRec): slots in use or freed so far,
	// and the freed ones
	slots     int
	freeSlots []int
	snapW     snapWire // snapshot encoders per session (snapenc.go)
	bldW      bldWire  // binary building lists last sent (wirebin.go)
	terrW     terrWire // the territory rows last broadcast (wirebin.go)

	stats struct {
		casts, hits, kills int
		crafted            craftedStats // crafted skills and the cage (devstats.go)
	}

	flow econFlow  // crystal flows since the war started (devstats.go)
	dev  *devStats // -dev-stats only; nil by default
	// ticks: the latest tick durations, always recorded (opstats.go; the
	// lobby's admin /stats)
	ticks tickRing
	// devBotCrystals (-dev-bot-crystals, development only): what each dev
	// bot (entity.bot) holds at the war start, capped at
	// personal_crystal_cap; 0 = initial_crystals like everyone.
	devBotCrystals int

	lobby lobby // war layer (lobby.go)
	// radio: data/radio.json (radio.go); botRadioAt: each team's last bot call
	radio      *data.Radio
	botRadioAt [2]int64
	// radioBudget: each team's shared radio budget; radioDropped: lines it
	// dropped (tests, stats)
	radioBudget  [2]radioBucket
	radioDropped int
	// tut: the tutorial director (tutorial.go); nil outside a tutorial map
	tut *tutorial
	// rng: the practice range director (practicerange.go); nil elsewhere
	rng *practiceRange

	// output hooks (tests capture synchronously)
	sendDgram func(c *Client, b []byte)
	sendJSON  func(c *Client, payload []byte)
	pp        *perfProbe // perf probe (perfprobe.go; nil: off)
}

// entity is one actor in the game: a client's character or a dummy.
type entity struct {
	id    uint32
	c     *Client // nil for dummies
	name  string
	style string
	body  sim.Body
	actor *combat.Actor

	haveSeq     bool
	lastSeq     uint32 // last applied input Seq (snapshot ackSeq)
	pending     []sim.InputRec
	applied     int // input records applied (stats/tests)
	credit      int
	prevButtons uint16
	castHold    bool  // BtnCast held since a press that may repeat (holdcast.go)
	holdNextMs  int64 // a held repeat failed: no attempt before this

	deaths    int
	kills     int              // player kills this war (result stats)
	assists   int              // player kill assists this war (result stats; assist.go)
	touch     map[uint32]int64 // assist record: enemy player id -> last damage or control on this life (assist.go)
	builds    int              // constructions started this war (result stats)
	mined     int              // crystals mined this war (result stats)
	damage    int              // direct damage dealt to the other team while Active (lobby result)
	healed    int              // HP its ally skills restored to its team while Active (the healer; heal.go)
	respawnAt int64            // > 0: dead, respawn at this time

	// players (reconnect.go, warglue.go)
	seat           *seat // reconnect record (fields under Game.mu); nil without a token
	offline        bool  // session gone; the character stays until discAtMs + reserve
	discAtMs       int64 // when it went offline
	econ           *econ.Player
	bot            bool    // a dev bot (Client.Bot): -dev-bot-crystals applies; player.bot
	acct           string  // lobby account (ticket); "" for direct joins and bots
	nation         int     // M6: the player's nation (-1 none)
	px, py, pz     float32 // body at the start of the tick (econ Moving)
	haveItemSeq    bool
	lastItemSeq    uint32
	econSent       econMsg // last econ message sent (resent on change)
	econOK         bool
	nodesOK        bool   // nodes{left} sent since this session joined
	bldSig         string // building list last sent to this player (ids/done), "" + !bldOK = resend
	bldOK          bool
	bldVal         string       // values (HP, SeenAtMs/5000) of the list last sent
	bldAtMs        int64        // when the list was last sent
	summon         *summonState // running summon (summon.go); nil = on foot
	horse          *horseState  // M14: the player's horse (horse.go); nil = no horses here
	formHeld       bool         // endSummon gated the player message (kill secret): releaseForm sends it to all
	radio          radioState   // team radio rate limit (radio.go)
	combatMs       int64        // last enemy damage it dealt or took (restyle.go; 0 never)
	restyleReadyMs int64        // no style change in a war before this (restyle.go)

	// dummies
	homeX, homeZ float64
	swing        bool
	nextSwingMs  int64

	// replication (replicate.go): by entity slot, the tick each other
	// entity was last put into this client's snapshot
	slot int
	sent []sentRec
}

const (
	dummyIDBase = 1 << 30 // dummy actor IDs (client IDs count up from 1)
	// pitchLimit is a numeric guard, not a gameplay value: it keeps the aim
	// pitch off ±90° so the look vector never degenerates (yaw undefined).
	// Gameplay limits on pitch live in tuning (line_pitch_max_deg) and
	// master (camera_pitch_down_max_deg), so it is not a tuning key.
	pitchLimit = 89 * math.Pi / 180
)

// NewGame builds the game over the master data, mode rules and map.
func NewGame(m *data.Master, rules *data.Rules, mp *mapdata.Map) *Game {
	p, err := m.SimParams()
	if err != nil {
		panic(fmt.Sprintf("NewGame: %v", err))
	}
	tj, cj, err := m.SimJSON()
	if err != nil {
		panic(fmt.Sprintf("NewGame: %v", err))
	}
	g := &Game{
		m: m, rules: rules, mp: mp, params: p,
		eng:             combat.NewEngine(m),
		hz:              int64(m.Config.ServerTickHz),
		ents:            map[uint32]*entity{},
		statusBit:       map[string]uint32{},
		simTuning:       string(tj),
		simConfig:       string(cj),
		direct:          map[*entity][][]byte{},
		nextDummyID:     dummyIDBase,
		seats:           map[string]*seat{},
		pastTeams:       map[string]int{},
		leftWars:        map[string]int{},
		standGraceMs:    int64(m.Config.SeatBotGraceSec) * 1000,
		reserveMs:       int64(m.Config.ReconnectReserveSec) * 1000,
		lobbyQueueMaxMs: lobbyQueueMax.Milliseconds(),
	}
	if g.reserveMs <= 0 {
		panic("NewGame: reconnect_reserve_sec must be > 0")
	}
	g.eng.World = mp.World
	if g.radio, err = data.LoadRadio(); err != nil {
		panic(fmt.Sprintf("NewGame: %v", err))
	}
	g.eng.SummonSkills = rules.SummonSkills()
	if t := &m.Tuning; t.InputBacklogMax < 1 || t.InputCatchupMax < 1 || t.InputPendingMax < t.InputBacklogMax || t.SpawnRingM < 0 || t.SpawnRingStepM <= 0 || t.RequestMaxLen < 1 || t.RequestsPerTickMax < 1 {
		panic("NewGame: tuning input_* / spawn_ring_* / request_* invalid")
	}
	for id := range m.Statuses {
		g.statusIDs = append(g.statusIDs, id)
	}
	sort.Strings(g.statusIDs)
	if len(g.statusIDs) > sim.SnapStatusBits {
		panic("NewGame: more statuses than the snapshot entity record carries (sim.SnapStatusBits)")
	}
	for i, id := range g.statusIDs {
		g.statusBit[id] = 1 << i
	}
	g.initLobby()
	if wp := m.Tuning.WarPace; wp != nil {
		// M16: wars fight faster than master's pace
		g.eng.InfantryTakenMul, g.eng.PwRegenAmount, g.eng.AreaShareCap = wp.InfantryTakenMul, wp.PwRegenAmount, wp.AreaShareCap
		// round 16: the frostbinder's ice spells hit snared targets harder, in wars only
		g.eng.IceSnaredMul = m.Tuning.MassWar.IceSnaredMul
	}
	g.sendDgram = func(c *Client, b []byte) { c.TrySendDatagram(b) }
	g.sendJSON = func(c *Client, p []byte) { c.SendFrame(frameType(p), p) }
	return g
}

// Run steps the game at config.server_tick_hz until ctx ends.
func (g *Game) Run(ctx context.Context) {
	tk := time.NewTicker(time.Second / time.Duration(g.hz))
	defer tk.Stop()
	var slow int
	for {
		select {
		case <-ctx.Done():
			return
		case <-tk.C:
			t0 := time.Now()
			g.step()
			d := time.Since(t0)
			g.ticks.record(d)
			if g.dev != nil {
				g.dev.record(d)
			}
			if d > time.Second/time.Duration(g.hz) {
				if slow++; slow == 1 || slow%100 == 0 {
					log.Printf("game: tick %d took %v (%d slow ticks)", g.tick, d, slow)
				}
			}
		}
	}
}

// AddClient queues a joined client; it enters the game on the next tick.
func (g *Game) AddClient(c *Client) {
	g.mu.Lock()
	g.joins = append(g.joins, c)
	g.mu.Unlock()
}

// RemoveClient queues a client's disconnect (next tick). The character
// stays on the field for the reconnect reserve (reconnect.go); its seat
// counts as reserved for admission from now on.
func (g *Game) RemoveClient(c *Client) {
	g.mu.Lock()
	g.leaves = append(g.leaves, c)
	if st := g.seats[c.Token]; st != nil && st.c == c {
		st.online = false
		if c.dropOnLeave {
			delete(g.seats, c.Token) // a lobby fill bot keeps no slot
		}
	}
	g.mu.Unlock()
}

// ResolveLoadout checks a join's style and skills (combat.ValidateLoadout
// with the player's owned crafted weapons; nil owns none).
// An empty selection gets the style's master loadout, trimmed from the end
// until it fits skill_slots and loadout_budget.
func (g *Game) ResolveLoadout(style string, skills []string, owned combat.Owned) (string, []string, error) {
	if len(skills) > 0 {
		if err := combat.ValidateLoadout(g.m, style, skills, owned); err != nil {
			return "", nil, err
		}
		return style, append([]string(nil), skills...), nil
	}
	def := g.m.Loadouts[style]
	for n := min(len(def), g.m.Config.SkillSlots); n > 0; n-- {
		if combat.ValidateLoadout(g.m, style, def[:n], owned) == nil {
			return style, append([]string(nil), def[:n]...), nil
		}
	}
	if err := combat.ValidateLoadout(g.m, style, def, owned); err != nil {
		return "", nil, err
	}
	return "", nil, fmt.Errorf("%w: no usable default for %q", combat.ErrLoadout, style)
}

// fillWelcome adds the game's data to a welcome message.
func (g *Game) fillWelcome(w *welcomeMsg, c *Client) {
	w.Style, w.Loadout = c.Style, c.Loadout
	if len(c.Weapons) > 0 {
		w.Weapons = slices.Sorted(maps.Keys(c.Weapons))
	}
	w.SimTuning, w.SimConfig = g.simTuning, g.simConfig
	w.Statuses = g.statusIDs
	w.TickHz = int(g.hz)
	w.Horse = g.horseWelcome(c.Horse)
	id := g.mapID()
	w.MapInfo = &mapInfo{ID: id, Size: g.mp.Size, Grid: mapdata.Grid, URL: "/maps/" + id + "/"}
	for i, b := range g.mp.Bases {
		w.MapInfo.Bases[i] = [2]float64{b.X, b.Z}
	}
	for t, wh := range g.mp.Warehouses {
		if g.mp.HasWarehouse(t) {
			w.MapInfo.Warehouses = append(w.MapInfo.Warehouses, warehouseInfo{Team: t, X: wh.X, Y: wh.Y, Z: wh.Z, Face: wh.Face})
		}
	}
	for _, p := range g.mp.Props[g.extraPropsFrom():] {
		w.MapInfo.ExtraProps = append(w.MapInfo.ExtraProps, extraProp{Kind: p.Kind, Min: p.Min, Max: p.Max, Face: p.Face, Look: p.Look})
	}
	if len(w.MapInfo.ExtraProps) > 0 {
		w.MapInfo.KeepBuildM = mapdata.WarehouseKeepBuildM
	}
}

// extraPropsFrom: the first prop placed at load (the warehouses'), or
// len(Props) when there is none (a map made in memory has FileProps 0).
func (g *Game) extraPropsFrom() int {
	if !g.mp.HasWarehouse(0) && !g.mp.HasWarehouse(1) {
		return len(g.mp.Props)
	}
	return g.mp.FileProps
}

// mapID is MapID, or else the enabled master map of the rules' mode with
// the loaded map's size (P0 has one).
func (g *Game) mapID() string {
	if g.MapID != "" {
		return g.MapID
	}
	ids := make([]string, 0, len(g.m.Maps))
	for id, d := range g.m.Maps {
		if d.Enabled && g.rules != nil && d.ModeID == g.rules.Mode.ID && float64(d.SizeM) == g.mp.Size {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	if len(ids) == 0 {
		return ""
	}
	return ids[0]
}

// EnablePractice places two dummies near each base (call before Run) and
// turns the war layer off (lobby.go).
// Dummies near a base belong to the other team, so that base's players can
// hit them; one stands idle, the other casts practice_dummy_skill every
// practice_dummy_swing_ms at the nearest enemy.
func (g *Game) EnablePractice() {
	if g.practice {
		return
	}
	t := &g.m.Tuning
	if g.eng.SkillDef(t.PracticeDummySkill) == nil || t.PracticeDummySwingMs <= 0 {
		panic("EnablePractice: tuning practice_dummy_skill / practice_dummy_swing_ms invalid")
	}
	g.practice = true
	g.disableWar()
	cx, cz := g.mp.Size/2, g.mp.Size/2
	for team, b := range g.mp.Bases {
		dx, dz := cx-b.X, cz-b.Z
		l := math.Hypot(dx, dz)
		if l == 0 {
			dx, dz, l = 1, 0, 1
		}
		dx, dz = dx/l, dz/l
		for k := 0; k < 2; k++ {
			side := (float64(k) - 0.5) * t.PracticeDummyGapM
			x := b.X + dx*t.PracticeDummyDistM - dz*side
			z := b.Z + dz*t.PracticeDummyDistM + dx*side
			g.nextDummyID++
			e := &entity{id: g.nextDummyID, name: "dummy", homeX: x, homeZ: z, swing: k == 1}
			e.actor = &combat.Actor{ID: e.id, Team: uint8(1 - team), Kind: combat.KindDummy}
			if e.swing {
				e.actor.Loadout = []string{t.PracticeDummySkill}
				e.nextSwingMs = g.nowMs + t.PracticeDummySwingMs
			}
			g.placeBody(e, x, z, -dx, -dz)
			g.insert(e)
			g.eng.Add(e.actor)
			g.broadcastPlayer(e)
		}
	}
}

// placeBody puts e on the ground at (x, z) facing (fx, fz), at rest.
func (g *Game) placeBody(e *entity, x, z, fx, fz float64) {
	e.body = sim.Body{X: float32(x), Z: float32(z), OnGround: true, Yaw: float32(math.Atan2(-fx, -fz))}
	e.body.Y = surfaceY(g.mp.World, e.body.X, e.body.Z)
	g.syncActor(e)
}

// surfaceY is the terrain height or the highest box top covering (x, z).
func surfaceY(w *sim.World, x, z float32) float32 {
	y := w.HeightAt(x, z)
	for _, b := range w.Boxes {
		if x >= b.Min[0] && x <= b.Max[0] && z >= b.Min[2] && z <= b.Max[2] && b.Max[1] > y {
			y = b.Max[1]
		}
	}
	return y
}

// spawnPoint is a point near the team's base inside the Spawn mask, spread
// by k so players do not stack. On a map with spawn gates (the 100v100
// map), the team's spawns go to the base and its gates in turn (a per-team
// count, not k: ids alternate between the teams), each spot's ring growing
// with the bodies already sent there (a sunflower disc up to gateSpreadM),
// so a hundred bodies start apart.
func (g *Game) spawnPoint(team int, k uint32) (x, z float64) {
	b := g.mp.Bases[team]
	t := &g.m.Tuning
	ring := t.SpawnRingM
	gated := false
	if gates := g.mp.Spawns[team]; len(gates) > 0 && team >= 0 && team < 2 {
		gated = true
		n := uint32(len(gates) + 1)
		seq := g.spawnSeq[team]
		g.spawnSeq[team]++
		if s := seq % n; s > 0 {
			b = gates[s-1]
		}
		k = seq / n
		ring = math.Min(gateSpreadM, t.SpawnRingM*math.Sqrt(float64(k%gateRings)+1))
	}
	// the ring starts facing the map's centre, so on a rotate180 map the
	// two bases' rings are twins (M9: no compass direction)
	a0 := math.Atan2(g.mp.Size/2-b.Z, g.mp.Size/2-b.X)
	for r := ring; r >= 0; r -= t.SpawnRingStepM {
		a := a0 + float64(k)*2.39996 // golden angle
		x, z = b.X+r*math.Cos(a), b.Z+r*math.Sin(a)
		if g.mp.Masks.Spawn.Has(g.mp.GridOf(x, z)) && (!gated || !g.spawnBlocked(x, z)) {
			return x, z
		}
	}
	return b.X, b.Z
}

// spawnBlocked reports a prop box standing over (x, z) within a body's
// radius and taller than a step (the wide spawn discs of a gated map reach
// the base's warehouse, mapdata/warehouse.go).
func (g *Game) spawnBlocked(x, z float64) bool {
	w := g.mp.World
	r := float32(g.m.Tuning.CapsuleRadius) + 0.2
	fx, fz := float32(x), float32(z)
	y := w.HeightAt(fx, fz)
	for _, b := range w.Boxes {
		if fx >= b.Min[0]-r && fx <= b.Max[0]+r && fz >= b.Min[2]-r && fz <= b.Max[2]+r && b.Max[1] > y+0.4 {
			return true
		}
	}
	return false
}

// gateSpreadM and gateRings: on a map with spawn gates, the spawn disc of
// each spot grows to this radius over this many players (then starts over).
const (
	gateSpreadM = 10.0
	gateRings   = 12
)

func (g *Game) insert(e *entity) {
	g.ents[e.id] = e
	if n := len(g.freeSlots); n > 0 {
		e.slot = g.freeSlots[n-1]
		g.freeSlots = g.freeSlots[:n-1]
	} else {
		e.slot = g.slots
		g.slots++
	}
	i := sort.Search(len(g.order), func(i int) bool { return g.order[i].id >= e.id })
	g.order = append(g.order, nil)
	copy(g.order[i+1:], g.order[i:])
	g.order[i] = e
}

func (g *Game) remove(e *entity) {
	delete(g.ents, e.id)
	if e.slot >= 0 {
		g.freeSlots = append(g.freeSlots, e.slot)
		e.slot = -1 // a second remove frees nothing
	}
	for i, o := range g.order {
		if o == e {
			g.order = append(g.order[:i], g.order[i+1:]...)
			break
		}
	}
	delete(g.direct, e)
	g.eng.Remove(e.id)
}

// isPlayer reports a player entity of team 0/1 (a client's character or
// a dev bot, on foot or in summon form): the ones that count for the war
// and own an econ.Player.
func (e *entity) isPlayer() bool {
	return (e.actor.Kind == combat.KindInfantry || e.actor.Kind == combat.KindSummon) && e.actor.Team < 2
}

// online reports a character with a connected session.
func (e *entity) online() bool { return e.c != nil && !e.offline }

// respawnSec is min(respawn_initial + increment*(deaths-1), cap).
func (g *Game) respawnSec(deaths int) int {
	c := &g.m.Config
	return min(c.RespawnInitialSec+c.RespawnIncrementSec*(max(deaths, 1)-1), c.RespawnCapSec)
}

func clampPitch(p float32) float64 {
	return math.Max(-pitchLimit, math.Min(pitchLimit, float64(p)))
}

// syncActor copies the body into the combat actor.
func (g *Game) syncActor(e *entity) {
	a := e.actor
	a.X, a.Y, a.Z = float64(e.body.X), float64(e.body.Y), float64(e.body.Z)
	a.Yaw = float64(e.body.Yaw)
	a.StepMs = e.body.StepMs
	a.Crouch = e.body.Crouch
	a.Mounted = e.body.Mounted
}

func (g *Game) step() {
	g.pp.begin()
	defer g.pp.end(g)
	g.tick++
	now := g.tick * 1000 / g.hz
	g.nowMs = now
	g.applyJoinsLeaves()
	g.expireSeats(now)
	g.standInStep(now)
	g.applyLoadouts()

	for _, e := range g.order {
		g.syncActor(e)
		e.px, e.py, e.pz = e.body.X, e.body.Y, e.body.Z
	}
	g.pp.lap("joins+sync")
	evs := g.eng.Tick(now)
	g.pp.lap("combat.Tick")
	if g.evTap != nil {
		g.evTap(now, evs)
	}
	g.handleEvents(evs, now)
	g.respawns(now)
	g.siteStep(now)
	g.dummies(now)
	g.pp.lap("events+respawn+site")
	// inputs in id order on even ticks and in reverse on odd ones: the
	// order the casts of one tick are queued in decides which of two hits
	// landing in the same millisecond comes first (a caster killed by the
	// first one never lands its own), and a team whose players all hold
	// the lower ids (the lobby fills team 0 first) would win every such
	// trade (M9)
	for k := range g.order {
		e := g.order[k]
		if g.tick%2 == 1 {
			e = g.order[len(g.order)-1-k]
		}
		switch {
		case e.online():
			g.applyInputs(e, now)
		case e.offline:
			// no session: an empty input (own yaw, no buttons) keeps the
			// body falling/landing/finishing its step like a player
			// standing still; Seq stays (nothing to acknowledge)
			g.applyInput(e, &sim.InputRec{Seq: e.lastSeq, Yaw: e.body.Yaw}, now)
		}
	}
	g.pp.lap("inputs(sim.Step)")
	g.horseTick(now)
	for _, e := range g.order {
		g.syncActor(e)
	}
	g.econStep(now)
	g.runRequests(now)
	g.runRadio(now)
	g.warStep(now)
	g.tutTick(now)
	g.rangeTick(now)
	g.pp.lap("horse+econ+requests+war")
	g.sendEconAndBuildings()
	g.pp.lap("sendEconAndBuildings")
	g.sendRadar()
	g.pp.lap("sendRadar")
	g.replicate()
	g.pp.lap("replicate")
	g.flush()
	g.pp.lap("flush")
	if g.dev != nil {
		g.dev.serve(g)
	}
}

func (g *Game) applyJoinsLeaves() {
	g.mu.Lock()
	joins, leaves := g.joins, g.leaves
	g.joins, g.leaves = nil, nil
	g.mu.Unlock()
	for _, c := range joins {
		if e := g.ents[c.ID]; e != nil {
			if e.c != c && c.rejoin {
				g.rebind(e, c)
			}
			continue
		}
		team := c.Team
		if team != 0 && team != 1 {
			team = 0
		}
		if w := g.lobby.war; w != nil && c.Acct != "" && w.Phase == war.Queue && w.Notice != "" && c.War > g.endedLobbyWar() {
			w.Notice = "" // the notice was about an older war; this joiner's has not been called off
		}
		e := &entity{id: c.ID, c: c, name: c.Name, style: c.Style, seat: g.seatOf(c), bot: c.Bot, acct: c.Acct,
			nation: c.Nation}
		if c.Acct == "" {
			e.nation = team // a fill bot or a direct join fights for its side's nation
		}
		e.actor = &combat.Actor{ID: c.ID, Team: uint8(team), Kind: combat.KindInfantry, Style: g.m.Styles[c.Style], Loadout: c.Loadout}
		g.attachEcon(e)
		g.attachHorse(e, c.Horse)
		x, z := g.spawnPoint(team, c.ID)
		cx, cz := g.mp.Size/2, g.mp.Size/2
		g.placeBody(e, x, z, cx-x, cz-z)
		g.insert(e)
		g.eng.Add(e.actor)
		for _, o := range g.order { // the roster for the newcomer
			if o != e {
				g.send(e, g.playerMsgFor(o, e))
			}
		}
		g.broadcastPlayer(e)
		g.sendJoinState(e)
		g.tutJoined(e)
		g.rangeJoined(e)
	}
	for _, c := range leaves {
		if e := g.ents[c.ID]; e != nil && e.c == c && !e.offline {
			g.goOffline(e)
			if c.dropOnLeave { // a lobby fill bot: no reserve, expireSeats removes it now
				e.discAtMs = g.nowMs - g.reserveMs
			} else if c.standIn {
				g.standInLeft(e)
			} else if g.releaseOnLeave(c) {
				g.releaseSeat(e)
			}
		}
	}
}

// releaseOnLeave: a lobby ticket holder whose session ended gives its seat
// up at once instead of keeping it for the reconnect reserve: in
// Resolution (the war is over), and when it said bye before the war is
// Active (it went back to the lobby: the lobby replaces it with a fill bot
// and may queue it again at once).
func (g *Game) releaseOnLeave(c *Client) bool {
	w := g.lobby.war
	if c.Acct == "" || w == nil {
		return false
	}
	if g.HoldSeats { // a room's player who reloads during Preparation comes back to its seat
		return w.Phase == war.Resolution
	}
	return w.Phase == war.Resolution || (c.bye.Load() && w.Phase != war.Active)
}

// releaseSeat ends e's reconnect reserve now (expireSeats removes it on
// the next tick) and drops its seat (no rejoin, no longer seated for the
// lobby), unless a rejoin already claimed it.
func (g *Game) releaseSeat(e *entity) {
	g.mu.Lock()
	st := e.seat
	if st != nil && st.online {
		g.mu.Unlock()
		return
	}
	if st != nil && g.seats[st.token] == st {
		delete(g.seats, st.token)
	}
	g.mu.Unlock()
	e.discAtMs = g.nowMs - g.reserveMs
}

// countDamage adds an accepted direct hit (no DoT tick) of a player on an
// actor of the other team (players, summons, buildings; not a neutral cage
// pillar, not its own team) to the player's damage while the war is
// Active: the lobby's reward contribution.
func (g *Game) countDamage(ev *combat.Event) {
	if ev.Status != "" || ev.Amount <= 0 || g.lobby.war == nil || g.lobby.war.Phase != war.Active {
		return
	}
	src := g.ents[ev.Src]
	if src == nil || !src.isPlayer() {
		return
	}
	if d := g.eng.Actor(ev.Dst); d != nil && d.Team < combat.TeamNeutral && d.Team != src.actor.Team {
		src.damage += ev.Amount
	}
}

// effort is e's damage for the rewards: its direct damage plus the HP it
// healed (a healer's healing counts like damage for the lobby's score and
// its activity check).
func (e *entity) effort() int { return e.damage + e.healed }

// countHeal adds an EvHeal of a player on an ally other than itself to the
// player's healing while the war is Active.
func (g *Game) countHeal(ev *combat.Event) {
	if ev.Amount <= 0 || ev.Src == ev.Dst || g.lobby.war == nil || g.lobby.war.Phase != war.Active {
		return
	}
	if src := g.ents[ev.Src]; src != nil && src.isPlayer() {
		src.healed += ev.Amount
	}
}

// handleEvents turns combat events into messages and applies their side
// effects on bodies and respawn timers.
func (g *Game) handleEvents(evs []combat.Event, now int64) {
	for i := range evs {
		ev := &evs[i]
		g.tutEvent(ev)
		g.rangeEvent(ev, now)
		switch ev.Kind {
		case combat.EvHit:
			g.stats.hits++
			m := hitMsg{T: "hit", Src: ev.Src, Dst: ev.Dst, Amount: ev.Amount, Status: ev.Status, Skill: ev.Skill, Guard: ev.Guarded, Horse: ev.Horse, Absorb: ev.Absorbed}
			g.horseHit(g.ents[ev.Dst], ev, now)
			if e := g.ents[ev.Dst]; e != nil && ev.Amount > 0 && !ev.Horse {
				e.body.HitStamina(g.params) // damage pauses the sprint stamina regen (sim/sprint.go)
			}
			var secs []secretPt
			if d := g.eng.Actor(ev.Dst); d != nil && d.Kind == combat.KindBuilding {
				// the amount is a live HP change: only for teams observing
				// the building (seen.go), whoever the source is. A neutral
				// cage pillar is public: both teams list it live.
				if d.Team != combat.TeamNeutral {
					secs = append(secs, secretPt{x: d.X, z: d.Z, team: d.Team, obs: true})
				}
			} else {
				// a player target: its id at the moment an ally's shot
				// ends pins it on the shot's line (see dstSecret)
				secs = g.dstSecret(ev.Dst)
			}
			g.broadcastGuarded(m, nil, secs, g.actorPt(ev.Src), g.actorPt(ev.Dst))
			// An accepted direct hit stops mining (GDD §4.1 被弾 = direct
			// hits). DoT ticks (Status set) do not; tower shots do.
			if e := g.ents[ev.Dst]; e != nil && e.econ != nil && g.ledger != nil && ev.Status == "" {
				g.ledger.Interrupt(e.econ)
			}
			g.countDamage(ev)
			g.noteCombat(ev.Src, ev.Dst, ev.Amount, now)
			g.noteAssist(ev, now)
		case combat.EvHeal:
			// like a hit: culled to whoever may see the healer or the healed
			g.broadcastGuarded(healMsg{T: "heal", Src: ev.Src, Dst: ev.Dst, Skill: ev.Skill, Amount: ev.Amount}, nil, g.dstSecret(ev.Dst), g.actorPt(ev.Src), g.actorPt(ev.Dst))
			g.countHeal(ev)
		case combat.EvReject:
			g.broadcastGuarded(hitMsg{T: "hit", Src: ev.Src, Dst: ev.Dst, Skill: ev.Skill, Blocked: true}, nil, g.dstSecret(ev.Dst), g.actorPt(ev.Src), g.actorPt(ev.Dst))
		case combat.EvKill:
			g.stats.kills++
			// not global: the kill tick of a far enemy would pin it on an
			// ally's straight shot like a hit (dstSecret)
			kill := g.dstSecret(ev.Dst)
			var ast []uint32
			if e := g.ents[ev.Dst]; e != nil && e.isPlayer() {
				ast = g.takeAssists(e, ev.Src, now)
				g.creditAssists(ast)
			}
			g.broadcastGuarded(killMsg{T: "kill", Src: ev.Src, Dst: ev.Dst, Ast: ast}, nil, kill)
			// Building actors are not in g.ents: a building kill is no player
			// death (no gauge -100, no +3); build.Site handles its loss.
			if e := g.ents[ev.Dst]; e != nil {
				e.deaths++
				if w := g.lobby.war; w != nil && e.isPlayer() {
					w.AddDeath(int(e.actor.Team)) // counted only while Active
				}
				g.playerDied(e, ev.Src)
				sec := g.respawnSec(e.deaths)
				if e.c == nil {
					sec = g.respawnSec(1) // dummies always come back after the first-death time
				}
				e.respawnAt = now + int64(sec)*1000
				e.body.VY, e.body.StepMs, e.body.StepDirX, e.body.StepDirZ = 0, 0, 0, 0
				g.horseOff(e, now, "death")
				g.broadcastGuarded(respawnMsg{T: "respawn", ID: e.id, InSec: sec}, nil, kill)
				// a summon dies like a player and comes back on foot: the
				// stored form is restored now (dead, HP 0) and the respawn
				// fills it up. Its player message is gated like the kill.
				g.endSummon(now, e, kill)
			}
		case combat.EvHorseDown:
			if e := g.ents[ev.Dst]; e != nil {
				g.horseDown(e, ev.Src, now)
			}
		case combat.EvUnsummoned:
			if e := g.ents[ev.Src]; e != nil {
				g.endSummon(now, e, nil)
			}
		case combat.EvSpawn:
			// the cage: neutral pillars on the building path (build/cage.go);
			// practice has no site, so nothing is spawned there
			if sk := g.eng.SkillDef(ev.Skill); g.site != nil && sk != nil && sk.Spawn == data.SpawnCage {
				ps := g.site.SpawnCage(now, ev.Src, ev.Pos[0], ev.Pos[2])
				g.stats.crafted.Cages++
				g.stats.crafted.Pillars += len(ps)
				if g.dev != nil {
					log.Printf("dev stats: cage by %d at (%.1f, %.1f): %d pillars", ev.Src, ev.Pos[0], ev.Pos[2], len(ps))
				}
			}
		case combat.EvChannelOn, combat.EvChannelOff:
			g.broadcastAbout(channelMsg{T: "channel", ID: ev.Src, Skill: ev.Skill, On: ev.Kind == combat.EvChannelOn}, g.actorPt(ev.Src))
		case combat.EvStatusOn, combat.EvStatusOff:
			g.noteAssist(ev, now)
			dst, src := g.actorPt(ev.Dst), g.actorPt(ev.Src)
			if ev.Kind == combat.EvStatusOn && ev.Status == "stealth" && !ev.Refresh && dst != nil {
				// Whoever could see the actor so far (enemy_visible_m) hears
				// it vanish, so its client can drop it at once (only when stealth
				// newly starts; a refresh is culled like any hidden-actor event). Stealth is
				// self-applied: the Src point is the same actor.
				dst.hidden, src = false, nil
			}
			var secs []secretPt
			if dst != nil && g.isPlayerActor(ev.Dst) {
				secs = []secretPt{{x: dst.x, z: dst.z, team: dst.team, hidden: dst.hidden}}
			}
			g.broadcastGuarded(statusMsg{T: "status", ID: ev.Dst, Status: ev.Status, On: ev.Kind == combat.EvStatusOn, Src: ev.Src}, nil, secs, dst, src)
		case combat.EvMove:
			if e := g.ents[ev.Src]; e != nil {
				e.body.X, e.body.Y, e.body.Z = float32(ev.Pos[0]), float32(ev.Pos[1]), float32(ev.Pos[2])
				g.syncActor(e)
			}
			g.broadcastAbout(moveMsg{T: "move", ID: ev.Src, Skill: ev.Skill, Pos: ev.Pos}, g.actorPt(ev.Src))
		case combat.EvProjSpawn:
			m := projMsg{T: "proj", Proj: ev.Proj, Src: ev.Src, Skill: ev.Skill, Pos: ev.Pos, Vel: ev.Vel}
			if sk := g.eng.SkillDef(ev.Skill); sk != nil && sk.Geometry == "arc" {
				to := ev.To
				m.To, m.FlightMs = &to, ev.Amount
			}
			var secs []secretPt
			if m.To != nil { // the landing point may be on a foe of the shooter
				secs = append(secs, g.foePt(ev.Src, ev.To[0], ev.To[2]))
			}
			g.broadcastGuarded(m, nil, secs, g.actorPt(ev.Src), g.teamPt(ev.Src, ev.Pos))
		case combat.EvProjEnd:
			// the impact point (and Dst) may be a foe of the shooter: a
			// recipient that covers neither gets nothing — not even a bare
			// end, whose tick times a straight shot (pos + vel*t) to the
			// impact. Its client flies the shot out to full range.
			secs := []secretPt{g.foePt(ev.Src, ev.Pos[0], ev.Pos[2])}
			if d := g.actorPt(ev.Dst); ev.Dst != 0 && d != nil {
				secs = append(secs, secretPt{x: d.x, z: d.z, team: d.team, hidden: d.hidden})
			}
			g.broadcastGuarded(projEndMsg{T: "projEnd", Proj: ev.Proj, Dst: ev.Dst, Pos: ev.Pos}, nil, secs, g.teamPt(ev.Src, ev.Pos), g.actorPt(ev.Dst))
		}
	}
}

// respawns brings back every dead entity whose time has come: players at
// their base (Spawn mask), dummies at their spot.
func (g *Game) respawns(now int64) {
	for _, e := range g.order {
		if e.respawnAt == 0 || now < e.respawnAt {
			continue
		}
		e.respawnAt = 0
		x, z := e.homeX, e.homeZ
		switch {
		case e.c != nil:
			x, z = g.spawnPoint(int(e.actor.Team), e.id+uint32(e.deaths))
		}
		cx, cz := g.mp.Size/2, g.mp.Size/2
		g.placeBody(e, x, z, cx-x, cz-z) // fresh body: PrevButtons 0, like a dead body stepped with no buttons
		g.eng.Respawn(now, e.actor)
		if e.swing {
			e.nextSwingMs = now + g.m.Tuning.PracticeDummySwingMs
		}
		g.releaseForm(e) // before the spawn, so the body comes back in its form
		g.broadcast(spawnMsg{T: "spawn", ID: e.id, Pos: [3]float64{e.actor.X, e.actor.Y, e.actor.Z}})
	}
}

// dummies: the swinging dummy casts at the nearest living enemy.
func (g *Game) dummies(now int64) {
	for _, e := range g.order {
		if !e.swing || e.actor.Dead || now < e.nextSwingMs {
			continue
		}
		e.nextSwingMs += g.m.Tuning.PracticeDummySwingMs
		if e.nextSwingMs <= now {
			e.nextSwingMs = now + g.m.Tuning.PracticeDummySwingMs
		}
		aim := combat.Aim{Yaw: float64(e.body.Yaw)}
		best := math.Inf(1)
		for _, o := range g.order {
			if o.actor.Team == e.actor.Team || o.actor.Dead || o.c == nil {
				continue
			}
			dx, dz := o.actor.X-e.actor.X, o.actor.Z-e.actor.Z
			if d := math.Hypot(dx, dz); d < best {
				best = d
				aim.Yaw = math.Atan2(-dx, -dz)
				aim.GX, aim.GZ = o.actor.X, o.actor.Z
			}
		}
		e.body.Yaw = float32(aim.Yaw)
		g.cast(e, g.m.Tuning.PracticeDummySkill, aim, now, 0, 0)
	}
}

// applyInputs applies e's unseen input records in Seq order.
func (g *Game) applyInputs(e *entity, now int64) {
	g.inBuf = e.c.TakeInputs(g.inBuf[:0])
	for _, r := range g.inBuf {
		if e.haveSeq && r.Seq <= e.lastSeq {
			continue // duplicate or older than what was applied
		}
		i := sort.Search(len(e.pending), func(i int) bool { return e.pending[i].Seq >= r.Seq })
		if i < len(e.pending) && e.pending[i].Seq == r.Seq {
			continue // already queued
		}
		e.pending = append(e.pending, sim.InputRec{})
		copy(e.pending[i+1:], e.pending[i:])
		e.pending[i] = r
	}
	t := &g.m.Tuning
	if over := len(e.pending) - t.InputPendingMax; over > 0 {
		e.drop(over)
	}
	// Credit: +1 per tick, capped, so the long-run rate is one record per
	// tick (sending faster gives no speed) and a lag burst catches up at
	// most input_catchup_max records at once.
	e.credit = min(e.credit+1, t.InputCatchupMax)
	n := 0
	for n < len(e.pending) && e.credit > 0 {
		r := e.pending[n]
		n++
		e.credit--
		e.haveSeq, e.lastSeq = true, r.Seq
		e.applied++
		g.applyInput(e, &r, now)
	}
	e.pending = append(e.pending[:0], e.pending[n:]...)
	if over := len(e.pending) - t.InputBacklogMax; over > 0 {
		e.drop(over)
	}
}

// drop discards the oldest n pending records without applying them. They
// count as acknowledged (lastSeq = the newest dropped Seq, so redundant
// resends of them are ignored and the client stops replaying them: it
// reconciles to the server body in the next snapshot). Button edges stay
// consistent: the next record's presses are judged against the last
// dropped record's buttons, for casts (prevButtons) and steps
// (Body.PrevButtons) alike; a press that lived only in dropped records is
// lost.
func (e *entity) drop(n int) {
	last := e.pending[n-1]
	e.haveSeq, e.lastSeq = true, last.Seq
	e.prevButtons, e.body.PrevButtons = last.Buttons, last.Buttons
	e.pending = append(e.pending[:0], e.pending[n:]...)
}

// mods are the movement modifiers for e now: combat statuses, plus no new
// step while the combat state is not Idle (casting, hitstun, ...), so sim
// and combat agree on when a step starts, and never one while summoned.
func (g *Game) mods(e *entity, now int64) sim.Mods {
	m := g.eng.Mods(e.actor, now)
	if s := e.actor.State; (s != combat.Idle && s != combat.Step) || e.summon != nil {
		m.NoStep = true
	}
	if g.itemLocked(e, now) { // item-use stiffness: no walking, no step, no cast
		m.Rooted, m.NoStep = true, true
	}
	g.horseMods(e, &m)
	return m
}

func (g *Game) applyInput(e *entity, r *sim.InputRec, now int64) {
	a := e.actor
	g.tutInput(e, r)
	if a.Dead { // the body only falls (rooted, no buttons)
		sim.Step(&e.body, sim.InputRec{Seq: r.Seq, Yaw: e.body.Yaw}, g.mp.World, sim.Mods{Rooted: true, NoStep: true}, g.params)
		e.prevButtons = r.Buttons
		return
	}
	wasStepping, wasMounted := e.body.Stepping(), e.body.Mounted
	pressed := r.Buttons &^ e.prevButtons
	if e.horse != nil && !wasMounted && pressed&sim.BtnMount != 0 {
		g.horsePress(e, now)
	}
	if e.horse.casting() && pressed&sim.BtnCast != 0 {
		g.horseCancel(e, "action") // a skill press cuts the mount cast off (and casts)
	}
	sim.Step(&e.body, *r, g.mp.World, g.mods(e, now), g.params)
	if wasMounted && !e.body.Mounted && e.horse != nil { // sim got off (Mount, Cast or Crouch pressed)
		e.horse.offAt = now
		g.horseSay(e, "off", "self", 0, 0)
	}
	g.syncActor(e)
	if !wasStepping && e.body.Stepping() {
		// The body's step began at the start of this tick (StepMs is
		// measured at its end), so the combat Step ends on the same tick
		// as the sim step.
		g.eng.StartStep((g.tick-1)*1000/g.hz, a)
	}
	if r.Buttons&sim.BtnCast != 0 && e.prevButtons&sim.BtnCast == 0 {
		// a press arms the hold (holdcast.go), except the one that got off the horse
		e.castHold, e.holdNextMs = !wasMounted, 0
		slot := int(r.Slot)
		aim := combat.Aim{Yaw: float64(r.Yaw), Pitch: clampPitch(r.Pitch), GX: float64(r.GX), GZ: float64(r.GZ)}
		switch {
		case wasMounted:
			// the press got off the horse (sim); the next press casts
			g.send(e, castFailMsg{T: "castFail", Seq: r.Seq, Slot: slot, Reason: "mounted"})
		case g.horseCastLocked(e, now):
			g.send(e, castFailMsg{T: "castFail", Seq: r.Seq, Slot: slot, Reason: "dismount"})
		case slot >= len(a.Loadout):
			g.send(e, castFailMsg{T: "castFail", Seq: r.Seq, Slot: slot, Reason: "slot"})
		case g.itemLocked(e, now):
			g.send(e, castFailMsg{T: "castFail", Seq: r.Seq, Slot: slot, Skill: a.Loadout[slot], Reason: "item_lock"})
		default:
			g.cast(e, a.Loadout[slot], aim, now, r.Seq, slot)
		}
	} else if r.Buttons&sim.BtnCast != 0 {
		g.holdCast(e, r, now)
	} else {
		e.castHold = false
	}
	e.prevButtons = r.Buttons
}

func (g *Game) cast(e *entity, skill string, aim combat.Aim, now int64, seq uint32, slot int) bool {
	return g.castAs(e, skill, aim, now, seq, slot, true)
}

// castQuiet is cast for a held button's repeat (holdcast.go): a refusal
// sends no castFail.
func (g *Game) castQuiet(e *entity, skill string, aim combat.Aim, now int64, slot int) bool {
	return g.castAs(e, skill, aim, now, 0, slot, false)
}

func (g *Game) castAs(e *entity, skill string, aim combat.Aim, now int64, seq uint32, slot int, report bool) bool {
	if err := g.eng.Cast(now, e.actor, skill, aim); err != nil {
		// a re-press that ends a channel is a normal end (EvChannelOff)
		if report && e.c != nil && !errors.Is(err, combat.ErrChannelEnd) {
			g.send(e, castFailMsg{T: "castFail", Seq: seq, Slot: slot, Skill: skill, Reason: castReason(err)})
		}
		return false
	}
	g.stats.casts++
	g.rangeCast(e, skill, now)
	g.horseCombat(e, now)
	if sk := g.eng.SkillDef(skill); sk != nil && sk.RequiresWeapon != "" {
		if g.stats.crafted.Casts == nil {
			g.stats.crafted.Casts = map[string]int{}
		}
		g.stats.crafted.Casts[skill]++
	}
	// The ground aim may be on a foe of the caster: a teammate who sees
	// neither it (enemy_visible_m) nor has it in the team radar gets no
	// ground point. Skills aimed at a point (ground, arc) need it, so that
	// teammate gets no cast; for others the client ignores gx/gz, which
	// then carry the caster's own position.
	m := castMsg{T: "cast", ID: e.id, Skill: skill, Aim: aimJSON{aim.Yaw, aim.Pitch, aim.GX, aim.GZ}, AtMs: now}
	var alt any
	if sk := g.eng.SkillDef(skill); sk == nil || (sk.Geometry != "ground" && sk.Geometry != "arc") {
		bare := m
		bare.Aim.GX, bare.Aim.GZ = e.actor.X, e.actor.Z
		alt = bare
	}
	g.broadcastGuarded(m, alt, []secretPt{g.foePt(e.id, aim.GX, aim.GZ)}, g.actorPt(e.id))
	return true
}

func castReason(err error) string {
	switch err {
	case combat.ErrNoPw:
		return "no_pw"
	case combat.ErrRange:
		return "range"
	case combat.ErrNeedEffect:
		return "need_effect"
	case combat.ErrState:
		return "state"
	case combat.ErrNotEquipped:
		return "not_equipped"
	case combat.ErrBadAim:
		return "bad_aim"
	case combat.ErrLOS:
		return "los"
	}
	return "error"
}

// --- reliable JSON messages ----------------------------------------------

type aimJSON struct {
	Yaw   float64 `json:"yaw"`
	Pitch float64 `json:"pitch"`
	GX    float64 `json:"gx"`
	GZ    float64 `json:"gz"`
}

type castMsg struct {
	T     string  `json:"t"`
	ID    uint32  `json:"id"`
	Skill string  `json:"skill"`
	Aim   aimJSON `json:"aim"`
	AtMs  int64   `json:"atMs"`
}

type castFailMsg struct {
	T      string `json:"t"`
	Seq    uint32 `json:"seq"`
	Slot   int    `json:"slot"`
	Skill  string `json:"skill,omitempty"`
	Reason string `json:"reason"`
}

type hitMsg struct {
	T       string `json:"t"`
	Src     uint32 `json:"src"`
	Dst     uint32 `json:"dst"`
	Amount  int    `json:"amount"`
	Status  string `json:"status,omitempty"`
	Skill   string `json:"skill,omitempty"`
	Blocked bool   `json:"blocked,omitempty"`
	Guard   bool   `json:"guard,omitempty"`  // reduced by a shield bearer's front guard
	Horse   bool   `json:"horse,omitempty"`  // the target's horse took it (M14)
	Absorb  int    `json:"absorb,omitempty"` // the target's barrier (加護, aegis) took this much first
}

// healMsg: src's ally skill restored amount HP to dst (combat.EvHeal).
type healMsg struct {
	T      string `json:"t"`
	Src    uint32 `json:"src"`
	Dst    uint32 `json:"dst"`
	Skill  string `json:"skill"`
	Amount int    `json:"amount"`
}

type killMsg struct {
	T   string   `json:"t"`
	Src uint32   `json:"src"`
	Dst uint32   `json:"dst"`
	Ast []uint32 `json:"ast,omitempty"` // the assisters (assist.go), ascending id
}

type respawnMsg struct {
	T     string `json:"t"`
	ID    uint32 `json:"id"`
	InSec int    `json:"inSec"`
}

type spawnMsg struct {
	T   string     `json:"t"`
	ID  uint32     `json:"id"`
	Pos [3]float64 `json:"pos"`
}

type statusMsg struct {
	T      string `json:"t"`
	ID     uint32 `json:"id"`
	Status string `json:"status"`
	On     bool   `json:"on"`
	Src    uint32 `json:"src"`
}

type moveMsg struct {
	T     string     `json:"t"`
	ID    uint32     `json:"id"`
	Skill string     `json:"skill"`
	Pos   [3]float64 `json:"pos"`
}

type projMsg struct {
	T        string      `json:"t"`
	Proj     uint32      `json:"proj"`
	Src      uint32      `json:"src"`
	Skill    string      `json:"skill"`
	Pos      [3]float64  `json:"pos"`
	Vel      [3]float64  `json:"vel"`
	To       *[3]float64 `json:"to,omitempty"`
	FlightMs int         `json:"flightMs,omitempty"`
}

type projEndMsg struct {
	T    string     `json:"t"`
	Proj uint32     `json:"proj"`
	Dst  uint32     `json:"dst"`
	Pos  [3]float64 `json:"pos"`
}

type playerMsg struct {
	T       string `json:"t"`
	ID      uint32 `json:"id"`
	Name    string `json:"name"`
	Team    int    `json:"team"`
	Kind    int    `json:"kind"`
	Style   string `json:"style,omitempty"`
	MaxHP   int    `json:"maxHp"`
	Offline bool   `json:"offline,omitempty"` // session gone; the character stays until the reconnect reserve ends
	Summon  string `json:"summon,omitempty"`  // summon ID; "" = on foot
	// Bot: a bot (dev or fill), for the name plate.
	Bot bool `json:"bot,omitempty"`
	// M6: the player's nation (-1 none; mobs and summons-only actors too),
	// whether it fights as a 傭兵, and its clan banner
	Nation int `json:"nation"`
	// M14: the horse's gear (slot → gear id; looks); none where there are no horses
	Horse map[string]string `json:"horse,omitempty"`
}

// channelMsg: actor ID started (on) or ended its channel skill.
type channelMsg struct {
	T     string `json:"t"`
	ID    uint32 `json:"id"`
	Skill string `json:"skill"`
	On    bool   `json:"on"`
}

type leftMsg struct {
	T  string `json:"t"`
	ID uint32 `json:"id"`
}

// styleSecret: before a war starts (Queue, Preparation) a player's style is
// its own team's: the other team gets the player message without it, so a
// team never learns the enemy's composition before the battle (the bodies
// show it from Active on; startWar sends the styles to everyone).
func (g *Game) styleSecret() bool {
	w := g.lobby.war
	return w != nil && g.rng == nil && g.tut == nil && (w.Phase == war.Queue || w.Phase == war.Preparation)
}

// playerMsgFor is e's player message as recipient to may get it
// (styleSecret).
func (g *Game) playerMsgFor(e, to *entity) playerMsg {
	m := g.playerMsg(e)
	if g.styleSecret() && to.actor.Team != e.actor.Team {
		m.Style = ""
	}
	return m
}

// broadcastPlayer sends e's player message to everyone; while styleSecret,
// the other team gets it without the style.
func (g *Game) broadcastPlayer(e *entity) {
	m := g.playerMsg(e)
	g.broadcast(m)
	if g.styleSecret() && e.actor.Team < combat.TeamNeutral {
		o := &g.bcast[len(g.bcast)-1]
		o.own = e.actor.Team + 1
		m.Style = ""
		o.alt = mustJSON(m)
	}
}

func (g *Game) playerMsg(e *entity) playerMsg {
	m := playerMsg{T: "player", ID: e.id, Name: e.name, Team: int(e.actor.Team), Kind: int(e.actor.Kind), Style: e.style, MaxHP: e.actor.MaxHP, Offline: e.offline, Summon: e.actor.Summon, Bot: e.bot,
		Nation: -1}
	if e.c != nil || e.seat != nil {
		m.Nation = e.nation
	}
	if e.horse != nil {
		m.Horse = e.horse.set
	}
	return m
}

func mustJSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}

// outMsg is one broadcast. With n > 0 it concerns up to two points (actors
// or positions with their team): a recipient gets it only if one of them is
// on its own team or within tuning enemy_visible_m (horizontal) of it — the
// snapshot culling rule, so far enemies' casts/hits/statuses/projectiles/
// moves do not leak. A point of a stealthed actor (hidden) counts for a
// recipient not on its team only within tuning stealth_reveal_m. Messages
// carry a position only for actors that just left stealth, never for one
// still hidden, so another point may still make them visible.
//
// Secret points (P2c) narrow that further. A message whose fields reveal a
// position that may be an enemy's (a projectile's target or impact, a
// ground aim) or a building's live HP lists those points in sec. For each
// recipient a secret point binds (secretPt.binds) the full message b is sent
// only if the recipient covers the point (secretPt via Game.covers);
// otherwise it gets alt (the message without those fields), or nothing when
// alt is nil. An allied point thus no longer carries an enemy's position to
// teammates who see it neither themselves nor in the team radar.
type outMsg struct {
	b   []byte
	n   int
	pts [2]visPt
	sec []secretPt
	alt []byte
	// own: team+1 of the only recipients of b (0: everyone); the other
	// team gets alt (broadcastPlayer: a style is the team's own before the
	// war starts)
	own uint8
}

// secretPt is a point a message reveals.
type secretPt struct {
	x, z float64
	team uint8
	// foe: the point may be a foe of team (an aim or impact of team's
	// actor): it binds team's members. Otherwise it is team's own (an
	// actor): it binds everyone else. all: it binds everyone.
	foe, all bool
	hidden   bool // a stealthed actor: covered only within stealth_reveal_m, never by radar
	obs      bool // covered when the recipient's team observes it (seen.go), not by the recipient's view
}

func (p *secretPt) binds(v *entity) bool {
	switch {
	case p.all:
		return true
	case p.foe:
		return v.actor.Team == p.team
	}
	return v.actor.Team != p.team
}

// isPlayerActor reports whether actor id exists and is not a building.
func (g *Game) isPlayerActor(id uint32) bool {
	a := g.eng.Actor(id)
	return a != nil && a.Kind != combat.KindBuilding
}

// dstSecret is the secret point of a message that names player actor id as
// its target (hit, blocked hit, status, kill, respawn): it binds everyone
// off id's team, and a stealthed actor is covered only within
// stealth_reveal_m. Without it a far teammate of the attacker learns which
// enemy an ally's straight shot struck in the tick it ended, which with
// the shot's pos/vel places the enemy. nil for a building or a gone actor.
func (g *Game) dstSecret(id uint32) []secretPt {
	if !g.isPlayerActor(id) {
		return nil
	}
	d := g.actorPt(id)
	return []secretPt{{x: d.x, z: d.z, team: d.team, hidden: d.hidden}}
}

// foePt is (x, z) as a possible foe of actor id (all recipients if it is gone).
func (g *Game) foePt(id uint32, x, z float64) secretPt {
	if a := g.eng.Actor(id); a != nil {
		return secretPt{x: x, z: z, team: a.Team, foe: true}
	}
	return secretPt{x: x, z: z, all: true}
}

type visPt struct {
	team   uint8
	x, z   float64
	hidden bool // the actor is stealthed: enemies see it only within stealth_reveal_m
}

// broadcast sends v to everyone.
func (g *Game) broadcast(v any) { g.bcast = append(g.bcast, outMsg{b: mustJSON(v)}) }

// broadcastAbout sends v to the recipients who may see one of pts (nil
// points are skipped; with none left, everyone gets it).
func (g *Game) broadcastAbout(v any, pts ...*visPt) {
	m := outMsg{b: mustJSON(v)}
	for _, p := range pts {
		if p != nil && m.n < len(m.pts) {
			m.pts[m.n] = *p
			m.n++
		}
	}
	g.bcast = append(g.bcast, m)
}

// broadcastGuarded is broadcastAbout with secret points secs and the
// fallback alt (nil: none) for recipients that do not cover them.
func (g *Game) broadcastGuarded(v, alt any, secs []secretPt, pts ...*visPt) {
	g.broadcastAbout(v, pts...)
	if len(secs) == 0 {
		return
	}
	m := &g.bcast[len(g.bcast)-1]
	m.sec = secs
	if alt != nil {
		m.alt = mustJSON(alt)
	}
}

// teamRadar is team's radar circles and sources, computed once per flush
// (nil: not a side).
func (g *Game) teamRadar(team uint8) *teamSight {
	if int(team) >= len(g.flushCS) {
		return nil
	}
	if !g.flushOK[team] {
		g.sightOf(team, &g.flushCS[team])
		g.flushOK[team] = true
	}
	return &g.flushCS[team]
}

// covers reports whether recipient v may learn secret point p: a hidden
// actor within stealth_reveal_m of v; an obs point observed by v's team;
// otherwise within enemy_visible_m of v (its own snapshot range) or inside
// its team radar.
func (g *Game) covers(p *secretPt, v *entity) bool {
	team := v.actor.Team
	sight := g.teamRadar(team)
	if p.obs {
		return sight != nil && sight.observed(p.x, p.z)
	}
	dx, dz := p.x-v.actor.X, p.z-v.actor.Z
	d2 := dx*dx + dz*dz
	if p.hidden {
		r := g.m.Tuning.StealthRevealM
		return d2 <= r*r
	}
	if r := g.m.Tuning.EnemyVisibleM; d2 <= r*r {
		return true
	}
	if sight == nil {
		return false
	}
	in, _ := inRadar(sight.cs, p.x, p.z)
	return in
}

// payload is what recipient v gets of m: nil for nothing.
func (g *Game) payload(m *outMsg, v *entity) []byte {
	if !g.visibleTo(m, v) {
		return nil
	}
	if m.own > 0 && v.actor.Team != m.own-1 {
		return m.alt
	}
	for i := range m.sec {
		if p := &m.sec[i]; p.binds(v) && !g.covers(p, v) {
			return m.alt
		}
	}
	return m.b
}

// actorPt is the culling point of a combat actor (player, dummy or
// building), or nil if it is gone.
func (g *Game) actorPt(id uint32) *visPt {
	a := g.eng.Actor(id)
	if a == nil {
		return nil
	}
	return &visPt{a.Team, a.X, a.Z, a.Status("stealth", g.nowMs) != nil}
}

// hiddenFrom reports whether o is stealthed and v, an enemy of it, is
// farther from it than tuning stealth_reveal_m (horizontal): v must not be
// told where o is.
func (g *Game) hiddenFrom(o, v *entity) bool {
	if o.actor.Team == v.actor.Team || o.actor.Status("stealth", g.nowMs) == nil {
		return false
	}
	dx, dz := o.actor.X-v.actor.X, o.actor.Z-v.actor.Z
	r := g.m.Tuning.StealthRevealM
	return dx*dx+dz*dz > r*r
}

// teamPt is pos with the team of actor id (a projectile's position).
func (g *Game) teamPt(id uint32, pos [3]float64) *visPt {
	a := g.eng.Actor(id)
	if a == nil {
		return nil
	}
	return &visPt{team: a.Team, x: pos[0], z: pos[2]}
}

// visibleTo reports whether recipient v may get m.
func (g *Game) visibleTo(m *outMsg, v *entity) bool {
	if m.n == 0 {
		return true
	}
	vis2 := g.m.Tuning.EnemyVisibleM * g.m.Tuning.EnemyVisibleM
	rev2 := g.m.Tuning.StealthRevealM * g.m.Tuning.StealthRevealM
	seen := false
	for _, p := range m.pts[:m.n] {
		if p.team == v.actor.Team {
			seen = true
			continue
		}
		dx, dz := p.x-v.actor.X, p.z-v.actor.Z
		d2 := dx*dx + dz*dz
		if p.hidden && d2 > rev2 {
			continue // too far to see it: this point does not vote
		}
		if d2 <= vis2 {
			seen = true
		}
	}
	return seen
}

func (g *Game) send(e *entity, v any) {
	if e.online() {
		g.direct[e] = append(g.direct[e], mustJSON(v))
	}
}

// sendPayload queues a marshalled message (JSON, or a binary payload:
// wirebin.go) for e like send. p may be shared by several recipients; it
// is not modified afterwards.
func (g *Game) sendPayload(e *entity, p []byte) {
	if e.online() {
		g.direct[e] = append(g.direct[e], p)
	}
}

// flush sends this tick's JSON: per client, its direct messages (roster,
// castFail) first, then the broadcasts, in creation order.
func (g *Game) flush() {
	for _, e := range g.order {
		if !e.online() {
			continue
		}
		for _, p := range g.direct[e] {
			g.sendJSON(e.c, p)
		}
		for i := range g.bcast {
			if b := g.payload(&g.bcast[i], e); b != nil {
				g.sendJSON(e.c, b)
			}
		}
	}
	g.bcast = g.bcast[:0]
	g.flushOK = [2]bool{}
	clear(g.direct)
}
