package match

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"ryoiki/data"
)

var (
	ErrBadMode  = errors.New("match: mode not offered")
	ErrInSortie = errors.New("match: already holding a ticket or a seat")
	// ErrRoomWar: a StartWar batch that does not fit the mode (a bad team, a
	// side over players_per_team, a player listed twice).
	ErrRoomWar = errors.New("match: the room's players do not fit the war")
)

// Config wires a Sortie to the lobby. Look, Weapons and Horse are called
// with the Sortie's lock held, so they must not call back into the Sortie
// (lock order: Sortie, then the lobby).
type Config struct {
	Heads     map[string]int // offered modes → head count (players_per_team × 2)
	TicketTTL time.Duration  // how long a ticket is valid
	Key       ed25519.PrivateKey
	Pool      *Pool
	Clock     func() time.Time

	// Notify sends a JSON message (t "sortie": a ticket; t "result": the
	// player's result) to the account's lobby session; false when it is
	// not connected.
	Notify func(acct string, v any) bool
	// Look is the account's name for a ticket of style.
	Look func(acct, style string) (name string)
	// Weapons is the account's owned crafted weapons (sorted ids) for its
	// ticket; nil Weapons: nobody owns any.
	Weapons func(acct string) []string
	// Horse is the account's horse gear (slot → id) for its ticket; nil
	// Horse or a nil answer: the starters.
	Horse func(acct string) map[string]string
	// WarOver is told when a war ends (key: WarKey, the tickets' Match):
	// ok with the winner (0, 1; -1 a draw) when it ended with a result,
	// not ok (winner -1) when it ended without one (the match died, or
	// nobody took a seat). Called after the Sortie's lock is released,
	// after the result messages. nil: nobody is told.
	WarOver func(key string, winner int, ok bool)
}

// NoNation is Entry.Nation of an entry without a nation (development and
// tests).
const NoNation = -1

// Entry is one player sent into a war.
type Entry struct {
	Acct    string
	Style   string
	Loadout []string
	Team    int // the room's side for the player (0 or 1)
	// Nation: the player's nation index (NoNation: none)
	Nation int
}

// Sortie starts the battle rooms' wars, hands out their tickets and
// follows the matches.
//
// A war goes to a match from the pool. Its tickets are signed when the
// match process has reported and its /info was read, and are valid
// TicketTTL. A ticket whose account is not in the match's Seated by its
// exp, or a player who leaves before the battle, gets a fill bot in its
// seat (the room decides whether the player goes back: RejoinWar).
type Sortie struct {
	cfg Config

	mu    sync.Mutex
	out   []outMsg  // sent after the lock is released
	overs []warOver // Config.WarOver calls, made after the lock is released
}

type outMsg struct {
	acct string
	v    any
}

type warOver struct {
	key    string
	winner int
	ok     bool
}

type sortieMsg struct {
	T      string `json:"t"`
	URL    string `json:"url"`
	Info   Info   `json:"info"`
	Ticket string `json:"ticket"`
	Mode   string `json:"mode"`
	// Map: the master map id the match plays on ("" = the match server's
	// default map). The browser learns it from the match's welcome; bots
	// load their own copy of the map by it.
	Map string `json:"map,omitempty"`
}

// resultMsg is the player's line of a finished war (Notify, t "result").
type resultMsg struct {
	T      string `json:"t"`
	Won    bool   `json:"won"`
	Draw   bool   `json:"draw,omitempty"` // Winner -1: nobody won
	Kills  int    `json:"kills"`
	Deaths int    `json:"deaths"`
	// Match is the war ("<match id>.<war>")
	Match string `json:"match"`
}

