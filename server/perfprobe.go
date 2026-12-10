package main

// Perf probe (branch perf-probe; measurement only, off unless the env
// RYOIKI_PERF is set): /debug/perf serves, since the last ?reset=1,
//
//   - the game tick: step() durations and their split by phase (lap);
//   - what the game sent, per recipient class (human = a real session,
//     bot = an in-process dev/fill bot) and message type (JSON "t", or
//     snap for snapshot datagrams): messages, bytes, size percentiles, and
//     the entities per snapshot datagram;
//   - what the sessions sent up (datagrams and stream frames);
//   - the send backlog of the human sessions, sampled every tick: reliable
//     queue length, datagram queue length, datagrams dropped;
//   - heap allocations and GC of the whole process (runtime/metrics).
//
// and /debug/pprof/ the Go profiles.

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/pprof"
	"os"
	"runtime/metrics"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"ryoiki/netframe"
	"ryoiki/sim"
)

const perfSampleCap = 400_000

type perfType struct {
	N     int64   `json:"n"`
	Bytes int64   `json:"bytes"`
	sizes []int32 // up to perfSampleCap
}

type perfUp struct{ dgN, dgBytes, frN, frBytes atomic.Int64 }

type perfProbe struct {
	mu     sync.Mutex
	since  time.Time
	tick0  int64
	steps  []float32
	phases map[string][]float32
	lapT   time.Time
	stepT  time.Time
	down   [2]map[string]*perfType // 0 human, 1 bot
	ents   [2][]int32              // entities per snapshot datagram
	dgTick [2]map[*Client]int      // this tick's datagrams per client
	// per tick, over the human sessions
	qMax, dqMax []int32
	drops0      map[*Client]uint64
	dropsHuman  int64
	clients     [2]int
	up          [2]perfUp
	alloc0      [2]uint64 // bytes, objects at reset
	deferred0   int64     // snapWire.deferred at reset
	// WebSocket messages and bytes written per human session (wtserve
	// WSConn.Sent): the latest totals, and the totals at reset
	wsNow, ws0  map[*Client][2]int64
	deferredNow func() int64
	gc0         uint64
}

// perfP is the process's probe (nil: off). Set before Game.Run starts.
var perfP *perfProbe

func perfClass(c *Client) int {
	if _, ok := c.conn.(devBotConn); ok {
		return 1
	}
	return 0
}

func perfMetrics() (bytes, objects, gcs uint64) {
	s := []metrics.Sample{{Name: "/gc/heap/allocs:bytes"}, {Name: "/gc/heap/allocs:objects"}, {Name: "/gc/cycles/total:gc-cycles"}}
	metrics.Read(s)
	return s[0].Value.Uint64(), s[1].Value.Uint64(), s[2].Value.Uint64()
}

// enablePerfProbe wraps the game's send functions (before Run).
func (g *Game) enablePerfProbe() {
	if os.Getenv("RYOIKI_PERF") == "" {
		return
	}
	p := &perfProbe{deferredNow: g.snapW.deferred.Load}
	p.resetLocked(g.tick)
	perfP = p
	g.pp = p
	sd, sj := g.sendDgram, g.sendJSON
	g.sendDgram = func(c *Client, b []byte) {
		p.mu.Lock()
		k := perfClass(c)
		p.add(k, "snap", len(b))
		if n, ok := sim.SnapCount(b); ok && len(p.ents[k]) < perfSampleCap {
			p.ents[k] = append(p.ents[k], int32(n))
		}
		p.mu.Unlock()
		sd(c, b)
	}
	g.sendJSON = func(c *Client, b []byte) {
		p.mu.Lock()
		if frameType(b) == netframe.FrBinary {
			p.add(perfClass(c), binName(b), len(b))
		} else {
			p.add(perfClass(c), jsonType(b), len(b))
		}
		p.mu.Unlock()
		sj(c, b)
	}
}

func (p *perfProbe) resetLocked(tick int64) {
	p.since = time.Now()
	p.tick0 = tick
	p.steps = nil
	p.phases = map[string][]float32{}
	p.down = [2]map[string]*perfType{{}, {}}
	p.ents = [2][]int32{}
	p.ws0 = p.wsNow
	p.wsNow = map[*Client][2]int64{}
	for c, v := range p.ws0 {
		p.wsNow[c] = v
	}
	p.deferred0 = p.deferredNow()
	p.qMax, p.dqMax = nil, nil
	p.drops0 = map[*Client]uint64{}
	p.dropsHuman = 0
	for i := range p.up {
		p.up[i].dgN.Store(0)
		p.up[i].dgBytes.Store(0)
		p.up[i].frN.Store(0)
		p.up[i].frBytes.Store(0)
	}
	p.alloc0[0], p.alloc0[1], p.gc0 = perfMetrics()
}

