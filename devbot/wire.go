// Package devbot is the development test bot (server flag -dev-bots N,
// and cmd/devbot for a running server). A bot is an ordinary client: it
// joins with the same join frame as the browser, reads only what the
// server sends (netframe JSON frames and sim snapshot datagrams), and acts
// only through InputRec datagrams (30 Hz, Seq from 1) and the same C→S
// JSON commands (build, trade, tradeAccept, warehouse). It never touches
// the server's state: besides the wire it reads only the static files a
// browser downloads too (master/tuning data and the map), and keeps its
// own copy of what the server told it.
//
// A Bot is not safe for concurrent use: feed it frames and datagrams and
// call Tick from one goroutine (Run does that over a live session; tests
// drive it in lockstep with the game's tick).
package devbot

import (
	"cmp"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"

	"ryoiki/data"
	"ryoiki/mapdata"
	"ryoiki/netframe"
	"ryoiki/sim"
)

// Wire constants the bot reads from snapshots (sim/protocol.go; the same
// numbers as client/src/protocol.ts St and Kind).
const (
	KindInfantry = 0
	KindBuilding = 1
	KindDummy    = 2 // a training dummy
	KindSummon   = 3 // a player body while summoned

	StateIdle = 0
	StateJump = 5
	StateDead = 9
)

// Config is what a bot knows before joining: the static data a browser
// downloads too.
type Config struct {
	Index  int          // bot number from 0: decides role, name and random seed
	Seed   uint64       // mixed into the random seed with Index (0 = by Index alone)
	Master *data.Master // master + tuning (read only)
	Map    *mapdata.Map // the bot side's own map copy (read only; not the server's)
	Mode   string       // mode id (war_5)
	Name   string       // "" = a generated placeholder name
	Style  string       // "" = the role's style
	Ticket string       // a lobby sortie ticket sent with join ("" = direct join)
	// Crafted: join with CraftedLoadout (the style's crafted skills; the
	// server must own every weapon for it: -dev-crafted) instead of the
	// style's default.
	Crafted bool
	Path    PathMode // path finder (default: the navmesh)
	// AI selects the front fighting logic: AIv1 (the earlier, per-bot
	// one) or AIv2 (team tactics: tactics.go); "" = DefaultAI. AITeams,
	// when an entry is set, overrides it for the bot's team (decided by
	// the server at welcome), so two AIs can fight each other.
	AI      string
	AITeams [2]string
	// Difficulty centres the AIv2 bots' skill levels (human.go): 0..1,
	// 0 = DefaultDifficulty. Each bot's level is drawn around it.
	Difficulty float64
	// Army: the team commander hub shared by the bots of this process in
	// the same war (army.go; big modes, AIv2). nil: no commander.
	Army *ArmyHub
	// NoRide: the bot never rides its horse (M14; bot-war comparisons)
	NoRide bool
	Logf   func(string, ...any)
}

// AI versions (Config.AI).
const (
	AIv1 = "v1"
	AIv2 = "v2" // team tactics with human reactions and mistakes (human.go)
	// AIv2Perfect is AIv2 with frame-perfect reactions (no human layer):
	// for comparison only.
	AIv2Perfect = "v2p"
)

// DefaultAI is the AI of a bot with no Config.AI: AIv2 (human-like).
// TestBotAIDuel, full wars, sides swapped: war_50 seeds 1-5 v2 beat v1
// 8/10 (K/D 1.09; the perfect v2p 10/10, K/D 1.46), war_5 seeds 1-30
// 38/60 (K/D 1.31).
const DefaultAI = AIv2

// ParseAISpec parses an AI choice for a set of bots: "" (DefaultAI), one
// AI for every bot ("v2"), or one per team ("v2/v1": team 0 / team 1).
// Set the results as Config.AI and Config.AITeams.
func ParseAISpec(s string) (ai string, teams [2]string, err error) {
	if a, b, ok := strings.Cut(s, "/"); ok {
		if teams[0], err = ParseAI(a); err == nil {
			teams[1], err = ParseAI(b)
		}
		return DefaultAI, teams, err
	}
	ai, err = ParseAI(s)
	return ai, teams, err
}

// ParseAI checks an AI name ("" = DefaultAI).
func ParseAI(s string) (string, error) {
	switch s {
	case "":
		return DefaultAI, nil
	case AIv1, AIv2, AIv2Perfect:
		return s, nil
	}
	return "", fmt.Errorf("devbot: AI %q (want v1, v2 or v2p)", s)
}

// PathMode selects the bots' path finder.
type PathMode int

const (
	// PathNavmesh: botnav (a Recast navmesh of the map and the known
	// buildings' boxes, followed with a path corridor). The default.
	PathNavmesh PathMode = iota
	// PathGrid: mapdata.FindPathAvoid (A* over the 256×256 mask cells,
	// buildings as avoided rectangles), the earlier path finder.
	PathGrid
)