// New makes a Sortie for the offered modes.
func New(cfg Config) (*Sortie, error) {
	if len(cfg.Heads) == 0 || cfg.Pool == nil || len(cfg.Key) != ed25519.PrivateKeySize {
		return nil, fmt.Errorf("match: config needs modes, a pool and a key")
	}
	for mode, head := range cfg.Heads {
		if head < 2 {
			return nil, fmt.Errorf("match: mode %s head count %d", mode, head)
		}
	}
	if cfg.Clock == nil {
		cfg.Clock = time.Now
	}
	if cfg.Look == nil {
		cfg.Look = func(acct, _ string) string { return acct }
	}
	return &Sortie{cfg: cfg}, nil
}

func (s *Sortie) unlockAndFlush() {
	out, overs := s.out, s.overs
	s.out, s.overs = nil, nil
	s.mu.Unlock()
	for _, o := range out {
		if s.cfg.Notify != nil {
			s.cfg.Notify(o.acct, o.v)
		}
	}
	for _, o := range overs {
		s.cfg.WarOver(o.key, o.winner, o.ok)
	}
}

func (s *Sortie) send(acct string, v any) { s.out = append(s.out, outMsg{acct, v}) }

// inSortieLocked: acct holds an unexpired ticket or a seat.
func (s *Sortie) inSortieLocked(acct string) bool {
	for _, m := range s.cfg.Pool.matches {
		if m.seats[acct] != nil || slices.ContainsFunc(m.batch, func(e Entry) bool { return e.Acct == acct }) {
			return true
		}
	}
	return false
}

// Running is the number of wars running: matches holding a war, from its
// start until its result.
func (s *Sortie) Running() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, m := range s.cfg.Pool.matches {
		if m.busy {
			n++
		}
	}
	return n
}

// MatchStats is the matches' counters summed (Pool.Stats).
func (s *Sortie) MatchStats() MatchStats {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cfg.Pool.Stats()
}

// Tick runs once a second: dead matches, expired tickets, handing out
// tickets and asking for fill bots.
func (s *Sortie) Tick(now time.Time) {
	s.mu.Lock()
	pool := s.cfg.Pool
	for _, m := range pool.Dead(now) {
		if m.busy && !m.result {
			s.overLocked(m, -1, false)
		}
	}
	for _, m := range pool.matches {
		for _, acct := range sortedKeys(m.seats) {
			st := m.seats[acct]
			if !st.seated && now.Unix() > st.exp.Unix() {
				delete(m.seats, acct)
				s.replaceLocked(m, st.e.Team, m.phase)
			}
		}
		if m.busy && m.reported && m.phase == "queue" && len(m.batch) == 0 && len(m.seats) == 0 {
			m.busy, m.bots, m.fill = false, [2]int{}, [2]int{} // nobody came: free for the next war
			s.overLocked(m, -1, false)
		}
	}
	var need []*Match
	for _, m := range pool.matches {
		if m.reported && m.info == nil {
			need = append(need, m)
		}
	}
	s.mu.Unlock()

	infos := make([]*Info, len(need))
	for i, m := range need {
		in, err := pool.cfg.FetchInfo(m.HTTPPort)
		if err != nil {
			log.Printf("match: %s /info: %v", m.ID, err)
			continue
		}
		if pool.cfg.Offer != "" {
			in.Offer = pool.cfg.Offer
		}
		infos[i] = &in
	}

	s.mu.Lock()
	for i, m := range need {
		if infos[i] != nil && pool.matches[m.ID] == m {
			m.info = infos[i]
		}
	}
	for _, m := range pool.matches {
		if m.ready() && len(m.batch) > 0 {
			s.issueLocked(m, now)
		}
	}
	fills := s.pendingFillsLocked()
	rels := s.pendingReleasesLocked()
	s.unlockAndFlush()
	s.fillBots(fills)
	s.sendReleases(rels)
}

