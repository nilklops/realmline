package rooms

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/quic-go/webtransport-go"

	"ryoiki/match"
	"ryoiki/netframe"
	"ryoiki/wtserve"
)

// Sortie is what Server needs of lobby/sortie (faked in tests).
type Sortie interface {
	StartWar(mode, dir string, batch []match.Entry) (string, error)
	// StartWarLen is StartWar for a war of warSec seconds (0: the mode's own length)
	StartWarLen(mode, dir string, warSec int, batch []match.Entry) (string, error)
	RejoinWar(key string, e match.Entry) error
	ReleaseHolds(acct string)
	// ReleaseSeat: acct left running war key for good; a bot takes its seat
	ReleaseSeat(key, acct string)
}

// Session limits.
const (
	helloTimeout = 10 * time.Second
	maxFrame     = 4096
	sendQueue    = 64
	maxPerIP     = 20
	// a session may send this many commands a second (a burst of twice that)
	cmdPerSec = 10
)

// Close codes (the client's closeAction: 6 replaced; 1, 4, 5 fatal; others reconnect).
const (
	closeBye      = 0
	closeReplaced = 6
	closeBadHello = 1
	closeVersion  = 4
	closeSlow     = 3
	closeLimit    = 5
)

// Server runs the room sessions over one Lobby.
type Server struct {
	mu      sync.Mutex
	l       *Lobby
	so      Sortie
	version string
	sess    map[string]*session // by player id
	ips     *wtserve.IPLimit
}

type session struct {
	out    chan []byte
	close  func(code uint32, msg string)
	once   sync.Once
	closed chan struct{}
}

func (s *session) shut(code uint32, msg string) {
	s.once.Do(func() {
		close(s.closed)
		s.close(code, msg)
	})
}

// NewServer serves lobby l; version is the data version a client must
// have (data.Master.Version, like the match's join).
func NewServer(l *Lobby, so Sortie, version string) *Server {
	return &Server{l: l, so: so, version: version, sess: map[string]*session{}, ips: wtserve.NewIPLimit(maxPerIP)}
}

// SetSortie sets the sortie (it is made after the Server: its Notify and
// WarOver are the Server's).
func (s *Server) SetSortie(so Sortie) { s.so = so }

// flushLocked sends the lobby's messages to the sessions (a session that
// cannot keep up is closed).
func (s *Server) flushLocked() {
	for _, o := range s.l.Flush() {
		ss := s.sess[o.To]
		if ss == nil {
			continue
		}
		b, err := json.Marshal(o.Msg)
		if err != nil {
			log.Printf("rooms: marshal %T: %v", o.Msg, err)
			continue
		}
		select {
		case ss.out <- b:
		default:
			go ss.shut(closeSlow, "too slow")
		}
	}
}

// Notify is sortie Config.Notify: the ticket (sortie) and result messages
// go to the player; the queue messages of the lobby are not used here.
func (s *Server) Notify(acct string, v any) bool {
	b, err := json.Marshal(v)
	if err != nil {
		return false
	}
	var head struct {
		T string `json:"t"`
	}
	json.Unmarshal(b, &head)
	s.mu.Lock()
	defer s.mu.Unlock()
	switch head.T {
	case "sortie":
		s.l.Sortie(acct, b)
	case "result":
		s.l.Result(acct, b)
	default:
		return true
	}
	s.flushLocked()
	return s.sess[acct] != nil
}

// WarOver is sortie Config.WarOver.
func (s *Server) WarOver(key string, winner int, ok bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	log.Printf("rooms: war %s over (winner %d, result %v)", key, winner, ok)
	s.l.WarOver(key, winner, ok)
	s.flushLocked()
}

// Run ticks the lobby once a second until stop is closed.
func (s *Server) Run(stop <-chan struct{}) {
	tk := time.NewTicker(time.Second)
	defer tk.Stop()
	for {
		select {
		case <-stop:
			return
		case <-tk.C:
			s.mu.Lock()
			s.l.Tick()
			s.flushLocked()
			left := s.l.TakeLeft()
			s.mu.Unlock()
			s.releaseSeats(left)
		}
	}
}

type helloMsg struct {
	T       string `json:"t"`
	Name    string `json:"name"`
	Token   string `json:"token"`
	Version string `json:"version"`
}

type cmdMsg struct {
	T      string `json:"t"`
	Name   string `json:"name"`
	Mode   string `json:"mode"`
	Map    string `json:"map"`
	Fill   *bool  `json:"fill"`
	Room   int    `json:"room"`
	Team   int    `json:"team"`
	Player string `json:"player"`
	Text   string `json:"text"`
	Style  string `json:"style"`
	War    int    `json:"war"`
}

func writeErr(w io.Writer, code, msg string) {
	b, _ := json.Marshal(errorMsg{T: "error", Code: code, Msg: msg})
	_ = netframe.WriteFrame(w, netframe.FrJSON, b)
}

