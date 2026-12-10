package wtserve

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/quic-go/http3"
	"github.com/quic-go/webtransport-go"
)

func TestSelfSignedCert(t *testing.T) {
	cert, hash := SelfSignedCert()
	der := cert.Certificate[0]
	c, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	if d := c.NotAfter.Sub(c.NotBefore); d > 10*24*time.Hour+time.Hour {
		t.Fatalf("validity %v too long", d)
	}
	if hash != sha256.Sum256(der) {
		t.Fatal("hash is not sha256(DER)")
	}
	if c.PublicKeyAlgorithm != x509.ECDSA {
		t.Fatalf("key algorithm %v", c.PublicKeyAlgorithm)
	}
}

func TestInfoHandler(t *testing.T) {
	for _, kind := range []string{"", "lobby"} {
		rec := httptest.NewRecorder()
		InfoHandler("aGFzaA==", "4600", "10.0.0.2", kind, TransportWS).ServeHTTP(rec, httptest.NewRequest("GET", "/info", nil))
		if rec.Header().Get("Access-Control-Allow-Origin") != "*" {
			t.Fatal("missing CORS header")
		}
		var m map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
			t.Fatal(err)
		}
		if m["hash"] != "aGFzaA==" || m["port"] != "4600" || m["path"] != "/play" || m["host"] != "10.0.0.2" || m["transport"] != "ws" {
			t.Fatalf("body %v", m)
		}
		if kind == "" {
			if _, ok := m["kind"]; ok {
				t.Fatal("kind must be omitted when empty")
			}
		} else if m["kind"] != kind {
			t.Fatalf("kind %v", m["kind"])
		}
	}
}

func TestListenAcceptsSession(t *testing.T) {
	cert, hash := SelfSignedCert()
	got := make(chan *webtransport.Session, 1)
	srv, err := Listen("127.0.0.1:0", cert, "/play", func(s *webtransport.Session) { got <- s })
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	dial := func(h [32]byte, path string) (*webtransport.Session, func(), error) {
		tr := &webtransport.Transport{
			TLSClientConfig: &tls.Config{
				InsecureSkipVerify: true,
				NextProtos:         []string{http3.NextProtoH3},
				VerifyConnection: func(st tls.ConnectionState) error {
					if sha256.Sum256(st.PeerCertificates[0].Raw) != h {
						return errors.New("hash mismatch")
					}
					return nil
				},
			},
			QUICConfig: &quic.Config{EnableDatagrams: true, EnableStreamResetPartialDelivery: true},
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_, s, err := tr.Dial(ctx, "https://"+srv.Addr().String()+path, nil)
		if err != nil {
			tr.Close()
			return nil, nil, err
		}
		return s, func() { s.CloseWithError(0, "bye"); tr.Close() }, nil
	}

	s, closeFn, err := dial(hash, "/play")
	if err != nil {
		t.Fatal(err)
	}
	defer closeFn()
	_ = s
	select {
	case <-got:
	case <-time.After(5 * time.Second):
		t.Fatal("onSession not called")
	}

	if _, c, err := dial([32]byte{1}, "/play"); err == nil {
		c()
		t.Fatal("wrong hash must fail")
	}
	if _, c, err := dial(hash, "/nope"); err == nil {
		c()
		t.Fatal("unknown path must not upgrade")
	}
}

func TestDefaultTransport(t *testing.T) {
	for env, want := range map[string]string{"": "ws", "ws": "ws", "wt": "wt", "udp": "ws"} {
		t.Setenv(TransportEnv, env)
		if got := DefaultTransport(); got != want {
			t.Errorf("%s=%q: %q, want %q", TransportEnv, env, got, want)
		}
	}
	if CheckTransport("ws") != nil || CheckTransport("wt") != nil || CheckTransport("quic") == nil {
		t.Fatal("CheckTransport")
	}
}