// replaceLocked: a seat of m's war was given up before the war started
// (a ticket that expired unused, or a player who left the match in
// Queue/Preparation). The match gets one more fill bot on that team, or it
// would wait in Queue for ever (Queue → Preparation needs both teams
// full). Later phases need no bot: the war is on (Active) or over.
func (s *Sortie) replaceLocked(m *Match, team int, phase string) {
	if !m.busy || m.result || (team != 0 && team != 1) || (phase != "queue" && phase != "preparation") {
		return
	}
	m.bots[team]++
	m.fill[team] = 1
	log.Printf("match: %s war %d: a seat of team %d was given up; asking for %d bots", m.ID, m.war, team, m.bots[team])
}

// fillJob is one POST /internal/fill the lobby owes a match.
type fillJob struct {
	m       *Match
	war     int
	team, n int
	port    int
	secret  string
}

// pendingFillsLocked lists the bots still to ask for, for the matches that
// are ready (reported, /info read) and have handed out their tickets.
func (s *Sortie) pendingFillsLocked() []fillJob {
	var out []fillJob
	for _, id := range sortedKeys(s.cfg.Pool.matches) {
		m := s.cfg.Pool.matches[id]
		if !m.busy || !m.ready() || len(m.batch) > 0 {
			continue
		}
		for team, owed := range m.fill {
			if owed > 0 {
				out = append(out, fillJob{m: m, war: m.war, team: team, n: m.bots[team], port: m.HTTPPort, secret: m.secret})
			}
		}
	}
	return out
}

