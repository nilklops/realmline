package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// TestDevStatsOffByDefault: without -dev-stats nothing is recorded and
// /debug/stats does not exist.
func TestDevStatsOffByDefault(t *testing.T) {
	o, err := parseOptions([]string{"-static", ""})
	if err != nil {
		t.Fatal(err)
	}
	if o.devStats {
		t.Fatal("-dev-stats on by default")
	}
	g, _, _ := newWarServer(t)
	if g.dev != nil {
		t.Fatal("dev stats enabled without the flag")
	}
	rec := httptest.NewRecorder()
	httpMux(o, "h", "4500", "twin_river_5", g).ServeHTTP(rec, httptest.NewRequest("GET", "/debug/stats", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("/debug/stats without the flag: %d", rec.Code)
	}
}

// TestDevStatsEndpoint: with -dev-stats the running game answers with its
// tick durations, phase, players and crystal balance.
func TestDevStatsEndpoint(t *testing.T) {
	o, err := parseOptions([]string{"-dev-stats", "-static", ""})
	if err != nil || !o.devStats {
		t.Fatalf("-dev-stats: %+v %v", o, err)
	}
	g, _, s := newWarServer(t)
	g.sendDgram = func(*Client, []byte) {}
	g.EnableDevStats()
	for i := 0; i < 2; i++ {
		if c, w := joinAs(t, s, i, "vanguard", ""); c == nil {
			t.Fatalf("join %v", w)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go g.Run(ctx)
	time.Sleep(300 * time.Millisecond)
	rec := httptest.NewRecorder()
	httpMux(o, "h", "4500", "twin_river_5", g).ServeHTTP(rec, httptest.NewRequest("GET", "/debug/stats", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	var d devSnapshot
	if err := json.Unmarshal(rec.Body.Bytes(), &d); err != nil {
		t.Fatal(err)
	}
	if d.Ticks.N < 3 || d.Ticks.P95 <= 0 || d.Phase != "queue" || len(d.Players) != 2 || d.Balance != 0 || d.LastWar == nil {
		t.Fatalf("snapshot %+v", d)
	}
}
