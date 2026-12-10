package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"maps"
	"net"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"ryoiki/combat"
	"ryoiki/match"
	"ryoiki/netframe"
	"ryoiki/sim"
	"ryoiki/wtserve"

	"github.com/quic-go/webtransport-go"
)

// Conn is the part of a WebTransport session a Client uses (faked in tests).
type Conn interface {
	SendDatagram([]byte) error
	Close(code uint32, msg string)
}

const (
	queueCap        = 8192 // reliable frames per client before it is kicked
	dgramQueueCap   = 8    // datagrams waiting for the sender goroutine
	maxQueuedInputs = 64   // input records kept between two TakeInputs
	// maxClientFrame bounds every reliable-stream frame read from a client.
	// Clients are untrusted, so ReadFrame's 4 MB limit is far too generous.
	maxClientFrame = 64 << 10
	joinTimeout    = 5 * time.Second // an unauthenticated session (no join yet) is closed then
	maxNameRunes   = 16
	maxStyleLen    = 32
	maxLoadout     = 16
	maxVersionEcho = 32 // runes of the client's version echoed in an error
)

// Close codes sent to the client.
const (
	CloseBye     = 0
	CloseBadJoin = 1
	CloseSlow    = 3
	CloseVersion = 4
	CloseFull    = 5 // no team has a vacancy (war layer, lobby.go)
	CloseBusy    = 8 // too many sessions from one IP (wtserve.MaxSessionsPerIP)
)

// Client is one session. Inputs cross goroutines under mu; everything else
// set at join time is read-only afterwards.
type Client struct {
	ID      uint32
	Name    string
	Team    int
	Token   string // 128-bit random hex: rejoin within the reconnect reserve (reconnect.go)
	rejoin  bool   // admitted by token: bind to the existing character
	Style   string
	Loadout []string
	// Transport: "wt" (WebTransport) or "ws" (the WebSocket fallback),
	// for stats; "" for in-process bots.
	Transport string
	// Bin: the client asked for binary frames (joinMsg.Bin, wirebin.go)
	Bin bool
	// Bot: the session is an in-process dev bot (-dev-bots or a lobby fill:
	// its Conn is a devBotConn), never a browser.
	Bot bool
	// From a ticket (ticket.go); empty/0 for direct joins and bots.
	Acct string
	War  int // the ticket's war number (its match "<id>.<war>")
	// Weapons: the crafted weapons this player owns (the ticket's, or all
	// with -dev-crafted for a ticketless non-fill join; nil = none). Join and
	// Preparation loadouts are checked against it.
	Weapons combat.Owned
	// Horse: the ticket's horse gear (M14; slot → gear id; Master.HorseSet
	// resolves unknown ids to starters)
	Horse map[string]string
	// Nation: the ticket's nation (-1: none; a ticketless player of a war
	// shows its team's), for the name plates and the war HUD
	Nation int
	// dropOnLeave: a lobby fill bot (devbots.go): its character leaves at
	// once when the session ends, with no reconnect reserve.
	dropOnLeave bool
	// standIn: a stand-in bot (standin.go) bound to a battle room player's
	// seat; set before the session is admitted, read by the game
	standIn bool
	// bye: the client ended the session on purpose (a bye frame, or a
	// WebTransport close with code 0 from its side). A ticket holder that
	// says bye before the war is Active gives its seat up at once (game.go
	// releaseOnLeave).
	bye atomic.Bool

	conn   Conn
	q      *netframe.Queue
	kicked atomic.Bool // send queue overflowed

	mu     sync.Mutex
	inputs []sim.InputRec

	// Datagrams go through a small bounded channel to a per-client sender
	// goroutine: quic-go's SendDatagram blocks while the connection's datagram
	// queue is full (a peer that vanished stops acking), and the game loop must
	// never block on one client.
	dgram  chan []byte
	dgDone chan struct{}
	dgOnce sync.Once
	drops  atomic.Uint64
	dgErr  atomic.Bool // the first SendDatagram error was logged
	// dgOut: where the bytes of the datagrams sent go (the Server's
	// opCounters.bytesOut; set once the client joined, nil before)
	dgOut atomic.Pointer[atomic.Uint64]
}

// NewClient makes a client and starts its datagram sender goroutine (stop it with Stop).
func NewClient(c Conn, name string) *Client { return newClientCap(c, name, queueCap) }

