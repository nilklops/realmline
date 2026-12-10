package wtserve

// WebSocket transport: the fallback for networks where WebTransport (UDP)
// cannot connect. One WebSocket carries what a WebTransport session
// carries: every binary message starts with a kind byte, then the payload:
//
//	0 (WSKindStream)    bytes of the reliable stream (netframe frames; any
//	                    split: the receiver joins them into one byte stream)
//	1 (WSKindDatagram)  one datagram (snapshot S→C, inputs C→S); TCP, so
//	                    late rather than lost
//	2 (WSKindBundle)    S→C only, when the client asked for it (the query
//	                    b=1 on the upgrade request): several of the above
//	                    in one message, each u8 kind (0 or 1) | uvarint
//	                    length | bytes, in the order they were written.
//	                    The server holds what one game tick writes for
//	                    WSBundleDelay and sends it as one message (one TCP
//	                    segment and one TLS record instead of five to ten).
//
// An empty message, an unknown kind, a text message or a message over the
// read limit ends the session. Close codes are the WebTransport ones: an
// application code n travels as WebSocket status 4000+n, the message as the
// reason.

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/coder/websocket"
)

// Message kinds (byte 0 of every WebSocket message).
const (
	WSKindStream   byte = 0
	WSKindDatagram byte = 1
	WSKindBundle   byte = 2
)

// WSBundleDelay: a bundling session sends what was written this long
// after the first write of a burst (a game tick writes its snapshot and
// its JSON frames within about a millisecond).
const WSBundleDelay = 2 * time.Millisecond

// wsBundleMax: a bundling session's writes wait while this much is
// waiting to be sent (TCP backed up), as a direct write would block: the
// server's datagram queue then fills and drops (counted, so the snapshot
// encoder starts over) instead of snapshots piling up here.
const wsBundleMax = 64 << 10

// WSCompression is the permessage-deflate mode AcceptWS offers (set once
// at start-up; the browser always asks for it). WSCompressionThreshold:
// smaller messages are sent uncompressed (0 = the library's default).
var (
	WSCompression          = websocket.CompressionDisabled
	WSCompressionThreshold = 0
)

// ParseWSCompression reads a -ws-deflate value: off, msg (each message on
// its own: CompressionNoContextTakeover) or ctx (a 32 KB window kept per
// session: CompressionContextTakeover, about 1.3 MB per session).
func ParseWSCompression(s string) (websocket.CompressionMode, error) {
	switch s {
	case "", "off":
		return websocket.CompressionDisabled, nil
	case "msg":
		return websocket.CompressionNoContextTakeover, nil
	case "ctx":
		return websocket.CompressionContextTakeover, nil
	}
	return 0, fmt.Errorf("websocket compression %q: want off, msg or ctx", s)
}

const (
	// WSReadLimit bounds one client message on the server: the kind byte, a
	// netframe header and the largest client frame of any server (the
	// match's 64 KiB; each server also checks its own limit per frame).
	WSReadLimit = 1 + 5 + 64<<10
	// wsClientReadLimit: a client takes server frames up to netframe's 4 MiB.
	wsClientReadLimit = 1 + 5 + 4<<20
	wsDgramQueue      = 64 // received datagrams waiting for the reader; more are dropped
	wsWriteTimeout    = 10 * time.Second
	wsCloseBase       = 4000 // application close code n = WebSocket status 4000+n
	// WSKeepalive: an accepted session sends an empty stream message this
	// often, so an idle session (a room lobby, a quiet lobby) is never closed
	// by a proxy's idle timeout (Cloudflare's is 100 s). The client sends
	// its own (transport.ts WS_KEEPALIVE_MS); both sides ignore them.
	WSKeepalive = 30 * time.Second
	wsMaxReason = 123 // bytes of a close reason (control frame limit)
)

var (
	errWSClosed    = errors.New("wtserve: websocket session closed")
	errWSMalformed = errors.New("wtserve: malformed websocket message")
)

// WSCloseError is how a session closed with an application code ends the
// reads (the WebTransport SessionError's counterpart).
type WSCloseError struct {
	Code   uint32
	Reason string
	Remote bool // the peer closed
}

