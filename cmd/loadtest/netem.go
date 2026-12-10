package main

// A TCP impairment proxy for the WebSocket clients (-rtt, -loss): the
// WebSocket runs over TCP, so a lost packet is not lost for the
// application but retransmitted, and everything behind it on the
// connection waits (head-of-line blocking). Dropping WebSocket "datagrams"
// (what the datagram path of this test does for WebTransport) would
// model a transport that does not exist.
//
// Each direction of a proxied connection is cut into segments (one read of
// at most netemMSS bytes, roughly one TCP segment on a busy stream) that
// are delivered in order RTT/2 after they were read. A segment is lost
// with probability -loss; it then arrives netemRetransmit later
// (2·RTT, at least netemMinRTO: Linux's fast retransmit or tail loss
// probe takes about that long), and every segment read after it waits
// behind it. Ack traffic and the congestion window are not modelled.

import (
	"log"
	"math"
	"math/rand/v2"
	"net"
	"sync"
	"sync/atomic"
	"time"
)

const (
	netemMSS    = 1448
	netemMinRTO = 30 * time.Millisecond
)

// netemRetransmit is the extra delay of a lost segment.
func netemRetransmit(rtt time.Duration) time.Duration { return max(2*rtt, netemMinRTO) }

type netemStats struct {
	segments, lost atomic.Int64
	stalledNs      atomic.Int64 // extra delay added by losses (sum over lost segments)
	// per direction (0 server -> client, 1 client -> server): TCP payload
	// bytes (WebSocket framing included, after permessage-deflate) and reads
	bytes, reads [2]atomic.Int64
}

// netem is a listening TCP proxy to target.
type netem struct {
	ln     net.Listener
	target string
	rtt    time.Duration
	loss   float64
	mu     sync.Mutex
	rng    *rand.Rand
	stats  netemStats
}

// startNetem listens on addr and forwards every connection to target.
func startNetem(addr, target string, rtt time.Duration, loss float64, seed uint64) (*netem, error) {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return nil, err
	}
	n := &netem{ln: ln, target: target, rtt: rtt, loss: loss, rng: rand.New(rand.NewPCG(seed, 0x7cb))}
	go n.serve()
	return n, nil
}

func (n *netem) Addr() string { return n.ln.Addr().String() }
func (n *netem) Close()       { n.ln.Close() }

func (n *netem) lose() bool {
	if n.loss <= 0 {
		return false
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.rng.Float64() < n.loss
}

func (n *netem) serve() {
	for {
		c, err := n.ln.Accept()
		if err != nil {
			return
		}
		go func() {
			s, err := net.Dial("tcp", n.target)
			if err != nil {
				log.Printf("netem: dial %s: %v", n.target, err)
				c.Close()
				return
			}
			go n.pipe(c, s, 1)
			n.pipe(s, c, 0)
		}()
	}
}

type netemSeg struct {
	at time.Time
	b  []byte
}

// pipe copies src to dst with the delay and the losses; it closes both
// when either side ends.
func (n *netem) pipe(src, dst net.Conn, dir int) {
	q := make(chan netemSeg, 4096)
	go func() {
		defer dst.Close()
		defer src.Close()
		for s := range q {
			if w := time.Until(s.at); w > 0 {
				time.Sleep(w)
			}
			if _, err := dst.Write(s.b); err != nil {
				for range q {
				}
				return
			}
		}
	}()
	defer close(q)
	var last time.Time
	for {
		b := make([]byte, netemMSS)
		k, err := src.Read(b)
		if k > 0 {
			at := time.Now().Add(n.rtt / 2)
			n.stats.segments.Add(1)
			n.stats.bytes[dir].Add(int64(k))
			n.stats.reads[dir].Add(1)
			if n.lose() {
				d := netemRetransmit(n.rtt)
				at = at.Add(d)
				n.stats.lost.Add(1)
				n.stats.stalledNs.Add(int64(d))
			}
			if at.Before(last) {
				at = last // in order: behind a retransmission
			}
			last = at
			q <- netemSeg{at, b[:k]}
		}
		if err != nil {
			return
		}
	}
}

// netemRes is the proxy's count per WebSocket client and second.
type netemRes struct {
	RTTMs          int     `json:"rttMs"`
	Loss           float64 `json:"loss"`
	DownBytes      float64 `json:"downTCPPayloadBytesPerClientSec"`
	UpBytes        float64 `json:"upTCPPayloadBytesPerClientSec"`
	DownReads      float64 `json:"downReadsPerClientSec"` // roughly the segments (bursts) per second
	UpReads        float64 `json:"upReadsPerClientSec"`
	Segments       int64   `json:"segments"`
	Lost           int64   `json:"lostSegments"`
	StalledMsTotal float64 `json:"stalledMsTotal"`
}

func (n *netem) report(clients int, secs float64) *netemRes {
	r := &netemRes{RTTMs: int(n.rtt / time.Millisecond), Loss: n.loss, Segments: n.stats.segments.Load(), Lost: n.stats.lost.Load(),
		StalledMsTotal: float64(n.stats.stalledNs.Load()) / 1e6}
	if clients > 0 && secs > 0 {
		d := float64(clients) * secs
		r.DownBytes, r.UpBytes = float64(n.stats.bytes[0].Load())/d, float64(n.stats.bytes[1].Load())/d
		r.DownReads, r.UpReads = float64(n.stats.reads[0].Load())/d, float64(n.stats.reads[1].Load())/d
	}
	return r
}

// sendGapMs is the longest spacing of samples sent at hz on a tickHz
// server (interpdelay.ts sendGapMs).
func sendGapMs(hz, tickHz float64) float64 {
	return math.Ceil(tickHz/max(1e-6, hz)) * 1000 / tickHz
}