// ParsePathMode parses "navmesh" (or "") and "grid".
func ParsePathMode(s string) (PathMode, error) {
	switch s {
	case "", "navmesh":
		return PathNavmesh, nil
	case "grid":
		return PathGrid, nil
	}
	return 0, fmt.Errorf("devbot: path mode %q (want navmesh or grid)", s)
}

func (m PathMode) String() string {
	if m == PathGrid {
		return "grid"
	}
	return "navmesh"
}

// NavStats count how walking toward goals went (walkTo, stepWalk).
type NavStats struct {
	WalkTicks int // ticks spent walking toward a goal
	// StuckEpisodes: the stuck rule fired (less than 1 m of progress in
	// 1.5 s (war) while walking)
	StuckEpisodes int
	// FreeStuck: stuck episodes in which the bot walked (walkTo) every
	// tick, idle (not casting or hit) and not rooted: the ones the path
	// (not the fight) is to blame for
	FreeStuck int
	// FreeAt: where the first free stuck episodes happened (x, z; at most
	// 64; tests use it to find a map's trap spots)
	FreeAt [][2]float32 `json:"-"`
	// Falls: the body came down more than fallM below where it last stood
	// (off a ledge, a ramp's side, a bridge; M12), and FallAt where it
	// landed (at most 64)
	Falls  int
	FallAt [][2]float32 `json:"-"`
	// the move guard (M12, guard.go): walks turned aside, walks stopped,
	// side-steps turned to the other side and side-steps dropped because
	// they would leave the navmesh
	GuardTurns, GuardStops, GuardSteps, GuardStepStops int
	NoRouteTicks                                       int // walking ticks without a route (search failed: straight-line fallback or standing)
	PartialTicks                                       int // walking ticks on a route that ends short of the goal (grid: a goal offset; navmesh: a partial path)
	Searches                                           int // path searches
	Failed                                             int // searches that found no route
	Arrived                                            int // walks that reached their goal
	GaveUp                                             int // walks that ended without arriving (no route, stuck too often, too long)
}

// Stats is what a bot saw on the wire (tests and logs).
type Stats struct {
	ID      uint32
	Team    int
	Role    Role
	Inputs  uint32         // input records sent (= last Seq)
	Acked   uint32         // the newest snapshot ackSeq (inputs the server applied)
	Snaps   int            // snapshots received
	Casts   int            // cast presses sent
	ReqOK   map[string]int // reqResult ok by op (build, trade, tradeAccept, warehouse)
	ReqFail map[string]int // reqResult refused, by code
	Kills   int            // kill messages with src = this bot
	Deaths  int
	Phases  []string // phase changes seen, in order
	Result  *Result  // the last war result seen
	// TowersDone[t]: most completed territory towers of team t seen in one
	// buildings message.
	TowersDone [2]int
	Summons    map[string]int // summons this bot became, by type (player messages)
	// CannonHits: hit messages of this bot's cannon on a building.
	CannonHits int
	Errors     []string // error{code} frames
	Nav        NavStats
	// Dodge: direct enemy skill hits on the bot on foot, dodged (blocked
	// while stepping) or taken, by class (DodgeArea, DodgeAimedSlow,
	// DodgeAimedFast)
	Dodge [dodgeClasses]DodgeStat
	// Ride: the bot's riding (M14, ride.go)
	Ride RideStats
	// Behave: fidgeting measurements of a front bot (behave.go)
	Behave BehaveStats
	// Flow: how often the bot looks stopped (flow.go)
	Flow FlowStats
	// Pings: human radio calls heard and answered (ping.go)
	Pings Pings
	// Thinks: Active ticks the brain decided anew (the others repeated
	// the last input: the think-rate LOD, brain.go quiet), and ActiveTicks
	// all Active ticks alive
	Thinks, ActiveTicks int
}

// Result is the war result as the bot received it.
type Result struct {
	Winner int     `json:"winner"`
	Reason string  `json:"reason"`
	Stats  []RStat `json:"stats"`
}

// RStat is one result line.
type RStat struct {
	ID     uint32 `json:"id"`
	Name   string `json:"name"`
	Team   int    `json:"team"`
	Kills  int    `json:"kills"`
	Deaths int    `json:"deaths"`
	Builds int    `json:"builds"`
	Mined  int    `json:"mined"`
}

// entity is the latest snapshot view of another actor.
type entity struct {
	id     uint32
	team   int
	kind   int
	x, y   float64
	z      float64
	hp     int
	maxHP  int
	state  int
	crouch bool
	status uint32  // status bits (snapshot; the healer reads its allies' debuffs)
	name   string  // from the player message
	summon string  // summon type from the player message; "" = on foot
	style  string  // infantry style from the player message
	yaw    float64 // facing (snapshot, 8-bit)
	tick   uint32  // snapshot tick last seen

	// AIv2 bookkeeping (tactics.go), in brain ticks
	vx, vz    float64 // smoothed velocity (m/s) from the snapshots
	seenAt    int     // brain tick of the last position update
	teamDmg   float64 // damage the bot's team dealt it (hit messages), decayed
	teamDmgAt int
	atk       uint32 // the last of the bot's team it hit (hit messages)
	atkAt     int
}

