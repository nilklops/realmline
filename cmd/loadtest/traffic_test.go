package main

import "testing"

// TestWSClients: -ws f puts floor(n·f) clients on the WebSocket, spread
// evenly over the indexes (both teams, every role get some).
func TestWSClients(t *testing.T) {
	for _, c := range []struct {
		n    int
		f    float64
		want int
	}{{100, 0.3, 30}, {200, 0.3, 60}, {10, 0, 0}, {10, 1, 10}, {7, 0.5, 3}} {
		got := 0
		run := 0
		for i := 0; i < c.n; i++ {
			if wsClient(i, c.f) {
				got++
				run++
				if c.f < 0.5 && run > 1 {
					t.Fatalf("n %d f %v: clients %d and %d both on WS", c.n, c.f, i-1, i)
				}
			} else {
				run = 0
			}
		}
		if got != c.want {
			t.Errorf("n %d f %v: %d on WS, want %d", c.n, c.f, got, c.want)
		}
	}
	if !wsClient(3, 0.3) || wsClient(0, 0.3) {
		t.Error("f 0.3: client 3 is the first on WS")
	}
}

// TestWSOverhead: a WebSocket message adds the kind byte and its header
// (2 bytes, 4 from 126 bytes, 10 from 64 KiB; a client's is masked, +4).
func TestWSOverhead(t *testing.T) {
	for _, c := range []struct {
		n      int
		client bool
		want   int
	}{{10, false, 3}, {10, true, 7}, {124, false, 3}, {125, false, 5}, {65534, false, 5}, {65535, false, 11}} {
		if got := wsOverhead(c.n, c.client); got != c.want {
			t.Errorf("wsOverhead(%d, %v) = %d, want %d", c.n, c.client, got, c.want)
		}
	}
}

// TestTrafficReport: bytes per client and second, per transport, with the
// WebSocket framing on top for the WS clients.
func TestTrafficReport(t *testing.T) {
	var s trafficSet
	s.of("wt").clients.Add(2)
	s.of("ws").clients.Add(1)
	s.of("wt").in(1000, false)
	s.of("wt").out(100, false)
	s.of("ws").in(500, true)
	s.of("ws").out(10, true)
	r := s.report(10)
	if r["wt"].Clients != 2 || r["wt"].InPerClientSec != 50 || r["wt"].OutPerClientSec != 5 || r["wt"].WireInPerClientSec != 50 {
		t.Errorf("wt %+v", r["wt"])
	}
	if r["ws"].Clients != 1 || r["ws"].InPerClientSec != 50 || r["ws"].WireInPerClientSec != 50.5 || r["ws"].WireOutPerClientSec != 1.7 {
		t.Errorf("ws %+v", r["ws"])
	}
	if _, ok := (&trafficSet{}).report(10)["ws"]; ok {
		t.Error("a transport without clients is not reported")
	}
}
