package match

import (
	"bytes"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"maps"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

var (
	ErrNoPorts      = errors.New("match: every match port is in use")
	ErrBackoff      = errors.New("match: a match died before its first report; waiting before the next start")
	ErrUnknownMatch = errors.New("match: unknown match")
)

// DeadAfter is how long a match may go without a report before the lobby
// takes it for dead.
const DeadAfter = 10 * time.Second

// startBackoff is how long the pool starts no process after one died
// before its first report (a binary or flag problem would else restart it
// every second).
const startBackoff = 5 * time.Second

// Process is a started match server.
type Process interface {
	Pid() int
	Kill() error
	Exited() bool
}

// Spawner starts match server processes (faked in tests).
type Spawner interface {
	Spawn(bin string, args []string) (Process, error)
}

// PortRange is an inclusive port range.
type PortRange struct{ Lo, Hi int }

// ParsePortRange reads "8210-8229".
func ParsePortRange(s string) (PortRange, error) {
	a, b, ok := strings.Cut(s, "-")
	lo, err1 := strconv.Atoi(a)
	hi, err2 := strconv.Atoi(b)
	if !ok || err1 != nil || err2 != nil || lo <= 0 || hi > 65535 || hi < lo {
		return PortRange{}, fmt.Errorf("bad port range %q (want lo-hi)", s)
	}
	return PortRange{lo, hi}, nil
}

// Info is a match server's /info: what the browser needs to open its
// WebTransport session.
type Info struct {
	Hash string `json:"hash"`
	Port string `json:"port"`
	Path string `json:"path"`
	Host string `json:"host"`
	// Offer: how pages reach the war (set by the lobby, PoolConfig.Offer; "" = the page's own choice):
	// "both" WebTransport to Host:Port first, the WebSocket through the lobby's origin (/m/<port>/ws)
	// after it fails; "ws" the WebSocket only; "wt" WebTransport only
	Offer string `json:"offer,omitempty"`
}

// PoolConfig configures a Pool.
type PoolConfig struct {
	Spawner             Spawner
	Bin                 string                                               // match server binary (bin/server)
	HTTPPorts, UDPPorts PortRange                                            // same length; a match uses one pair at the same offset
	TicketPub           string                                               // -ticket-pub: base64 (std) of the Ed25519 public key
	LobbyURL            string                                               // -lobby-url prefix; the match id is appended
	PublicHost          string                                               // -public-host for the match (its WebTransport host)
	CertFile, KeyFile   string                                               // -cert-file/-key-file for the match ("" = its self-signed certificate)
	Offer               string                                               // Info.Offer of every match ("" = none: the page decides, as before)
	FetchInfo           func(httpPort int) (Info, error)                     // nil = GET http://127.0.0.1:<port>/info
	Fill                func(httpPort int, secret string, team, n int) error // nil = POST http://127.0.0.1:<port>/internal/fill
	// Release tells a match that acct left its war for good (ReleaseSeat);
	// nil = POST http://127.0.0.1:<port>/internal/release
	Release func(httpPort int, secret, acct string) error
	Clock   func() time.Time
	// ExtraArgs are appended to every match process's flags (cmd/rooms
	// development runs: a shorter war's -master); nil: none.
	ExtraArgs []string
	// Boot is this lobby run's part of every match id ("<port>-<seq>-<boot>"):
	// war keys ("<match id>.<war>", the one-time reward grant's key) never
	// repeat across lobby restarts. "" = 6 random hex digits.
	Boot string
}

// Match is one match server process and what the lobby knows of it. Its
// fields are guarded by the Sortie that owns the pool.
type Match struct {
	ID, Mode          string
	MapDir            string // its -map directory ("" = the server's default map)
	WarSec            int    // its -war-sec (a battle room's 試合時間; 0 = the mode's length)
	HTTPPort, UDPPort int
	secret            string // -lobby-secret: X-Lobby-Secret of its reports and of the fill calls
	proc              Process
	started           time.Time
	lastReport        time.Time // started until the first report
	reported          bool
	phase             string
	free              [2]int
	botsIn            [2]int // fill bots in the match (its last report)
	info              *Info

	// the current war: set when the lobby gives it a batch
	busy  bool
	war   int
	batch []Entry          // tickets not handed out yet (process not ready)
	seats map[string]*seat // tickets handed out
	bots  [2]int           // bot seats per team of the current war
	fill  [2]int           // 1: team's bot count not sent yet (POST /internal/fill sets it to bots[team])
	// releases: the accounts that left the war for good, not told to the
	// match yet (POST /internal/release; ReleaseSeat)
	releases []string
	result   bool // the war's result was recorded
	// stats: the counters of its newest report that had them (nil before)
	stats *MatchStats
}

type seat struct {
	e      Entry
	exp    time.Time
	seated bool
}

// ready: the process reported and its /info was read.
func (m *Match) ready() bool { return m.reported && m.info != nil }

// Pool starts and tracks match processes on the configured port pairs. It
// is not safe for concurrent use (Sortie guards it).
type Pool struct {
	cfg     PoolConfig
	matches map[string]*Match
	byPort  map[int]*Match // HTTP port → match
	seq     int
	noStart time.Time // no new process before this (startBackoff)

	// a port pair whose process died before its first report (the port is
	// taken by an orphan or a foreign process, say) is skipped until
	// portWait; the wait doubles with every such death in a row
	portWait  map[int]time.Time
	portFails map[int]int

	// retired: the counters (bytes, refusals) of the matches removed, so
	// the totals of Stats do not fall when a match process ends
	retired MatchStats
}

// maxPortWait caps the per-port backoff.
const maxPortWait = 5 * time.Minute

// NewPool makes an empty pool.
func NewPool(cfg PoolConfig) *Pool {
	if cfg.Clock == nil {
		cfg.Clock = time.Now
	}
	if cfg.Boot == "" {
		cfg.Boot = newSecret()[:6]
	}
	if cfg.FetchInfo == nil {
		cfg.FetchInfo = fetchInfo
	}
	if cfg.Fill == nil {
		cfg.Fill = fillBots
	}
	if cfg.Release == nil {
		cfg.Release = releaseSeat
	}
	return &Pool{cfg: cfg, matches: map[string]*Match{}, byPort: map[int]*Match{},
		portWait: map[int]time.Time{}, portFails: map[int]int{}}
}

// AcquireMap returns a match for a new war of mode on the map in dir (""
// = the server's default map) with per[team] seats a team: an idle process
// running that map (phase "queue", enough free seats on both teams, no war
// of the lobby's in it) or a new process on the first free port pair. A
// process still holding seats of an older war (offline characters within
// their reserve) is not reused: its tickets would be refused "full". Fill
// bots left in it count as free (the next fill call sets their number).
// The match is marked busy.
func (p *Pool) AcquireMap(mode, dir string, per [2]int) (*Match, error) {
	return p.AcquireMapLen(mode, dir, 0, per)
}

// AcquireMapLen is AcquireMap for a war of warSec seconds (the match
// server's -war-sec; 0 = the mode's own length): an idle process is reused
// only when it runs that length too.
func (p *Pool) AcquireMapLen(mode, dir string, warSec int, per [2]int) (*Match, error) {
	for port := p.cfg.HTTPPorts.Lo; port <= p.cfg.HTTPPorts.Hi; port++ {
		m := p.byPort[port]
		if m != nil && m.Mode == mode && m.MapDir == dir && m.WarSec == warSec && !m.busy && m.reported && m.phase == "queue" && m.free[0]+m.botsIn[0] >= per[0] && m.free[1]+m.botsIn[1] >= per[1] {
			m.busy = true
			return m, nil
		}
	}
	if p.cfg.Clock().Before(p.noStart) {
		return nil, ErrBackoff
	}
	for off := 0; off <= p.cfg.HTTPPorts.Hi-p.cfg.HTTPPorts.Lo; off++ {
		hp, up := p.cfg.HTTPPorts.Lo+off, p.cfg.UDPPorts.Lo+off
		if p.byPort[hp] != nil || up > p.cfg.UDPPorts.Hi || p.cfg.Clock().Before(p.portWait[hp]) {
			continue
		}
		p.seq++
		id := fmt.Sprintf("%d-%d-%s", hp, p.seq, p.cfg.Boot)
		secret := newSecret()
		args := []string{"-mode", mode, "-http", fmt.Sprintf(":%d", hp), "-addr", fmt.Sprintf(":%d", up),
			"-ticket-pub", p.cfg.TicketPub, "-lobby-url", p.cfg.LobbyURL + id, "-lobby-secret", secret, "-public-host", p.cfg.PublicHost}
		if p.cfg.CertFile != "" {
			args = append(args, "-cert-file", p.cfg.CertFile, "-key-file", p.cfg.KeyFile)
		}
		if dir != "" {
			args = append(args, "-map", dir)
		}
		if warSec > 0 {
			args = append(args, "-war-sec", strconv.Itoa(warSec))
		}
		args = append(args, p.cfg.ExtraArgs...)
		proc, err := p.cfg.Spawner.Spawn(p.cfg.Bin, args)
		if err != nil {
			return nil, fmt.Errorf("match: start %s: %w", p.cfg.Bin, err)
		}
		now := p.cfg.Clock()
		m := &Match{ID: id, Mode: mode, MapDir: dir, WarSec: warSec, HTTPPort: hp, UDPPort: up, secret: secret, proc: proc, started: now, lastReport: now,
			busy: true, seats: map[string]*seat{}}
		p.matches[id], p.byPort[hp] = m, m
		log.Printf("match: started match %s (%s) pid %d on :%d/udp %d", id, mode, proc.Pid(), hp, up)
		return m, nil
	}
	return nil, ErrNoPorts
}

// MapID is the master map id of the match's -map ("" = the server's
// default map).
func (m *Match) MapID() string {
	if m.MapDir == "" {
		return ""
	}
	return filepath.Base(filepath.Clean(m.MapDir))
}

// Report records a match's report (phase, free seats, time). The caller
// handles Seated and Result.
func (p *Pool) Report(id string, r Report) (*Match, error) {
	m := p.matches[id]
	if m == nil {
		return nil, ErrUnknownMatch
	}
	if !m.reported {
		delete(p.portFails, m.HTTPPort)
		delete(p.portWait, m.HTTPPort)
	}
	m.lastReport, m.reported, m.phase, m.free, m.botsIn = p.cfg.Clock(), true, r.Phase, r.Free, r.Bots
	if r.Stats != nil {
		st := *r.Stats
		st.Refusals = maps.Clone(st.Refusals)
		m.stats = &st
	}
	return m, nil
}

// Stats sums the counters the matches reported: the sessions open in the
// live matches, the bytes and refusals of every match since the lobby
// started (the removed ones' last report included) and the highest tick
// p95 of the live matches.
func (p *Pool) Stats() MatchStats {
	out := p.retired
	out.Refusals = maps.Clone(p.retired.Refusals)
	if out.Refusals == nil {
		out.Refusals = map[string]uint64{}
	}
	for _, m := range p.matches {
		if m.stats == nil {
			continue
		}
		out.Sessions += m.stats.Sessions
		out.SessionsWS += m.stats.SessionsWS
		out.TickP95Ms = max(out.TickP95Ms, m.stats.TickP95Ms)
		addTotals(&out, m.stats)
	}
	return out
}

// addTotals adds st's cumulative counters (bytes, refusals) to out.
func addTotals(out *MatchStats, st *MatchStats) {
	out.BytesIn += st.BytesIn
	out.BytesOut += st.BytesOut
	for k, n := range st.Refusals {
		if out.Refusals == nil {
			out.Refusals = map[string]uint64{}
		}
		out.Refusals[k] += n
	}
}

// Dead removes and kills the matches that exited or went DeadAfter
// without a report.
func (p *Pool) Dead(now time.Time) []*Match {
	var out []*Match
	for id, m := range p.matches {
		if !m.proc.Exited() && now.Sub(m.lastReport) < DeadAfter {
			continue
		}
		log.Printf("match: match %s (pid %d) is dead (exited=%v, last report %v ago)", id, m.proc.Pid(), m.proc.Exited(), now.Sub(m.lastReport))
		if !m.reported {
			p.noStart = now.Add(startBackoff)
			p.portFails[m.HTTPPort]++
			wait := startBackoff << min(p.portFails[m.HTTPPort], 10) // 10 s, 20 s, …: longer than the global pause
			p.portWait[m.HTTPPort] = now.Add(min(wait, maxPortWait))
		}
		p.remove(m)
		out = append(out, m)
	}
	return out
}

func (p *Pool) remove(m *Match) {
	if !m.proc.Exited() {
		if err := m.proc.Kill(); err != nil {
			log.Printf("match: kill pid %d: %v", m.proc.Pid(), err)
		}
	}
	if m.stats != nil {
		addTotals(&p.retired, m.stats)
	}
	delete(p.matches, m.ID)
	delete(p.byPort, m.HTTPPort)
}

// Close kills every match process.
func (p *Pool) Close() {
	for _, m := range p.matches {
		p.remove(m)
	}
}

// URL is the match's HTTP base for the browser: a path on the lobby's own
// origin (the lobby proxies /m/<port>/ to the match, match.MatchProxy),
// so an https page never asks a plain http://host:port.
func (p *Pool) URL(m *Match) string {
	return fmt.Sprintf("/m/%d", m.HTTPPort)
}

func fetchInfo(port int) (Info, error) {
	var in Info
	c := http.Client{Timeout: 2 * time.Second}
	resp, err := c.Get(fmt.Sprintf("http://127.0.0.1:%d/info", port))
	if err != nil {
		return in, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return in, fmt.Errorf("info: %s", resp.Status)
	}
	err = json.NewDecoder(resp.Body).Decode(&in)
	return in, err
}

// SecretHeader carries a match's -lobby-secret on its reports and on the
// lobby's fill calls: loopback alone is no proof behind a reverse proxy on
// the same host.
const SecretHeader = "X-Lobby-Secret"

func newSecret() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}