func (e *WSCloseError) Error() string {
	return fmt.Sprintf("websocket closed with code %d (remote %v): %s", e.Code, e.Remote, e.Reason)
}

// WSConn is one WebSocket session in the shape the servers use for a
// WebTransport one: SendDatagram/Close (server.Conn, hub.Conn), Stream and
// ReceiveDatagram (runSession's stream and recv), RemoteIP.
type WSConn struct {
	ws       *websocket.Conn
	remoteIP string
	ctx      context.Context
	cancel   context.CancelFunc
	pr       *io.PipeReader
	pw       *io.PipeWriter
	dgrams   chan []byte
	endOnce  sync.Once
	dialed   bool // the client side: takes bundles

	// bundling (the server side of a client that asked): writes collect in
	// pend, the flusher goroutine sends them as one WSKindBundle message
	bundle bool
	smu    sync.Mutex // held while a bundle is taken and sent (keeps them in order)
	bmu    sync.Mutex
	bcond  *sync.Cond
	pend   []byte
	berr   error
	kick   chan struct{}
	// counters of what was written (messages and bytes, WebSocket payloads)
	msgsOut, bytesOut atomic.Int64
}

// AcceptWS upgrades r to a WebSocket session (the HTTP error is written
// when it fails). Any origin may connect, as with WebTransport: sessions
// authenticate in their first frame, never with cookies.
func AcceptWS(w http.ResponseWriter, r *http.Request) (*WSConn, error) {
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify:   true,
		CompressionMode:      WSCompression,
		CompressionThreshold: WSCompressionThreshold,
	})
	if err != nil {
		return nil, err
	}
	ws.SetReadLimit(WSReadLimit)
	c := newWSConn(ws, ClientIP(r))
	if r.URL.Query().Get("b") == "1" {
		c.startBundling()
	}
	go c.keepalive(WSKeepalive)
	return c, nil
}

func (c *WSConn) startBundling() {
	c.bundle = true
	c.bcond = sync.NewCond(&c.bmu)
	c.kick = make(chan struct{}, 1)
	go c.flusher()
}

// flusher sends the bundled writes until the session ends.
func (c *WSConn) flusher() {
	var out []byte
	for {
		select {
		case <-c.ctx.Done():
			c.failBundle(errWSClosed)
			return
		case <-c.kick:
		}
		time.Sleep(WSBundleDelay)
		var err error
		if out, err = c.flushBundle(out); err != nil {
			c.failBundle(err)
			return
		}
	}
}

// flushBundle sends what is pending as one message (out: a buffer to reuse).
func (c *WSConn) flushBundle(out []byte) ([]byte, error) {
	c.smu.Lock()
	defer c.smu.Unlock()
	c.bmu.Lock()
	out = append(append(out[:0], WSKindBundle), c.pend...)
	c.pend = c.pend[:0]
	c.bcond.Broadcast()
	c.bmu.Unlock()
	if len(out) == 1 {
		return out, nil
	}
	return out, c.send(out)
}

func (c *WSConn) failBundle(err error) {
	c.bmu.Lock()
	if c.berr == nil {
		c.berr = err
	}
	c.bcond.Broadcast()
	c.bmu.Unlock()
}

// AppendBundlePart appends one bundled message (kind, payload) to b.
func AppendBundlePart(b []byte, kind byte, p []byte) []byte {
	b = append(b, kind)
	b = binary.AppendUvarint(b, uint64(len(p)))
	return append(b, p...)
}

// SplitBundle calls f for each part of a WSKindBundle payload (after the
// kind byte); an error if it is malformed.
func SplitBundle(b []byte, f func(kind byte, p []byte)) error {
	for len(b) > 0 {
		k := b[0]
		n, w := binary.Uvarint(b[1:])
		if k > WSKindDatagram || w <= 0 || n > uint64(len(b)-1-w) {
			return errWSMalformed
		}
		f(k, b[1+w:1+w+int(n)])
		b = b[1+w+int(n):]
	}
	return nil
}