type building struct {
	ID    uint32  `json:"id"`
	Type  string  `json:"type"`
	Team  int     `json:"team"`
	HP    int     `json:"hp"`
	X     float64 `json:"x"`
	Z     float64 `json:"z"`
	Rot   int     `json:"rot"`
	Done  bool    `json:"done"`
	Owner uint32  `json:"owner"`
}

type playerInfo struct {
	name, summon, style string
	team                int
}

type offer struct {
	req  string
	from uint32
	n    int
}

// Bot is one test bot: wire state plus a role brain (brain.go).
type Bot struct {
	cfg   Config
	m     *data.Master
	rules *data.Rules
	mp    *mapdata.Map
	// mapSize: the map size snapshot positions are quantized over (welcome
	// mapInfo.size; the own map copy's until then)
	mapSize float32
	rng     uint64
	name    string
	style   string
	logf    func(string, ...any)

	// from welcome
	welcomed bool
	id       uint32
	team     int
	loadout  []string
	bases    [2][2]float64

	// war
	phase        string
	phaseUntilMs int64
	nowMs        int64
	gauge        [2]float64 // the sides' war HP (display units), from the war messages

	// self (snapshots)
	snapDec  sim.SnapDecoder // the session's snapshot decoder (MsgSnapD bases)
	bldBin   BldState        // the binary building list (wirebin.go)
	snapTick uint32
	haveSelf bool
	pos      [3]float64
	onGround bool
	hp, pw   int
	maxHP    int
	state    int
	status   uint32 // own status bits (snapshot; bit k = k-th sorted master status ID)
	summon   string // own summon type (player message); "" = on foot
	// M14: riding (snapshot body and horse fields)
	mounted           bool
	stamUsed          float32 // sprint stamina spent (sim Body.StaminaUsed)
	winded            bool
	rideV, rideYaw    float32
	horseHP, horseMax int
	horseFlags        uint8
	ents              map[uint32]*entity
	// players: the name, team and summon of every other player from the
	// player messages (kept while the player is out of sight, unlike ents)
	players map[uint32]playerInfo
	// humans: the players whose names are not bot names (brain.go quiet)
	humans map[uint32]bool
	// playerSummonN: the bot's teammates summoned by the player messages
	// (playerSummons), counted again when one comes (-1: to count)
	playerSummonN    int
	playerSummonTeam int

	// economy and buildings
	held, warehouse int
	terrGrid        int
	terr            []uint8 // grid×grid owner (0 none, 1 A, 2 B, 3 both)
	blds            []building
	offers          []offer
	// boxes: the collision boxes of the completed buildings (the boxes
	// message without the map props), boxGen counts the messages
	boxes  []sim.Box
	boxGen int

	// output
	seq    uint32
	recs   []sim.InputRec // the last records sent (redundant datagram)
	frames [][]byte
	reqN   int
	dgram  []byte

	stats Stats
	br    brain

	statusBit map[string]uint32 // master status ID -> its bit in status
	enemyBuf  []*entity         // enemies() result, reused
	allyBuf   []*entity         // allies() result, reused
	enemyKey  listKey           // what enemyBuf was listed for
	allyKey   listKey
	entsGen   int64  // bumped by every snapshot and frame (listKey)
	forgotAt  uint32 // the server tick of the last forget pass
}

// New makes a bot. It panics on unusable static data (a programming error
// of the caller: the server checked the same data at start).
func New(cfg Config) *Bot {
	if cfg.Mode == "" {
		cfg.Mode = "war_5"
	}
	r, err := cfg.Master.Rules(cfg.Mode)
	if err != nil {
		panic("devbot: " + err.Error())
	}
	b := &Bot{cfg: cfg, m: cfg.Master, rules: r, mp: cfg.Map, ents: map[uint32]*entity{}, players: map[uint32]playerInfo{}, humans: map[uint32]bool{}, playerSummonN: -1, team: -1, logf: cfg.Logf}
	if cfg.Map != nil && cfg.Map.World != nil {
		b.mapSize = cfg.Map.World.Size
	}
	b.rng = uint64(cfg.Index)*0x9E3779B97F4A7C15 + 0x632BE59BD9B4E019 + cfg.Seed*0xD1B54A32D192ED03 // deterministic per index and seed
	ids := make([]string, 0, len(cfg.Master.Statuses))
	for id := range cfg.Master.Statuses {
		ids = append(ids, id)
	}
	sort.Strings(ids) // the server's statusBits order (sorted master status IDs)
	b.statusBit = make(map[string]uint32, len(ids))
	for k, id := range ids {
		if k < 32 {
			b.statusBit[id] = 1 << k
		}
	}
	b.stats.ReqOK, b.stats.ReqFail, b.stats.Summons = map[string]int{}, map[string]int{}, map[string]int{}
	b.stats.Role = RoleIn(cfg.Index, r.Mode.PlayersPerTeam)
	b.name = cfg.Name
	if b.name == "" {
		b.name = Name(cfg.Index)
	}
	b.style = cfg.Style
	if b.style == "" {
		b.style = StyleOf(cfg.Index)
	}
	if b.logf == nil {
		b.logf = func(string, ...any) {}
	}
	b.br.init(b)
	b.br.skill = skillLevel(cfg.Index, cfg.Seed, cfg.Difficulty)
	return b
}