// Serve runs one session: its first frame is hello, then commands.
// closeFn closes the session (code, reason).
func (s *Server) Serve(ctx context.Context, ip string, str io.ReadWriter, closeFn func(code uint32, msg string)) {
	release, ok := s.ips.Acquire(ip)
	if !ok {
		writeErr(str, "limit", "接続が多すぎます")
		closeFn(closeLimit, "too many sessions")
		return
	}
	defer release()
	type frame struct {
		b   []byte
		err error
	}
	first := make(chan frame, 1)
	go func() {
		_, b, err := netframe.ReadFrameMax(str, maxFrame)
		first <- frame{b, err}
	}()
	var f frame
	select {
	case f = <-first:
	case <-time.After(helloTimeout):
		closeFn(closeBadHello, "no hello")
		return
	case <-ctx.Done():
		return
	}
	var h helloMsg
	if f.err != nil || json.Unmarshal(f.b, &h) != nil || h.T != "hello" {
		writeErr(str, "bad_hello", "hello が読めません")
		closeFn(closeBadHello, "bad hello")
		return
	}
	if h.Version != s.version {
		writeErr(str, "version", "サーバーの版が変わりました。ページを再読み込みしてください")
		closeFn(closeVersion, "version")
		return
	}
	ss := &session{out: make(chan []byte, sendQueue), close: closeFn, closed: make(chan struct{})}
	s.mu.Lock()
	p := s.l.Hello(h.Token, h.Name)
	pid := p.ID
	if old := s.sess[pid]; old != nil {
		go old.shut(closeReplaced, "replaced")
	}
	s.sess[pid] = ss
	s.flushLocked()
	s.mu.Unlock()
	log.Printf("rooms: %s (%s) connected from %s", pid, p.Name, ip)

	go func() { // the writer
		for {
			select {
			case b := <-ss.out:
				if err := netframe.WriteFrame(str, netframe.FrJSON, b); err != nil {
					ss.shut(closeBye, "write")
					return
				}
			case <-ss.closed:
				return
			case <-ctx.Done():
				return
			}
		}
	}()

	tokens, last := float64(2*cmdPerSec), time.Now()
	for {
		_, b, err := netframe.ReadFrameMax(str, maxFrame)
		if err != nil {
			break
		}
		now := time.Now()
		tokens = min(tokens+now.Sub(last).Seconds()*cmdPerSec, 2*cmdPerSec)
		last = now
		if tokens < 1 {
			continue // flooding: dropped
		}
		tokens--
		var c cmdMsg
		if json.Unmarshal(b, &c) != nil {
			continue
		}
		if c.T == "bye" {
			break
		}
		s.handle(pid, c, b)
	}
	ss.shut(closeBye, "bye")
	s.mu.Lock()
	mine := s.sess[pid] == ss
	if mine {
		delete(s.sess, pid)
		s.l.Disconnect(pid)
		s.flushLocked()
	}
	s.mu.Unlock()
	log.Printf("rooms: %s disconnected", pid)
}

// handle runs one command of player pid.
func (s *Server) handle(pid string, c cmdMsg, raw []byte) {
	switch c.T {
	case "start":
		s.start(pid)
		return
	case "rejoin":
		s.rejoin(pid)
		return
	case "tutorial":
		s.solo(pid, "tutorial", s.l.TutorialReq, s.l.TutorialStarted)
		return
	case "range":
		s.solo(pid, "range", s.l.RangeReq, s.l.RangeStarted)
		return
	}
	s.mu.Lock()
	var err error
	switch c.T {
	case "create":
		_, err = s.l.Create(pid, c.Name, c.Mode, c.Map, c.Fill == nil || *c.Fill, c.War)
	case "join":
		err = s.l.Join(pid, c.Room)
	case "leave":
		s.l.Leave(pid)
	case "leavewar":
		err = s.l.LeaveWar(pid)
	case "side":
		err = s.l.SetSide(pid, c.Team)
	case "set":
		var st Settings
		if json.Unmarshal(raw, &st) == nil {
			err = s.l.Set(pid, st)
		}
	case "kick":
		err = s.l.Kick(pid, c.Player)
	case "chat":
		err = s.l.Chat(pid, c.Text)
	case "style":
		err = s.l.SetStyle(pid, c.Style)
	case "name":
		s.l.Rename(pid, c.Name)
	}
	if err != nil {
		if p := s.l.Player(pid); p != nil {
			s.l.send(p, errorMsg{T: "error", Code: c.T, Msg: err.Error()})
		}
	}
	s.flushLocked()
	left := s.l.TakeLeft()
	s.mu.Unlock()
	s.releaseSeats(left)
}

// releaseSeats gives the seats players left in running battles to bots
// (the sortie, outside the Server's lock: lock order sortie, then Server).
func (s *Server) releaseSeats(left []LeftSeat) {
	for _, ls := range left {
		log.Printf("rooms: %s left battle %s; a bot takes its seat", ls.Acct, ls.War)
		if s.so != nil {
			s.so.ReleaseSeat(ls.War, ls.Acct)
		}
	}
}

