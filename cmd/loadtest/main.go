// Command loadtest connects N real WebTransport clients to a running server
// and plays a war with them, under an injected network delay and datagram
// loss, then checks the acceptance thresholds (development only).
//
//	bin/server -http :8100 -addr :4500 -dev-stats      # the server, with /debug/stats
//	go run ./cmd/loadtest -n 10 -rtt 50 -loss 0.01 -dur 5m
//
// Each client is a devbot (package devbot: the same join, inputs and
// commands as the browser) dialled like cmd/devbot (/info, the certificate
// pinned by its SHA-256). Between the bot and the session:
//
//   - every datagram is delayed by RTT/2 in each direction (inputs out,
//     snapshots in) and dropped with probability -loss; the reliable
//     stream (JSON frames) is neither delayed nor dropped;
//   - the client's own body is predicted exactly like the browser
//     (sim.Step with the welcome's sim parameters, the boxes messages and
//     the snapshot Mods, reconciled on ackSeq; predict.go), and every
//     snapshot's correction is recorded;
//   - the JSON frames are read on the way (welcome, econ, war, boxes,
//     reqResult, spawn, move).
//   - latency probes (type latency) and the visible coverage probe (type
//     coverage: every same-team player within near_m must show up in some
//     delivered snapshot every second; p5 below 100 % fails the run).
//
// After -dur the bots stop (idle inputs keep the sessions alive) and the
// last econ and war messages of every client are compared with the server
// (/debug/stats, which the server serves only with -dev-stats), as is the
// server's crystal balance. The verdict and the numbers are printed and,
// with -out, written as JSON.
//
// With -ws f (0..1) a fraction f of the clients connect over the
// WebSocket fallback (<server>/ws) instead of WebTransport, and the bytes
// per client and second are reported per transport (traffic.go).
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"math/rand/v2"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"ryoiki/data"
	"ryoiki/devbot"
	"ryoiki/mapdata"
	"ryoiki/netframe"
	"ryoiki/sim"
	"ryoiki/wtserve"
)

// Acceptance thresholds (task 15 brief).
const (
	maxTickP95Ms = 1000.0 / 30 // server tick p95 below one 30 Hz period
	goalTickP95  = 20.0        // target (reported, not a failure)
	maxCorrP95M  = 0.3         // own-body correction p95
)

type config struct {
	server, statsURL       string
	n                      int
	rttMs                  int
	loss                   float64
	dur                    time.Duration
	masterPath, tuningPath string
	mapDir, mode           string
	seed                   uint64
	out                    string
	crafted                bool    // join with devbot.CraftedLoadout (the server needs -dev-crafted)
	noRide                 bool    // M14: the bots never ride their horses (a comparison run)
	wsFrac                 float64 // -ws: the share of clients on the WebSocket fallback
	netemAddr              string  // -netem: the TCP impairment proxy of the WebSocket clients ("" = none; netem.go)
}

func main() {
	var c config
	flag.StringVar(&c.server, "server", "http://localhost:8100", "server HTTP base URL (serves /info); the server needs -dev-max-per-ip ≥ n (20 sessions per IP otherwise)")
	flag.StringVar(&c.statsURL, "stats", "", "dev stats URL (default <server>/debug/stats; the server needs -dev-stats)")
	flag.IntVar(&c.n, "n", 10, "number of clients")
	flag.IntVar(&c.rttMs, "rtt", 0, "injected round-trip time in ms (half each way, datagrams only)")
	flag.Float64Var(&c.loss, "loss", 0, "injected datagram loss probability per datagram and direction (0..1)")
	flag.DurationVar(&c.dur, "dur", 5*time.Minute, "how long the clients play")
	flag.StringVar(&c.masterPath, "master", "data/master.json", "master data file (the same the server uses)")
	flag.StringVar(&c.tuningPath, "tuning", "data/tuning.json", "tuning data file")
	flag.StringVar(&c.mapDir, "map", "maps/twin_river_5", "map directory")
	flag.StringVar(&c.mode, "mode", "war_5", "mode id")
	flag.Uint64Var(&c.seed, "seed", 1, "random seed for the injected loss")
	flag.StringVar(&c.out, "out", "", "write the result as JSON to this file")
	flag.BoolVar(&c.noRide, "noride", false, "the bots never ride their horses (M14 comparison)")
	flag.BoolVar(&c.crafted, "crafted", false, "clients join with crafted loadouts (devbot.CraftedLoadout; the server needs -dev-crafted)")
	flag.Float64Var(&c.wsFrac, "ws", 0, "share of the clients (0..1) that connect over the WebSocket fallback instead of WebTransport")
	wsDeflate := flag.String("ws-deflate", "ctx", "the permessage-deflate mode the WebSocket clients offer (off, msg, ctx; a browser offers ctx); the server picks")
	flag.StringVar(&c.netemAddr, "netem", "127.0.0.1:9297", "war: the WebSocket clients connect through a TCP proxy on this address that applies -rtt and -loss to TCP segments (netem.go) and counts the TCP payload bytes; \"\" = direct (then -rtt/-loss apply to WebSocket datagrams like WebTransport ones)")
	flag.Parse()
	if m, err := wtserve.ParseWSCompression(*wsDeflate); err != nil {
		log.Fatal(err)
	} else {
		wtserve.DialCompression = m
	}
	if c.statsURL == "" {
		c.statsURL = c.server + "/debug/stats"
	}
	if c.n < 1 || c.rttMs < 0 || c.loss < 0 || c.loss >= 1 || c.wsFrac < 0 || c.wsFrac > 1 {
		log.Fatal("bad -n, -rtt, -loss or -ws")
	}
	res, err := run(c)
	if err != nil {
		log.Fatal(err)
	}
	printResult(res)
	if c.out != "" {
		b, _ := json.MarshalIndent(res, "", "  ")
		if err := os.WriteFile(c.out, b, 0o644); err != nil {
			log.Fatal(err)
		}
	}
	if !res.Pass {
		os.Exit(1)
	}
}

// --- result -------------------------------------------------------------