func (p *perfProbe) add(k int, t string, n int) {
	s := p.down[k][t]
	if s == nil {
		s = &perfType{}
		p.down[k][t] = s
	}
	s.N++
	s.Bytes += int64(n)
	if len(s.sizes) < perfSampleCap {
		s.sizes = append(s.sizes, int32(n))
	}
}

// jsonType reads the "t" of a server JSON message ({"t":"name",...}).
func jsonType(b []byte) string {
	i := bytes.Index(b, []byte(`"t":"`))
	if i < 0 || i > 64 {
		return "?"
	}
	b = b[i+5:]
	j := bytes.IndexByte(b, '"')
	if j < 0 || j > 40 {
		return "?"
	}
	return string(b[:j])
}

// begin, lap and end time step() (tick goroutine; nil probe: no-ops).
func (p *perfProbe) begin() {
	if p == nil {
		return
	}
	p.stepT = time.Now()
	p.lapT = p.stepT
}

func (p *perfProbe) lap(name string) {
	if p == nil {
		return
	}
	n := time.Now()
	d := float32(n.Sub(p.lapT).Seconds() * 1000)
	p.lapT = n
	p.mu.Lock()
	if len(p.phases[name]) < perfSampleCap {
		p.phases[name] = append(p.phases[name], d)
	}
	p.mu.Unlock()
}

func (p *perfProbe) end(g *Game) {
	if p == nil {
		return
	}
	d := float32(time.Since(p.stepT).Seconds() * 1000)
	p.mu.Lock()
	if len(p.steps) < perfSampleCap {
		p.steps = append(p.steps, d)
	}
	var q, dq int32
	p.clients = [2]int{}
	for _, e := range g.order {
		if !e.online() {
			continue
		}
		k := perfClass(e.c)
		p.clients[k]++
		if k != 0 {
			continue
		}
		if ws, ok := e.c.conn.(interface{ Sent() (int64, int64) }); ok {
			m, b := ws.Sent()
			p.wsNow[e.c] = [2]int64{m, b}
		}
		q = max(q, int32(e.c.q.Len()))
		dq = max(dq, int32(len(e.c.dgram)))
		dr := e.c.Drops()
		p.dropsHuman += int64(dr - p.drops0[e.c])
		p.drops0[e.c] = dr
	}
	if len(p.qMax) < perfSampleCap {
		p.qMax = append(p.qMax, q)
		p.dqMax = append(p.dqMax, dq)
	}
	p.mu.Unlock()
}

// perfIn counts a session's upstream message (any goroutine).
func perfIn(c *Client, n int, dgram bool) {
	p := perfP
	if p == nil {
		return
	}
	u := &p.up[perfClass(c)]
	if dgram {
		u.dgN.Add(1)
		u.dgBytes.Add(int64(n))
	} else {
		u.frN.Add(1)
		u.frBytes.Add(int64(n))
	}
}

type perfDist struct {
	N    int     `json:"n"`
	Mean float64 `json:"mean"`
	P50  float64 `json:"p50"`
	P95  float64 `json:"p95"`
	P99  float64 `json:"p99"`
	Max  float64 `json:"max"`
	Sum  float64 `json:"sum"`
}

func distOf[T int32 | float32 | uint8](v []T) perfDist {
	if len(v) == 0 {
		return perfDist{}
	}
	s := make([]float64, len(v))
	var sum float64
	for i, x := range v {
		s[i] = float64(x)
		sum += s[i]
	}
	sort.Float64s(s)
	q := func(p float64) float64 { return s[min(len(s)-1, int(p*float64(len(s))))] }
	return perfDist{N: len(s), Mean: sum / float64(len(s)), P50: q(0.5), P95: q(0.95), P99: q(0.99), Max: s[len(s)-1], Sum: sum}
}

type perfTypeOut struct {
	N     int64    `json:"n"`
	Bytes int64    `json:"bytes"`
	Size  perfDist `json:"size"`
}

type perfClassOut struct {
	Clients     int                    `json:"clients"`
	Down        map[string]perfTypeOut `json:"down"`
	SnapEnts    perfDist               `json:"snapEntities"`
	DownBytes   int64                  `json:"downBytes"`
	DownMsgs    int64                  `json:"downMsgs"`
	UpDgrams    int64                  `json:"upDgrams"`
	UpDgBytes   int64                  `json:"upDgramBytes"`
	UpFrames    int64                  `json:"upFrames"`
	UpFrBytes   int64                  `json:"upFrameBytes"`
	PerClientPS map[string]float64     `json:"perClientPerSec"`
}

