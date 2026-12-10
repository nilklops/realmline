package main

import (
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"ryoiki/match"
	"ryoiki/wtserve"
)

func TestGateWT(t *testing.T) {
	f := newTicketServer(t, false)
	f.s.cfg.WTPass = wtserve.NewPassKey()
	req := func(k string) bool {
		u := "/play"
		if k != "" {
			u += "?k=" + url.QueryEscape(k)
		}
		return f.s.gateWT(httptest.NewRequest("CONNECT", u, nil))
	}
	good := f.ticket("a1", 0)
	if !req(good) {
		t.Fatal("a good ticket must pass the gate")
	}
	if req("") || req("x") || req("abc.def") {
		t.Fatal("junk must not pass")
	}
	if req(f.ticket("a1", 0, func(p *match.TicketPayload) { p.Exp = time.Now().Add(-time.Second).Unix() })) {
		t.Fatal("an expired ticket must not pass")
	}
	if req(f.ticket("a1", 0, func(p *match.TicketPayload) { p.Match = "m2.1" })) {
		t.Fatal("another match's ticket must not pass")
	}
	if req(f.ticket("a1", 0, func(p *match.TicketPayload) { p.Mode = "war_20" })) {
		t.Fatal("another mode's ticket must not pass")
	}
	// the welcome carries a pass that opens the gate later (the reconnects)
	_, w, _ := f.join(t, good, "", -1)
	pass, _ := w["pass"].(string)
	if pass == "" {
		t.Fatalf("welcome without a pass: %v", w)
	}
	if !req(pass) {
		t.Fatal("the welcome's pass must pass the gate")
	}
	if req(wtserve.NewPassKey().Issue(time.Now(), time.Hour)) {
		t.Fatal("another process's pass must not pass")
	}
	f.s.cfg.RefuseWT = true
	if req(pass) || req(good) {
		t.Fatal("-dev-wt-refuse refuses everything")
	}
}

func TestNoGateNoPass(t *testing.T) {
	f := newTicketServer(t, false)
	_, w, _ := f.join(t, f.ticket("a1", 0), "", -1)
	if _, ok := w["pass"]; ok {
		t.Fatal("no gate: no pass in the welcome")
	}
}

func TestDevDropHold(t *testing.T) {
	f := newTicketServer(t, false)
	req := func() bool {
		return f.s.gateWT(httptest.NewRequest("CONNECT", "/play?k="+url.QueryEscape(f.ticket("a1", 0)), nil))
	}
	f.s.cfg.WTPass = wtserve.NewPassKey()
	if !req() {
		t.Fatal("a good ticket must pass")
	}
	rec := httptest.NewRecorder()
	f.s.dropHandler().ServeHTTP(rec, httptest.NewRequest("POST", "/debug/drop?hold=60", nil))
	if rec.Code != 200 || req() {
		t.Fatalf("hold: the gate must refuse (%d)", rec.Code)
	}
	rec = httptest.NewRecorder()
	f.s.handleWebSocket(rec, httptest.NewRequest("GET", "/ws", nil))
	if rec.Code != 503 {
		t.Fatalf("hold: the WebSocket must be refused, got %d", rec.Code)
	}
	f.s.downUntil.Store(0)
	f.s.cfg.WTPass = nil
	if !req() {
		t.Fatal("no gate: every CONNECT passes")
	}
}
