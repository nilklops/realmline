package main

import (
	"context"
	"strings"
	"testing"
	"time"

	"ryoiki/devbot"
	"ryoiki/match"
	"ryoiki/netframe"
)

// TestMatchOpStats: a real WebSocket session on a running game is counted
// in the match's operation counters (sessions, sessions_ws, bytes both
// ways, tick p95); a second session from the same IP over the per-IP
// limit is refused and counted as per_ip; closing the session releases it.
func TestMatchOpStats(t *testing.T) {
	m, r, mp := loadFixture(t)
	g := NewGame(m, r, mp)
	s := NewServer(ServerConfig{Version: m.Version, Map: "twin_river_5", Mode: "war_5", Game: g, MaxPerIP: 1})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go g.Run(ctx)
	hs := wsTestServer(g, s)
	defer hs.Close()

	if st := s.OpStats(g); st.Sessions != 0 || st.BytesIn != 0 || st.BytesOut != 0 || st.Refusals["per_ip"] != 0 {
		t.Fatalf("fresh: %+v", st)
	}
	c := wsSession(t, hs.URL)
	w := &walker{join: []byte(`{"t":"join","name":"ws","style":"vanguard","loadout":[],"version":"` + m.Version + `"}`)}
	rctx, rcancel := context.WithTimeout(ctx, time.Second)
	defer rcancel()
	if err := devbot.Run(rctx, w, devbot.Session{Stream: c.Stream(), Send: c.SendDatagram, Receive: c.ReceiveDatagram}); err != context.DeadlineExceeded {
		t.Fatalf("run: %v (errors %v)", err, w.errors)
	}
	st := s.OpStats(g)
	if st.Sessions != 1 || st.SessionsWS != 1 {
		t.Fatalf("sessions %d ws %d, want 1 1", st.Sessions, st.SessionsWS)
	}
	// inputs (datagrams) and commands in; welcome, frames and snapshots out
	if st.BytesIn < 100 || st.BytesOut < 1000 || st.BytesOut < st.BytesIn {
		t.Fatalf("bytes in %d out %d", st.BytesIn, st.BytesOut)
	}
	if st.TickP95Ms <= 0 {
		t.Fatalf("tick p95 %v: the game ran ~1 s", st.TickP95Ms)
	}

	// one more session from the same IP: refused busy, counted per_ip
	c2 := wsSession(t, hs.URL)
	defer c2.Close(CloseBye, "")
	_, p, err := netframe.ReadFrame(c2.Stream())
	if err != nil || !strings.Contains(string(p), `"busy"`) {
		t.Fatalf("second session: %q %v", p, err)
	}
	if st := s.OpStats(g); st.Refusals["per_ip"] != 1 || st.Sessions != 1 {
		t.Fatalf("after the refusal: %+v", st)
	}

	c.Close(CloseBye, "bye")
	deadline := time.Now().Add(2 * time.Second)
	for s.OpStats(g).Sessions != 0 {
		if time.Now().After(deadline) {
			t.Fatalf("session not released: %+v", s.OpStats(g))
		}
		time.Sleep(10 * time.Millisecond)
	}
	if st := s.OpStats(g); st.SessionsWS != 0 {
		t.Fatalf("ws session not released: %+v", st)
	}
}

// TestTickRingP95: the ring keeps the latest tickRingLen durations and
// p95Ms is their 95th percentile.
func TestTickRingP95(t *testing.T) {
	var r tickRing
	if r.p95Ms() != 0 {
		t.Fatal("empty ring")
	}
	for i := 1; i <= 100; i++ {
		r.record(time.Duration(i) * time.Millisecond)
	}
	if got := r.p95Ms(); got != 96 {
		t.Fatalf("p95 %v, want 96", got)
	}
	// old slow ticks fall out of the ring
	for range tickRingLen {
		r.record(time.Millisecond)
	}
	if got := r.p95Ms(); got != 1 {
		t.Fatalf("p95 %v after a full ring of 1 ms, want 1", got)
	}
}

// TestReportCarriesStats: every report sent carries the process's counters
// at send time (the lobby's admin /stats sums them), heartbeats included,
// and a change in them alone sends no extra report.
func TestReportCarriesStats(t *testing.T) {
	tr := newLobbyRecorder(t)
	g, _ := newTestGame(t)
	l := newLobbyLink(tr.url())
	l.every = 200 * time.Millisecond
	var n int
	l.setStats(func() match.MatchStats {
		n++
		return match.MatchStats{Sessions: 3, SessionsWS: 1, BytesIn: uint64(10 * n), BytesOut: 99, TickP95Ms: 1.25,
			Refusals: map[string]uint64{"per_ip": 2}}
	})
	g.link = l
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go l.run(ctx)
	g.step()
	first, i := tr.wait(t, 0, "with stats", func(r match.Report) bool { return r.Stats != nil })
	if s := first.Stats; s.Sessions != 3 || s.SessionsWS != 1 || s.BytesOut != 99 || s.TickP95Ms != 1.25 || s.Refusals["per_ip"] != 2 {
		t.Fatalf("stats %+v", s)
	}
	// the heartbeat brings fresh counters
	next, _ := tr.wait(t, i+1, "a heartbeat with newer counters", func(r match.Report) bool {
		return r.Stats != nil && r.Stats.BytesIn > first.Stats.BytesIn
	})
	if next.Phase != "queue" {
		t.Fatalf("heartbeat %+v", next)
	}
}