type perfOut struct {
	Seconds      float64             `json:"seconds"`
	Ticks        int64               `json:"ticks"`
	Step         perfDist            `json:"stepMs"`
	Over33       int                 `json:"stepOver33ms"`
	Over16       int                 `json:"stepOver16ms"`
	Phases       map[string]perfDist `json:"phasesMs"`
	Human        perfClassOut        `json:"human"`
	Bot          perfClassOut        `json:"bot"`
	QueueMax     perfDist            `json:"humanReliableQueueMaxPerTick"`
	DgQueueMax   perfDist            `json:"humanDgramQueueMaxPerTick"`
	DgDropsHuman int64               `json:"humanDgramDrops"`
	SnapDeferred int64               `json:"snapDeferred"` // due entities that did not fit their tick (all sessions)
	// WebSocket sessions: messages and payload bytes written per session and second
	WSSessions    int        `json:"wsSessions"`
	WSMsgsPerSec  float64    `json:"wsMsgsPerSessionSec"`
	WSBytesPerSec float64    `json:"wsBytesPerSessionSec"`
	AllocBytes    uint64     `json:"allocBytes"`
	AllocObjects  uint64     `json:"allocObjects"`
	AllocPerTick  [2]float64 `json:"allocPerTickBytesObjects"`
	GCs           uint64     `json:"gcCycles"`
}

func (p *perfProbe) snapshot(g *Game, tick int64) perfOut {
	o := perfOut{Seconds: time.Since(p.since).Seconds(), Ticks: tick - p.tick0, Step: distOf(p.steps), Phases: map[string]perfDist{}}
	for _, d := range p.steps {
		if d > 1000.0/30 {
			o.Over33++
		}
		if d > 1000.0/60 {
			o.Over16++
		}
	}
	for k, v := range p.phases {
		o.Phases[k] = distOf(v)
	}
	for k, dst := range []*perfClassOut{&o.Human, &o.Bot} {
		dst.Clients = p.clients[k]
		dst.Down = map[string]perfTypeOut{}
		for t, s := range p.down[k] {
			dst.Down[t] = perfTypeOut{s.N, s.Bytes, distOf(s.sizes)}
			dst.DownBytes += s.Bytes
			dst.DownMsgs += s.N
		}
		dst.SnapEnts = distOf(p.ents[k])
		u := &p.up[k]
		dst.UpDgrams, dst.UpDgBytes, dst.UpFrames, dst.UpFrBytes = u.dgN.Load(), u.dgBytes.Load(), u.frN.Load(), u.frBytes.Load()
		if n := float64(dst.Clients) * o.Seconds; n > 0 {
			dst.PerClientPS = map[string]float64{
				"downBytes": float64(dst.DownBytes) / n, "downMsgs": float64(dst.DownMsgs) / n,
				"upBytes": float64(dst.UpDgBytes+dst.UpFrBytes) / n, "upMsgs": float64(dst.UpDgrams+dst.UpFrames) / n,
			}
		}
	}
	o.QueueMax, o.DgQueueMax, o.DgDropsHuman = distOf(p.qMax), distOf(p.dqMax), p.dropsHuman
	o.SnapDeferred = p.deferredNow() - p.deferred0
	var wm, wb int64
	for c, v := range p.wsNow {
		b := p.ws0[c]
		wm, wb = wm+v[0]-b[0], wb+v[1]-b[1]
		o.WSSessions++
	}
	if o.WSSessions > 0 && o.Seconds > 0 {
		o.WSMsgsPerSec = float64(wm) / float64(o.WSSessions) / o.Seconds
		o.WSBytesPerSec = float64(wb) / float64(o.WSSessions) / o.Seconds
	}
	b, n, gc := perfMetrics()
	o.AllocBytes, o.AllocObjects, o.GCs = b-p.alloc0[0], n-p.alloc0[1], gc-p.gc0
	if o.Ticks > 0 {
		o.AllocPerTick = [2]float64{float64(o.AllocBytes) / float64(o.Ticks), float64(o.AllocObjects) / float64(o.Ticks)}
	}
	return o
}

// perfHandlers registers /debug/perf and /debug/pprof/ on hm.
func (g *Game) perfHandlers(hm *http.ServeMux) {
	p := g.pp
	if p == nil {
		return
	}
	hm.HandleFunc("/debug/perf", func(w http.ResponseWriter, r *http.Request) {
		p.mu.Lock()
		// g.tick is the tick goroutine's; the probe's own count of steps is exact enough
		tick := p.tick0 + int64(len(p.steps))
		o := p.snapshot(g, tick)
		if r.URL.Query().Get("reset") != "" {
			p.resetLocked(tick)
		}
		p.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(o)
	})
	hm.HandleFunc("/debug/pprof/", pprof.Index)
	hm.HandleFunc("/debug/pprof/profile", pprof.Profile)
	hm.HandleFunc("/debug/pprof/trace", pprof.Trace)
	hm.HandleFunc("/debug/pprof/symbol", pprof.Symbol)
}
