package wtserve

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"math/big"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/quic-go/http3"
)

// writeCert writes a self-signed localhost certificate with the given serial
// number as PEM files and sets both files' mtime.
func writeCert(t *testing.T, certPath, keyPath string, serial int64, mtime time.Time) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(serial),
		Subject:      pkix.Name{CommonName: "localhost"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		DNSNames:     []string{"localhost"},
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	kder, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(certPath, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyPath, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kder}), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{certPath, keyPath} {
		if err := os.Chtimes(p, mtime, mtime); err != nil {
			t.Fatal(err)
		}
	}
}

// handshakeSerial opens a QUIC connection to addr and returns the serial
// number of the certificate the server presented.
func handshakeSerial(t *testing.T, addr string) int64 {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, err := quic.DialAddr(ctx, addr, &tls.Config{InsecureSkipVerify: true, NextProtos: []string{http3.NextProtoH3}}, &quic.Config{})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseWithError(0, "")
	return conn.ConnectionState().TLS.PeerCertificates[0].SerialNumber.Int64()
}

func TestFileCertReload(t *testing.T) {
	dir := t.TempDir()
	cp, kp := filepath.Join(dir, "play.crt"), filepath.Join(dir, "play.key")
	t0 := time.Now().Add(-time.Hour).Truncate(time.Second)
	writeCert(t, cp, kp, 1, t0)

	cs, err := FileCert(cp, kp)
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	now := time.Now()
	cs.now = func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	srv, err := ListenTLS("127.0.0.1:0", &tls.Config{GetCertificate: cs.GetCertificate}, "/play", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	if got := handshakeSerial(t, srv.Addr().String()); got != 1 {
		t.Fatalf("first handshake: serial %d, want 1 (A)", got)
	}
	writeCert(t, cp, kp, 2, t0.Add(time.Minute)) // B, newer mtime
	if got := handshakeSerial(t, srv.Addr().String()); got != 1 {
		t.Fatalf("within the check interval: serial %d, want 1 (A still)", got)
	}
	mu.Lock()
	now = now.Add(CertCheckEvery)
	mu.Unlock()
	if got := handshakeSerial(t, srv.Addr().String()); got != 2 {
		t.Fatalf("after the check interval: serial %d, want 2 (B)", got)
	}
}

func TestFileCertKeepsOldOnBadFile(t *testing.T) {
	dir := t.TempDir()
	cp, kp := filepath.Join(dir, "play.crt"), filepath.Join(dir, "play.key")
	t0 := time.Now().Add(-time.Hour).Truncate(time.Second)
	writeCert(t, cp, kp, 7, t0)
	cs, err := FileCert(cp, kp)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now() // after FileCert's own first check
	cs.now = func() time.Time { return now }
	// a half-written renewal: the cert changed, the key file is garbage
	if err := os.WriteFile(kp, []byte("not a key"), 0o600); err != nil {
		t.Fatal(err)
	}
	os.Chtimes(kp, t0.Add(time.Minute), t0.Add(time.Minute))
	now = now.Add(CertCheckEvery)
	c, err := cs.GetCertificate(nil)
	if err != nil || c == nil {
		t.Fatalf("GetCertificate: %v", err)
	}
	if x, _ := x509.ParseCertificate(c.Certificate[0]); x.SerialNumber.Int64() != 7 {
		t.Fatalf("serial %d, want the old 7", x.SerialNumber.Int64())
	}
}

func TestFileCertMissing(t *testing.T) {
	if _, err := FileCert(filepath.Join(t.TempDir(), "nope.crt"), "nope.key"); err == nil {
		t.Fatal("missing files must fail at start")
	}
}

func TestInfoNoHashForFileCert(t *testing.T) {
	dir := t.TempDir()
	cp, kp := filepath.Join(dir, "play.crt"), filepath.Join(dir, "play.key")
	writeCert(t, cp, kp, 3, time.Now())
	conf, hash, err := ServerTLS(cp, kp)
	if err != nil {
		t.Fatal(err)
	}
	if hash != "" || conf.GetCertificate == nil || len(conf.Certificates) != 0 {
		t.Fatalf("file cert: hash %q, GetCertificate %v, %d certificates", hash, conf.GetCertificate != nil, len(conf.Certificates))
	}
	rec := httptest.NewRecorder()
	InfoHandler(hash, "4566", "play.example", "lobby", TransportWT).ServeHTTP(rec, httptest.NewRequest("GET", "/info", nil))
	var m map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatal(err)
	}
	if h, ok := m["hash"]; !ok || h != "" {
		t.Fatalf("body %v: want hash \"\"", m)
	}

	// no files: today's self-signed certificate and its hash
	conf, hash, err = ServerTLS("", "")
	if err != nil || hash == "" || len(conf.Certificates) != 1 {
		t.Fatalf("self-signed: hash %q err %v", hash, err)
	}
	if _, _, err := ServerTLS(cp, ""); err == nil {
		t.Fatal("a cert without a key must fail")
	}
}