// aiFor is the AI the bot plays on team (Config.AITeams, Config.AI).
func (b *Bot) aiFor(team int) string {
	if team >= 0 && team < 2 && b.cfg.AITeams[team] != "" {
		return b.cfg.AITeams[team]
	}
	if b.cfg.AI == "" {
		return DefaultAI
	}
	return b.cfg.AI
}

// AI is the AI the bot plays (known for sure after welcome).
func (b *Bot) AI() string { return b.aiFor(b.team) }

// Name of the bot (as sent in join).
func (b *Bot) Name() string { return b.name }

// Stats returns a copy of what the bot saw so far.
func (b *Bot) Stats() Stats {
	s := b.stats
	s.ID, s.Team, s.Inputs = b.id, b.team, b.seq
	s.ReqOK, s.ReqFail, s.Summons = clone(b.stats.ReqOK), clone(b.stats.ReqFail), clone(b.stats.Summons)
	s.Phases = append([]string(nil), b.stats.Phases...)
	s.Errors = append([]string(nil), b.stats.Errors...)
	return s
}

func clone(m map[string]int) map[string]int {
	o := make(map[string]int, len(m))
	for k, v := range m {
		o[k] = v
	}
	return o
}

// JoinFrame is the payload of the first FrJSON frame (the same join as the
// browser's; empty loadout = the style's default, Config.Crafted =
// CraftedLoadout; the team is the server's choice).
func (b *Bot) JoinFrame() []byte {
	lo := []string{}
	if b.cfg.Crafted {
		lo = CraftedLoadout(b.m, b.style)
	}
	j := map[string]any{"t": "join", "name": b.name, "style": b.style, "loadout": lo, "version": b.m.Version, "bin": 1}
	if b.cfg.Ticket != "" {
		j["ticket"] = b.cfg.Ticket
	}
	p, _ := json.Marshal(j)
	return p
}

// rand is a small deterministic generator (splitmix64), seeded by Index.
func (b *Bot) rand() float64 {
	b.rng += 0x9E3779B97F4A7C15
	z := b.rng
	z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9
	z = (z ^ (z >> 27)) * 0x94D049BB133111EB
	z ^= z >> 31
	return float64(z>>11) / (1 << 53)
}

// --- incoming ------------------------------------------------------------

