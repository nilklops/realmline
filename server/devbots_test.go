package main

import (
	"bytes"
	"context"
	"fmt"
	"slices"
	"sync"
	"testing"
	"time"

	"ryoiki/combat"
	"ryoiki/devbot"
	"ryoiki/netframe"
	"ryoiki/sim"
	"ryoiki/war"
)

var (
	botFixOnce sync.Once
	botFix     *botData
	botFixErr  error
)

// botFixture is the bots' own copy of the static data (never the server's
// map, whose boxes change at run time).
func botFixture(t testing.TB) *botData {
	t.Helper()
	botFixOnce.Do(func() {
		botFix, botFixErr = loadBotData("../data/master.json", "../data/tuning.json", "../maps/twin_river_5", "twin_river_5", "war_5")
	})
	if botFixErr != nil {
		t.Fatal(botFixErr)
	}
	return botFix
}

func TestNoBotsByDefault(t *testing.T) {
	o, err := parseOptions(nil)
	if err != nil {
		t.Fatal(err)
	}
	if o.devBots != 0 {
		t.Fatalf("default -dev-bots = %d", o.devBots)
	}
	_, _, s := newWarServer(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if n := startDevBots(ctx, s, o.devBots, botFixture(t), o.devBotCrafted); n != 0 {
		t.Fatalf("started %d bots", n)
	}
	time.Sleep(400 * time.Millisecond) // longer than the bots' join stagger
	if n := s.NumClients(); n != 0 {
		t.Fatalf("%d clients without -dev-bots", n)
	}
	if o, _ := parseOptions([]string{"-dev-bots", "3"}); o == nil || o.devBots != 3 {
		t.Fatalf("-dev-bots 3: %+v", o)
	}
}

// TestDevBotCraftedJoins: -dev-crafted -dev-bot-crafted even: even dev
// bots join with the crafted loadout and are admitted with it, odd ones
// with the style's default; "all" and "none" as named.
func TestDevBotCraftedJoins(t *testing.T) {
	for i, want := range []bool{true, false, true, false} {
		if got := devBotCrafted("even", i); got != want {
			t.Fatalf("even %d: %v", i, got)
		}
		if !devBotCrafted("all", i) || devBotCrafted("none", i) {
			t.Fatalf("all/none %d", i)
		}
	}
	g, _ := newTestGame(t)
	s := NewServer(ServerConfig{Version: g.m.Version, Map: "twin_river_5", Mode: "war_5", Game: g, DevCrafted: true})
	bd := botFixture(t)
	for i := 0; i < 4; i++ {
		lb := joinLockBotCrafted(t, s, i, bd, devBotCrafted("even", i))
		crafted := slices.ContainsFunc(lb.c.Loadout, func(id string) bool { return g.m.Skills[id].RequiresWeapon != "" })
		if crafted != (i%2 == 0) {
			t.Fatalf("bot %d (%s): loadout %v", i, lb.c.Style, lb.c.Loadout)
		}
		if crafted && !slices.Equal(lb.c.Loadout, devbot.CraftedLoadout(g.m, lb.c.Style)) {
			t.Fatalf("bot %d: loadout %v, want %v", i, lb.c.Loadout, devbot.CraftedLoadout(g.m, lb.c.Style))
		}
	}
}

// TestDevbotWireConstants: the bot's copies of the wire numbers.
func TestDevbotWireConstants(t *testing.T) {
	if devbot.KindInfantry != int(combat.KindInfantry) || devbot.KindBuilding != int(combat.KindBuilding) ||
		devbot.StateIdle != int(combat.Idle) || devbot.StateJump != int(combat.Jump) || devbot.StateDead != int(combat.Dead) {
		t.Fatal("devbot wire constants differ from combat")
	}
}

// TestMemConnSession: a bot over the in-memory session reaches the game
// like a WebTransport client: join → welcome, war messages, snapshots, its
// inputs applied (ackSeq), and its leaving unregisters it.
func TestMemConnSession(t *testing.T) {
	m, r, mp := loadFixture(t)
	g := NewGame(m, r, mp) // real outputs: Queue and datagram sender
	s := NewServer(ServerConfig{Version: m.Version, Map: "twin_river_5", Mode: "war_5", Game: g})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go g.Run(ctx)
	bd := botFixture(t)
	mc := newMemConn()
	go mc.serve(s)
	b := devbot.New(devbot.Config{Index: 0, Master: bd.master, Map: bd.mp, Mode: "war_5"})
	bctx, bcancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer bcancel()
	done := make(chan error, 1)
	go func() { done <- devbot.Run(bctx, b, mc.client()) }()
	if err := <-done; err != context.DeadlineExceeded {
		t.Fatalf("run: %v", err)
	}
	st := b.Stats()
	if st.ID == 0 || st.Team != 0 || len(st.Phases) == 0 || st.Phases[0] != "queue" {
		t.Fatalf("join/war: %+v", st)
	}
	if st.Snaps < 10 || st.Inputs < 20 || st.Acked < 10 || st.Acked > st.Inputs {
		t.Fatalf("snapshots %d, inputs sent %d, acked %d", st.Snaps, st.Inputs, st.Acked)
	}
	if s.NumClients() != 1 {
		t.Fatalf("clients %d", s.NumClients())
	}
	mc.Close(CloseBye, "test")
	deadline := time.Now().Add(2 * time.Second)
	for s.NumClients() != 0 {
		if time.Now().After(deadline) {
			t.Fatal("the closed bot session was not unregistered")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// dgramBox is a Conn that keeps the datagrams sent to it (lockstep tests).
type dgramBox struct {
	mu sync.Mutex
	d  [][]byte
}

func (b *dgramBox) SendDatagram(p []byte) error {
	b.mu.Lock()
	b.d = append(b.d, p)
	b.mu.Unlock()
	return nil
}
func (b *dgramBox) Close(uint32, string) {}

// devBotBox is a dgramBox the server takes for a dev bot session.
type devBotBox struct{ *dgramBox }

func (devBotBox) devBot() {}
func (b *dgramBox) take() [][]byte {
	b.mu.Lock()
	defer b.mu.Unlock()
	d := b.d
	b.d = nil
	return d
}

// lockBot is a bot attached to a server client in lockstep: every byte
// still goes through the wire encodings (netframe frames, MsgInput and
// MsgSnap datagrams) and the server's own entry points (Join,
// handleDatagram, handleFrame), but frames are moved between the
// client's Queue and the bot by the test instead of goroutines, so 600 s
// of war run as fast as the ticks go and the run is deterministic.
type lockBot struct {
	bot         *devbot.Bot
	c           *Client
	cn          *dgramBox
	down        bytes.Buffer // S→C stream
	up          bytes.Buffer // C→S stream
	recs        []sim.InputRec
	radarFrames int // radar messages delivered to the bot
}

func (lb *lockBot) exchange(t *testing.T, s *Server) {
	if err := lb.c.q.Drain(&lb.down); err != nil {
		t.Fatal(err)
	}
	for lb.down.Len() > 0 {
		ft, p, err := netframe.ReadFrame(&lb.down)
		if err != nil {
			t.Fatal(err)
		}
		if (ft == netframe.FrJSON && bytes.Contains(p, []byte(`"t":"radar"`))) || (ft == netframe.FrBinary && p[0] == binRadar) {
			lb.radarFrames++
		}
		lb.bot.HandleFrame(ft, p)
	}
	for _, d := range lb.cn.take() {
		lb.bot.HandleDatagram(d)
	}
	dg, cmds := lb.bot.Tick()
	if dg != nil {
		lb.recs = s.handleDatagram(lb.c, dg, lb.recs[:0])
	}
	for _, p := range cmds {
		netframe.WriteFrame(&lb.up, netframe.FrJSON, p)
	}
	for lb.up.Len() > 0 {
		ft, p, err := netframe.ReadFrameMax(&lb.up, maxClientFrame)
		if err != nil {
			t.Fatal(err)
		}
		s.handleFrame(lb.c, ft, p)
	}
}

// joinLockBot joins bot index i through Server.Join with its join frame.
func joinLockBot(t *testing.T, s *Server, i int, bd *botData) *lockBot {
	return joinLockBotCfg(t, s, devbot.Config{Index: i, Master: bd.master, Map: bd.mp, Mode: bd.mode})
}

// joinLockBotCrafted is joinLockBot with devbot Config.Crafted.
func joinLockBotCrafted(t *testing.T, s *Server, i int, bd *botData, crafted bool) *lockBot {
	return joinLockBotCfg(t, s, devbot.Config{Index: i, Master: bd.master, Map: bd.mp, Mode: bd.mode, Crafted: crafted})
}

// joinLockBotCfg is joinLockBot with a whole devbot Config.
func joinLockBotCfg(t *testing.T, s *Server, cfg devbot.Config) *lockBot {
	t.Helper()
	i := cfg.Index
	lb := &lockBot{cn: &dgramBox{}}
	cn := devBotBox{lb.cn} // a dev bot session, as memConn is
	lb.bot = devbot.New(cfg)
	netframe.WriteFrame(&lb.up, netframe.FrJSON, lb.bot.JoinFrame())
	_, p, err := netframe.ReadFrameMax(&lb.up, maxClientFrame)
	if err != nil {
		t.Fatal(err)
	}
	lb.c = s.Join(cn, &lb.down, p)
	if lb.c == nil {
		t.Fatalf("bot %d refused: %s", i, lb.down.String())
	}
	t.Cleanup(lb.c.Stop)
	return lb
}

// TestBotFullWar: ten bots (-dev-bots 10) fill a 5v5 war; Queue →
// Preparation → Active → Resolution run fast-forwarded (lockstep, no wall
// clock). Required: the result reaches every bot, both teams complete a
// territory tower, at least one kill, at least 10 crystals mined, at least
// one trade or warehouse operation.
func TestBotFullWar(t *testing.T) {
	g, _, s := newWarServer(t)
	// the game's real output path into each client: frames into its Queue,
	// datagrams to its Conn (synchronously, instead of the sender goroutine)
	g.sendJSON = func(c *Client, p []byte) { c.SendFrame(frameType(p), p) }
	g.sendDgram = func(c *Client, b []byte) { c.conn.SendDatagram(b) }
	bd := botFixture(t)
	var bots []*lockBot
	for i := 0; i < 10; i++ {
		bots = append(bots, joinLockBot(t, s, i, bd))
	}
	w := g.lobby.war
	t0 := time.Now()
	ticks := 0
	maxTicks := 30 * (g.m.Config.PreparationSec + g.rules.Mode.MaxDurationSec + 30)
	for ; ticks < maxTicks && w.Phase != war.Resolution; ticks++ {
		g.step()
		for _, lb := range bots {
			lb.exchange(t, s)
		}
		// no crystal is created or lost outside the counted flows, on any tick
		if w.Phase == war.Active {
			if d := g.devSnapshot(); d.Balance != 0 || d.Flow.Mined != d.Depleted {
				t.Fatalf("tick %d: crystal balance %d, mined %d vs nodes depleted %d (flow %+v, held %d, warehouses %v)",
					g.tick, d.Balance, d.Flow.Mined, d.Depleted, d.Flow, d.SumHeld, d.Warehouse)
			}
		}
	}
	// one more round so the resolution message reaches the bots
	g.step()
	for _, lb := range bots {
		lb.exchange(t, s)
	}
	elapsed := time.Since(t0)
	if d := g.devSnapshot(); d.Flow.Mined == 0 || d.Flow.Granted+d.Flow.KillGain+d.Flow.Spent == 0 {
		t.Errorf("flows not counted: %+v", d.Flow)
	} else {
		t.Logf("crystal flows %+v; held %d warehouses %v depleted %d", d.Flow, d.SumHeld, d.Warehouse, d.Depleted)
	}
	if w.Phase != war.Resolution {
		t.Fatalf("no resolution after %d ticks (phase %v)", ticks, w.Phase)
	}

	var towers [2]int
	var kills, mined, builds, trades, wh, casts int
	var res *devbot.Result
	for _, lb := range bots {
		st := lb.bot.Stats()
		if st.Result == nil {
			t.Fatalf("bot %d (%s) got no result; phases %v", st.ID, lb.bot.Name(), st.Phases)
		}
		res = st.Result
		for k := range towers {
			towers[k] = max(towers[k], st.TowersDone[k])
		}
		trades += st.ReqOK["trade"] + st.ReqOK["tradeAccept"]
		wh += st.ReqOK["warehouse"]
		casts += st.Casts
		if st.Inputs == 0 || st.Acked == 0 {
			t.Fatalf("bot %d: inputs %d acked %d", st.ID, st.Inputs, st.Acked)
		}
		if lb.radarFrames == 0 {
			t.Errorf("bot %d (%s) got no radar frame", st.ID, lb.bot.Name())
		}
		t.Logf("bot %2d %-12s team %d %-7s kills %d deaths %d casts %d ok %v refused %v towers seen %v summons %v cannon hits %d", st.ID, lb.bot.Name(), st.Team, st.Role, st.Kills, st.Deaths, st.Casts, st.ReqOK, st.ReqFail, st.TowersDone, st.Summons, st.CannonHits)
	}
	for _, l := range res.Stats {
		kills += l.Kills
		mined += l.Mined
		builds += l.Builds
	}
	t.Logf("war: %d ticks in %v; winner %d (%s); gauges %v; towers done A %d B %d; kills %d; mined %d; builds %d; trades %d; warehouse ops %d; casts %d",
		ticks, elapsed, res.Winner, res.Reason, w.Gauge, towers[0], towers[1], kills, mined, builds, trades, wh, casts)
	if len(res.Stats) != 10 {
		t.Fatalf("result stats %d lines", len(res.Stats))
	}
	if towers[0] < 1 || towers[1] < 1 {
		t.Errorf("territory towers completed: A %d, B %d", towers[0], towers[1])
	}
	if kills < 1 {
		t.Errorf("kills %d", kills)
	}
	if mined < 10 {
		t.Errorf("mined %d", mined)
	}
	if trades+wh < 1 {
		t.Errorf("trades %d, warehouse ops %d", trades, wh)
	}
}

// TestDevBotCrystals: -dev-bot-crystals N gives the dev bots (sessions the
// server marked as bots) min(N, personal_crystal_cap) crystals at the war
// start; a human keeps initial_crystals, and the grant is counted in the
// economy flow (Granted).
func TestDevBotCrystals(t *testing.T) {
	if o, _ := parseOptions(nil); o.devBotCrystals != 0 {
		t.Fatalf("default -dev-bot-crystals = %d", o.devBotCrystals)
	}
	for _, c := range []struct{ n, want int }{{30, 30}, {60, 50}} {
		o, err := parseOptions([]string{"-dev-bot-crystals", fmt.Sprint(c.n)})
		if err != nil || o.devBotCrystals != c.n {
			t.Fatalf("-dev-bot-crystals %d: %+v %v", c.n, o, err)
		}
		g, _, s := newWarServer(t)
		g.devBotCrystals = o.devBotCrystals
		lb := joinLockBot(t, s, 0, botFixture(t))
		human, _ := joinAs(t, s, -1, "vanguard", "")
		if !lb.c.Bot || human.Bot {
			t.Fatalf("bot flag: bot %v, human %v", lb.c.Bot, human.Bot)
		}
		g.lobby.count = func() [2]int { return [2]int{5, 5} } // a full war
		toActive(t, g)
		init := g.rules.Mode.InitialCrystals
		if h := g.ents[lb.c.ID].econ.Held; h != c.want {
			t.Errorf("-dev-bot-crystals %d: bot holds %d, want %d", c.n, h, c.want)
		}
		if h := g.ents[human.ID].econ.Held; h != init {
			t.Errorf("-dev-bot-crystals %d: human holds %d, want initial_crystals %d", c.n, h, init)
		}
		if d := g.devSnapshot(); d.Flow.Granted != c.want+init || d.Balance != 0 {
			t.Errorf("flow granted %d (want %d), balance %d", d.Flow.Granted, c.want+init, d.Balance)
		}
	}
}
