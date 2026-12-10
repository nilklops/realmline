package wtserve

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"strconv"
	"strings"
	"time"

	"github.com/quic-go/quic-go"
)

// The WebTransport gate (docs/deploy/rooms-tunnel.md §6): a
// match's UDP port is reached directly (not through Cloudflare), so a
// session is only upgraded when its CONNECT carries a key the server can
// check without any state of the peer (the query k=): a battle ticket the
// lobby signed (short-lived) or a pass the match itself handed out in a
// welcome (for the reconnects later in the war). A CONNECT without one is
// answered 403 and its QUIC connection closed at once, before any session,
// stream or per-IP slot exists.

// GateQueryKey is the query parameter of the WebTransport URL that carries the key.
const GateQueryKey = "k"

// CloseGateRefused is the QUIC application error code a refused CONNECT's
// connection is closed with.
const CloseGateRefused quic.ApplicationErrorCode = 0x403

// maxPassLen bounds a pass before any parsing (a flood of long keys costs nothing).
const maxPassLen = 64

// PassKey signs the passes of one match process (a random key per process:
// a pass is good only on the match that issued it).
type PassKey struct{ k [32]byte }

// NewPassKey makes a random pass key.
func NewPassKey() *PassKey {
	p := &PassKey{}
	if _, err := rand.Read(p.k[:]); err != nil {
		panic(err)
	}
	return p
}

func (p *PassKey) mac(exp string) string {
	h := hmac.New(sha256.New, p.k[:])
	h.Write([]byte("wt-pass\x00" + exp))
	return base64.RawURLEncoding.EncodeToString(h.Sum(nil)[:18])
}

// Issue is a pass valid until now+ttl: "<exp unix>.<mac>" (URL safe).
func (p *PassKey) Issue(now time.Time, ttl time.Duration) string {
	exp := strconv.FormatInt(now.Add(ttl).Unix(), 10)
	return exp + "." + p.mac(exp)
}

// Check: s is a pass of this key that has not expired at now.
func (p *PassKey) Check(s string, now time.Time) bool {
	if p == nil || len(s) > maxPassLen {
		return false
	}
	exp, mac, ok := strings.Cut(s, ".")
	if !ok {
		return false
	}
	t, err := strconv.ParseInt(exp, 10, 64)
	if err != nil || now.Unix() >= t {
		return false
	}
	return hmac.Equal([]byte(mac), []byte(p.mac(exp)))
}

type quicConnKey struct{}

// withQUICConn keeps c in the connection's context (http3.Server ConnContext),
// so a refused CONNECT can close its connection.
func withQUICConn(ctx context.Context, c *quic.Conn) context.Context {
	return context.WithValue(ctx, quicConnKey{}, c)
}

// closeQUICConn closes the QUIC connection of a request's context; false: not known.
func closeQUICConn(ctx context.Context, msg string) bool {
	c, ok := ctx.Value(quicConnKey{}).(*quic.Conn)
	if !ok || c == nil {
		return false
	}
	c.CloseWithError(CloseGateRefused, msg)
	return true
}
