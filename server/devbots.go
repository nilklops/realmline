package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"slices"
	"sync"
	"time"

	"ryoiki/data"
	"ryoiki/devbot"
	"ryoiki/mapdata"
	"ryoiki/match"
)

// Development bots (-dev-bots N, default 0 = none; not for production).
//
// Each bot is an ordinary client of this server: it connects through an
// in-memory session (memConn) that runs the same runSession as a
// WebTransport session — the join frame, Server.Join (team choice,
// admission, welcome), the client's frame Queue, DecodeInputs on its
// datagrams and handleFrame on its commands. The bot (package devbot) never
// sees the Game; it reads its own copy of the static data and map, like a
// browser. Bots count for the war exactly like joined humans.

// memConn is the server's end of an in-process session: a net.Pipe as the
// control stream and two bounded datagram channels (full = dropped, like
// an unreliable datagram).
type memConn struct {
	srv, cli net.Conn
	toCli    chan []byte
	toSrv    chan []byte
	ctx      context.Context
	cancel   context.CancelFunc
	once     sync.Once

	mu       sync.Mutex
	closed   bool
	code     uint32
	closeMsg string
}

const memDgramCap = 64

// devBotConn marks a Conn as a dev bot session (Client.Bot): only memConn
// (and test doubles) implement it, so no remote client can claim it.
type devBotConn interface{ devBot() }

func (*memConn) devBot() {}

var errMemClosed = errors.New("memconn: closed")

func newMemConn() *memConn {
	s, c := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	return &memConn{srv: s, cli: c, toCli: make(chan []byte, memDgramCap), toSrv: make(chan []byte, memDgramCap), ctx: ctx, cancel: cancel}
}

// SendDatagram (Conn): server → bot.
func (m *memConn) SendDatagram(b []byte) error {
	if m.ctx.Err() != nil {
		return errMemClosed
	}
	select {
	case m.toCli <- b:
	default: // the bot is behind: dropped
	}
	return nil
}

// Close (Conn) ends the session: both stream ends close (reads return EOF
// or an error) and both datagram receivers stop.
func (m *memConn) Close(code uint32, msg string) {
	m.once.Do(func() {
		m.mu.Lock()
		m.closed, m.code, m.closeMsg = true, code, msg
		m.mu.Unlock()
		m.cancel()
		m.srv.Close()
		m.cli.Close()
	})
}

func (m *memConn) closeInfo() (bool, uint32, string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.closed, m.code, m.closeMsg
}

func recvFrom(ch chan []byte, own context.Context) func(context.Context) ([]byte, error) {
	return func(ctx context.Context) ([]byte, error) {
		select {
		case b := <-ch:
			return b, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-own.Done():
			return nil, errMemClosed
		}
	}
}

// serve runs the server side (runSession) of the session.
func (m *memConn) serve(s *Server) {
	s.runSession(m.ctx, m, m.srv, recvFrom(m.toSrv, m.ctx), time.Now().Add(joinTimeout))
}

// client is the bot's end.
func (m *memConn) client() devbot.Session {
	return devbot.Session{
		Stream: m.cli,
		Send: func(b []byte) error {
			if m.ctx.Err() != nil {
				return errMemClosed
			}
			select {
			case m.toSrv <- b:
			default:
			}
			return nil
		},
		Receive: recvFrom(m.toCli, m.ctx),
	}
}

// botData is the static data the bots read (their own copies, never the
// server's: the server's map gets building boxes at run time).
type botData struct {
	master  *data.Master
	mp      *mapdata.Map
	mode    string
	ai      string    // devbot Config.AI (-dev-bot-ai)
	aiTeams [2]string // devbot Config.AITeams
	// difficulty: devbot Config.Difficulty (-dev-bot-difficulty)
	difficulty float64
	// army: the team commanders the bots of this server share (devbot
	// Config.Army; big modes only), with squads in formation
	army *devbot.ArmyHub
}

func loadBotData(masterPath, tuningPath, mapDir, mapName, mode string) (*botData, error) {
	m, err := data.Load(masterPath, tuningPath)
	if err != nil {
		return nil, err
	}
	p, err := m.SimParams()
	if err != nil {
		return nil, err
	}
	def := m.Maps[mapName]
	if def == nil {
		return nil, errors.New("map " + mapName + " not in master")
	}
	mp, err := mapdata.Load(mapDir, def, p)
	if err != nil {
		return nil, err
	}
	return &botData{master: m, mp: mp, mode: mode, army: botArmyHub()}, nil
}

// botArmyHub is the bots' shared commanders. With RYOIKI_BOT_CLASH=1 in the
// environment (filming: the rooms server passes its environment on to the
// match servers) both armies march as one body down the centre lane and do
// not hold a line, so the two sides meet head on in the middle.
func botArmyHub() *devbot.ArmyHub {
	h := devbot.NewFormationHub()
	if os.Getenv("RYOIKI_BOT_CLASH") == "1" {
		h.Same, h.HoldLine = true, false
	}
	return h
}

