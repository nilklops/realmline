package devbot

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"ryoiki/netframe"
	"ryoiki/wtserve"
)

// TestDialTarget: a sortie's match URL is a path on the lobby's origin now
// (/m/<port>): the WebTransport host comes from /info, else the base's
// host, else localhost; an empty hash (a certificate from files) is
// verified as a public certificate instead of pinned.
func TestDialTarget(t *testing.T) {
	cases := []struct {
		base string
		inf  Info
		want string
	}{
		{"http://10.0.0.2:8166", Info{Port: "4566", Path: "/play"}, "https://10.0.0.2:4566/play"},
		{"/m/8181", Info{Port: "4581", Path: "/play"}, "https://localhost:4581/play"},
		{"/m/8181", Info{Port: "4581", Host: "play.example"}, "https://play.example:4581/play"},
	}
	for _, c := range cases {
		u, _, err := dialTarget(c.base, &c.inf)
		if err != nil || u != c.want {
			t.Errorf("%s %+v: %q %v, want %q", c.base, c.inf, u, err, c.want)
		}
	}
	_, tc, err := dialTarget("/m/8181", &Info{Port: "4581", Host: "play.example"})
	if err != nil || tc.InsecureSkipVerify || tc.ServerName != "play.example" {
		t.Fatalf("no hash: InsecureSkipVerify %v ServerName %q err %v", tc.InsecureSkipVerify, tc.ServerName, err)
	}
	_, tc, err = dialTarget("/m/8181", &Info{Port: "4581", Hash: "AAAA"})
	if err != nil || !tc.InsecureSkipVerify || tc.VerifyConnection == nil {
		t.Fatalf("hash: pinned verification expected (%v)", err)
	}
}

// TestWSURL: the WebSocket endpoint of an HTTP base (a lobby, a match, or a
// sortie's /m/<port> on the lobby's origin).
func TestWSURL(t *testing.T) {
	cases := []struct{ base, want string }{
		{"http://localhost:8166", "ws://localhost:8166/ws"},
		{"http://localhost:8166/", "ws://localhost:8166/ws"},
		{"https://game.example", "wss://game.example/ws"},
		{"http://localhost:8166/m/8181", "ws://localhost:8166/m/8181/ws"},
	}
	for _, c := range cases {
		if got, err := WSURL(c.base); err != nil || got != c.want {
			t.Errorf("WSURL(%q) = %q %v, want %q", c.base, got, err, c.want)
		}
	}
	if _, err := WSURL("/m/8181"); err == nil {
		t.Error("a bare path has no host: error expected")
	}
	if got := SortieBase("http://localhost:8166", "/m/8181"); got != "http://localhost:8166/m/8181" {
		t.Errorf("SortieBase path = %q", got)
	}
	if got := SortieBase("http://localhost:8166", "http://10.0.0.2:8100"); got != "http://10.0.0.2:8100" {
		t.Errorf("SortieBase absolute = %q", got)
	}
}

// TestDialConnWS: with ws the session goes over <base>/ws: stream frames
// and datagrams both ways, Transport "ws", and Close says bye (code 0).
func TestDialConnWS(t *testing.T) {
	got := make(chan *wtserve.WSConn, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/ws" {
			http.NotFound(w, r)
			return
		}
		c, err := wtserve.AcceptWS(w, r)
		if err != nil {
			return
		}
		got <- c
		<-c.Context().Done()
	}))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	c, err := DialConn(ctx, srv.URL, &Info{Port: "1", Path: "/play"}, true)
	if err != nil {
		t.Fatal(err)
	}
	if c.Transport != "ws" {
		t.Fatalf("transport %q", c.Transport)
	}
	s := <-got
	if err := netframe.WriteFrame(c.Stream, netframe.FrJSON, []byte(`{"t":"join"}`)); err != nil {
		t.Fatal(err)
	}
	if typ, p, err := netframe.ReadFrameMax(s.Stream(), 1024); err != nil || typ != netframe.FrJSON || string(p) != `{"t":"join"}` {
		t.Fatalf("server read %d %q %v", typ, p, err)
	}
	if err := c.Send([]byte{9, 8}); err != nil {
		t.Fatal(err)
	}
	if d, err := s.ReceiveDatagram(ctx); err != nil || string(d) != "\x09\x08" {
		t.Fatalf("server datagram %x %v", d, err)
	}
	if err := s.SendDatagram([]byte{7}); err != nil {
		t.Fatal(err)
	}
	if d, err := c.Receive(ctx); err != nil || string(d) != "\x07" {
		t.Fatalf("client datagram %x %v", d, err)
	}
	session := c.Session(20)
	if session.TickHz != 20 || session.Stream == nil {
		t.Fatalf("session %+v", session)
	}
	c.Close()
	_, _, err = netframe.ReadFrameMax(s.Stream(), 1024)
	var ce *wtserve.WSCloseError
	if !errors.As(err, &ce) || ce.Code != 0 || !ce.Remote {
		t.Fatalf("server read after Close: %v, want the bye code 0", err)
	}
	if c.Context().Err() == nil {
		t.Fatal("the conn's context must end on Close")
	}
}