// keepalive sends an empty stream message every d until the session ends.
func (c *WSConn) keepalive(d time.Duration) {
	tk := time.NewTicker(d)
	defer tk.Stop()
	for {
		select {
		case <-c.ctx.Done():
			return
		case <-tk.C:
			if c.write(WSKindStream, nil) != nil {
				return
			}
		}
	}
}

// DialWS opens the client side of a WebSocket session (dev bots, load tests).
func DialWS(ctx context.Context, url string) (*WSConn, error) {
	ws, _, err := websocket.Dial(ctx, withBundle(url), &websocket.DialOptions{CompressionMode: DialCompression})
	if err != nil {
		return nil, err
	}
	ws.SetReadLimit(wsClientReadLimit)
	c := newWSConn(ws, "")
	c.dialed = true
	return c, nil
}

// DialCompression is the permessage-deflate mode DialWS asks for (load
// tests set it like a browser's: CompressionContextTakeover).
var DialCompression = websocket.CompressionDisabled

// withBundle adds the query b=1 (bundles wanted) to a WebSocket URL.
func withBundle(u string) string {
	if strings.Contains(u, "?") {
		return u + "&b=1"
	}
	return u + "?b=1"
}

func newWSConn(ws *websocket.Conn, ip string) *WSConn {
	c := &WSConn{ws: ws, remoteIP: ip, dgrams: make(chan []byte, wsDgramQueue)}
	c.ctx, c.cancel = context.WithCancel(context.Background())
	c.pr, c.pw = io.Pipe()
	go c.readLoop()
	return c
}

// readLoop sorts the incoming messages into the stream and the datagram
// queue until the connection ends.
func (c *WSConn) readLoop() {
	for {
		// never c.ctx: a canceled read context makes the library close
		// the connection itself, before Close sends its code
		typ, m, err := c.ws.Read(context.Background())
		if err != nil {
			c.end(peerError(err))
			return
		}
		bad := typ != websocket.MessageBinary || len(m) == 0 || m[0] > WSKindBundle || (m[0] == WSKindBundle && !c.dialed)
		if !bad && m[0] == WSKindBundle {
			ok := true
			bad = SplitBundle(m[1:], func(k byte, p []byte) {
				if ok && !c.take(k, p) {
					ok = false
				}
			}) != nil
			if !bad && !ok {
				return // ended
			}
		} else if !bad && !c.take(m[0], m[1:]) {
			return // ended
		}
		if bad {
			c.end(errWSMalformed)
			c.ws.Close(websocket.StatusUnsupportedData, "bad message")
			return
		}
	}
}

// take passes one received message on: stream bytes to the pipe, a
// datagram to the queue. False once the session ended.
func (c *WSConn) take(kind byte, p []byte) bool {
	switch kind {
	case WSKindStream:
		if len(p) > 0 {
			if _, err := c.pw.Write(p); err != nil {
				return false
			}
		}
	case WSKindDatagram:
		select {
		case c.dgrams <- p:
		default: // the reader is behind: dropped, as a datagram may be
		}
	}
	return true
}

// peerError turns the end of reading into the reads' error: an
// application close code of the peer becomes a WSCloseError.
func peerError(err error) error {
	var ce websocket.CloseError
	if errors.As(err, &ce) && ce.Code >= wsCloseBase && ce.Code < wsCloseBase+1000 {
		return &WSCloseError{Code: uint32(ce.Code - wsCloseBase), Reason: ce.Reason, Remote: true}
	}
	return err
}

// end stops the session's reads with err (once): Stream reads return it,
// ReceiveDatagram and Context end.
func (c *WSConn) end(err error) {
	c.endOnce.Do(func() {
		c.cancel()
		c.pw.CloseWithError(err)
	})
}

// Context is done when the session ended (either side).
func (c *WSConn) Context() context.Context { return c.ctx }

// Stream is the reliable byte stream: reads join the kind-0 messages, a
// write sends one kind-0 message. One TCP connection carries both kinds in
// order, so the stream must be read continuously (the servers' frame
// loops, devbot.Run do): an unread stream message holds back the
// datagrams behind it.
func (c *WSConn) Stream() io.ReadWriter { return wsStream{c} }