type result struct {
	RTTMs    int     `json:"rttMs"`
	Loss     float64 `json:"loss"`
	Clients  int     `json:"clients"`
	Duration string  `json:"duration"`

	Connected   int `json:"connected"`   // clients that got welcome
	Disconnects int `json:"disconnects"` // sessions that ended before the end

	Tick devTicks `json:"serverTick"`

	Corr      quant `json:"correction"`         // every reconciliation
	CorrSteer quant `json:"correctionSteady"`   // without the snapshots after a respawn/dash/death
	Over1cm   int   `json:"correctionsOver1cm"` // reconciliations with more than 1 cm

	InputsSent    int64 `json:"inputDatagrams"`
	InputsDropped int64 `json:"inputDatagramsDropped"`
	SnapsSeen     int64 `json:"snapshots"`
	SnapsDropped  int64 `json:"snapshotsDropped"`

	// Latency, all measured on the bot's own clock with the injected delays:
	Lat latency `json:"latency"`
	// Server -> one client snapshot traffic (UDP payload only, no QUIC/IP headers).
	SnapBytesPerClientSec float64 `json:"snapBytesPerClientSec"`
	// Per transport (-ws): payload bytes both ways, and with the WebSocket framing.
	Traffic map[string]transportTraffic `json:"traffic"`
	// Visible coverage: see type coverage.
	Coverage coverage `json:"visibleCoverage"`
	// Smoothness per transport: see type smooth.
	Smooth map[string]smoothRes `json:"smooth"`
	// The WebSocket clients' TCP proxy (netem.go), per WebSocket client and second.
	Netem *netemRes `json:"netem,omitempty"`

	Phase     string   `json:"phase"`
	Server    devStats `json:"server"`
	Consist   consist  `json:"consistency"`
	DupReqOK  int      `json:"duplicateRequestOK"` // a request id answered ok twice
	Kills     int      `json:"kills"`
	Casts     int      `json:"casts"`
	ReqOK     int      `json:"requestsOK"`
	Pass      bool     `json:"pass"`
	Failures  []string `json:"failures"`
	StartedAt string   `json:"startedAt"`
}

// latency (ms). input: an input record leaves the bot -> a delivered snapshot
// acks its seq. ownCast: cast press -> own state turns attacking in a
// delivered snapshot. remoteNear/Far: another bot's cast press -> that actor
// turns attacking in this bot's delivered snapshot (near: within near_m).
type latency struct {
	Input      quant `json:"inputAckMs"`
	OwnCast    quant `json:"ownCastMs"`
	RemoteNear quant `json:"remoteCastNearMs"`
	RemoteFar  quant `json:"remoteCastFarMs"`
}

// coverage: once a second, for every client, the share of the other
// same-team clients within near_m of it (positions from their own latest
// delivered snapshots) that appeared as an entity in a snapshot delivered to
// it during the last second. Only clients that have received snapshots for
// at least coverageWarm count, as receiver or as teammate. Samples with no
// teammate in range are skipped. Shares are 0..1.
type coverage struct {
	N    int     `json:"n"`
	P5   float64 `json:"p5"`
	P50  float64 `json:"p50"`
	Min  float64 `json:"min"`
	Full float64 `json:"fullShare"` // share of samples at 100 %
	// Teammates in range per sample (how crowded the samples were).
	InRange quant `json:"inRange"`
}

const (
	coverageEvery  = time.Second
	coverageWindow = time.Second
	coverageWarm   = 3 * time.Second
)

func coverageOf(v []float64, inRange []float64) coverage {
	c := coverage{N: len(v), InRange: quantOf(inRange)}
	if len(v) == 0 {
		return c
	}
	s := append([]float64(nil), v...)
	sort.Float64s(s)
	at := func(p float64) float64 { return s[min(len(s)-1, int(p*float64(len(s))))] }
	c.P5, c.P50, c.Min = at(0.05), at(0.5), s[0]
	full := 0
	for _, x := range s {
		if x >= 1 {
			full++
		}
	}
	c.Full = float64(full) / float64(len(s))
	return c
}

// sampleCoverage takes one coverage sample per eligible client (see type
// coverage) and returns the shares and the teammate counts.
func sampleCoverage(sh *shared, clients []*client, now time.Time) (shares, inRange []float64) {
	type pos struct {
		id    uint32
		team  int
		x, z  float64
		ok    bool
		since time.Time
	}
	ps := make([]pos, len(clients))
	for i, cl := range clients {
		cl.mu.Lock()
		ps[i] = pos{cl.id, cl.team, cl.selfX, cl.selfZ, cl.welcomed && !cl.firstSnap.IsZero(), cl.firstSnap}
		cl.mu.Unlock()
	}
	near2 := sh.m.Tuning.NearM * sh.m.Tuning.NearM
	for i, r := range ps {
		if !r.ok || now.Sub(r.since) < coverageWarm {
			continue
		}
		var ids []uint32
		for j, o := range ps {
			if j == i || !o.ok || o.team != r.team || now.Sub(o.since) < coverageWarm {
				continue
			}
			if dx, dz := o.x-r.x, o.z-r.z; dx*dx+dz*dz <= near2 {
				ids = append(ids, o.id)
			}
		}
		if len(ids) == 0 {
			continue
		}
		cl := clients[i]
		cl.mu.Lock()
		seen := 0
		for _, id := range ids {
			if t, ok := cl.seenAt[id]; ok && now.Sub(t) <= coverageWindow {
				seen++
			}
		}
		cl.mu.Unlock()
		shares = append(shares, float64(seen)/float64(len(ids)))
		inRange = append(inRange, float64(len(ids)))
	}
	return shares, inRange
}

type quant struct {
	N   int     `json:"n"`
	P50 float64 `json:"p50"`
	P95 float64 `json:"p95"`
	P99 float64 `json:"p99"`
	Max float64 `json:"max"`
}

func quantOf(v []float64) quant {
	q := quant{N: len(v)}
	if len(v) == 0 {
		return q
	}
	s := append([]float64(nil), v...)
	sort.Float64s(s)
	at := func(p float64) float64 { return s[min(len(s)-1, int(p*float64(len(s))))] }
	q.P50, q.P95, q.P99, q.Max = at(0.5), at(0.95), at(0.99), s[len(s)-1]
	return q
}