// HandleFrame takes one S→C reliable frame.
func (b *Bot) HandleFrame(t uint8, p []byte) {
	b.entsGen++
	if t == netframe.FrBinary {
		b.handleBinary(p)
		return
	}
	if t != netframe.FrJSON {
		return
	}
	var h struct {
		T string `json:"t"`
	}
	if json.Unmarshal(p, &h) != nil {
		return
	}
	switch h.T {
	case "welcome":
		var w struct {
			ID      uint32   `json:"id"`
			Team    int      `json:"team"`
			Loadout []string `json:"loadout"`
			MapInfo *struct {
				Size  float64       `json:"size"`
				Bases [2][2]float64 `json:"bases"`
			} `json:"mapInfo"`
		}
		if json.Unmarshal(p, &w) != nil {
			return
		}
		b.welcomed, b.id, b.team, b.loadout = true, w.ID, w.Team, w.Loadout
		ai := b.aiFor(w.Team)
		b.br.v2 = ai == AIv2 || ai == AIv2Perfect
		b.br.human = ai == AIv2
		if w.MapInfo != nil {
			b.bases = w.MapInfo.Bases
			if w.MapInfo.Size > 0 {
				b.mapSize = float32(w.MapInfo.Size)
			}
		} else {
			for i, v := range b.mp.Bases {
				b.bases[i] = [2]float64{v.X, v.Z}
			}
		}
		b.logf("bot %s: welcome id=%d team=%d role=%s", b.name, b.id, b.team, b.stats.Role)
	case "error":
		var e struct {
			Code string `json:"code"`
		}
		json.Unmarshal(p, &e)
		b.stats.Errors = append(b.stats.Errors, e.Code)
	case "loadout":
		var l struct {
			Skills []string `json:"skills"`
		}
		if json.Unmarshal(p, &l) == nil {
			b.loadout = l.Skills
		}
	case "war":
		var w struct {
			Phase        string     `json:"phase"`
			PhaseUntilMs int64      `json:"phaseUntilMs"`
			NowMs        int64      `json:"nowMs"`
			Gauge        [2]float64 `json:"gauge"`
			Result       *Result    `json:"result"`
		}
		if json.Unmarshal(p, &w) != nil {
			return
		}
		if w.Phase != b.phase {
			b.stats.Phases = append(b.stats.Phases, w.Phase)
			b.br.phaseChanged(w.Phase)
		}
		b.phase, b.phaseUntilMs, b.nowMs, b.gauge = w.Phase, w.PhaseUntilMs, w.NowMs, w.Gauge
		if w.Result != nil {
			b.stats.Result = w.Result
		}
	case "territory":
		var tm struct {
			Grid    int     `json:"grid"`
			Rows    [][]int `json:"rows"`
			RowIdx  []int   `json:"rowIdx"`  // a patch (server/wirebin.go): these rows only
			RowData [][]int `json:"rowData"` // their new contents
		}
		if json.Unmarshal(p, &tm) != nil || tm.Grid <= 0 {
			return
		}
		g := tm.Grid
		var terr []uint8
		switch {
		case tm.Rows == nil && len(tm.RowIdx) == len(tm.RowData) && b.terrGrid == g && len(b.terr) == g*g:
			terr = slices.Clone(b.terr)
			tm.Rows = make([][]int, g)
			for k, j := range tm.RowIdx {
				if j < 0 || j >= g {
					return
				}
				tm.Rows[j] = tm.RowData[k]
			}
		case len(tm.Rows) == g:
			terr = make([]uint8, g*g)
		default:
			return
		}
		for j, row := range tm.Rows {
			if row == nil {
				continue // not in the patch
			}
			i := 0
			for k := 0; k+1 < len(row); k += 2 {
				for n := 0; n < row[k+1] && i < g; n++ {
					terr[j*g+i] = uint8(row[k])
					i++
				}
			}
		}
		b.terrGrid, b.terr = g, terr
	case "econ":
		var e struct {
			Held      int `json:"held"`
			Warehouse int `json:"warehouse"`
		}
		if json.Unmarshal(p, &e) == nil {
			b.held, b.warehouse = e.Held, e.Warehouse
		}
	case "boxes":
		var l struct {
			Boxes []struct {
				Min [3]float64 `json:"min"`
				Max [3]float64 `json:"max"`
				ID  uint32     `json:"id"`
			} `json:"boxes"`
		}
		if json.Unmarshal(p, &l) != nil {
			return
		}
		b.boxes = b.boxes[:0]
		for _, x := range l.Boxes {
			if x.ID&mapdata.PropIDBase != 0 && (b.mp == nil || int(x.ID&^mapdata.PropIDBase) < len(b.mp.Props)) {
				continue // a map prop: already in the navmesh (a run's gates follow the props)
			}
			bx := sim.Box{ID: x.ID}
			for k := 0; k < 3; k++ {
				bx.Min[k], bx.Max[k] = float32(x.Min[k]), float32(x.Max[k])
			}
			b.boxes = append(b.boxes, bx)
		}
		b.boxGen++
	case "buildings":
		var l struct {
			List []building `json:"list"`
		}
		if json.Unmarshal(p, &l) != nil {
			return
		}
		b.setBuildings(l.List)
	case "reqResult":
		var r struct {
			Op   string `json:"op"`
			Req  string `json:"req"`
			OK   bool   `json:"ok"`
			Code string `json:"code"`
		}
		if json.Unmarshal(p, &r) != nil {
			return
		}
		if r.OK {
			b.stats.ReqOK[r.Op]++
		} else {
			b.stats.ReqFail[r.Op+":"+r.Code]++
		}
		b.br.reqResult(r.Op, r.Req, r.OK, r.Code)
	case "player":
		var pl struct {
			ID     uint32 `json:"id"`
			Name   string `json:"name"`
			Team   int    `json:"team"`
			Summon string `json:"summon"`
			Style  string `json:"style"`
		}
		if json.Unmarshal(p, &pl) != nil {
			return
		}
		if pl.ID == b.id {
			if pl.Summon != b.summon {
				if pl.Summon != "" {
					b.stats.Summons[pl.Summon]++
				}
				b.summon = pl.Summon
				b.br.formChanged()
			}
			return
		}
		if pl.Summon != "" {
			delete(b.br.given, pl.ID) // it spent what it was given
		}
		b.players[pl.ID] = playerInfo{name: pl.Name, summon: pl.Summon, style: pl.Style, team: pl.Team}
		b.playerSummonN = -1
		if _, bot := IndexOfName(pl.Name); !bot && pl.Name != "" {
			b.humans[pl.ID] = true // think-rate LOD (brain.go quiet)
		} else {
			delete(b.humans, pl.ID)
		}
		// the style stays the infantry one while summoned; only summon says what the body is
		o := b.ents[pl.ID]
		if o == nil {
			o = &entity{id: pl.ID}
			b.ents[pl.ID] = o
		}
		o.summon, o.name, o.style = pl.Summon, pl.Name, pl.Style
	case "channel":
		var c struct {
			ID    uint32 `json:"id"`
			Skill string `json:"skill"`
			On    bool   `json:"on"`
		}
		if json.Unmarshal(p, &c) == nil && c.ID == b.id {
			b.br.channel = c.On
		}
	case "cast":
		var c struct {
			ID    uint32 `json:"id"`
			Skill string `json:"skill"`
			Aim   struct {
				Yaw float64 `json:"yaw"`
				GX  float64 `json:"gx"`
				GZ  float64 `json:"gz"`
			} `json:"aim"`
		}
		if json.Unmarshal(p, &c) == nil && c.ID != b.id {
			b.br.noteCast2(c.ID, c.Skill, c.Aim.Yaw, c.Aim.GX, c.Aim.GZ)
		}
	case "hit":
		var h struct {
			Src     uint32 `json:"src"`
			Dst     uint32 `json:"dst"`
			Skill   string `json:"skill"`
			Amount  int    `json:"amount"`
			Status  string `json:"status"`
			Blocked bool   `json:"blocked"`
		}
		if json.Unmarshal(p, &h) != nil {
			return
		}
		b.br.noteHit(h.Src, h.Dst, h.Amount)
		if h.Dst == b.id {
			b.noteDodge(h.Skill, h.Amount, h.Status, h.Blocked)
		}
		if h.Src != b.id || h.Skill != "cannon" {
			return
		}
		for _, x := range b.blds {
			if x.ID == h.Dst {
				b.stats.CannonHits++
				break
			}
		}
	case "tradeOffer":
		var o struct {
			Req  string `json:"req"`
			From uint32 `json:"from"`
			N    int    `json:"n"`
		}
		if json.Unmarshal(p, &o) == nil {
			b.offers = append(b.offers, offer{o.Req, o.From, o.N})
		}
	case "radio":
		var r struct {
			From uint32  `json:"from"`
			Line string  `json:"line"`
			X    float64 `json:"x"`
			Z    float64 `json:"z"`
		}
		if json.Unmarshal(p, &r) == nil {
			b.br.notePing(r.From, r.Line, r.X, r.Z)
		}
	case "kill":
		var k struct {
			Src uint32 `json:"src"`
			Dst uint32 `json:"dst"`
		}
		if json.Unmarshal(p, &k) != nil {
			return
		}
		if e := b.ents[k.Dst]; k.Src == b.id && k.Dst != b.id && e != nil && isPlayerKind(e.kind) {
			b.stats.Kills++ // a player (not a building) this bot killed
		}
		if k.Dst == b.id {
			b.stats.Deaths++
		}
		if e := b.ents[k.Dst]; e == nil || isPlayerKind(e.kind) {
			b.br.armyKill(k.Dst)
		}
		delete(b.ents, k.Dst)
		delete(b.br.given, k.Dst) // its crystals dropped
	case "left":
		var l struct {
			ID uint32 `json:"id"`
		}
		if json.Unmarshal(p, &l) == nil {
			delete(b.ents, l.ID)
			delete(b.players, l.ID)
			b.playerSummonN = -1
			delete(b.humans, l.ID)
		}
	}
}