// devBotCrafted: does dev bot i join with a crafted loadout under
// -dev-bot-crafted mode (none, all, or even: even bot indices)? Lobby fill
// bots never do.
func devBotCrafted(mode string, i int) bool {
	switch mode {
	case "all":
		return true
	case "even":
		return i%2 == 0
	}
	return false
}

// startDevBots starts n bots (none for n <= 0) that join s one after
// another and play until ctx ends; a bot whose session ends joins again
// after a pause. crafted is -dev-bot-crafted (devBotCrafted). It returns
// the number of bots started.
func startDevBots(ctx context.Context, s *Server, n int, bd *botData, crafted string) int {
	if n <= 0 || bd == nil {
		return 0
	}
	go func() {
		for i := 0; i < n; i++ {
			go runDevBot(ctx, s, i, bd, devBotCrafted(crafted, i))
			select { // one at a time, so the server alternates their teams
			case <-time.After(150 * time.Millisecond):
			case <-ctx.Done():
				return
			}
		}
	}()
	log.Printf("dev bots: %d, crafted loadouts: %s (development only)", n, crafted)
	return n
}

func runDevBot(ctx context.Context, s *Server, i int, bd *botData, crafted bool) {
	for ctx.Err() == nil {
		mc := newMemConn()
		go mc.serve(s)
		b := devbot.New(devbot.Config{Index: i, Master: bd.master, Map: bd.mp, Mode: bd.mode, Crafted: crafted, AI: bd.ai, AITeams: bd.aiTeams, Difficulty: bd.difficulty, Army: bd.army, Logf: log.Printf})
		err := devbot.Run(ctx, b, mc.client())
		mc.Close(CloseBye, "bot stopped")
		if ctx.Err() != nil {
			return
		}
		_, code, msg := mc.closeInfo()
		log.Printf("dev bot %d (%s) left: %v (close %d %q); rejoining in 5 s", i, b.Name(), err, code, msg)
		select {
		case <-time.After(5 * time.Second):
		case <-ctx.Done():
		}
	}
}

// Lobby fill bots (POST /internal/fill).
//
// When the lobby starts a war with fewer players than seats, it asks the
// match for bots: POST /internal/fill {"team":t,"n":k} from loopback, once
// per team, again on the next tick if the call got no 2xx. The answer
// comes once the bots have joined (Server.Join done: they hold their
// seats). They are dev bots on their own in-process sessions, forced onto
// team t, marked bot (player.bot) and never seated for the lobby.
//
// The call sets how many fill bots team t has (k, from 0 after every war):
// bots are added, or the newest ones leave, so a repeated call never adds
// twice, and bots left from a war nobody came to are reused. A bot refused
// for a full team gives up (the seat is taken anyway). Fill bots do not
// rejoin: a fill bot whose session ends leaves at once, without the
// reconnect reserve (Client.dropOnLeave), and the lobby refills the free
// seat from its queue. When the war goes from Resolution back to Queue
// every fill bot leaves (Game.onWarEnd).

// fillWait bounds a fill call (the lobby's request times out after 2 s).
const fillWait = 1500 * time.Millisecond

// fillBotConn is the session of a lobby fill bot: Join puts it on fillTeam
// and gives it no reconnect reserve.
type fillBotConn interface {
	devBotConn
	fillTeam() int
}

// joinWatcher is told whether its session's join was admitted.
type joinWatcher interface{ joinResult(ok bool) }

type fillConn struct {
	*memConn
	team   int
	joined chan bool
}

func (f *fillConn) fillTeam() int { return f.team }

func (f *fillConn) joinResult(ok bool) {
	select {
	case f.joined <- ok:
	default:
	}
}

type fillBot struct {
	cancel context.CancelFunc
	joined chan bool
	done   chan struct{} // the session ended and Server.Leave ran
}

// botFiller runs the lobby fill bots of a server.
type botFiller struct {
	// hold (the tutorial): the lobby's fill calls start no bots; the
	// tutorial director calls fill itself for its final fight
	hold   bool
	s      *Server
	size   int    // the war's team size (the largest n of a call)
	secret string // -lobby-secret: required on a fill call when set
	bd     *botData
	ctx    context.Context
	cancel context.CancelFunc

	call sync.Mutex // one fill call at a time

	mu   sync.Mutex
	bots [2][]*fillBot
	// stands: the stand-in bots (standin.go), dropped with the fill bots
	stands []*fillBot
	next   [2]int // bot numbers per team (devbot Index = 2*next+team: its role cycle)
}

func newBotFiller(s *Server, bd *botData) *botFiller {
	ctx, cancel := context.WithCancel(context.Background())
	size := 0
	if g := s.cfg.Game; g != nil && g.lobby.war != nil {
		size = g.lobby.war.TeamSize() // read once here: the handler runs on HTTP goroutines (M9)
	}
	return &botFiller{s: s, bd: bd, ctx: ctx, cancel: cancel, size: size}
}

// stop ends every fill bot for good.
func (f *botFiller) stop() { f.cancel() }

