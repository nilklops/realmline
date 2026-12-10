package wtserve

import (
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"log"
	"os"
	"sync"
	"time"
)

// CertCheckEvery is how often a CertSource looks at its files' mtimes (on a
// handshake; no timer): a renewed certificate is served at most this long
// after it was written.
const CertCheckEvery = 60 * time.Second

// CertSource serves a certificate loaded from PEM files (a real certificate
// for play.<domain>, renewed by an ACME client) and loads it again when a
// file's mtime changes. A renewal that cannot be loaded (a half-written
// file) keeps the old certificate and is retried at the next check.
type CertSource struct {
	certPath, keyPath string
	now               func() time.Time

	mu        sync.Mutex
	cert      *tls.Certificate
	certMod   time.Time
	keyMod    time.Time
	lastCheck time.Time
}

// FileCert loads certPath/keyPath (PEM); an error when they cannot be read.
func FileCert(certPath, keyPath string) (*CertSource, error) {
	cs := &CertSource{certPath: certPath, keyPath: keyPath, now: time.Now}
	cm, km, err := cs.mtimes()
	if err != nil {
		return nil, err
	}
	c, err := tls.LoadX509KeyPair(certPath, keyPath)
	if err != nil {
		return nil, fmt.Errorf("load %s / %s: %w", certPath, keyPath, err)
	}
	cs.cert, cs.certMod, cs.keyMod, cs.lastCheck = &c, cm, km, cs.now()
	return cs, nil
}

func (cs *CertSource) mtimes() (cert, key time.Time, err error) {
	ci, err := os.Stat(cs.certPath)
	if err != nil {
		return cert, key, err
	}
	ki, err := os.Stat(cs.keyPath)
	if err != nil {
		return cert, key, err
	}
	return ci.ModTime(), ki.ModTime(), nil
}

// GetCertificate is tls.Config.GetCertificate: the current certificate,
// reloaded first when CertCheckEvery has passed and a file's mtime changed.
func (cs *CertSource) GetCertificate(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	now := cs.now()
	if now.Sub(cs.lastCheck) >= CertCheckEvery {
		cs.lastCheck = now
		cs.reload()
	}
	return cs.cert, nil
}

// reload loads the files again when either mtime differs from the loaded
// pair's; cs.mu is held.
func (cs *CertSource) reload() {
	cm, km, err := cs.mtimes()
	if err != nil {
		log.Printf("cert: %v (keeping the loaded certificate)", err)
		return
	}
	if cm.Equal(cs.certMod) && km.Equal(cs.keyMod) {
		return
	}
	c, err := tls.LoadX509KeyPair(cs.certPath, cs.keyPath)
	if err != nil {
		log.Printf("cert: reload %s: %v (keeping the loaded certificate)", cs.certPath, err)
		return
	}
	cs.cert, cs.certMod, cs.keyMod = &c, cm, km
	log.Printf("cert: reloaded %s", cs.certPath)
}

// ServerTLS is the WebTransport TLS config of a lobby or match server and the
// hash its /info reports: with -cert-file/-key-file the files' certificate
// (reloaded on change) and hash "" (the browser checks it as a public
// certificate); without them a fresh self-signed certificate and its
// base64 SHA-256 for serverCertificateHashes (local dev).
func ServerTLS(certFile, keyFile string) (*tls.Config, string, error) {
	if (certFile == "") != (keyFile == "") {
		return nil, "", errors.New("-cert-file and -key-file go together")
	}
	if certFile != "" {
		cs, err := FileCert(certFile, keyFile)
		if err != nil {
			return nil, "", err
		}
		log.Printf("cert: %s (reloaded when it changes; /info has no hash)", certFile)
		return &tls.Config{GetCertificate: cs.GetCertificate}, "", nil
	}
	cert, hash := SelfSignedCert()
	hashB64 := base64.StdEncoding.EncodeToString(hash[:])
	log.Printf("cert sha-256: %s (self-signed, valid 10 days, for serverCertificateHashes)", hashB64)
	return &tls.Config{Certificates: []tls.Certificate{cert}}, hashB64, nil
}