// HandleDatagram takes one S→C datagram (a snapshot), in arrival order
// (a delta-mode MsgSnapD needs every earlier one). A tick may come in
// several datagrams: the self block of the first one counts, the entities
// of all.
func (b *Bot) HandleDatagram(d []byte) {
	s, err := b.snapDec.Decode(d, b.mapSize)
	if err != nil || (b.haveSelf && s.Tick < b.snapTick) {
		return // malformed, or older than what we have (unordered transport)
	}
	if !s.NoSelf && (!b.haveSelf || s.Tick > b.snapTick) {
		b.snapTick, b.haveSelf = s.Tick, true
		b.stats.Snaps++
		b.stats.Acked = max(b.stats.Acked, s.AckSeq)
		body := s.Self.Body
		b.pos = [3]float64{float64(body[0]), float64(body[1]), float64(body[2])}
		b.onGround = body[5] != 0
		b.hp, b.maxHP, b.pw = int(s.Self.HP), int(s.Self.MaxHP), int(s.Self.Pw)
		b.state = int(s.Self.State)
		b.status = s.Self.StatusBits
		b.mounted, b.rideV, b.rideYaw = body[11] != 0, body[12], body[13]
		b.stamUsed, b.winded = body[15], body[17] != 0
		b.horseHP, b.horseMax, b.horseFlags = int(s.Self.HorseHP), int(s.Self.HorseMaxHP), s.Self.HorseFlags
	}
	for i := range s.Entities {
		e := &s.Entities[i]
		o := b.ents[e.ID]
		if o == nil {
			pi := b.players[e.ID]
			// (re-seen after a cull: what the player message said)
			o = &entity{id: e.ID, name: pi.name, summon: pi.summon, style: pi.style}
			b.ents[e.ID] = o
		}
		o.team, o.kind = int(e.KindTeam&3), int(e.KindTeam>>2&3)
		if dt := b.br.ticks - o.seenAt; o.seenAt > 0 && dt > 0 && dt < 15 {
			// smoothed velocity (m/s; the brain runs at 30 Hz)
			f := 30 / float64(dt)
			o.vx += (float64(e.X)-o.x)*f*0.5 - o.vx*0.5
			o.vz += (float64(e.Z)-o.z)*f*0.5 - o.vz*0.5
		} else if dt >= 15 || o.seenAt == 0 {
			o.vx, o.vz = 0, 0
		}
		if dt := b.br.ticks - o.seenAt; dt > 0 || o.seenAt == 0 {
			o.seenAt = b.br.ticks
		}
		o.x, o.y, o.z = float64(e.X), float64(e.Y), float64(e.Z)
		o.yaw = float64(e.Yaw) / 256 * 2 * math.Pi
		o.hp, o.maxHP = int(e.HP), 255 // HP is a sim.HPShare (1/255 of maxHP)
		o.state, o.crouch, o.tick = int(e.State), e.Flags&sim.EntCrouch != 0, s.Tick
		o.status = e.StatusBits
	}
	// forget what has not been seen for 2 s (out of range, culled): once
	// per server tick, not per datagram (a tick may bring several)
	if s.Tick != b.forgotAt {
		b.forgotAt = s.Tick
		for id, o := range b.ents {
			if s.Tick-o.tick > 60 {
				delete(b.ents, id)
			}
		}
	}
	b.entsGen++
}