func newClientCap(cn Conn, name string, capacity int) *Client {
	c := &Client{conn: cn, Name: name, Team: -1, Transport: transportOf(cn), dgram: make(chan []byte, dgramQueueCap), dgDone: make(chan struct{})}
	c.q = netframe.NewQueue(capacity, func() {
		// Called inside Send: never drop reliable frames silently —
		// disconnect and let the client rejoin.
		c.kicked.Store(true)
		go cn.Close(CloseSlow, "too slow")
	})
	go c.sendDatagrams()
	return c
}

// SendFrame queues a reliable frame without blocking. The payload must not be
// mutated afterwards. False means the client overflowed and is being kicked.
func (c *Client) SendFrame(t uint8, p []byte) bool { return c.q.Send(t, p) }

// SendJSON marshals v and queues it as an FrJSON frame.
func (c *Client) SendJSON(v any) bool {
	b, err := json.Marshal(v)
	if err != nil {
		log.Printf("client %d: marshal: %v", c.ID, err)
		return false
	}
	return c.SendFrame(netframe.FrJSON, b)
}

// TrySendDatagram hands b (owned by the client from now on) to the sender
// goroutine without blocking. On a full queue the datagram is dropped
// (snapshots are unreliable, the latest wins) and false is returned.
func (c *Client) TrySendDatagram(b []byte) bool {
	select {
	case c.dgram <- b:
		return true
	default:
		c.drops.Add(1)
		return false
	}
}

// Drops returns how many datagrams were dropped on a full send queue.
func (c *Client) Drops() uint64 { return c.drops.Load() }

// Kicked reports whether the reliable queue overflowed.
func (c *Client) Kicked() bool { return c.kicked.Load() }

// Stop ends the datagram sender goroutine. Safe to call more than once.
func (c *Client) Stop() { c.dgOnce.Do(func() { close(c.dgDone) }) }

func (c *Client) sendDatagrams() {
	for {
		select {
		case <-c.dgDone:
			return
		case b := <-c.dgram:
			// a call blocked on a dead session returns once it closes
			if err := c.conn.SendDatagram(b); err != nil {
				if c.dgErr.CompareAndSwap(false, true) {
					log.Printf("client %d: SendDatagram (%d bytes): %v (further errors not logged)", c.ID, len(b), err)
				}
			} else if out := c.dgOut.Load(); out != nil {
				out.Add(uint64(len(b)))
			}
		}
	}
}

func (c *Client) pushInputs(recs []sim.InputRec) {
	c.mu.Lock()
	c.inputs = append(c.inputs, recs...)
	if len(c.inputs) > maxQueuedInputs {
		c.inputs = append(c.inputs[:0], c.inputs[len(c.inputs)-maxQueuedInputs:]...)
	}
	c.mu.Unlock()
}

// TakeInputs appends the inputs received since the last call to dst, oldest
// first, and clears them. Records may repeat (redundant sends) or arrive out
// of order; the game loop filters by Seq.
func (c *Client) TakeInputs(dst []sim.InputRec) []sim.InputRec {
	c.mu.Lock()
	dst = append(dst, c.inputs...)
	c.inputs = c.inputs[:0]
	c.mu.Unlock()
	return dst
}

// ServerConfig is what the join handshake needs to know.
type ServerConfig struct {
	Version string // master.json meta.version; a join must match it exactly
	Map     string
	Mode    string
	// Game, when set, validates loadouts at join, receives joined clients
	// and adds the sim/map data to welcome.
	Game *Game

	// Lobby tickets (ticket.go): with TicketPub set a join needs a ticket
	// of a war of MatchID (unless AllowDirect, or a dev bot); nil = no
	// tickets, every join is direct.
	TicketPub   ed25519.PublicKey
	AllowDirect bool
	MatchID     string
	Clock       func() time.Time // ticket expiry; nil = time.Now

	// DevCrafted (-dev-crafted, development only): a ticketless join that
	// is not a lobby fill bot owns every crafted weapon. Off: it owns none.
	DevCrafted bool

	// MaxPerIP: open sessions per remote IP (0 = wtserve.MaxSessionsPerIP;
	// -dev-max-per-ip for a local load test).
	MaxPerIP int

	// WTPass (wtgate.go): set with TicketPub, the WebTransport port only
	// upgrades a CONNECT with a ticket or a pass of this key; every welcome
	// carries a fresh pass. nil: no gate.
	WTPass *wtserve.PassKey
	// RefuseWT (-dev-wt-refuse, development only): the gate refuses every
	// WebTransport CONNECT (the client's fallback to the WebSocket is tested with it).
	RefuseWT bool
}