type consist struct {
	Attempts   int        `json:"attempts"`
	PlayersOK  int        `json:"playersOK"`
	Players    int        `json:"players"`
	GaugeOK    int        `json:"gaugeOK"`
	GaugeNowMs int64      `json:"gaugeNowMs"`
	Gauge      [2]float64 `json:"gauge"`
	Balance    int        `json:"balance"`
	Mined      int        `json:"mined"`
	Depleted   int        `json:"depleted"`
	Mismatches []string   `json:"mismatches"`
	OK         bool       `json:"ok"`
}

// devStats mirrors the server's /debug/stats (server/devstats.go).
type devStats struct {
	Tick    int64  `json:"tick"`
	NowMs   int64  `json:"nowMs"`
	Phase   string `json:"phase"`
	LastWar *struct {
		Phase string     `json:"phase"`
		NowMs int64      `json:"nowMs"`
		Gauge [2]float64 `json:"gauge"`
		Area  [2]float64 `json:"area"`
	} `json:"lastWar"`
	Players []struct {
		ID      uint32 `json:"id"`
		Name    string `json:"name"`
		Team    int    `json:"team"`
		Held    int    `json:"held"`
		Budget  int    `json:"budget"`
		Offline bool   `json:"offline"`
		Mined   int    `json:"mined"`
		Kills   int    `json:"kills"`
		Deaths  int    `json:"deaths"`
		Builds  int    `json:"builds"`
	} `json:"players"`
	Warehouse [2]int         `json:"warehouse"`
	Flow      map[string]int `json:"flow"`
	Depleted  int            `json:"depleted"`
	SumHeld   int            `json:"sumHeld"`
	Balance   int            `json:"balance"`
	Ticks     devTicks       `json:"ticks"`
	Casts     int            `json:"casts"`
	Hits      int            `json:"hits"`
	Kills     int            `json:"kills"`
}

type devTicks struct {
	N      int     `json:"n"`
	P50    float64 `json:"p50Ms"`
	P95    float64 `json:"p95Ms"`
	P99    float64 `json:"p99Ms"`
	Max    float64 `json:"maxMs"`
	Over33 int     `json:"over33ms"`
}

func fetchStats(url string) (*devStats, error) {
	hc := &http.Client{Timeout: 5 * time.Second}
	resp, err := hc.Get(url)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s: %s (start the server with -dev-stats)", url, resp.Status)
	}
	var d devStats
	return &d, json.NewDecoder(resp.Body).Decode(&d)
}

// --- run ----------------------------------------------------------------

type shared struct {
	cfg    config
	m      *data.Master
	mp     *mapdata.Map
	inf    *devbot.Info
	army   *devbot.ArmyHub // the team commanders of these bots (big modes, M9)
	rngMu  sync.Mutex
	rng    *rand.Rand
	frozen atomic.Bool

	inSent, inDrop, snSeen, snDrop atomic.Int64
	snBytes                        atomic.Int64 // snapshot datagram bytes received (before injected loss)
	traffic                        trafficSet   // per transport (-ws)
	netem                          *netem       // the WebSocket clients' TCP proxy (nil: direct)
	smooth                         smoothSet    // per transport (smooth.go)

	// castAt: actor id -> unix ns of that bot's latest cast press, taken when
	// the input left the bot (before the injected delay), so observers can
	// time how long another player's action takes to show up for them.
	castAt sync.Map
}

func (s *shared) lose() bool {
	if s.cfg.loss <= 0 {
		return false
	}
	s.rngMu.Lock()
	defer s.rngMu.Unlock()
	return s.rng.Float64() < s.cfg.loss
}