// start is the owner's 開始: the lobby's request goes to the sortie outside
// the lock (the sortie's Notify takes it).
func (s *Server) start(pid string) {
	s.mu.Lock()
	req, err := s.l.Start(pid)
	if err != nil {
		if p := s.l.Player(pid); p != nil {
			s.l.send(p, errorMsg{T: "error", Code: "start", Msg: err.Error()})
		}
	}
	s.flushLocked()
	s.mu.Unlock()
	if err != nil {
		return
	}
	var es []match.Entry
	for _, id := range sortedKeys(req.Teams) {
		es = append(es, match.Entry{Acct: id, Style: req.Styles[id], Team: req.Teams[id], Nation: match.NoNation})
	}
	var key string
	if s.so == nil {
		err = errNoSortie
	} else {
		// what a starting player still holds is stale (it is in no running battle of the rooms: it left
		// that battle's room): it must never block the start
		for _, e := range es {
			s.so.ReleaseHolds(e.Acct)
		}
		key, err = s.so.StartWarLen(req.Mode, req.MapDir, req.WarSec, es)
	}
	if err != nil {
		log.Printf("rooms: room %d start: %v", req.Room, err)
	} else {
		log.Printf("rooms: room %d battle %s on %s: %d players", req.Room, key, req.MapDir, len(es))
	}
	s.mu.Lock()
	s.l.Started(req, key, err)
	s.flushLocked()
	s.mu.Unlock()
}

// solo is 「チュートリアル」 or 「練習場」: a solo war on its map (one player
// on team A; its match server runs the tutorial or the range). The ticket
// comes back as for a room's battle (Notify, t "sortie").
func (s *Server) solo(pid, code string, req func(string) (*TutorialInfo, match.Entry, error), started func(string, string, error)) {
	s.mu.Lock()
	tut, e, err := req(pid)
	if err != nil {
		if p := s.l.Player(pid); p != nil {
			s.l.send(p, errorMsg{T: "error", Code: code, Msg: err.Error()})
		}
	}
	s.flushLocked()
	s.mu.Unlock()
	if err != nil {
		return
	}
	var key string
	if s.so == nil {
		err = errNoSortie
	} else {
		s.so.ReleaseHolds(pid) // a hold left from an earlier battle or solo war never blocks it
		key, err = s.so.StartWar(tut.Mode, tut.Dir, []match.Entry{e})
	}
	if err != nil {
		log.Printf("rooms: %s %s: %v", pid, code, err)
	} else {
		log.Printf("rooms: %s %s %s on %s", pid, code, key, tut.Dir)
	}
	s.mu.Lock()
	started(pid, key, err)
	s.flushLocked()
	s.mu.Unlock()
}

// rejoin is 「戦いに戻る」: a member the room sent into its running battle
// gets a fresh ticket for it (the sortie's Notify brings it), which takes
// its seat back. A battle the sortie no longer runs ends for the room.
func (s *Server) rejoin(pid string) {
	s.mu.Lock()
	key, e, ok := s.l.RejoinReq(pid)
	s.mu.Unlock()
	if !ok {
		return
	}
	var err error = errNoSortie
	if s.so != nil {
		err = s.so.RejoinWar(key, e)
	}
	if err == nil {
		return
	}
	log.Printf("rooms: %s rejoin %s: %v", pid, key, err)
	s.mu.Lock()
	if errors.Is(err, match.ErrWarGone) {
		s.l.WarOver(key, -1, false)
	}
	if p := s.l.Player(pid); p != nil {
		s.l.send(p, errorMsg{T: "error", Code: "rejoin", Msg: "戦いに戻れませんでした（もう終わっています）"})
	}
	s.flushLocked()
	s.mu.Unlock()
}

type constErr string

func (e constErr) Error() string { return string(e) }

const errNoSortie = constErr("no match server")

func sortedKeys[V any](m map[string]V) []string {
	ks := make([]string, 0, len(m))
	for k := range m {
		ks = append(ks, k)
	}
	slices.Sort(ks)
	return ks
}

// ServeWebTransport serves a WebTransport session (wtserve.ListenTLS's
// onSession): its first bidirectional stream carries the frames.
func (s *Server) ServeWebTransport(sess *webtransport.Session) {
	ctx, cancel := context.WithTimeout(sess.Context(), helloTimeout)
	str, err := sess.AcceptStream(ctx)
	cancel()
	if err != nil {
		sess.CloseWithError(closeBadHello, "no stream")
		return
	}
	ip := ""
	if a, ok := sess.RemoteAddr().(*net.UDPAddr); ok {
		ip = a.IP.String()
	}
	s.Serve(sess.Context(), ip, str, func(code uint32, msg string) {
		sess.CloseWithError(webtransport.SessionErrorCode(code), msg)
	})
}

// ServeWebSocket serves the WebSocket fallback (/ws): the same frames.
func (s *Server) ServeWebSocket(w http.ResponseWriter, r *http.Request) {
	ws, err := wtserve.AcceptWS(w, r)
	if err != nil {
		return
	}
	s.Serve(ws.Context(), ws.RemoteIP(), ws.Stream(), ws.Close)
}

// Name is player acct's name (sortie Config.Look; called with the sortie's
// lock held: lock order sortie, then Server).
func (s *Server) Name(acct string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if p := s.l.Player(acct); p != nil {
		return p.Name
	}
	return "player"
}