// Server owns the connected clients.
type Server struct {
	cfg    ServerConfig
	nextID atomic.Uint32

	ipLimit *wtserve.IPLimit // open sessions per remote IP (runSession)
	// refusals: counted, logged at most once per reason per 10 s
	refusals *wtserve.Refusals
	n        opCounters // opstats.go

	downUntil atomic.Int64 // /debug/drop?hold= (devdrop.go): new sessions refused until then (unix ns)

	mu      sync.Mutex
	clients map[uint32]*Client
	used    map[string]int // tickets used, by ticketKey → war number (pruned once the war ended)
}

func NewServer(cfg ServerConfig) *Server {
	if cfg.Clock == nil {
		cfg.Clock = time.Now
	}
	if cfg.Game != nil && cfg.Game.MapID == "" {
		// the welcome's map id is the server's map (several maps share a mode and a size since M7)
		cfg.Game.MapID = cfg.Map
	}
	perIP := cfg.MaxPerIP
	if perIP <= 0 {
		perIP = wtserve.MaxSessionsPerIP
	}
	return &Server{cfg: cfg, ipLimit: wtserve.NewIPLimit(perIP), refusals: wtserve.NewRefusals("per_ip"), clients: map[uint32]*Client{}, used: map[string]int{}}
}

// NumClients returns the number of joined clients.
func (s *Server) NumClients() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.clients)
}

type joinMsg struct {
	T       string   `json:"t"`
	Name    string   `json:"name"`
	Style   string   `json:"style"`
	Loadout []string `json:"loadout"`
	Team    *int     `json:"team,omitempty"`
	Token   string   `json:"token,omitempty"`
	Version string   `json:"version"`
	Ticket  string   `json:"ticket,omitempty"` // lobby ticket (ticket.go)
	// Bin: the client reads binary frames (wirebin.go: radar and buildings
	// as FrBinary); 0 or absent: JSON only
	Bin int `json:"bin,omitempty"`
}

type welcomeMsg struct {
	T       string `json:"t"`
	ID      uint32 `json:"id"`
	Team    int    `json:"team"`
	Token   string `json:"token"`
	Version string `json:"version"`
	Map     string `json:"map"`
	Mode    string `json:"mode"`

	// With a Game (Task 7):
	Style     string   `json:"style,omitempty"`
	Loadout   []string `json:"loadout,omitempty"`
	SimTuning string   `json:"simTuning,omitempty"` // exact bytes for simInit (Master.SimJSON)
	SimConfig string   `json:"simConfig,omitempty"`
	MapInfo   *mapInfo `json:"mapInfo,omitempty"`
	Rejoin    bool     `json:"rejoin,omitempty"`   // back to the same character (token)
	Weapons   []string `json:"weapons,omitempty"`  // owned crafted weapons, sorted (Client.Weapons)
	Statuses  []string `json:"statuses,omitempty"` // bit k of snapshot statusBits = Statuses[k]
	TickHz    int      `json:"tickHz,omitempty"`
	// Horse: the player's horse (M14); none where there are no horses
	Horse *horseInfo `json:"horse,omitempty"`
	// Pass: opens WebTransport sessions on this match's gated UDP port
	// (wtgate.go) for its reconnects; none without a gate
	Pass string `json:"pass,omitempty"`
}

// mapInfo tells the client where the map files are (served at URL with
// CORS) and the layout it needs before they load.
type mapInfo struct {
	ID    string        `json:"id"`
	Size  float64       `json:"size"`
	Grid  int           `json:"grid"`
	URL   string        `json:"url"`
	Bases [2][2]float64 `json:"bases"` // [team][x, z]
	// Warehouses: each team's warehouse building (mapdata.Warehouse; none
	// on maps without one)
	Warehouses []warehouseInfo `json:"warehouses,omitempty"`
	// ExtraProps: the props placed at load after props.json's (the
	// warehouses' pieces, in Map.Props order: box ids continue props.json's);
	// the client appends them to its props and takes Buildable off every
	// cell whose centre is within KeepBuildM of one (mapdata.ClearBuildable)
	ExtraProps []extraProp `json:"extraProps,omitempty"`
	KeepBuildM float64     `json:"keepBuildM,omitempty"`
}