func run(c config) (*result, error) {
	m, err := data.Load(c.masterPath, c.tuningPath)
	if err != nil {
		return nil, fmt.Errorf("load data: %w", err)
	}
	p, err := m.SimParams()
	if err != nil {
		return nil, err
	}
	mp, err := mapdata.Load(c.mapDir, m.Maps[filepath.Base(filepath.Clean(c.mapDir))], p)
	if err != nil {
		return nil, fmt.Errorf("load map: %w", err)
	}
	if _, err := fetchStats(c.statsURL); err != nil {
		return nil, err
	}
	inf, err := devbot.FetchInfo(c.server)
	if err != nil {
		return nil, fmt.Errorf("/info: %w", err)
	}
	sh := &shared{cfg: c, m: m, mp: mp, inf: inf, army: devbot.NewArmyHub(), rng: rand.New(rand.NewPCG(c.seed, 0x5eed))}
	if c.netemAddr != "" && c.wsFrac > 0 {
		u, err := url.Parse(c.server)
		if err != nil {
			return nil, err
		}
		ne, err := startNetem(c.netemAddr, u.Host, time.Duration(c.rttMs)*time.Millisecond, c.loss, c.seed)
		if err != nil {
			return nil, fmt.Errorf("netem: %w", err)
		}
		defer ne.Close()
		sh.netem = ne
	}
	res := &result{RTTMs: c.rttMs, Loss: c.loss, Clients: c.n, Duration: c.dur.String(), StartedAt: time.Now().Format(time.RFC3339)}
	log.Printf("loadtest: %d clients (WebSocket share %.0f%%), rtt %d ms, loss %.1f%%, %v against %s", c.n, c.wsFrac*100, c.rttMs, c.loss*100, c.dur, c.server)

	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	clients := make([]*client, c.n)
	var wg sync.WaitGroup
	for i := range clients {
		cl := newClient(sh, i)
		clients[i] = cl
		wg.Add(1)
		go func() {
			defer wg.Done()
			cl.play(ctx)
		}()
		time.Sleep(150 * time.Millisecond) // join one by one: the server alternates teams
	}
	end := time.Now().Add(c.dur)
	var covMu sync.Mutex
	var covShares, covIn []float64
	covDone := make(chan struct{})
	go func() {
		defer close(covDone)
		tk := time.NewTicker(coverageEvery)
		defer tk.Stop()
		for now := range tk.C {
			if !now.Before(end) || sh.frozen.Load() {
				return
			}
			s, n := sampleCoverage(sh, clients, now)
			covMu.Lock()
			covShares, covIn = append(covShares, s...), append(covIn, n...)
			covMu.Unlock()
		}
	}()
	for time.Now().Before(end) {
		time.Sleep(min(30*time.Second, time.Until(end)))
		if d, err := fetchStats(c.statsURL); err == nil {
			log.Printf("  t+%3.0fs phase %-11s tick p95 %.3f ms, casts %d hits %d kills %d, mined %d, balance %d",
				c.dur.Seconds()-time.Until(end).Seconds(), d.Phase, d.Ticks.P95, d.Casts, d.Hits, d.Kills, d.Flow["mined"], d.Balance)
		}
	}
	// stop the bots; the sessions stay open with idle inputs
	sh.frozen.Store(true)
	<-covDone
	res.Coverage = coverageOf(covShares, covIn)
	res.Smooth = sh.smooth.report()
	if ne := sh.netem; ne != nil {
		res.Netem = ne.report(int(sh.traffic.ws.clients.Load()), c.dur.Seconds())
	}
	for _, cl := range clients {
		cl.freeze()
	}
	log.Printf("bots stopped; checking consistency")
	time.Sleep(3 * time.Second)
	res.Consist = checkConsistency(sh, clients)

	d, err := fetchStats(c.statsURL)
	if err != nil {
		return nil, err
	}
	res.Server, res.Tick, res.Phase = *d, d.Ticks, d.Phase
	var all, steady, latIn, latOwn, latNear, latFar []float64
	for _, cl := range clients {
		cl.mu.Lock()
		all = append(all, cl.corr...)
		steady = append(steady, cl.corrSteady...)
		latIn = append(latIn, cl.latInput...)
		latOwn = append(latOwn, cl.latOwn...)
		latNear = append(latNear, cl.latNear...)
		latFar = append(latFar, cl.latFar...)
		if cl.welcomed {
			res.Connected++
		}
		if cl.ended != nil {
			res.Disconnects++
			log.Printf("client %d: session ended early: %v", cl.idx, cl.ended)
		}
		for _, n := range cl.reqOK {
			if n > 1 {
				res.DupReqOK++
			}
			res.ReqOK += n
		}
		cl.mu.Unlock()
		st := cl.bot.Stats()
		res.Kills += st.Kills
		res.Casts += st.Casts
	}
	for _, v := range all {
		if v > 0.01 {
			res.Over1cm++
		}
	}
	res.Corr, res.CorrSteer = quantOf(all), quantOf(steady)
	res.InputsSent, res.InputsDropped = sh.inSent.Load(), sh.inDrop.Load()
	res.SnapsSeen, res.SnapsDropped = sh.snSeen.Load(), sh.snDrop.Load()
	res.Lat = latency{quantOf(latIn), quantOf(latOwn), quantOf(latNear), quantOf(latFar)}
	if c.n > 0 && c.dur > 0 {
		res.SnapBytesPerClientSec = float64(sh.snBytes.Load()) / float64(c.n) / c.dur.Seconds()
		res.Traffic = sh.traffic.report(c.dur.Seconds())
	}

	stop()
	wg.Wait()

	fail := func(f string, a ...any) { res.Failures = append(res.Failures, fmt.Sprintf(f, a...)) }
	if res.Connected != c.n {
		fail("connected %d of %d", res.Connected, c.n)
	}
	if res.Disconnects > 0 {
		fail("%d sessions ended early", res.Disconnects)
	}
	if res.Tick.P95 >= maxTickP95Ms {
		fail("server tick p95 %.3f ms >= %.1f ms", res.Tick.P95, maxTickP95Ms)
	}
	if res.Corr.N == 0 || res.Corr.P95 >= maxCorrP95M {
		fail("correction p95 %.4f m (n %d) >= %.1f m", res.Corr.P95, res.Corr.N, maxCorrP95M)
	}
	if res.Coverage.N > 0 && res.Coverage.P5 < 1 {
		fail("visible coverage p5 %.1f %% < 100 %% (min %.1f %%)", res.Coverage.P5*100, res.Coverage.Min*100)
	}
	if !res.Consist.OK {
		fail("gauges/crystals differ from the server: %v", res.Consist.Mismatches)
	}
	if res.Consist.Balance != 0 || res.Consist.Mined != res.Consist.Depleted || res.DupReqOK != 0 {
		fail("crystal balance %d, mined %d vs depleted %d, duplicate ok answers %d", res.Consist.Balance, res.Consist.Mined, res.Consist.Depleted, res.DupReqOK)
	}
	res.Pass = len(res.Failures) == 0
	return res, nil
}

// checkConsistency compares every client's last econ and war messages
// with the server, waiting for a moment when the server's economy is
// stable between two reads (a tower can still shoot an idle player).
func checkConsistency(sh *shared, clients []*client) consist {
	var r consist
	for r.Attempts = 1; r.Attempts <= 10; r.Attempts++ {
		r.Mismatches = nil
		s1, err := fetchStats(sh.cfg.statsURL)
		if err != nil {
			r.Mismatches = append(r.Mismatches, err.Error())
			continue
		}
		time.Sleep(time.Duration(sh.cfg.rttMs)*time.Millisecond + 1500*time.Millisecond)
		s2, err := fetchStats(sh.cfg.statsURL)
		if err != nil {
			r.Mismatches = append(r.Mismatches, err.Error())
			continue
		}
		if econKey(s1) != econKey(s2) {
			r.Mismatches = append(r.Mismatches, "server economy changed between reads")
			continue
		}
		byID := map[uint32]int{}
		for i, p := range s2.Players {
			byID[p.ID] = i
		}
		r.Players, r.PlayersOK, r.GaugeOK = 0, 0, 0
		r.Balance, r.Mined, r.Depleted = s2.Balance, s2.Flow["mined"], s2.Depleted
		if s2.LastWar != nil {
			r.GaugeNowMs, r.Gauge = s2.LastWar.NowMs, s2.LastWar.Gauge
		}
		for _, cl := range clients {
			cl.mu.Lock()
			id, team, held, wh, budget, econOK := cl.id, cl.team, cl.held, cl.warehouse, cl.budget, cl.econOK
			wars := append([]warSeen(nil), cl.wars...)
			cl.mu.Unlock()
			if id == 0 {
				continue
			}
			r.Players++
			i, ok := byID[id]
			switch {
			case !ok:
				r.Mismatches = append(r.Mismatches, fmt.Sprintf("client %d: not on the server", id))
			case !econOK:
				r.Mismatches = append(r.Mismatches, fmt.Sprintf("client %d: no econ message", id))
			case s2.Players[i].Held != held || s2.Players[i].Budget != budget || s2.Warehouse[team] != wh:
				r.Mismatches = append(r.Mismatches, fmt.Sprintf("client %d: held %d/%d budget %d/%d warehouse %d/%d (client/server)",
					id, held, s2.Players[i].Held, budget, s2.Players[i].Budget, wh, s2.Warehouse[team]))
			default:
				r.PlayersOK++
			}
			if s2.LastWar == nil {
				continue
			}
			found := false
			for _, w := range wars {
				if w.nowMs == s2.LastWar.NowMs {
					found = true
					if w.gauge == s2.LastWar.Gauge && w.phase == s2.LastWar.Phase {
						r.GaugeOK++
					} else {
						r.Mismatches = append(r.Mismatches, fmt.Sprintf("client %d: gauge %v %s, server %v %s at %d ms", id, w.gauge, w.phase, s2.LastWar.Gauge, s2.LastWar.Phase, w.nowMs))
					}
				}
			}
			if !found {
				r.Mismatches = append(r.Mismatches, fmt.Sprintf("client %d: no war message of %d ms (last %v)", id, s2.LastWar.NowMs, lastNow(wars)))
			}
		}
		if len(r.Mismatches) == 0 && r.Players == len(clients) {
			r.OK = true
			return r
		}
	}
	r.Attempts--
	return r
}

