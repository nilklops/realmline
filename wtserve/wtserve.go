// Package wtserve is the WebTransport serving code shared by the lobby server
// and match servers: a self-signed certificate that satisfies Chrome's
// serverCertificateHashes or a certificate from files (certfile.go), the
// /info endpoint, and an HTTP/3 listener.
package wtserve

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"fmt"
	"log"
	"math/big"
	"net"
	"net/http"
	"os"
	"sync/atomic"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/quic-go/http3"
	"github.com/quic-go/webtransport-go"
)

// SelfSignedCert makes a certificate that meets Chrome's serverCertificateHashes
// rules (ECDSA P-256, valid for at most 14 days; here 10) and its SHA-256.
func SelfSignedCert() (tls.Certificate, [32]byte) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		log.Fatal(err)
	}
	now := time.Now()
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(now.UnixNano()),
		Subject:      pkix.Name{CommonName: "ryoiki-war"},
		NotBefore:    now.Add(-time.Hour),
		NotAfter:     now.Add(10 * 24 * time.Hour),
		DNSNames:     []string{"localhost"},
		IPAddresses:  localIPs(),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		log.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, sha256.Sum256(der)
}

func localIPs() []net.IP {
	ips := []net.IP{net.IPv4(127, 0, 0, 1), net.IPv6loopback}
	addrs, _ := net.InterfaceAddrs()
	for _, a := range addrs {
		if n, ok := a.(*net.IPNet); ok {
			ips = append(ips, n.IP)
		}
	}
	return ips
}

// The transports a page may start its sessions on (/info "transport").
const (
	TransportWS = "ws" // the WebSocket on the HTTP(S) origin (/ws, /m/<port>/ws): passes Cloudflare's proxy and Tunnel
	TransportWT = "wt" // WebTransport on its UDP port, the WebSocket only after it fails (the old default)
)

// TransportEnv names the environment variable that sets the -transport
// flag's default (a deployment can switch every server back to wt).
const TransportEnv = "RYOIKI_TRANSPORT"

// DefaultTransport is the -transport flag's default: $RYOIKI_TRANSPORT when
// it is ws or wt, else ws.
func DefaultTransport() string {
	if t := os.Getenv(TransportEnv); t == TransportWT || t == TransportWS {
		return t
	}
	return TransportWS
}

// CheckTransport refuses a -transport value other than ws and wt.
func CheckTransport(t string) error {
	if t != TransportWS && t != TransportWT {
		return fmt.Errorf("transport %q: want ws or wt", t)
	}
	return nil
}

// InfoHandler serves {hash,port,path,host,transport} (plus kind when
// non-empty, e.g. "lobby"). transport is the page's default (TransportWS or
// TransportWT; the page's ?transport= still overrides it). Any origin may
// read it: under `vite dev` the page is on another port.
func InfoHandler(hashB64, port, host, kind, transport string) http.Handler {
	body := map[string]any{"hash": hashB64, "port": port, "path": "/play", "host": host, "transport": transport}
	if kind != "" {
		body["kind"] = kind
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(body)
	})
}

// gateClosed counts the QUIC connections closed by a gate refusal (tests).
var gateClosed atomic.Int64

// Server is a running WebTransport listener.
type Server struct {
	wt   *webtransport.Server
	conn net.PacketConn
	done chan error
}

// Listen starts an HTTP/3 + WebTransport listener on UDP addr and calls
// onSession (on its own goroutine) for every session upgraded at path.
func Listen(addr string, cert tls.Certificate, path string, onSession func(*webtransport.Session)) (*Server, error) {
	return ListenTLS(addr, &tls.Config{Certificates: []tls.Certificate{cert}}, path, onSession)
}

// ListenTLS is Listen with a TLS config of the caller's (ServerTLS: a
// certificate from files, reloaded through GetCertificate). The h3 ALPN is
// added when NextProtos is empty; tlsConf itself is not changed.
func ListenTLS(addr string, tlsConf *tls.Config, path string, onSession func(*webtransport.Session)) (*Server, error) {
	return ListenGated(addr, tlsConf, path, nil, onSession)
}

// ListenGated is ListenTLS with a gate (gate.go): a CONNECT gate refuses
// (nil: none) gets 403, is never upgraded, and its QUIC connection is
// closed at once.
func ListenGated(addr string, tlsConf *tls.Config, path string, gate func(*http.Request) bool, onSession func(*webtransport.Session)) (*Server, error) {
	tc := tlsConf.Clone()
	if len(tc.NextProtos) == 0 {
		tc.NextProtos = []string{http3.NextProtoH3}
	}
	ua, err := net.ResolveUDPAddr("udp", addr)
	if err != nil {
		return nil, err
	}
	conn, err := net.ListenUDP("udp", ua)
	if err != nil {
		return nil, err
	}
	h3 := &http3.Server{
		Addr:      addr,
		TLSConfig: tc,
		QUICConfig: &quic.Config{
			EnableDatagrams:                  true,
			EnableStreamResetPartialDelivery: true,
			MaxIdleTimeout:                   15 * time.Second,
			KeepAlivePeriod:                  5 * time.Second,
			MaxIncomingStreams:               16,
		},
		ConnContext: withQUICConn,
	}
	webtransport.ConfigureHTTP3Server(h3)
	wt := &webtransport.Server{
		H3:          h3,
		CheckOrigin: func(*http.Request) bool { return true }, // dev: verify Origin in production
	}
	mux := http.NewServeMux()
	refused := NewRefusals("gate")
	mux.HandleFunc(path, func(w http.ResponseWriter, r *http.Request) {
		if gate != nil && !gate(r) {
			refused.Note("gate", "refused a WebTransport CONNECT from %s: no valid key", r.RemoteAddr)
			w.WriteHeader(http.StatusForbidden)
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
			if closeQUICConn(r.Context(), "gate") {
				gateClosed.Add(1)
			}
			return
		}
		sess, err := wt.Upgrade(w, r)
		if err != nil {
			log.Printf("upgrade failed: %v", err)
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		go onSession(sess)
	})
	h3.Handler = mux
	s := &Server{wt: wt, conn: conn, done: make(chan error, 1)}
	go func() { s.done <- wt.Serve(conn) }()
	return s, nil
}

// Addr is the UDP address the server listens on (useful with port 0).
func (s *Server) Addr() net.Addr { return s.conn.LocalAddr() }

// Close stops the listener and releases the socket.
func (s *Server) Close() error {
	err := s.wt.Close()
	s.conn.Close()
	<-s.done
	return err
}

// Revalidate wraps a file handler so browsers check every file again
// (Cache-Control: no-cache; the file server answers 304 when unchanged).
// Without it a browser may keep an old map or client after a rebuild and
// draw a world that differs from the server's collision.
func Revalidate(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		h.ServeHTTP(w, r)
	})
}