type warehouseInfo struct {
	Team int     `json:"team"`
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	Z    float64 `json:"z"`
	Face string  `json:"face"`
}

type extraProp struct {
	Kind string     `json:"kind"`
	Min  [3]float32 `json:"min"`
	Max  [3]float32 `json:"max"`
	Face string     `json:"face,omitempty"`
	Look string     `json:"look,omitempty"`
}

type errorMsg struct {
	T    string `json:"t"`
	Code string `json:"code"`
	Msg  string `json:"msg"`
}

// rejectGrace is how long a rejected session stays open after its error
// frame, so the frame is read before closing resets the stream.
var rejectGrace = time.Second

// reject writes error{code,msg} straight to the stream (no writer goroutine
// runs yet), finishes the stream if it can, and closes the session after
// rejectGrace. Closing a WebTransport session resets its streams, which can
// lose the frame, so msg is also the session close reason.
func reject(cn Conn, stream io.Writer, closeCode uint32, code, msg string) {
	b, _ := json.Marshal(errorMsg{T: "error", Code: code, Msg: msg})
	_ = netframe.WriteFrame(stream, netframe.FrJSON, b)
	if cl, ok := stream.(io.Closer); ok {
		_ = cl.Close() // FIN: the peer reads the frame, then end of stream
	}
	time.AfterFunc(rejectGrace, func() { cn.Close(closeCode, msg) })
}

// truncRunes cuts s to at most n runes (for echoing untrusted strings).
func truncRunes(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}