type wsStream struct{ c *WSConn }

func (s wsStream) Read(p []byte) (int, error) { return s.c.pr.Read(p) }
func (s wsStream) Write(p []byte) (int, error) {
	if err := s.c.write(WSKindStream, p); err != nil {
		return 0, err
	}
	return len(p), nil
}

// SendDatagram sends b as one kind-1 message. It blocks while TCP is
// backed up (at most wsWriteTimeout, then the connection is closed), so
// callers send from a sender goroutine behind a bounded queue, as for
// WebTransport (server.Client, hub.Session).
func (c *WSConn) SendDatagram(b []byte) error { return c.write(WSKindDatagram, b) }

func (c *WSConn) write(kind byte, p []byte) error {
	if c.bundle {
		c.bmu.Lock()
		for c.berr == nil && len(c.pend) > wsBundleMax {
			c.bcond.Wait()
		}
		if err := c.berr; err != nil {
			c.bmu.Unlock()
			return err
		}
		c.pend = AppendBundlePart(c.pend, kind, p)
		c.bmu.Unlock()
		select {
		case c.kick <- struct{}{}:
		default:
		}
		return nil
	}
	m := make([]byte, 1+len(p))
	m[0] = kind
	copy(m[1:], p)
	return c.send(m)
}

// send writes one WebSocket message.
func (c *WSConn) send(m []byte) error {
	// not c.ctx: a canceled write context closes the connection without
	// the close code
	ctx, cancel := context.WithTimeout(context.Background(), wsWriteTimeout)
	defer cancel()
	err := c.ws.Write(ctx, websocket.MessageBinary, m)
	if err == nil {
		c.msgsOut.Add(1)
		c.bytesOut.Add(int64(len(m)))
	}
	return err
}

// Sent is how many WebSocket messages and payload bytes this side wrote.
func (c *WSConn) Sent() (msgs, bytes int64) { return c.msgsOut.Load(), c.bytesOut.Load() }

// ReceiveDatagram returns the next kind-1 payload; an error once ctx or
// the session ends.
func (c *WSConn) ReceiveDatagram(ctx context.Context) ([]byte, error) {
	select {
	case b := <-c.dgrams:
		return b, nil
	case <-c.ctx.Done():
		return nil, errWSClosed
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// Close ends the session with application code code (status 4000+code)
// and msg as the reason. Reads end at once; the close handshake runs in
// the background. Safe to call more than once.
func (c *WSConn) Close(code uint32, msg string) {
	c.end(errWSClosed)
	go func() {
		if c.bundle {
			_, _ = c.flushBundle(nil) // what was written before the close (an error frame) goes first
		}
		c.ws.Close(websocket.StatusCode(wsCloseBase+min(code, 999)), cutReason(msg))
	}()
}

// cutReason cuts msg to the close reason limit on a rune boundary.
func cutReason(msg string) string {
	if len(msg) <= wsMaxReason {
		return msg
	}
	n := wsMaxReason
	for n > 0 && !utf8.RuneStart(msg[n]) {
		n--
	}
	return msg[:n]
}

// RemoteIP is the player's IP (ClientIP of the upgrade request); "" on the
// dialing side.
func (c *WSConn) RemoteIP() string { return c.remoteIP }

// Transport names the transport for stats ("ws"; WebTransport is "wt").
func (c *WSConn) Transport() string { return "ws" }

// ClientIP is the IP of the player behind r. CF-Connecting-IP (set by
// Cloudflare, passed on by Caddy, and rewritten by the lobby's match proxy)
// is believed only when the TCP peer is loopback, i.e. a proxy on this
// host; from any other peer the header could be forged and the peer's own
// address counts.
func ClientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	peer := net.ParseIP(host)
	if peer == nil {
		return host
	}
	if peer.IsLoopback() {
		if ip := net.ParseIP(strings.TrimSpace(r.Header.Get("CF-Connecting-IP"))); ip != nil {
			return ip.String()
		}
	}
	return peer.String()
}