func lastNow(w []warSeen) int64 {
	if len(w) == 0 {
		return -1
	}
	return w[len(w)-1].nowMs
}

func econKey(d *devStats) string {
	b, _ := json.Marshal([]any{d.Players, d.Warehouse, d.Flow})
	return string(b)
}

func printResult(r *result) {
	verdict := "PASS"
	if !r.Pass {
		verdict = "FAIL"
	}
	fmt.Printf("\n== loadtest rtt %d ms, loss %.0f%%, %d clients, %s: %s\n", r.RTTMs, r.Loss*100, r.Clients, r.Duration, verdict)
	fmt.Printf("connected %d, early disconnects %d, phase at the end %s\n", r.Connected, r.Disconnects, r.Phase)
	fmt.Printf("server tick: n %d p50 %.3f ms p95 %.3f ms p99 %.3f ms max %.3f ms, over 33 ms %d (threshold p95 < %.1f ms, goal %.0f ms)\n",
		r.Tick.N, r.Tick.P50, r.Tick.P95, r.Tick.P99, r.Tick.Max, r.Tick.Over33, maxTickP95Ms, goalTickP95)
	fmt.Printf("own-body correction: n %d p50 %.4f m p95 %.4f m p99 %.4f m max %.3f m, over 1 cm %d (threshold p95 < %.1f m)\n",
		r.Corr.N, r.Corr.P50, r.Corr.P95, r.Corr.P99, r.Corr.Max, r.Over1cm, maxCorrP95M)
	fmt.Printf("  without respawn/dash/death snapshots: n %d p95 %.4f m p99 %.4f m max %.3f m\n", r.CorrSteer.N, r.CorrSteer.P95, r.CorrSteer.P99, r.CorrSteer.Max)
	fmt.Printf("datagrams: inputs %d (dropped %d), snapshots %d (dropped %d)\n", r.InputsSent, r.InputsDropped, r.SnapsSeen, r.SnapsDropped)
	fmt.Printf("snapshot traffic per client: %.0f B/s (%.3f Mbps, UDP payload)\n", r.SnapBytesPerClientSec, r.SnapBytesPerClientSec*8/1e6)
	printTraffic(r.Traffic)
	if n := r.Netem; n != nil {
		fmt.Printf("ws via TCP proxy (rtt %d ms, loss %.1f%%): down %.0f B/s, up %.0f B/s TCP payload per client; reads/s down %.1f up %.1f; segments %d lost %d\n",
			n.RTTMs, n.Loss*100, n.DownBytes, n.UpBytes, n.DownReads, n.UpReads, n.Segments, n.Lost)
	}
	for _, tr := range []string{"wt", "ws"} {
		if x, ok := r.Smooth[tr]; ok {
			fmt.Printf("smooth %s: snapshot jitter p50 %.1f p95 %.1f p99 %.1f max %.1f ms; near entity gap p50 %.0f p95 %.0f p99 %.0f ms; late samples %.2f%% of %d (p95 %.1f max %.1f ms)\n",
				tr, x.SnapJitterMs.P50, x.SnapJitterMs.P95, x.SnapJitterMs.P99, x.SnapJitterMs.Max, x.EntityGapMs.P50, x.EntityGapMs.P95, x.EntityGapMs.P99,
				x.LateShare*100, x.NearSamples, x.LateMs.P95, x.LateMs.Max)
		}
	}
	for _, l := range []struct {
		name string
		q    quant
	}{{"input -> ack", r.Lat.Input}, {"own cast -> own state", r.Lat.OwnCast}, {"other's cast -> seen (near)", r.Lat.RemoteNear}, {"other's cast -> seen (far)", r.Lat.RemoteFar}} {
		fmt.Printf("latency %-28s n %6d p50 %6.1f ms p95 %6.1f ms p99 %6.1f ms max %6.1f ms\n", l.name, l.q.N, l.q.P50, l.q.P95, l.q.P99, l.q.Max)
	}
	cv := r.Coverage
	fmt.Printf("visible coverage (same-team within near_m seen in the last 1 s): n %d p5 %.1f %% p50 %.1f %% min %.1f %%, at 100 %% %.1f %%; teammates in range p50 %.0f max %.0f\n",
		cv.N, cv.P5*100, cv.P50*100, cv.Min*100, cv.Full*100, cv.InRange.P50, cv.InRange.Max)
	c := r.Consist
	fmt.Printf("consistency (attempt %d): crystals/warehouse/budget %d/%d clients, gauge %d/%d clients at %d ms %v\n",
		c.Attempts, c.PlayersOK, c.Players, c.GaugeOK, c.Players, c.GaugeNowMs, c.Gauge)
	fmt.Printf("crystal balance %d (flows %v, held %d, warehouses %v), mined %d = nodes depleted %d, duplicate ok answers %d\n",
		c.Balance, r.Server.Flow, r.Server.SumHeld, r.Server.Warehouse, c.Mined, c.Depleted, r.DupReqOK)
	fmt.Printf("war: casts %d hits %d kills %d (server), requests ok %d\n", r.Server.Casts, r.Server.Hits, r.Server.Kills, r.ReqOK)
	for _, m := range c.Mismatches {
		fmt.Println("  mismatch:", m)
	}
	for _, f := range r.Failures {
		fmt.Println("  FAIL:", f)
	}
}