// Join handles the first frame payload of a session. On success it registers
// a new Client and queues welcome on it; otherwise it writes error to stream,
// closes cn and returns nil.
func (s *Server) Join(cn Conn, stream io.Writer, payload []byte) *Client {
	var j joinMsg
	if json.Unmarshal(payload, &j) != nil || j.T != "join" {
		reject(cn, stream, CloseBadJoin, "bad_join", "join が読めません")
		return nil
	}
	if j.Version != s.cfg.Version {
		reject(cn, stream, CloseVersion, "version", "クライアントの版 "+truncRunes(j.Version, maxVersionEcho)+" がサーバーの版 "+s.cfg.Version+" と違います。ページを再読み込みしてください")
		return nil
	}
	if len(j.Style) > maxStyleLen || len(j.Loadout) > maxLoadout {
		reject(cn, stream, CloseBadJoin, "bad_join", "join の値が大きすぎます")
		return nil
	}
	if sc, ok := cn.(standInConn); ok { // a stand-in bot: the seat it was started for, or nothing
		var c *Client
		if g := s.cfg.Game; g != nil {
			c = s.rejoin(g, cn, sc.seatToken(), truncRunes(j.Name, maxNameRunes), j.Bin > 0, true)
		}
		if c == nil {
			reject(cn, stream, CloseFull, "full", "その席はもう空いていません")
		}
		return c
	}
	if g := s.cfg.Game; g != nil && j.Token != "" {
		if c := s.rejoin(g, cn, j.Token, truncRunes(j.Name, maxNameRunes), j.Bin > 0, false); c != nil {
			return c
		}
	}
	_, isBot := cn.(devBotConn)
	var tk *match.TicketPayload
	if s.cfg.TicketPub != nil && !isBot {
		var err error
		if tk, err = s.checkTicket(j.Ticket, s.cfg.Clock()); err != nil {
			reject(cn, stream, CloseTicket, "ticket", err.Error())
			return nil
		}
	}
	if g := s.cfg.Game; g != nil && tk != nil {
		// a battle room's player back with a fresh ticket (its reconnect token lost with a closed tab):
		// the account's seat of this war, if it still has one
		if tok := g.ticketSeat(tk.Acct, warOf(tk.Match)); tok != "" {
			if c := s.rejoin(g, cn, tok, tk.Name, j.Bin > 0, false); c != nil {
				return c
			}
		}
		if g.leftWar(tk.Acct, warOf(tk.Match)) { // it left this war (its seat went to a bot for good)
			reject(cn, stream, CloseTicket, "ticket", errTicketLeft.Error())
			return nil
		}
	}
	if tk != nil { // the ticket fixes who joins, and where
		j.Name, j.Style, j.Loadout = tk.Name, tk.Style, tk.Loadout
		j.Team = &tk.Team
		if len(j.Style) > maxStyleLen || len(j.Loadout) > maxLoadout {
			reject(cn, stream, CloseBadJoin, "bad_join", "入場券の値が大きすぎます")
			return nil
		}
	}
	_, isFill := cn.(fillBotConn)
	var owned combat.Owned
	switch {
	case tk != nil:
		owned = combat.OwnedOf(tk.Weapons)
	case isFill: // fill bots of real wars never use crafted skills
	case s.cfg.DevCrafted && s.cfg.Game != nil:
		owned = combat.AllOwned(s.cfg.Game.m)
	}
	style, loadout := j.Style, j.Loadout
	if g := s.cfg.Game; g != nil {
		var err error
		if style, loadout, err = g.ResolveLoadout(j.Style, j.Loadout, owned); err != nil {
			reject(cn, stream, CloseBadJoin, "loadout", "スタイルかスキルの組み合わせが使えません: "+truncRunes(err.Error(), 120))
			return nil
		}
	}
	name := []rune(j.Name)
	if len(name) > maxNameRunes {
		name = name[:maxNameRunes]
	}
	c := NewClient(cn, string(name))
	if c.Name == "" {
		c.Name = "player"
	}
	c.ID = s.nextID.Add(1)
	c.Bot = isBot
	c.Bin = j.Bin > 0
	c.Weapons = owned
	if fb, ok := cn.(fillBotConn); ok {
		c.dropOnLeave = true
		ft := fb.fillTeam()
		j.Team = &ft
	}
	if tk != nil {
		c.Acct, c.War = tk.Acct, warOf(tk.Match)
		c.Horse = maps.Clone(tk.Horse)
		c.Nation = tk.Nation
	} else {
		c.Nation = -1
	}
	c.Style = style
	c.Loadout = append([]string{}, loadout...)
	c.Token = newToken()

	hint := -1
	if j.Team != nil && (*j.Team == 0 || *j.Team == 1) {
		hint = *j.Team
	}
	if g := s.cfg.Game; g != nil && tk == nil {
		if t, ok := g.pastTeam(j.Token); ok {
			hint = t // an expired seat of this war: same side only (team lock)
		}
	}
	s.mu.Lock()
	if tk != nil {
		if g := s.cfg.Game; g != nil {
			ended := g.endedLobbyWar()
			if c.War <= ended { // the lobby war of this ticket is over (or was called off)
				s.mu.Unlock()
				c.Stop()
				reject(cn, stream, CloseTicket, "ticket", errTicketEnded.Error())
				return nil
			}
			for k, w := range s.used {
				if w <= ended {
					delete(s.used, k)
				}
			}
		}
		// HoldSeats: a used ticket whose seat is gone (given up) joins afresh, over the side's cap if bots took it
		// (not when a concurrent join of the account made a seat meanwhile: one character per account)
		if _, used := s.used[ticketKey(tk)]; used && (s.cfg.Game == nil || !s.cfg.Game.HoldSeats || s.cfg.Game.ticketSeat(tk.Acct, c.War) != "") {
			s.mu.Unlock()
			c.Stop()
			reject(cn, stream, CloseTicket, "ticket", errTicketUsed.Error())
			return nil
		}
	}
	// With a war, the team comes from the war's cap (joined clients, still
	// counted here before the game sees them, plus dev bots): a full team
	// asked for, or no vacancy at all, is refused.
	team, ok, on := -1, true, false
	if g := s.cfg.Game; g != nil {
		team, ok, on = g.admit(hint, s.humansLocked())
	}
	if ok && tk != nil && on && team != tk.Team {
		ok = false // a ticket's team is not negotiable
	}
	if !ok && tk != nil && on && s.cfg.Game.HoldSeats {
		team, ok = tk.Team, true // a battle room's player always gets back in on its side (over the cap: bots took it)
	}
	if !ok {
		s.mu.Unlock()
		c.Stop()
		reject(cn, stream, CloseFull, "full", "参加できる枠がありません（陣営が満員です）")
		return nil
	}
	if tk != nil {
		s.used[ticketKey(tk)] = c.War
	}
	switch {
	case on:
		c.Team = team
	case hint >= 0:
		c.Team = hint
	default:
		c.Team = s.smallerTeamLocked()
	}
	s.clients[c.ID] = c
	if g := s.cfg.Game; g != nil {
		g.addSeat(c)
	}
	s.mu.Unlock()

	w := welcomeMsg{T: "welcome", ID: c.ID, Team: c.Team, Token: c.Token, Version: s.cfg.Version, Map: s.cfg.Map, Mode: s.cfg.Mode}
	if g := s.cfg.Game; g != nil {
		g.fillWelcome(&w, c)
	}
	w.Pass = s.passFor()
	c.SendJSON(w)
	if g := s.cfg.Game; g != nil {
		g.AddClient(c) // after welcome, so welcome is the first frame
	}
	return c
}