// --- outgoing ------------------------------------------------------------

// Tick runs the brain for one server tick (call it at server_tick_hz) and
// returns the input datagram (nil before welcome) and the JSON command
// frames (FrJSON payloads) to send. The returned slices are valid until the
// next Tick.
func (b *Bot) Tick() (dgram []byte, frames [][]byte) {
	b.frames = b.frames[:0]
	if !b.welcomed {
		return nil, nil
	}
	in := b.br.tick()
	if b.br.sprint(in) {
		in.Buttons |= sim.BtnSprint
		b.stats.Flow.Sprint++
	}
	b.noteBehave(in)
	b.noteFlow(in)
	b.seq++
	in.Seq = b.seq
	if !finite(in.Yaw) || !finite(in.Pitch) || !finite(in.GX) || !finite(in.GZ) {
		in.Yaw, in.Pitch, in.GX, in.GZ = 0, 0, 0, 0
	}
	if in.Buttons&sim.BtnCast != 0 {
		b.stats.Casts++
	}
	b.recs = append(b.recs, in)
	if len(b.recs) > sim.MaxInputsPerDgm {
		b.recs = b.recs[len(b.recs)-sim.MaxInputsPerDgm:]
	}
	b.dgram = sim.EncodeInputs(b.dgram[:0], b.recs)
	return b.dgram, b.frames
}

// send queues a C→S JSON command for this tick.
func (b *Bot) send(v any) {
	p, err := json.Marshal(v)
	if err == nil {
		b.frames = append(b.frames, p)
	}
}

// nextReq is a new request_id (unique per session).
func (b *Bot) nextReq(op string) string {
	b.reqN++
	return fmt.Sprintf("%s-%d-%d", op, b.cfg.Index, b.reqN)
}

// loadoutNow is the skill bar the server casts from: the summon's skills
// while summoned (Rules.Summon), the infantry loadout otherwise.
func (b *Bot) loadoutNow() []string {
	if b.summon != "" {
		st, _ := b.rules.Summon(b.summon)
		return st.Skills
	}
	return b.loadout
}

// skillDef is the definition of a skill on loadoutNow (Rules.SummonSkill
// while summoned, master skills otherwise); nil if unknown.
func (b *Bot) skillDef(id string) *data.Skill {
	if b.summon != "" {
		sk, _ := b.rules.SummonSkill(id)
		return sk
	}
	return b.m.Skills[id]
}

// playerSummons counts the bot's summoned teammates by the player messages
// (cached until the next player or left message, or a team change).
func (b *Bot) playerSummons() int {
	if b.playerSummonN >= 0 && b.playerSummonTeam == b.team {
		return b.playerSummonN
	}
	n := 0
	for id, p := range b.players {
		if p.team == b.team && id != b.id && p.summon != "" {
			n++
		}
	}
	b.playerSummonN, b.playerSummonTeam = n, b.team
	return n
}

