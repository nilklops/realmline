package wtserve

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestBundleParts(t *testing.T) {
	big := bytes.Repeat([]byte{7}, 300) // a two-byte length
	var b []byte
	b = AppendBundlePart(b, WSKindStream, []byte("abc"))
	b = AppendBundlePart(b, WSKindDatagram, nil)
	b = AppendBundlePart(b, WSKindDatagram, big)
	b = AppendBundlePart(b, WSKindStream, nil)
	type part struct {
		k byte
		p []byte
	}
	var got []part
	if err := SplitBundle(b, func(k byte, p []byte) { got = append(got, part{k, append([]byte(nil), p...)}) }); err != nil {
		t.Fatal(err)
	}
	want := []part{{0, []byte("abc")}, {1, []byte{}}, {1, big}, {0, []byte{}}}
	if len(got) != len(want) {
		t.Fatalf("%d parts", len(got))
	}
	for i := range want {
		if got[i].k != want[i].k || !bytes.Equal(got[i].p, want[i].p) {
			t.Fatalf("part %d: %v", i, got[i])
		}
	}
	for name, bad := range map[string][]byte{
		"kind 2 inside":   {2, 0},
		"kind 255":        {255, 0},
		"no length":       {0},
		"length too long": {0, 5, 1, 2},
		"bad varint":      {1, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff},
		"truncated":       b[:len(b)-10],
	} {
		if err := SplitBundle(bad, func(byte, []byte) {}); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

// TestWSBundling: a client that asks (b=1) gets one message for a burst of
// stream writes and datagrams, in order; DialWS asks and splits them; a
// write right before Close still arrives before the close; a client that
// does not ask gets plain messages, and a client may never send a bundle.
func TestWSBundling(t *testing.T) {
	got := make(chan *WSConn, 2)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := AcceptWS(w, r)
		if err != nil {
			return
		}
		got <- c
		<-c.Context().Done()
	}))
	defer srv.Close()
	url := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws"

	// a raw client that asks: the burst is one kind-2 message
	raw, _, err := websocket.Dial(tctx(t), url+"?b=1", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.CloseNow()
	s := <-got
	s.Stream().Write([]byte("one"))
	s.SendDatagram([]byte{9, 9})
	s.Stream().Write([]byte("two"))
	_, m, err := raw.Read(tctx(t))
	if err != nil || len(m) == 0 || m[0] != WSKindBundle {
		t.Fatalf("message %x %v", m, err)
	}
	var seq []string
	if err := SplitBundle(m[1:], func(k byte, p []byte) { seq = append(seq, string(rune('0'+k))+":"+string(p)) }); err != nil {
		t.Fatal(err)
	}
	if strings.Join(seq, ",") != "0:one,1:\t\t,0:two" {
		t.Fatalf("bundle %q", seq)
	}
	// the counter moves after Write returns, which may be after the client
	// already read the message: wait for it briefly
	for end := time.Now().Add(time.Second); ; time.Sleep(time.Millisecond) {
		if n, _ := s.Sent(); n == 1 || time.Now().After(end) {
			if n != 1 {
				t.Fatalf("%d messages for one burst", n)
			}
			break
		}
	}
	// the client may not send one
	if err := raw.Write(tctx(t), websocket.MessageBinary, []byte{WSKindBundle, 0, 0}); err != nil {
		t.Fatal(err)
	}
	if code := waitClosed(t, s, raw); code != websocket.StatusUnsupportedData {
		t.Fatalf("close %v", code)
	}

	// DialWS asks and splits; an error frame right before Close comes first
	cli, err := DialWS(tctx(t), url)
	if err != nil {
		t.Fatal(err)
	}
	defer cli.Close(0, "")
	s2 := <-got
	s2.SendDatagram([]byte{1})
	s2.Stream().Write([]byte("last words"))
	s2.Close(5, "full")
	if d, err := cli.ReceiveDatagram(tctx(t)); err != nil || !bytes.Equal(d, []byte{1}) {
		t.Fatalf("datagram %v %v", d, err)
	}
	b := make([]byte, 10)
	if _, err := io.ReadFull(cli.Stream(), b); err != nil || string(b) != "last words" {
		t.Fatalf("stream %q %v", b, err)
	}
	select {
	case <-cli.Context().Done():
	case <-time.After(2 * time.Second):
		t.Fatal("not closed")
	}
}

// TestWSBundleBackpressure: writes to a bundling session whose peer does
// not read block once wsBundleMax waits (plus what TCP holds), as direct
// writes would, instead of queueing without bound.
func TestWSBundleBackpressure(t *testing.T) {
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
	raw, _, err := websocket.Dial(tctx(t), "ws"+strings.TrimPrefix(srv.URL, "http")+"/ws?b=1", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.CloseNow()
	s := <-got
	defer s.Close(0, "")
	const n = 40000 // 40 MB: more than loopback TCP buffers hold
	done := make(chan int, 1)
	var sent atomic.Int64
	go func() {
		p := make([]byte, 1000)
		for i := 0; i < n; i++ {
			if s.SendDatagram(p) != nil {
				break
			}
			sent.Add(1)
		}
		done <- 1
	}()
	select {
	case <-done:
		t.Fatalf("all %d writes went through a peer that does not read", n)
	case <-time.After(1500 * time.Millisecond):
	}
	if k := sent.Load(); k >= n {
		t.Fatalf("%d writes", k)
	} else {
		t.Logf("%d writes before blocking", k)
	}
}
