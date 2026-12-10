package wtserve

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// wsPair starts an httptest server whose /ws handler accepts one WSConn
// and hands it to the test, and dials it with a raw coder/websocket client
// (so the test writes the wire format itself).
func wsPair(t *testing.T) (*WSConn, *websocket.Conn) {
	t.Helper()
	got := make(chan *WSConn, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := AcceptWS(w, r)
		if err != nil {
			t.Errorf("accept: %v", err)
			return
		}
		got <- c
		<-c.Context().Done() // keep the handler while the session lives
	}))
	t.Cleanup(srv.Close)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	cli, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+"/ws", nil)
	if err != nil {
		t.Fatal(err)
	}
	cli.SetReadLimit(-1)
	t.Cleanup(func() { cli.CloseNow() })
	select {
	case c := <-got:
		t.Cleanup(func() { c.Close(0, "") })
		return c, cli
	case <-time.After(2 * time.Second):
		t.Fatal("no session accepted")
		return nil, nil
	}
}

func tctx(t *testing.T) context.Context {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	t.Cleanup(cancel)
	return ctx
}

// waitClosed: the server side ends (its context is done) and the client
// reads the close status.
func waitClosed(t *testing.T, c *WSConn, cli *websocket.Conn) websocket.StatusCode {
	t.Helper()
	select {
	case <-c.Context().Done():
	case <-time.After(2 * time.Second):
		t.Fatal("session not closed")
	}
	for {
		_, _, err := cli.Read(tctx(t))
		if err != nil {
			return websocket.CloseStatus(err)
		}
	}
}

// TestWSFraming: byte 0 of every binary message is the kind: 0 = bytes of
// the reliable stream (any split), 1 = one datagram (an empty payload is
// an empty datagram). Malformed messages (no kind byte, an unknown kind,
// a text message) and a message over the read limit end the session.
func TestWSFraming(t *testing.T) {
	c, cli := wsPair(t)
	ctx := tctx(t)
	// client → server
	for _, m := range [][]byte{{WSKindStream, 1, 2}, {WSKindStream}, {WSKindDatagram, 9, 8}, {WSKindStream, 3}, {WSKindDatagram}} {
		if err := cli.Write(ctx, websocket.MessageBinary, m); err != nil {
			t.Fatal(err)
		}
	}
	var got [3]byte
	if _, err := io.ReadFull(c.Stream(), got[:]); err != nil || got != [3]byte{1, 2, 3} {
		t.Fatalf("stream %v %v", got, err)
	}
	for _, want := range [][]byte{{9, 8}, {}} {
		d, err := c.ReceiveDatagram(ctx)
		if err != nil || !bytes.Equal(d, want) {
			t.Fatalf("datagram %v %v, want %v", d, err, want)
		}
	}
	// server → client
	if n, err := c.Stream().Write([]byte{5, 6}); n != 2 || err != nil {
		t.Fatalf("stream write %d %v", n, err)
	}
	if err := c.SendDatagram([]byte{7}); err != nil {
		t.Fatal(err)
	}
	if err := c.SendDatagram(nil); err != nil {
		t.Fatal(err)
	}
	for _, want := range [][]byte{{WSKindStream, 5, 6}, {WSKindDatagram, 7}, {WSKindDatagram}} {
		typ, m, err := cli.Read(ctx)
		if err != nil || typ != websocket.MessageBinary || !bytes.Equal(m, want) {
			t.Fatalf("got %v %v %v, want %v", typ, m, err, want)
		}
	}
	if c.Transport() != "ws" {
		t.Fatalf("transport %q", c.Transport())
	}

	for name, send := range map[string]func(*websocket.Conn) error{
		"empty message": func(cl *websocket.Conn) error { return cl.Write(ctx, websocket.MessageBinary, nil) },
		"unknown kind":  func(cl *websocket.Conn) error { return cl.Write(ctx, websocket.MessageBinary, []byte{2, 1}) },
		"text message":  func(cl *websocket.Conn) error { return cl.Write(ctx, websocket.MessageText, []byte{0, 1}) },
		"oversize": func(cl *websocket.Conn) error {
			return cl.Write(ctx, websocket.MessageBinary, make([]byte, WSReadLimit+1))
		},
	} {
		c, cli := wsPair(t)
		if err := send(cli); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		st := waitClosed(t, c, cli)
		if st == websocket.StatusNormalClosure || st == -1 {
			t.Fatalf("%s: close status %v", name, st)
		}
		if _, err := c.Stream().Read(make([]byte, 1)); err == nil {
			t.Fatalf("%s: stream still readable", name)
		}
		if _, err := c.ReceiveDatagram(context.Background()); err == nil {
			t.Fatalf("%s: datagrams still readable", name)
		}
	}
}