// isPlayerKind: a player body, on foot or summoned.
func isPlayerKind(k int) bool { return k == KindInfantry || k == KindSummon }

func finite(f float32) bool { return !math.IsNaN(float64(f)) && !math.IsInf(float64(f), 0) }

// enemies lists visible living enemy players (on foot or summoned),
// nearest first. The slice is reused: it is valid until the next call.
func (b *Bot) enemies() []*entity {
	k := b.listKey()
	if b.enemyKey == k {
		return b.enemyBuf
	}
	b.enemyKey = k
	out := b.enemyBuf[:0]
	for _, e := range b.ents {
		if isPlayerKind(e.kind) && e.team != b.team && e.team < 2 && e.state != StateDead && e.hp > 0 {
			out = append(out, e)
		}
	}
	b.byDist(out)
	b.enemyBuf = out
	return out
}

// allies lists visible living allied players, nearest first (reused like
// enemies).
func (b *Bot) allies() []*entity {
	k := b.listKey()
	if b.allyKey == k {
		return b.allyBuf
	}
	b.allyKey = k
	out := b.allyBuf[:0]
	for _, e := range b.ents {
		if isPlayerKind(e.kind) && e.team == b.team && e.id != b.id && e.state != StateDead && e.hp > 0 {
			out = append(out, e)
		}
	}
	b.byDist(out)
	b.allyBuf = out
	return out
}

// listKey says when enemies() and allies() must be listed again: a
// snapshot or frame came in (entsGen), the brain ticked, the own position
// moved or entities were added or removed. Without it they would scan
// and sort the whole entity map on each of their many calls per tick.
type listKey struct {
	gen, ticks int64
	n          int
	x, z       float64
	team       int
}

func (b *Bot) listKey() listKey {
	if noListCache {
		b.entsGen++ // never the same key
	}
	return listKey{gen: b.entsGen + 1, ticks: int64(b.br.ticks), n: len(b.ents), x: b.pos[0], z: b.pos[2], team: b.team}
}

// noListCache turns the cache off (unit tests that edit b.ents directly).
var noListCache bool

// byDist sorts es nearest first (ties by id), without allocating.
func (b *Bot) byDist(es []*entity) {
	slices.SortFunc(es, func(p, q *entity) int {
		dp, dq := b.dist2(p.x, p.z), b.dist2(q.x, q.z)
		switch {
		case dp < dq:
			return -1
		case dp > dq:
			return 1
		}
		return cmp.Compare(p.id, q.id)
	})
}

// hasStatus: the own character has status id (snapshot status bits).
// freeToWalk: the bot is idle (or jumping), alive and has no rooting
// status, so a walk input moves it.
func (b *Bot) freeToWalk() bool {
	if b.state != StateIdle && b.state != StateJump {
		return false
	}
	for _, id := range [...]string{"stun", "knockdown", "snare"} {
		if b.hasStatus(id) {
			return false
		}
	}
	return true
}

func (b *Bot) hasStatus(id string) bool {
	bit := b.statusBit[id]
	return bit != 0 && b.status&bit != 0
}

func (b *Bot) dist2(x, z float64) float64 {
	dx, dz := x-b.pos[0], z-b.pos[2]
	return dx*dx + dz*dz
}

func (b *Bot) dist(x, z float64) float64 { return math.Sqrt(b.dist2(x, z)) }

// dead: the own character is dead (snapshot state).
func (b *Bot) dead() bool { return b.state == StateDead || (b.haveSelf && b.hp == 0) }

// setBuildings takes a new building list (JSON or binary).
func (b *Bot) setBuildings(list []building) {
	b.blds = list
	var done [2]int
	for _, x := range list {
		if x.Done && x.Type == "territory_tower" && (x.Team == 0 || x.Team == 1) {
			done[x.Team]++
		}
	}
	for t := range done {
		b.stats.TowersDone[t] = max(b.stats.TowersDone[t], done[t])
	}
}

// handleBinary takes one FrBinary payload (wirebin.go): the building list
// is kept as the JSON one; the radar is not used.
func (b *Bot) handleBinary(p []byte) {
	if len(p) == 0 {
		return
	}
	switch p[0] {
	case BinBldFull, BinBldPatch:
		if b.bldBin.Apply(p) != nil {
			b.stats.Errors = append(b.stats.Errors, "bad_buildings_frame")
			return
		}
		list := make([]building, len(b.bldBin.List))
		for i, x := range b.bldBin.List {
			list[i] = building{ID: x.ID, Type: x.Type, Team: x.Team, HP: x.HP, X: x.X, Z: x.Z, Rot: x.Rot, Done: x.Done, Owner: x.Owner}
		}
		b.setBuildings(list)
	}
}