// rejoin binds a join carrying a live seat's token to that character (same
// ID, team, style and loadout; the game rebinds it on the next tick). nil:
// no such seat (wrong or expired token), the caller goes on with a normal
// join.
func (s *Server) rejoin(g *Game, cn Conn, token, name string, bin, standIn bool) *Client {
	c := NewClient(cn, name)
	c.Bin = bin
	c.Bot, c.standIn = standIn, standIn
	s.mu.Lock()
	if !g.claimSeat(token, c) {
		s.mu.Unlock()
		c.Stop()
		return nil
	}
	s.clients[c.ID] = c // a session being replaced is unregistered only if it still owns the ID (Leave)
	s.mu.Unlock()
	w := welcomeMsg{T: "welcome", ID: c.ID, Team: c.Team, Token: c.Token, Version: s.cfg.Version, Map: s.cfg.Map, Mode: s.cfg.Mode, Rejoin: true}
	g.fillWelcome(&w, c)
	w.Pass = s.passFor()
	c.SendJSON(w)
	g.AddClient(c) // bound to the character on the next tick
	return c
}

// humansLocked counts the joined clients per team.
func (s *Server) humansLocked() [2]int {
	var n [2]int
	for _, c := range s.clients {
		if c.Team == 0 || c.Team == 1 {
			n[c.Team]++
		}
	}
	return n
}

func (s *Server) smallerTeamLocked() int {
	var n [2]int
	for _, c := range s.clients {
		if c.Team == 0 || c.Team == 1 {
			n[c.Team]++
		}
	}
	if n[1] < n[0] {
		return 1
	}
	return 0
}

// Leave unregisters c and stops its sender. The game keeps the character
// for the reconnect reserve (reconnect.go). Both happen under the server's
// lock so admission never sees the slot as free in between.
func (s *Server) Leave(c *Client) {
	s.mu.Lock()
	if s.clients[c.ID] == c { // a rejoined session may own the ID by now
		delete(s.clients, c.ID)
	}
	if s.cfg.Game != nil {
		s.cfg.Game.RemoveClient(c)
	}
	s.mu.Unlock()
	c.Stop()
}

// clientMsg is a C→S JSON command after join (see sim/protocol.go).
type clientMsg struct {
	T       string   `json:"t"`
	Style   string   `json:"style"`
	Skills  []string `json:"skills"`
	Req     string   `json:"req"`
	Type    string   `json:"type"`
	X       float64  `json:"x"`
	Z       float64  `json:"z"`
	Rot     int      `json:"rot"`
	To      uint32   `json:"to"`
	From    uint32   `json:"from"`
	N       int      `json:"n"`
	Deposit bool     `json:"deposit"`
	Seq     uint32   `json:"seq"`
	ID      string   `json:"id"`
	Op      string   `json:"op"` // tut: skip, goto (Ch), quit
	Ch      int      `json:"ch"`
	On      bool     `json:"on"`    // range: a toggle's new state
	Line    string   `json:"line"`  // radio: the line id
	Voice   string   `json:"voice"` // radio: the sender's voice set
}