// --- one client ---------------------------------------------------------

type warSeen struct {
	nowMs int64
	phase string
	gauge [2]float64
}

type client struct {
	sh  *shared
	idx int
	bot *devbot.Bot

	ws       bool // over the WebSocket fallback (-ws)
	viaNetem bool // ws through the TCP proxy: no datagram delay or loss here
	// WebSocket: the seq of the last input record queued (each record goes
	// once, as the browser's worker does: sim.TrimInputs)
	wsSent   uint32
	wsSentOK bool
	sm       smoothAcc       // smooth.go (under mu)
	dec      sim.SnapDecoder // the session's snapshots, in delivery order (one goroutine)
	tr       *traffic        // this client's transport's counters
	conn     *devbot.Conn    // the session (WebTransport or WebSocket)
	str      io.ReadWriter
	pr       *io.PipeReader
	pw       *io.PipeWriter
	toBot    chan []byte // delivered snapshots for the bot
	outQ     chan delayed
	runDone  chan struct{}
	cancel   context.CancelFunc

	mu         sync.Mutex
	ended      error
	welcomed   bool
	id         uint32
	team       int
	loadout    []string
	pred       *predictor
	selfState  uint8
	alive      bool
	lockSeq    uint32 // records with Seq < lockSeq are made during a predicted cast
	prevBtn    uint16
	lastRec    sim.InputRec
	teleport   bool // a spawn/move/death of the own body since the last snapshot
	corr       []float64
	corrSteady []float64
	held       int
	warehouse  int
	budget     int
	econOK     bool
	wars       []warSeen
	reqOK      map[string]int

	// latency probes (see type latency)
	sentAt                            map[uint32]time.Time // input seq -> first send time
	acked                             uint32
	pressBtn                          uint16
	myPress                           time.Time
	myMatched                         time.Time
	prevSelf                          uint8
	prevEnt                           map[uint32]uint8
	entMatched                        map[uint32]int64
	latInput, latOwn, latNear, latFar []float64

	// visible coverage probe (see type coverage)
	seenAt       map[uint32]time.Time // entity id -> last delivered snapshot that carried it
	firstSnap    time.Time
	selfX, selfZ float64 // own body in the latest delivered snapshot
}

type delayed struct {
	at time.Time
	b  []byte
}

func newClient(sh *shared, i int) *client {
	b := devbot.New(devbot.Config{Index: i, Master: sh.m, Map: sh.mp, Mode: sh.cfg.mode, Crafted: sh.cfg.crafted, Army: sh.army, NoRide: sh.cfg.noRide})
	ws := wsClient(i, sh.cfg.wsFrac)
	c := &client{sh: sh, idx: i, bot: b, ws: ws, viaNetem: ws && sh.netem != nil, tr: sh.traffic.of(transportOf(i, sh.cfg.wsFrac)), toBot: make(chan []byte, 64), outQ: make(chan delayed, 1024),
		runDone: make(chan struct{}), reqOK: map[string]int{},
		sentAt: map[uint32]time.Time{}, seenAt: map[uint32]time.Time{}, prevEnt: map[uint32]uint8{}, entMatched: map[uint32]int64{}}
	sh.smooth.put(transportOf(i, sh.cfg.wsFrac), &c.sm)
	return c
}

func (c *client) half() time.Duration {
	if c.viaNetem {
		return 0
	}
	return time.Duration(c.sh.cfg.rttMs) * time.Millisecond / 2
}

// lose: an injected datagram loss (never through the TCP proxy: TCP retransmits).
func (c *client) lose() bool { return !c.viaNetem && c.sh.lose() }

func (c *client) setEnded(err error) {
	c.mu.Lock()
	if c.ended == nil && !c.sh.frozen.Load() {
		c.ended = err
	}
	c.mu.Unlock()
}

// play dials, then runs the bot until freeze (or the session ends).
func (c *client) play(ctx context.Context) {
	defer close(c.runDone)
	base := c.sh.cfg.server
	if c.viaNetem {
		base = "http://" + c.sh.netem.Addr()
	}
	conn, err := devbot.DialConn(ctx, base, c.sh.inf, c.ws)
	if err != nil {
		c.setEnded(fmt.Errorf("dial: %w", err))
		return
	}
	c.conn = conn
	c.tr.clients.Add(1)
	go func() { <-ctx.Done(); conn.Close() }()
	c.str = conn.Stream
	c.pr, c.pw = io.Pipe()
	go c.pumpFrames()
	go c.recvDatagrams(ctx)
	go c.sendDatagrams(ctx)
	rctx, rcancel := context.WithCancel(ctx)
	c.mu.Lock()
	c.cancel = rcancel
	c.mu.Unlock()
	err = devbot.Run(rctx, c.bot, devbot.Session{
		Stream: struct {
			io.Reader
			io.Writer
		}{c.pr, countedWriter{conn.Stream, c.tr, c.ws}},
		Send:    c.sendInput,
		Receive: c.receive,
	})
	if rctx.Err() == nil {
		c.setEnded(fmt.Errorf("session: %v", err))
	}
}

// freeze stops the bot and keeps the session alive with idle inputs.
func (c *client) freeze() {
	c.mu.Lock()
	cancel := c.cancel
	c.mu.Unlock()
	if cancel == nil {
		return
	}
	cancel()
	<-c.runDone
	if c.pw != nil {
		c.pw.CloseWithError(errors.New("frozen")) // the bot's frame reader stops
	}
	go func() {
		tk := time.NewTicker(time.Second / 30)
		defer tk.Stop()
		var recs []sim.InputRec
		for range tk.C {
			if c.conn == nil || c.conn.Context().Err() != nil {
				return
			}
			c.mu.Lock()
			r := sim.InputRec{Seq: c.lastRec.Seq + 1, Yaw: c.lastRec.Yaw}
			c.mu.Unlock()
			recs = append(recs, r)
			if len(recs) > sim.MaxInputsPerDgm {
				recs = recs[1:]
			}
			_ = c.sendInput(sim.EncodeInputs(nil, recs))
		}
	}()
}