// TestWSCloseCodes: an application close code n travels as WebSocket
// status 4000+n with the message as the reason (cut to the 123-byte
// limit on a rune boundary); the peer's close comes back as a WSCloseError.
func TestWSCloseCodes(t *testing.T) {
	c, cli := wsPair(t)
	long := strings.Repeat("あ", 60) // 180 bytes
	c.Close(5, long)
	_, _, err := cli.Read(tctx(t))
	var ce websocket.CloseError
	if !errors.As(err, &ce) || ce.Code != 4005 || len(ce.Reason) > 123 || !strings.HasPrefix(long, ce.Reason) || ce.Reason == "" {
		t.Fatalf("close %v", err)
	}

	c, cli = wsPair(t)
	if err := cli.Close(4000, "bye"); err != nil && websocket.CloseStatus(err) == -1 {
		t.Fatal(err)
	}
	_, err = c.Stream().Read(make([]byte, 1))
	var we *WSCloseError
	if !errors.As(err, &we) || we.Code != 0 || !we.Remote {
		t.Fatalf("peer close read as %v", err)
	}
	select {
	case <-c.Context().Done():
	case <-time.After(2 * time.Second):
		t.Fatal("context not done after the peer closed")
	}
}

// TestWSDial: DialWS gives the client side of the same framing.
func TestWSDial(t *testing.T) {
	got := make(chan *WSConn, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := AcceptWS(w, r)
		if err != nil {
			return
		}
		got <- c
		<-c.Context().Done()
	}))
	defer srv.Close()
	cli, err := DialWS(tctx(t), "ws"+strings.TrimPrefix(srv.URL, "http")+"/ws")
	if err != nil {
		t.Fatal(err)
	}
	defer cli.Close(0, "")
	s := <-got
	defer s.Close(0, "")
	big := bytes.Repeat([]byte{1}, 256<<10) // server → client frames may be larger than WSReadLimit
	if _, err := s.Stream().Write(big); err != nil {
		t.Fatal(err)
	}
	b := make([]byte, len(big))
	if _, err := io.ReadFull(cli.Stream(), b); err != nil || !bytes.Equal(b, big) {
		t.Fatalf("stream to client: %v", err)
	}
	if err := cli.SendDatagram([]byte{4, 2}); err != nil {
		t.Fatal(err)
	}
	if d, err := s.ReceiveDatagram(tctx(t)); err != nil || !bytes.Equal(d, []byte{4, 2}) {
		t.Fatalf("datagram to server %v %v", d, err)
	}
}

// TestWSRemoteIPHeaderTrust: CF-Connecting-IP is believed only from a
// loopback peer (Caddy, or the lobby's match proxy, on the same host); from
// anyone else, or when it is not an IP, the TCP peer's address counts.
func TestWSRemoteIPHeaderTrust(t *testing.T) {
	for _, tc := range []struct{ remote, header, want string }{
		{"203.0.113.5:4000", "198.51.100.7", "203.0.113.5"}, // forged from outside: ignored
		{"203.0.113.5:4000", "", "203.0.113.5"},
		{"127.0.0.1:4000", "198.51.100.7", "198.51.100.7"},
		{"[::1]:4000", "2001:db8::1", "2001:db8::1"},
		{"127.0.0.1:4000", "", "127.0.0.1"},
		{"127.0.0.1:4000", "not-an-ip", "127.0.0.1"},
		{"[2001:db8::9]:4000", "198.51.100.7", "2001:db8::9"},
	} {
		r := httptest.NewRequest("GET", "/ws", nil)
		r.RemoteAddr = tc.remote
		if tc.header != "" {
			r.Header.Set("CF-Connecting-IP", tc.header)
		}
		if got := ClientIP(r); got != tc.want {
			t.Errorf("%s + %q: %q, want %q", tc.remote, tc.header, got, tc.want)
		}
	}
	// a real session from loopback: the header is used
	got := make(chan string, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := AcceptWS(w, r)
		if err != nil {
			return
		}
		got <- c.RemoteIP()
		c.Close(0, "")
	}))
	defer srv.Close()
	h := http.Header{}
	h.Set("CF-Connecting-IP", "198.51.100.7")
	cli, _, err := websocket.Dial(tctx(t), "ws"+strings.TrimPrefix(srv.URL, "http")+"/ws", &websocket.DialOptions{HTTPHeader: h})
	if err != nil {
		t.Fatal(err)
	}
	defer cli.CloseNow()
	if ip := <-got; ip != "198.51.100.7" {
		t.Fatalf("RemoteIP %q", ip)
	}
}

// An idle session sends an empty stream message every keepalive period (a
// proxy's idle timeout never closes it), and an empty one from the client is
// ignored: the stream reads on with the next bytes.
func TestWSKeepalive(t *testing.T) {
	if WSKeepalive <= 0 || WSKeepalive >= 100*time.Second {
		t.Fatalf("WSKeepalive %v: want under Cloudflare's 100 s idle timeout", WSKeepalive)
	}
	c, cli := wsPair(t)
	go c.keepalive(20 * time.Millisecond)
	for i := 0; i < 2; i++ {
		typ, m, err := cli.Read(tctx(t))
		if err != nil || typ != websocket.MessageBinary || !bytes.Equal(m, []byte{WSKindStream}) {
			t.Fatalf("keepalive %d: %v %v %v", i, typ, m, err)
		}
	}
	if err := cli.Write(tctx(t), websocket.MessageBinary, []byte{WSKindStream}); err != nil {
		t.Fatal(err)
	}
	if err := cli.Write(tctx(t), websocket.MessageBinary, []byte{WSKindStream, 'h', 'i'}); err != nil {
		t.Fatal(err)
	}
	b := make([]byte, 2)
	if _, err := io.ReadFull(c.Stream(), b); err != nil || string(b) != "hi" {
		t.Fatalf("stream %q %v", b, err)
	}
}