// handleFrame dispatches one C→S stream frame. Unknown or malformed
// commands are ignored.
//
//	loadout{style, skills[]}       change style and skills (Queue/Preparation only; lobby.go)
//	build{req, type, x, z, rot}    place a building (warglue.go)
//	trade{req, to, n}              offer crystals to an ally
//	tradeAccept{req, from?}        accept an offer (from omitted: the latest offer with req)
//	tradeDecline{req, from?}       refuse an offer
//	warehouse{req, n, deposit}     deposit to / withdraw from the own warehouse
//	item{seq, id}                  use an item (seq increasing per session)
//	summon{req, id}                turn into summon id (summon.go)
//	unsummon{req}                  start turning back (summon.go)
//	bye{}                          the client is leaving on purpose (Client.bye)
//	tut{op, ch}                    the tutorial: skip a step, goto chapter ch, quit (tutorial.go)
//	range{op, on}                  the practice range: pw toggle, reset, meter, quit (practicerange.go)
//	radio{line, voice?}            team radio: relayed to the sender's team only (radio.go)
func (s *Server) handleFrame(c *Client, t uint8, p []byte) {
	if t != netframe.FrJSON || s.cfg.Game == nil {
		return
	}
	var m clientMsg
	if json.Unmarshal(p, &m) != nil {
		return
	}
	switch m.T {
	case "bye":
		c.bye.Store(true)
	case "tut":
		s.cfg.Game.tutorialOp(c.ID, m.Op, m.Ch)
	case "range":
		s.cfg.Game.rangeOp(c.ID, m.Op, m.On)
	case "radio":
		s.cfg.Game.Radio(c, m.Line, m.Voice)
	case "loadout":
		if len(m.Style) > maxStyleLen || len(m.Skills) > maxLoadout {
			c.SendJSON(errorMsg{T: "error", Code: "loadout", Msg: "loadout の値が大きすぎます"})
			return
		}
		s.cfg.Game.RequestLoadout(c, m.Style, m.Skills)
	case "build", "trade", "tradeAccept", "tradeDecline", "warehouse", "item", "summon", "unsummon":
		if n := s.cfg.Game.m.Tuning.RequestMaxLen; len(m.Req) > n || len(m.Type) > n || len(m.ID) > n {
			return
		}
		peer := m.To
		if m.T == "tradeAccept" || m.T == "tradeDecline" {
			peer = m.From
		}
		s.cfg.Game.Request(request{c: c, kind: m.T, req: m.Req, typ: m.Type, x: m.X, z: m.Z, rot: m.Rot,
			peer: peer, n: m.N, deposit: m.Deposit, seq: m.Seq, item: m.ID})
	}
}

func newToken() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}

// cleanClose: the peer closed its WebTransport or WebSocket session with
// code 0 (the client's "bye"), not a lost connection.
func cleanClose(err error) bool {
	var se *webtransport.SessionError
	var we *wtserve.WSCloseError
	return errors.As(err, &se) && se.Remote && se.ErrorCode == CloseBye ||
		errors.As(err, &we) && we.Remote && we.Code == CloseBye
}

// transportOf names cn's transport ("wt", "ws"; "" for in-process bots).
func transportOf(cn Conn) string {
	if t, ok := cn.(interface{ Transport() string }); ok {
		return t.Transport()
	}
	return ""
}

type wtConn struct{ s *webtransport.Session }

func (w wtConn) Transport() string { return "wt" }

// RemoteIP is the peer's IP (the per-IP session limit).
func (w wtConn) RemoteIP() string {
	host, _, err := net.SplitHostPort(w.s.RemoteAddr().String())
	if err != nil {
		return w.s.RemoteAddr().String()
	}
	return host
}

// remoteIP is cn's remote IP, "" when it has none (in-process bots).
func remoteIP(cn Conn) string {
	if r, ok := cn.(interface{ RemoteIP() string }); ok {
		return r.RemoteIP()
	}
	return ""
}

func (w wtConn) SendDatagram(b []byte) error { return w.s.SendDatagram(b) }
func (w wtConn) Close(code uint32, msg string) {
	w.s.CloseWithError(webtransport.SessionErrorCode(code), msg)
}

// handleSession: the client opens one bidirectional stream and sends an
// FrJSON join. The server answers with welcome (or error) and then writes
// frames on that stream through the client's Queue. Inputs arrive as datagrams.
func (s *Server) handleSession(sess *webtransport.Session) {
	// One deadline covers both accepting the control stream and reading the join.
	deadline := time.Now().Add(joinTimeout)
	ctx, cancel := context.WithDeadline(sess.Context(), deadline)
	str, err := sess.AcceptStream(ctx)
	cancel()
	if err != nil {
		sess.CloseWithError(CloseBadJoin, "no control stream")
		return
	}
	s.runSession(sess.Context(), wtConn{sess}, str, sess.ReceiveDatagram, deadline)
}