// pumpFrames reads the server's frames, notes what the test needs and
// passes them on to the bot (until freeze).
func (c *client) pumpFrames() {
	for {
		t, p, err := netframe.ReadFrameMax(c.str, netframe.MaxFrame)
		if err != nil {
			c.setEnded(fmt.Errorf("stream read: %w", err))
			c.pw.CloseWithError(err)
			return
		}
		c.tr.in(5+len(p), c.ws)
		c.onFrame(t, p)
		if !c.sh.frozen.Load() {
			_ = netframe.WriteFrame(c.pw, t, p) // fails once the pipe is closed (frozen)
		}
	}
}

func (c *client) onFrame(t uint8, p []byte) {
	if t != netframe.FrJSON {
		return
	}
	var h struct {
		T string `json:"t"`
		// welcome
		ID        uint32   `json:"id"`
		Team      int      `json:"team"`
		Loadout   []string `json:"loadout"`
		SimTuning string   `json:"simTuning"`
		Horse     *struct {
			RideSpeed float32 `json:"rideSpeed"`
			RideAccel float32 `json:"rideAccel"`
			RideTurn  float32 `json:"rideTurn"`
		} `json:"horse"`
		SimConfig string `json:"simConfig"`
		// loadout
		Skills []string `json:"skills"`
		// econ
		Held      int `json:"held"`
		Budget    int `json:"budget"`
		Warehouse int `json:"warehouse"`
		// war
		Phase string     `json:"phase"`
		NowMs int64      `json:"nowMs"`
		Gauge [2]float64 `json:"gauge"`
		// boxes
		Keep  int `json:"keep"`
		Boxes []struct {
			Min [3]float64 `json:"min"`
			Max [3]float64 `json:"max"`
			ID  uint32     `json:"id"`
		} `json:"boxes"`
		// reqResult
		Op  string `json:"op"`
		Req string `json:"req"`
		OK  bool   `json:"ok"`
		// kill
		Dst uint32 `json:"dst"`
	}
	if json.Unmarshal(p, &h) != nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	switch h.T {
	case "welcome":
		prm, err := sim.ParamsFromJSON([]byte(h.SimTuning), []byte(h.SimConfig))
		if err != nil {
			log.Printf("client %d: welcome sim params: %v", c.idx, err)
			return
		}
		src := c.sh.mp.World
		w := &sim.World{Size: src.Size, Cell: src.Cell, H: src.H, N: src.N}
		w.SetBoxes(src.Boxes)
		c.welcomed, c.id, c.team, c.loadout = true, h.ID, h.Team, h.Loadout
		c.pred = newPredictor(prm, w, c.sh.m.Tuning.InputPendingMax)
		if hr := h.Horse; hr != nil {
			c.pred.ride = sim.RideMods{Speed: hr.RideSpeed, Accel: hr.RideAccel, Turn: hr.RideTurn}
		}
	case "loadout":
		c.loadout = h.Skills
	case "econ":
		c.held, c.budget, c.warehouse, c.econOK = h.Held, h.Budget, h.Warehouse, true
	case "war":
		c.wars = append(c.wars, warSeen{h.NowMs, h.Phase, h.Gauge})
		if len(c.wars) > 20 {
			c.wars = c.wars[1:]
		}
	case "boxes":
		if c.pred != nil && h.Keep <= len(c.pred.w.Boxes) {
			// keep > 0: the first keep boxes (the map's props) stay, the rest are replaced
			bs := append([]sim.Box(nil), c.pred.w.Boxes[:h.Keep]...)
			for _, b := range h.Boxes {
				bs = append(bs, sim.Box{Min: [3]float32{float32(b.Min[0]), float32(b.Min[1]), float32(b.Min[2])},
					Max: [3]float32{float32(b.Max[0]), float32(b.Max[1]), float32(b.Max[2])}, ID: b.ID})
			}
			c.pred.w.SetBoxes(bs)
		}
	case "reqResult":
		if h.OK {
			c.reqOK[h.Op+"/"+h.Req]++
		}
	case "spawn", "move":
		if h.ID == c.id {
			c.teleport = true
		}
	case "kill":
		if h.Dst == c.id {
			c.teleport = true
		}
	}
}

// sendInput is the bot's datagram sender: the newest record is predicted
// (as the browser does before sending), then the datagram goes into the
// delay line (or is dropped).
func (c *client) sendInput(b []byte) error {
	recs, err := sim.DecodeInputs(b, nil)
	if err == nil && len(recs) > 0 {
		r := recs[len(recs)-1]
		c.mu.Lock()
		if r.Seq > c.lastRec.Seq {
			now := time.Now()
			c.sentAt[r.Seq] = now
			if r.Buttons&sim.BtnCast != 0 && c.pressBtn&sim.BtnCast == 0 && c.id != 0 {
				c.myPress = now
				c.sh.castAt.Store(c.id, now.UnixNano())
			}
			c.pressBtn = r.Buttons
			c.lastRec = r
			c.predictLocked(r)
		}
		c.mu.Unlock()
	}
	c.sh.inSent.Add(1)
	if c.lose() {
		c.sh.inDrop.Add(1)
		return nil
	}
	var last uint32
	if c.ws && err == nil && len(recs) > 0 {
		last = recs[len(recs)-1].Seq
		if c.wsSentOK {
			if b = sim.TrimInputs(b, c.wsSent); b == nil {
				return nil
			}
		}
	}
	select {
	case c.outQ <- delayed{time.Now().Add(c.half()), append([]byte(nil), b...)}:
		if c.ws && err == nil && len(recs) > 0 {
			c.wsSent, c.wsSentOK = last, true
		}
	default: // the delay line is full: dropped
		c.sh.inDrop.Add(1)
	}
	return nil
}

