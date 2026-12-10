package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"sync"
	"testing"
	"time"

	"ryoiki/netframe"
	"ryoiki/wtserve"
)

// ipPipeConn is a remote session from ip whose Close ends the stream's
// reads, like a real WebTransport session.
type ipPipeConn struct {
	fakeConn
	ip string
	pr *io.PipeReader
}

func (c *ipPipeConn) RemoteIP() string { return c.ip }
func (c *ipPipeConn) Close(code uint32, msg string) {
	c.fakeConn.Close(code, msg)
	c.pr.Close()
}

type lockedBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuf) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuf) first(t *testing.T) map[string]any {
	t.Helper()
	l.mu.Lock()
	b := bytes.NewBuffer(append([]byte(nil), l.b.Bytes()...))
	l.mu.Unlock()
	_, p, err := netframe.ReadFrame(b)
	if err != nil {
		return nil
	}
	var m map[string]any
	_ = json.Unmarshal(p, &m)
	return m
}

type pipeStream struct {
	r   *io.PipeReader
	out *lockedBuf
}

func (p pipeStream) Read(b []byte) (int, error)  { return p.r.Read(b) }
func (p pipeStream) Write(b []byte) (int, error) { return p.out.Write(b) }

type matchServed struct {
	conn *ipPipeConn
	in   *io.PipeWriter
	out  *lockedBuf
	done chan struct{}
}

// serveFrom runs one session from ip through runSession.
func serveFrom(t *testing.T, s *Server, ip string, deadline time.Time) *matchServed {
	pr, pw := io.Pipe()
	ms := &matchServed{conn: &ipPipeConn{ip: ip, pr: pr}, in: pw, out: &lockedBuf{}, done: make(chan struct{})}
	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		defer close(ms.done)
		s.runSession(ctx, ms.conn, pipeStream{pr, ms.out}, func(ctx context.Context) ([]byte, error) {
			<-ctx.Done()
			return nil, ctx.Err()
		}, deadline)
	}()
	t.Cleanup(func() {
		pw.Close()
		pr.Close()
		cancel()
		<-ms.done
	})
	return ms
}

// TestPerIPLimit: one remote IP holds at most 20 sessions on a match
// server; the 21st gets error busy and CloseBusy; another IP is not
// affected and a freed slot is usable again.
func TestPerIPLimit(t *testing.T) {
	s := testServer()
	const ip = "203.0.113.9"
	dl := time.Now().Add(time.Minute)
	var first []*matchServed
	for i := 0; i < wtserve.MaxSessionsPerIP; i++ {
		first = append(first, serveFrom(t, s, ip, dl))
	}
	for end := time.Now().Add(2 * time.Second); s.ipLimit.Count(ip) < 20; time.Sleep(2 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("%d sessions counted", s.ipLimit.Count(ip))
		}
	}
	over := serveFrom(t, s, ip, dl)
	<-over.done
	if code, _ := over.conn.waitClosed(t); code != CloseBusy {
		t.Fatalf("21st session close code %d, want CloseBusy", code)
	}
	if m := over.out.first(t); m["t"] != "error" || m["code"] != "busy" {
		t.Fatalf("21st session got %v, want error busy", m)
	}
	for i, ms := range first {
		if ms.conn.isClosed() {
			t.Fatalf("session %d closed", i)
		}
	}
	other := serveFrom(t, s, "203.0.113.10", dl)
	time.Sleep(50 * time.Millisecond)
	if other.conn.isClosed() {
		t.Fatal("a session from another IP was closed")
	}
	first[0].in.Close()
	<-first[0].done
	again := serveFrom(t, s, ip, dl)
	time.Sleep(50 * time.Millisecond)
	if again.conn.isClosed() || s.ipLimit.Count(ip) != 20 {
		t.Fatalf("freed slot: closed %v count %d", again.conn.isClosed(), s.ipLimit.Count(ip))
	}
}

// TestUnauthenticatedSessionClosedAfter5s: a session must send its join
// within joinTimeout (5 s) or it is closed (CloseBadJoin).
func TestUnauthenticatedSessionClosedAfter5s(t *testing.T) {
	if joinTimeout != 5*time.Second {
		t.Fatalf("joinTimeout %v, want 5s", joinTimeout)
	}
	s := testServer()
	silent := serveFrom(t, s, "192.0.2.50", time.Now().Add(60*time.Millisecond))
	<-silent.done
	if code, _ := silent.conn.waitClosed(t); code != CloseBadJoin {
		t.Fatalf("close code %d, want CloseBadJoin", code)
	}
}