// dropAll makes every fill bot leave (game goroutine: never blocks).
func (f *botFiller) dropAll() {
	f.mu.Lock()
	for t := range f.bots {
		for _, b := range f.bots[t] {
			b.cancel()
		}
		f.bots[t] = nil
	}
	for _, b := range f.stands {
		b.cancel()
	}
	f.stands = nil
	f.mu.Unlock()
}

// fill sets team's fill bots to n (see above) and returns once they have
// joined (or were refused for a full team), or an error after fillWait.
func (f *botFiller) fill(team, n int) error {
	f.call.Lock()
	defer f.call.Unlock()
	deadline := time.NewTimer(fillWait)
	defer deadline.Stop()

	f.mu.Lock()
	live := f.bots[team][:0]
	for _, b := range f.bots[team] {
		select {
		case <-b.done:
		default:
			live = append(live, b)
		}
	}
	var drop, add []*fillBot
	if len(live) > n {
		live, drop = live[:n], slices.Clone(live[n:])
	}
	for i := len(live); i < n; i++ {
		add = append(add, f.startLocked(team))
	}
	f.bots[team] = append(live, add...)
	f.mu.Unlock()

	for _, b := range drop {
		b.cancel()
	}
	for _, b := range drop {
		select {
		case <-b.done:
		case <-deadline.C:
			return fmt.Errorf("fill: a bot of team %d did not leave in %v", team, fillWait)
		}
	}
	var refused []*fillBot
	for _, b := range add {
		select {
		case ok := <-b.joined:
			if !ok {
				b.cancel()
				refused = append(refused, b)
			}
		case <-deadline.C:
			for _, b := range add {
				b.cancel()
			}
			f.forget(team, add)
			return fmt.Errorf("fill: bots of team %d did not join in %v", team, fillWait)
		}
	}
	if len(refused) > 0 {
		f.forget(team, refused)
		log.Printf("fill: %d of %d bots refused on team %d (team full)", len(refused), len(add), team)
	}
	return nil
}

func (f *botFiller) forget(team int, gone []*fillBot) {
	f.mu.Lock()
	f.bots[team] = slices.DeleteFunc(f.bots[team], func(b *fillBot) bool { return slices.Contains(gone, b) })
	f.mu.Unlock()
}

// startLocked starts one fill bot on team (caller holds f.mu).
func (f *botFiller) startLocked(team int) *fillBot {
	idx := 2*f.next[team] + team
	f.next[team]++
	ctx, cancel := context.WithCancel(f.ctx)
	fc := &fillConn{memConn: newMemConn(), team: team, joined: make(chan bool, 1)}
	b := &fillBot{cancel: cancel, joined: fc.joined, done: make(chan struct{})}
	go func() {
		defer close(b.done)
		defer cancel()
		served := make(chan struct{})
		go func() {
			defer close(served)
			f.s.runSession(fc.ctx, fc, fc.srv, recvFrom(fc.toSrv, fc.ctx), time.Now().Add(joinTimeout))
		}()
		bot := devbot.New(devbot.Config{Index: idx, Master: f.bd.master, Map: f.bd.mp, Mode: f.bd.mode, AI: f.bd.ai, AITeams: f.bd.aiTeams, Difficulty: f.bd.difficulty, Army: f.bd.army, Logf: log.Printf})
		err := devbot.Run(ctx, bot, fc.client())
		fc.Close(CloseBye, "bot stopped")
		<-served
		if ctx.Err() == nil {
			log.Printf("fill bot %s (team %d) left: %v", bot.Name(), team, err)
		}
	}()
	return b
}

// handler serves POST /internal/fill {"team":0|1,"n":k} to loopback
// callers: 204 once team has its k fill bots, 400 on a bad request, 503
// when the bots did not join in time (the lobby calls again).
func (f *botFiller) handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host, _, err := net.SplitHostPort(r.RemoteAddr)
		if ip := net.ParseIP(host); err != nil || ip == nil || !ip.IsLoopback() ||
			(f.secret != "" && !match.SameSecret(f.secret, r.Header.Get(match.SecretHeader))) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		if r.Method != http.MethodPost {
			http.Error(w, "POST only", http.StatusMethodNotAllowed)
			return
		}
		var req struct {
			Team *int `json:"team"`
			N    *int `json:"n"`
		}
		size := f.size
		if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req); err != nil || req.Team == nil || req.N == nil ||
			(*req.Team != 0 && *req.Team != 1) || *req.N < 0 || *req.N > size {
			http.Error(w, `want {"team":0|1,"n":0..team size}`, http.StatusBadRequest)
			return
		}
		if f.hold {
			// the tutorial: its director brings the bots in for the final fight (tutorial.go)
			log.Printf("fill: team %d: %d bots wait for the tutorial's final fight", *req.Team, *req.N)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if err := f.fill(*req.Team, *req.N); err != nil {
			log.Print(err)
			http.Error(w, err.Error(), http.StatusServiceUnavailable)
			return
		}
		log.Printf("fill: team %d has %d bots", *req.Team, *req.N)
		w.WriteHeader(http.StatusNoContent)
	})
}