// fillBots asks the match servers for their bots (outside the lock); a
// failed request is tried again on the next tick.
func (s *Sortie) fillBots(jobs []fillJob) {
	if len(jobs) == 0 {
		return
	}
	errs := make([]error, len(jobs))
	for i, j := range jobs {
		errs[i] = s.cfg.Pool.cfg.Fill(j.port, j.secret, j.team, j.n)
		if errs[i] != nil {
			log.Printf("match: %s fill team %d with %d bots: %v", j.m.ID, j.team, j.n, errs[i])
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, j := range jobs {
		if errs[i] == nil && s.cfg.Pool.matches[j.m.ID] == j.m && j.m.war == j.war && j.m.bots[j.team] == j.n {
			j.m.fill[j.team] = 0
		}
	}
}

// beginWarLocked gives m its next war: batch's tickets go out once the
// process is ready, and every seat of seats[team] that no human of
// humans[team] takes gets a fill bot.
func beginWarLocked(m *Match, batch []Entry, seats, humans [2]int) {
	m.war++
	m.batch, m.bots, m.result = batch, [2]int{seats[0] - humans[0], seats[1] - humans[1]}, false
	m.fill, m.releases = [2]int{}, nil
	for t, n := range m.bots {
		if n > 0 || m.botsIn[t] > 0 { // also to send away bots left from a war nobody came to
			m.fill[t] = 1
		}
	}
	clear(m.seats)
}

// WarKey is the key of m's current war: "<match id>.<war>" (the tickets'
// Match, WarOver's key).
func WarKey(m *Match) string { return fmt.Sprintf("%s.%d", m.ID, m.war) }

// StartWar starts a war of mode (a two-side war mode) on the map in dir
// for players whose teams are already chosen (e.Team), now: a battle
// room's 開始 (cmd/rooms). The war has players_per_team seats a side;
// every seat no player takes gets a fill bot. The tickets go out (Notify,
// t "sortie") on the next tick once the match process is ready. Returns
// the war's key (WarKey); its end comes to Config.WarOver.
func (s *Sortie) StartWar(mode, dir string, batch []Entry) (string, error) {
	return s.StartWarLen(mode, dir, 0, batch)
}

// StartWarLen is StartWar for a war of warSec seconds (a battle room's
// 試合時間: the match server's -war-sec; 0 = the mode's own length).
func (s *Sortie) StartWarLen(mode, dir string, warSec int, batch []Entry) (string, error) {
	s.mu.Lock()
	defer s.unlockAndFlush()
	head := s.cfg.Heads[mode]
	if head < 2 {
		return "", ErrBadMode
	}
	per := head / 2
	var humans [2]int
	seen := map[string]bool{}
	for _, e := range batch {
		if (e.Team != 0 && e.Team != 1) || e.Acct == "" || seen[e.Acct] {
			return "", ErrRoomWar
		}
		seen[e.Acct] = true
		humans[e.Team]++
		if s.inSortieLocked(e.Acct) {
			return "", ErrInSortie
		}
	}
	if len(batch) == 0 || humans[0] > per || humans[1] > per {
		return "", ErrRoomWar
	}
	seats := [2]int{per, per}
	if warSec < 0 {
		return "", ErrRoomWar
	}
	m, err := s.cfg.Pool.AcquireMapLen(mode, dir, warSec, seats)
	if err != nil {
		return "", err
	}
	beginWarLocked(m, slices.Clone(batch), seats, humans)
	log.Printf("match: %s war %d of %s on %s (war-sec %d): %d players, %v bots", m.ID, m.war, mode, m.MapID(), warSec, len(batch), m.bots)
	return WarKey(m), nil
}

// overLocked queues Config.WarOver for m's current war (sent after the
// lock is released): winner -1 for a draw or no result (ok false: the war
// ended without one).
func (s *Sortie) overLocked(m *Match, winner int, ok bool) {
	if s.cfg.WarOver != nil {
		s.overs = append(s.overs, warOver{WarKey(m), winner, ok})
	}
}

// issueLocked signs the batch's tickets and sends them. A room's player
// away for a moment (a reload right after 開始) keeps its seat: the room
// keeps the ticket for it, and 「戦いに戻る」 brings a fresh one (RejoinWar).
func (s *Sortie) issueLocked(m *Match, now time.Time) {
	exp := now.Add(s.cfg.TicketTTL)
	for _, e := range m.batch {
		t := s.signLocked(m, e, exp)
		m.seats[e.Acct] = &seat{e: e, exp: exp}
		s.send(e.Acct, sortieMsg{T: "sortie", URL: s.cfg.Pool.URL(m), Info: *m.info, Ticket: t, Mode: m.Mode, Map: m.MapID()})
	}
	m.batch = nil
}

// signLocked signs e's ticket for m's current war, valid until exp.
func (s *Sortie) signLocked(m *Match, e Entry, exp time.Time) string {
	name := s.cfg.Look(e.Acct, e.Style)
	var weapons []string
	if s.cfg.Weapons != nil {
		weapons = s.cfg.Weapons(e.Acct)
	}
	var horse map[string]string
	if s.cfg.Horse != nil {
		horse = s.cfg.Horse(e.Acct)
	}
	return SignTicket(s.cfg.Key, TicketPayload{Acct: e.Acct, Name: name, Style: e.Style, Loadout: e.Loadout,
		Mode: m.Mode, Match: WarKey(m), Team: e.Team, Exp: exp.Unix(), Weapons: weapons, Nation: e.Nation, Horse: horse})
}

// Report takes a match's report: liveness, seated players and the result.
// The first report carrying a war's Result ends that war: every seated
// ticket holder gets its result line (t "result") and WarOver is told.
func (s *Sortie) Report(id string, r Report) error {
	s.mu.Lock()
	defer s.unlockAndFlush()
	m, err := s.cfg.Pool.Report(id, r)
	if err != nil {
		return err
	}
	for _, acct := range sortedKeys(m.seats) {
		if st := m.seats[acct]; st.seated && !slices.Contains(r.Seated, acct) {
			delete(m.seats, acct) // left the match (seat given up)
			s.replaceLocked(m, st.e.Team, r.Phase)
		}
	}
	for _, acct := range r.Seated {
		if st := m.seats[acct]; st != nil {
			st.seated = true
		}
	}
	if r.Result != nil && m.busy && !m.result {
		m.result = true
		match := WarKey(m)
		for _, p := range r.Result.Players {
			if p.Bot || m.seats[p.Acct] == nil {
				continue
			}
			s.send(p.Acct, resultMsg{T: "result", Won: p.Team == r.Result.Winner, Draw: r.Result.Winner < 0, Kills: p.Kills, Deaths: p.Deaths, Match: match})
		}
		m.busy, m.bots, m.fill, m.batch = false, [2]int{}, [2]int{}, nil
		clear(m.seats)
		s.overLocked(m, int(r.Result.Winner), true)
	}
	return nil
}

// Handler serves POST /internal/match/<id> to loopback clients carrying the
// match's secret (SecretHeader) only: Report JSON → 204 No Content.
func (s *Sortie) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host, _, err := net.SplitHostPort(r.RemoteAddr)
		if ip := net.ParseIP(host); err != nil || ip == nil || !ip.IsLoopback() {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		if r.Method != http.MethodPost {
			http.Error(w, "POST only", http.StatusMethodNotAllowed)
			return
		}
		id, ok := strings.CutPrefix(r.URL.Path, "/internal/match/")
		if !ok || id == "" || strings.Contains(id, "/") {
			http.NotFound(w, r)
			return
		}
		if !s.secretOK(id, r.Header.Get(SecretHeader)) {
			http.NotFound(w, r) // the same answer as an unknown id
			return
		}
		var rep Report
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&rep); err != nil {
			http.Error(w, "bad report", http.StatusBadRequest)
			return
		}
		if err := s.Report(id, rep); errors.Is(err, ErrUnknownMatch) {
			http.NotFound(w, r)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}

// secretOK: secret is match id's.
func (s *Sortie) secretOK(id, secret string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	m := s.cfg.Pool.matches[id]
	return m != nil && SameSecret(m.secret, secret)
}

// Run ticks once a second until stop is closed, then kills the matches.
func (s *Sortie) Run(stop <-chan struct{}) {
	tk := time.NewTicker(time.Second)
	defer tk.Stop()
	for {
		select {
		case <-stop:
			s.mu.Lock()
			s.cfg.Pool.Close()
			s.mu.Unlock()
			return
		case <-tk.C:
			s.Tick(s.cfg.Clock())
		}
	}
}

// LoadOrCreateKey reads the lobby's ticket key (base64 of the 32-byte
// Ed25519 seed) or creates the file (mode 0600) when it does not exist.
func LoadOrCreateKey(path string) (ed25519.PrivateKey, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		_, priv, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return nil, err
		}
		f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if err != nil {
			return nil, err
		}
		_, err = f.WriteString(base64.StdEncoding.EncodeToString(priv.Seed()) + "\n")
		if cerr := f.Close(); err == nil {
			err = cerr
		}
		return priv, err
	}
	if err != nil {
		return nil, err
	}
	seed, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(b)))
	if err != nil || len(seed) != ed25519.SeedSize {
		return nil, fmt.Errorf("ticket key %s: want base64 of a %d-byte seed", path, ed25519.SeedSize)
	}
	return ed25519.NewKeyFromSeed(seed), nil
}

// PublicKeyB64 is the -ticket-pub value for priv.
func PublicKeyB64(priv ed25519.PrivateKey) string {
	return base64.StdEncoding.EncodeToString(priv.Public().(ed25519.PublicKey))
}

func sortedKeys[V any](m map[string]V) []string {
	ks := make([]string, 0, len(m))
	for k := range m {
		ks = append(ks, k)
	}
	slices.Sort(ks)
	return ks
}

// ModeHeads is the head count of each offered war mode: players_per_team
// × 2.
func ModeHeads(m *data.Master, modes []string) (map[string]int, error) {
	out := map[string]int{}
	for _, id := range modes {
		md := m.Modes[id]
		if md == nil || !md.Enabled {
			return nil, fmt.Errorf("match: mode %q is not an enabled master mode", id)
		}
		out[id] = md.PlayersPerTeam * 2
	}
	return out, nil
}
