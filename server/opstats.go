package main

import (
	"io"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"ryoiki/match"
)

// Operation counters of the match process (always on): the sessions open,
// the payload bytes of their control streams and datagrams, the per-IP
// refusals (Server.refusals) and the p95 of the latest game ticks. They go
// to the lobby on every report (lobbylink.go, match.Report.Stats), and the
// lobby's admin /stats sums them with its own.

// opCounters are the Server's session counters.
type opCounters struct {
	open, openWS      atomic.Int64  // sessions in runSession past the per-IP limit (in-process bots included), those on WebSocket
	bytesIn, bytesOut atomic.Uint64 // control stream + datagram payload bytes of the joined sessions
}

// OpStats snapshots the counters with g's tick p95 (g may be nil).
func (s *Server) OpStats(g *Game) match.MatchStats {
	st := match.MatchStats{
		Sessions: int(s.n.open.Load()), SessionsWS: int(s.n.openWS.Load()),
		BytesIn: s.n.bytesIn.Load(), BytesOut: s.n.bytesOut.Load(),
		Refusals: s.refusals.Counts(),
	}
	if g != nil {
		st.TickP95Ms = g.ticks.p95Ms()
	}
	return st
}

// countingRW counts the bytes read from and written to a session's
// control stream.
type countingRW struct {
	rw      io.ReadWriter
	in, out *atomic.Uint64
}

func (c countingRW) Read(p []byte) (int, error) {
	n, err := c.rw.Read(p)
	c.in.Add(uint64(n))
	return n, err
}

func (c countingRW) Write(p []byte) (int, error) {
	n, err := c.rw.Write(p)
	c.out.Add(uint64(n))
	return n, err
}

// tickRingLen is how many tick durations tickRing keeps: 5 min at 30 Hz
// (the lobby hub's tickRing).
const tickRingLen = 9000

// tickRing keeps the latest game tick durations (Game.Run, always on;
// read by the lobby link's goroutine).
type tickRing struct {
	mu   sync.Mutex
	durs []time.Duration
	next int
}

func (r *tickRing) record(d time.Duration) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.durs) < tickRingLen {
		r.durs = append(r.durs, d)
		return
	}
	r.durs[r.next] = d
	r.next = (r.next + 1) % tickRingLen
}

// p95Ms is the p95 of the kept durations in ms (0 with none).
func (r *tickRing) p95Ms() float64 {
	r.mu.Lock()
	ds := slices.Clone(r.durs)
	r.mu.Unlock()
	if len(ds) == 0 {
		return 0
	}
	slices.Sort(ds)
	return float64(ds[min(len(ds)-1, int(0.95*float64(len(ds))))]) / float64(time.Millisecond)
}
