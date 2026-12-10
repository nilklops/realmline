package wtserve

import (
	"context"
	"crypto/tls"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/quic-go/http3"
	"github.com/quic-go/webtransport-go"
)

func TestPassKey(t *testing.T) {
	k := NewPassKey()
	now := time.Unix(1_800_000_000, 0)
	p := k.Issue(now, time.Hour)
	if !k.Check(p, now) || !k.Check(p, now.Add(59*time.Minute)) {
		t.Fatal("a fresh pass must check")
	}
	if k.Check(p, now.Add(time.Hour)) {
		t.Fatal("an expired pass must not check")
	}
	if NewPassKey().Check(p, now) {
		t.Fatal("another process's pass must not check")
	}
	exp, mac, _ := strings.Cut(p, ".")
	for _, bad := range []string{"", ".", exp, exp + ".", "1" + exp + "." + mac, exp + "." + mac[:len(mac)-1] + "A", strings.Repeat("9", 80) + "." + mac} {
		if bad != p && k.Check(bad, now) {
			t.Fatalf("%q must not check", bad)
		}
	}
	var nilKey *PassKey
	if nilKey.Check(p, now) {
		t.Fatal("no key: nothing checks")
	}
}

func TestListenGated(t *testing.T) {
	cert, _ := SelfSignedCert()
	got := make(chan *webtransport.Session, 4)
	gate := func(r *http.Request) bool { return r.URL.Query().Get("k") == "open sesame" }
	srv, err := ListenGated("127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{cert}}, "/play", gate, func(s *webtransport.Session) { got <- s })
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()
	dial := func(q string) (*webtransport.Session, *http.Response, error) {
		tr := &webtransport.Transport{
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true, NextProtos: []string{http3.NextProtoH3}},
			QUICConfig:      &quic.Config{EnableDatagrams: true, EnableStreamResetPartialDelivery: true},
		}
		t.Cleanup(func() { tr.Close() })
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		rsp, s, err := tr.Dial(ctx, "https://"+srv.Addr().String()+"/play"+q, nil)
		return s, rsp, err
	}
	closed0 := gateClosed.Load()
	start := time.Now()
	if _, rsp, err := dial("?k=wrong"); err == nil {
		t.Fatal("a wrong key must not open a session")
	} else if rsp != nil && rsp.StatusCode != http.StatusForbidden {
		t.Fatalf("status %d", rsp.StatusCode)
	}
	if _, _, err := dial(""); err == nil {
		t.Fatal("no key must not open a session")
	}
	if d := time.Since(start); d > 3*time.Second {
		t.Fatalf("refusals took %v: they must be fast", d)
	}
	if n := gateClosed.Load() - closed0; n != 2 {
		t.Fatalf("%d refused connections closed, want 2", n)
	}
	select {
	case <-got:
		t.Fatal("a refused CONNECT reached onSession")
	default:
	}
	s, _, err := dial("?k=open%20sesame")
	if err != nil {
		t.Fatal(err)
	}
	defer s.CloseWithError(0, "")
	select {
	case <-got:
	case <-time.After(5 * time.Second):
		t.Fatal("onSession not called for a good key")
	}
}
