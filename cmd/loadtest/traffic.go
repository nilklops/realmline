package main

// -ws f: a fraction of the clients connect over the WebSocket fallback
// (devbot.DialConn), the rest over WebTransport, and the traffic of each
// transport is reported per client and second: payload bytes (stream
// frames and datagrams, both directions) and, for the WebSocket, the same
// plus its framing (the kind byte and the WebSocket header of every
// message). Transport headers (QUIC/UDP/IP, TLS/TCP/IP) are not counted.

import (
	"fmt"
	"io"
	"math"
	"sync/atomic"
)

// wsClient: client i connects over the WebSocket with -ws f: floor(n·f)
// of n clients, spread evenly over the indexes.
func wsClient(i int, f float64) bool {
	if f <= 0 {
		return false
	}
	return math.Floor(float64(i+1)*f+1e-9) > math.Floor(float64(i)*f+1e-9)
}

// transportOf names client i's transport ("ws" or "wt").
func transportOf(i int, f float64) string {
	if wsClient(i, f) {
		return "ws"
	}
	return "wt"
}

// wsOverhead is what one WebSocket message carrying n payload bytes adds:
// the kind byte and the header (2 bytes, 4 from 126, 10 from 64 KiB; a
// client's message is masked, 4 more).
func wsOverhead(n int, client bool) int {
	m := n + 1
	h := 2
	switch {
	case m >= 1<<16:
		h = 10
	case m >= 126:
		h = 4
	}
	if client {
		h += 4
	}
	return 1 + h
}

// traffic: the counters of one transport's clients.
type traffic struct {
	clients                   atomic.Int64
	inBytes, outBytes         atomic.Int64
	wireInBytes, wireOutBytes atomic.Int64
}

// in counts one received message (a stream frame or a datagram) of n bytes.
func (t *traffic) in(n int, ws bool) {
	t.inBytes.Add(int64(n))
	if ws {
		n += wsOverhead(n, false)
	}
	t.wireInBytes.Add(int64(n))
}

// out counts one sent message of n bytes.
func (t *traffic) out(n int, ws bool) {
	t.outBytes.Add(int64(n))
	if ws {
		n += wsOverhead(n, true)
	}
	t.wireOutBytes.Add(int64(n))
}

type trafficSet struct{ wt, ws traffic }

func (s *trafficSet) of(transport string) *traffic {
	if transport == "ws" {
		return &s.ws
	}
	return &s.wt
}

// transportTraffic is one transport's line of the report (bytes per client
// and second; Wire* = payload + WebSocket framing).
type transportTraffic struct {
	Clients             int     `json:"clients"`
	InPerClientSec      float64 `json:"inBytesPerClientSec"`
	OutPerClientSec     float64 `json:"outBytesPerClientSec"`
	WireInPerClientSec  float64 `json:"wireInBytesPerClientSec"`
	WireOutPerClientSec float64 `json:"wireOutBytesPerClientSec"`
}

// report: per transport with clients, over secs seconds.
func (s *trafficSet) report(secs float64) map[string]transportTraffic {
	r := map[string]transportTraffic{}
	for _, name := range []string{"wt", "ws"} {
		t := s.of(name)
		n := float64(t.clients.Load())
		if n == 0 || secs <= 0 {
			continue
		}
		per := func(v *atomic.Int64) float64 { return float64(v.Load()) / n / secs }
		r[name] = transportTraffic{Clients: int(n), InPerClientSec: per(&t.inBytes), OutPerClientSec: per(&t.outBytes),
			WireInPerClientSec: per(&t.wireInBytes), WireOutPerClientSec: per(&t.wireOutBytes)}
	}
	return r
}

// countedWriter counts every write (one netframe frame, one WebSocket
// message) as sent traffic.
type countedWriter struct {
	w  io.Writer
	t  *traffic
	ws bool
}

func (c countedWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	if err == nil {
		c.t.out(n, c.ws)
	}
	return n, err
}

// printTraffic prints the per-transport lines (-ws).
func printTraffic(r map[string]transportTraffic) {
	for _, name := range []string{"wt", "ws"} {
		t, ok := r[name]
		if !ok {
			continue
		}
		fmt.Printf("traffic %s (%d clients): in %.0f B/s, out %.0f B/s per client (payload); with WebSocket framing in %.0f B/s, out %.0f B/s\n",
			name, t.Clients, t.InPerClientSec, t.OutPerClientSec, t.WireInPerClientSec, t.WireOutPerClientSec)
	}
}