// predictLocked pushes one record into the predictor. A cast press while
// the body is free starts a local action lock (startup+active+recovery of
// the slot's skill), during which records are stepped with NoStep, like
// scene.ts.
func (c *client) predictLocked(r sim.InputRec) {
	if c.pred == nil {
		return
	}
	rising := r.Buttons&sim.BtnCast != 0 && c.prevBtn&sim.BtnCast == 0
	c.prevBtn = r.Buttons
	if rising && c.pred.ready && !c.pred.dead && r.Seq >= c.lockSeq &&
		(c.selfState == stateIdle || c.selfState == stateJump) && int(r.Slot) < len(c.loadout) {
		if sk := c.sh.m.Skills[c.loadout[r.Slot]]; sk != nil {
			ms := sk.StartupMs + sk.ActiveMs + sk.RecoveryMs
			c.lockSeq = r.Seq + uint32((ms*30+999)/1000)
		}
	}
	c.pred.push(r, r.Seq < c.lockSeq)
}

func (c *client) sendDatagrams(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case d := <-c.outQ:
			if w := time.Until(d.at); w > 0 {
				time.Sleep(w)
			}
			if c.conn.Send(d.b) == nil {
				c.tr.out(len(d.b), c.ws)
			}
		}
	}
}

// recvDatagrams reads snapshots, drops some, delays the rest, reconciles
// the prediction on delivery and hands them to the bot.
func (c *client) recvDatagrams(ctx context.Context) {
	in := make(chan delayed, 1024)
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case d := <-in:
				if w := time.Until(d.at); w > 0 {
					time.Sleep(w)
				}
				c.onSnapshot(d.b)
				if !c.sh.frozen.Load() {
					select {
					case c.toBot <- d.b:
					default:
					}
				}
			}
		}
	}()
	for {
		b, err := c.conn.Receive(ctx)
		if err != nil {
			return
		}
		c.tr.in(len(b), c.ws)
		c.sh.snSeen.Add(1)
		c.sh.snBytes.Add(int64(len(b)))
		if c.lose() {
			c.sh.snDrop.Add(1)
			continue
		}
		select {
		case in <- delayed{time.Now().Add(c.half()), b}:
		default:
			c.sh.snDrop.Add(1)
		}
	}
}

func (c *client) onSnapshot(b []byte) {
	s, err := c.dec.Decode(b, c.sh.mp.World.Size)
	if err != nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.pred == nil {
		return
	}
	now := time.Now()
	if c.firstSnap.IsZero() {
		c.firstSnap = now
	}
	c.selfX, c.selfZ = float64(s.Self.Body[0]), float64(s.Self.Body[2])
	ids := make([]uint32, len(s.Entities))
	for i := range s.Entities {
		c.seenAt[s.Entities[i].ID] = now
		ids[i] = s.Entities[i].ID
	}
	if !c.sh.frozen.Load() {
		near2 := c.sh.m.Tuning.NearM * c.sh.m.Tuning.NearM
		tickMs := 1000 / float64(c.sh.m.Config.ServerTickHz)
		c.sm.add(now, s.Tick, ids, func(i int) bool {
			dx, dz := float64(s.Entities[i].X)-c.selfX, float64(s.Entities[i].Z)-c.selfZ
			return dx*dx+dz*dz <= near2
		}, tickMs, float64(c.sh.m.Tuning.InterpDelayMs), sendGapMs(float64(c.sh.m.Config.NearReplicationHz), float64(c.sh.m.Config.ServerTickHz)))
	}
	c.probeLatency(s)
	wasDead := c.pred.dead
	corr, first, ok := c.pred.onSnapshot(s)
	if !ok {
		return
	}
	c.selfState = s.Self.State
	if first || c.sh.frozen.Load() {
		c.teleport = false
		return
	}
	c.corr = append(c.corr, corr)
	if !c.teleport && !wasDead && !c.pred.dead {
		c.corrSteady = append(c.corrSteady, corr)
	}
	c.teleport = false
}

// receive is the bot's datagram source.
func (c *client) receive(ctx context.Context) ([]byte, error) {
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case b := <-c.toBot:
		return b, nil
	}
}

// attacking: combat Startup, Active, Recovery.
func attacking(st uint8) bool { return st >= 1 && st <= 3 }

// castWindow: a press older than this is not matched to a state change.
const castWindow = 1500 * time.Millisecond

// probeLatency times inputs, the own cast and other bots' casts against
// this delivered snapshot. Called with c.mu held.
func (c *client) probeLatency(s *sim.Snapshot) {
	if c.sh.frozen.Load() {
		return
	}
	now := time.Now()
	if s.AckSeq > c.acked {
		for q := c.acked + 1; q <= s.AckSeq; q++ {
			if t, ok := c.sentAt[q]; ok {
				c.latInput = append(c.latInput, float64(now.Sub(t))/1e6)
				delete(c.sentAt, q)
			}
		}
		c.acked = s.AckSeq
	}
	if attacking(s.Self.State) && !attacking(c.prevSelf) && !c.myPress.IsZero() &&
		c.myPress != c.myMatched && now.Sub(c.myPress) < castWindow {
		c.latOwn = append(c.latOwn, float64(now.Sub(c.myPress))/1e6)
		c.myMatched = c.myPress
	}
	c.prevSelf = s.Self.State
	near2 := c.sh.m.Tuning.NearM * c.sh.m.Tuning.NearM
	sx, sz := float64(s.Self.Body[0]), float64(s.Self.Body[2])
	for i := range s.Entities {
		e := &s.Entities[i]
		prev, seen := c.prevEnt[e.ID]
		c.prevEnt[e.ID] = e.State
		if !seen || !attacking(e.State) || attacking(prev) {
			continue
		}
		v, ok := c.sh.castAt.Load(e.ID)
		if !ok {
			continue
		}
		at := v.(int64)
		d := now.Sub(time.Unix(0, at))
		if at == c.entMatched[e.ID] || d >= castWindow || d < 0 {
			continue
		}
		c.entMatched[e.ID] = at
		dx, dz := float64(e.X)-sx, float64(e.Z)-sz
		if dx*dx+dz*dz <= near2 {
			c.latNear = append(c.latNear, float64(d)/1e6)
		} else {
			c.latFar = append(c.latFar, float64(d)/1e6)
		}
	}
}
