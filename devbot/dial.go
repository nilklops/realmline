package devbot

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"ryoiki/wtserve"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/quic-go/http3"
	"github.com/quic-go/webtransport-go"
)

// Info is the server's /info: the certificate hash (base64 SHA-256, the
// browser's serverCertificateHashes), the WebTransport port and path, and
// the host to dial (empty = the host of the HTTP base URL).
type Info struct {
	Hash string `json:"hash"`
	Port string `json:"port"`
	Path string `json:"path"`
	Host string `json:"host"`
}

// FetchInfo reads base + "/info".
func FetchInfo(base string) (*Info, error) {
	c := &http.Client{Timeout: 5 * time.Second}
	resp, err := c.Get(base + "/info")
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var inf Info
	if err := json.NewDecoder(resp.Body).Decode(&inf); err != nil {
		return nil, err
	}
	if inf.Port == "" { // hash "": a certificate from files (dialTarget)
		return nil, errors.New("incomplete /info")
	}
	return &inf, nil
}

// Dial opens one WebTransport session the way the browser does: the
// server certificate is accepted only if its SHA-256 equals inf.Hash (or,
// with no hash, if it verifies as a public certificate). The
// returned close function ends the session and its transport.
func Dial(ctx context.Context, base string, inf *Info) (*webtransport.Session, func(), error) {
	u, tlsConf, err := dialTarget(base, inf)
	if err != nil {
		return nil, nil, err
	}
	tr := &webtransport.Transport{
		TLSClientConfig: tlsConf,
		QUICConfig:      &quic.Config{EnableDatagrams: true, EnableStreamResetPartialDelivery: true, KeepAlivePeriod: 5 * time.Second},
	}
	dctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	resp, sess, err := tr.Dial(dctx, u, nil)
	if err != nil {
		tr.Close()
		return nil, nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		tr.Close()
		return nil, nil, fmt.Errorf("dial %s: status %d", u, resp.StatusCode)
	}
	return sess, func() { sess.CloseWithError(0, "bye"); tr.Close() }, nil
}

// dialTarget is the WebTransport URL and TLS config of inf: the host from
// inf, else base's host, else localhost (base may be a sortie's path on the
// lobby's origin, /m/<port>); the certificate pinned by inf.Hash, or, with
// no hash (a certificate from files), verified as a public one.
func dialTarget(base string, inf *Info) (string, *tls.Config, error) {
	host := inf.Host
	if host == "" {
		u, err := url.Parse(base)
		if err != nil {
			return "", nil, err
		}
		host = u.Hostname()
	}
	if host == "" {
		host = "localhost"
	}
	path := inf.Path
	if path == "" {
		path = "/play"
	}
	u := fmt.Sprintf("https://%s%s", net.JoinHostPort(host, inf.Port), path)
	if inf.Hash == "" {
		return u, &tls.Config{ServerName: host, NextProtos: []string{http3.NextProtoH3}}, nil
	}
	want, err := base64.StdEncoding.DecodeString(inf.Hash)
	if err != nil {
		return "", nil, err
	}
	return u, &tls.Config{
		InsecureSkipVerify: true, // verified below by hash, as the browser does
		NextProtos:         []string{http3.NextProtoH3},
		VerifyConnection: func(st tls.ConnectionState) error {
			if len(st.PeerCertificates) == 0 {
				return errors.New("no server certificate")
			}
			if h := sha256.Sum256(st.PeerCertificates[0].Raw); string(h[:]) != string(want) {
				return errors.New("server certificate hash mismatch")
			}
			return nil
		},
	}, nil
}

// Conn is one dialled session as a client uses it, over WebTransport or
// over the WebSocket fallback (wtserve's framing, as the browser's
// client/src/transport.ts).
type Conn struct {
	Stream    io.ReadWriter                         // the control stream
	Send      func([]byte) error                    // C→S datagram
	Receive   func(context.Context) ([]byte, error) // S→C datagram (blocks)
	Transport string                                // "wt" or "ws"
	ctx       context.Context
	close     func()
}

// Context is done when the session has ended.
func (c *Conn) Context() context.Context { return c.ctx }

// Close says bye (close code 0) and ends the session.
func (c *Conn) Close() { c.close() }

// Session is the conn as Run plays it (hz: the server's tick rate, 0 = 30).
func (c *Conn) Session(hz int) Session {
	return Session{Stream: c.Stream, Send: c.Send, Receive: c.Receive, TickHz: hz}
}

// DialConn opens one session to the server at base: WebTransport as Dial
// (with its control stream), or with ws the WebSocket at WSURL(base).
func DialConn(ctx context.Context, base string, inf *Info, ws bool) (*Conn, error) {
	if ws {
		u, err := WSURL(base)
		if err != nil {
			return nil, err
		}
		dctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		w, err := wtserve.DialWS(dctx, u)
		if err != nil {
			return nil, err
		}
		return &Conn{Stream: w.Stream(), Send: w.SendDatagram, Receive: w.ReceiveDatagram, Transport: "ws",
			ctx: w.Context(), close: func() { w.Close(0, "bye") }}, nil
	}
	sess, closeFn, err := Dial(ctx, base, inf)
	if err != nil {
		return nil, err
	}
	dctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	str, err := sess.OpenStreamSync(dctx)
	if err != nil {
		closeFn()
		return nil, err
	}
	return &Conn{Stream: str, Send: sess.SendDatagram, Receive: sess.ReceiveDatagram, Transport: "wt",
		ctx: sess.Context(), close: closeFn}, nil
}

// WSURL is the WebSocket endpoint of an HTTP base: ws(s) on the same
// origin, the base's path plus /ws (a lobby's /ws, a sortie's
// /m/<port>/ws through the lobby).
func WSURL(base string) (string, error) {
	u, err := url.Parse(base)
	if err != nil {
		return "", err
	}
	switch u.Scheme {
	case "http":
		u.Scheme = "ws"
	case "https":
		u.Scheme = "wss"
	default:
		return "", fmt.Errorf("devbot: no WebSocket URL for %q (an http(s) base is needed)", base)
	}
	u.Path = strings.TrimSuffix(u.Path, "/") + "/ws"
	return u.String(), nil
}

// SortieBase is the HTTP base of a sortie's match: its url (the path
// /m/<port>) on the lobby's origin, or the url itself when it is absolute.
func SortieBase(lobby, u string) string {
	if strings.HasPrefix(u, "/") {
		return strings.TrimSuffix(lobby, "/") + u
	}
	return u
}