// handleWebSocket serves the WebSocket fallback (/ws, reached through the
// lobby as /m/<port>/ws): the same frames as WebTransport (wtserve.WSConn),
// through the same runSession.
func (s *Server) handleWebSocket(w http.ResponseWriter, r *http.Request) {
	if s.down() {
		http.Error(w, "down (dev)", http.StatusServiceUnavailable)
		return
	}
	ws, err := wtserve.AcceptWS(w, r)
	if err != nil {
		return // AcceptWS answered the request
	}
	log.Printf("websocket session from %s", ws.RemoteIP())
	s.runSession(ws.Context(), ws, ws.Stream(), ws.ReceiveDatagram, time.Now().Add(joinTimeout))
}

// runSession serves one session whose control stream str is open: it reads
// the join (until deadline; closing cn must unblock reads on str), then
// runs the writer (the client's Queue), the datagram reader (recv, until
// ctx ends) and the frame reader until the stream ends. WebTransport and
// WebSocket sessions and the in-process dev bots (devbots.go) all come
// through here. One remote IP holds at most wtserve.MaxSessionsPerIP
// sessions: one more gets error busy and CloseBusy.
func (s *Server) runSession(ctx context.Context, cn Conn, str io.ReadWriter, recv func(context.Context) ([]byte, error), deadline time.Time) {
	ip := remoteIP(cn)
	release, ok := s.ipLimit.Acquire(ip)
	if !ok {
		s.refusals.Note("per_ip", "refused a session from %s: too many sessions from that IP", ip)
		reject(cn, str, CloseBusy, "busy", "同じ回線からの接続が多すぎます")
		return
	}
	defer release()
	s.n.open.Add(1)
	defer s.n.open.Add(-1)
	if transportOf(cn) == "ws" {
		s.n.openWS.Add(1)
		defer s.n.openWS.Add(-1)
	}
	// A peer that opens the stream but never sends a valid join is dropped
	// at the deadline (closing the session unblocks the read below).
	joinTimer := time.AfterFunc(time.Until(deadline), func() { cn.Close(CloseBadJoin, "join timeout") })
	t, p, err := netframe.ReadFrameMax(str, maxClientFrame)
	if !joinTimer.Stop() {
		return // timed out while the join was arriving; the session is closed
	}
	if err != nil || t != netframe.FrJSON {
		reject(cn, str, CloseBadJoin, "bad_join", "最初の枠が join ではありません")
		return
	}
	c := s.Join(cn, str, p)
	if w, ok := cn.(joinWatcher); ok {
		w.joinResult(c != nil)
	}
	if c == nil {
		return
	}
	log.Printf("join: id=%d name=%q team=%d style=%q", c.ID, c.Name, c.Team, c.Style)
	// count the joined session's bytes (opstats.go); the join frame and
	// the rejects before it are not counted
	str = countingRW{rw: str, in: &s.n.bytesIn, out: &s.n.bytesOut}
	c.dgOut.Store(&s.n.bytesOut)

	// writer: reliable stream
	go func() {
		if err := c.q.Run(str, ctx.Done()); err != nil {
			cn.Close(CloseBadJoin, "write failed")
		}
	}()

	// reader: datagrams (inputs)
	go func() {
		var recs []sim.InputRec
		for {
			b, err := recv(ctx)
			if err != nil {
				return
			}
			s.n.bytesIn.Add(uint64(len(b)))
			perfIn(c, len(b), true)
			recs = s.handleDatagram(c, b, recs[:0])
		}
	}()

	// reader: stream frames (JSON commands); returns on disconnect
	for {
		t, p, err := netframe.ReadFrameMax(str, maxClientFrame)
		if err != nil {
			if cleanClose(err) {
				c.bye.Store(true)
			}
			break
		}
		perfIn(c, len(p), false)
		s.handleFrame(c, t, p)
	}
	s.Leave(c)
	cn.Close(CloseBye, "bye")
	log.Printf("session closed: id=%d name=%q", c.ID, c.Name)
}

// handleDatagram decodes one C→S datagram (MsgInput) and queues its records
// for the game; a malformed datagram is dropped whole. recs is scratch space.
func (s *Server) handleDatagram(c *Client, b []byte, recs []sim.InputRec) []sim.InputRec {
	recs, err := sim.DecodeInputs(b, recs)
	if err == nil && len(recs) > 0 {
		c.pushInputs(recs)
	}
	return recs
}