// SameSecret compares secrets in constant time ("" never matches).
func SameSecret(want, got string) bool {
	return want != "" && subtle.ConstantTimeCompare([]byte(want), []byte(got)) == 1
}

// fillBots asks the match server on port to add n bots to team now
// (POST /internal/fill with the match's secret).
func fillBots(port int, secret string, team, n int) error {
	body, _ := json.Marshal(struct {
		Team int `json:"team"`
		N    int `json:"n"`
	}{team, n})
	req, err := http.NewRequest(http.MethodPost, fmt.Sprintf("http://127.0.0.1:%d/internal/fill", port), bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(SecretHeader, secret)
	c := http.Client{Timeout: 2 * time.Second}
	resp, err := c.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("fill: %s", resp.Status)
	}
	return nil
}

// releaseSeat is the default PoolConfig.Release.
func releaseSeat(port int, secret, acct string) error {
	body, _ := json.Marshal(struct {
		Acct string `json:"acct"`
	}{acct})
	req, err := http.NewRequest(http.MethodPost, fmt.Sprintf("http://127.0.0.1:%d/internal/release", port), bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(SecretHeader, secret)
	c := http.Client{Timeout: 2 * time.Second}
	resp, err := c.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("release: %s", resp.Status)
	}
	return nil
}

// ExecSpawner starts real processes; their output goes to the lobby's
// stderr.
type ExecSpawner struct{}

type execProc struct {
	cmd  *exec.Cmd
	done chan struct{}
}

func (ExecSpawner) Spawn(bin string, args []string) (Process, error) {
	cmd := exec.Command(bin, args...)
	cmd.Stdout, cmd.Stderr = os.Stderr, os.Stderr
	setProcAttr(cmd) // Linux: SIGKILL when the lobby dies, own process group
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	p := &execProc{cmd: cmd, done: make(chan struct{})}
	go func() {
		err := cmd.Wait()
		log.Printf("match: match pid %d exited: %v", cmd.Process.Pid, err)
		close(p.done)
	}()
	return p, nil
}

func (p *execProc) Pid() int { return p.cmd.Process.Pid }

// Kill sends SIGKILL to this process's own PID.
func (p *execProc) Kill() error { return p.cmd.Process.Kill() }

func (p *execProc) Exited() bool {
	select {
	case <-p.done:
		return true
	default:
		return false
	}
}
