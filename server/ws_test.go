package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"ryoiki/devbot"
	"ryoiki/netframe"
	"ryoiki/sim"
	"ryoiki/wtserve"
)

// walker is a minimal player: it joins, reads the welcome and its own
// position from the snapshots, and walks forward every tick.
type walker struct {
	join     []byte
	welcome  map[string]any
	errors   []string
	size     float32
	snaps    int
	acked    uint32
	first    [2]float32
	last     [2]float32
	seq      uint32
	recs     []sim.InputRec
	dgram    []byte
	lastTick uint32
	dec      sim.SnapDecoder
	deltas   int // datagrams in delta mode (self block against the previous one)
}

func (w *walker) JoinFrame() []byte { return w.join }

func (w *walker) HandleFrame(t uint8, p []byte) {
	if t != netframe.FrJSON {
		return
	}
	var m map[string]any
	if json.Unmarshal(p, &m) != nil {
		return
	}
	switch m["t"] {
	case "welcome":
		w.welcome = m
		if mi, ok := m["mapInfo"].(map[string]any); ok {
			w.size = float32(mi["size"].(float64))
		}
	case "error":
		w.errors = append(w.errors, m["code"].(string))
	}
}

func (w *walker) HandleDatagram(d []byte) {
	if w.size == 0 {
		return
	}
	if len(d) > 0 && d[0] == sim.MsgSnapD {
		_, a := binary.Uvarint(d[1:])
		_, b := binary.Uvarint(d[1+a:])
		if o := 1 + a + b; a > 0 && b > 0 && o < len(d) && d[o]&sim.SnapDSelfDelta != 0 {
			w.deltas++
		}
	}
	s, err := w.dec.Decode(d, w.size)
	if err != nil || (w.snaps > 0 && s.Tick <= w.lastTick) {
		return
	}
	pos := [2]float32{s.Self.Body[0], s.Self.Body[2]}
	if w.snaps == 0 {
		w.first = pos
	}
	w.snaps++
	w.last, w.lastTick, w.acked = pos, s.Tick, max(w.acked, s.AckSeq)
}

func (w *walker) Tick() ([]byte, [][]byte) {
	if w.welcome == nil {
		return nil, nil
	}
	w.seq++
	w.recs = append(w.recs, sim.InputRec{Seq: w.seq, Buttons: sim.BtnFwd})
	if len(w.recs) > sim.MaxInputsPerDgm {
		w.recs = w.recs[1:]
	}
	w.dgram = sim.EncodeInputs(w.dgram[:0], w.recs)
	return w.dgram, nil
}

// wsSession dials the match's /ws as a browser on the fallback would.
func wsSession(t *testing.T, url string) *wtserve.WSConn {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	c, err := wtserve.DialWS(ctx, "ws"+strings.TrimPrefix(url, "http")+"/ws")
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// TestWSSessionPlaysLikeWT: a client over the WebSocket fallback joins a
// real game loop (same runSession as WebTransport), gets welcome and
// snapshots, its inputs are applied (ackSeq) and it walks; its Client is
// marked "ws"; closing the socket unregisters it.
func TestWSSessionPlaysLikeWT(t *testing.T) {
	m, r, mp := loadFixture(t)
	g := NewGame(m, r, mp) // real outputs: Queue and datagram sender
	s := NewServer(ServerConfig{Version: m.Version, Map: "twin_river_5", Mode: "war_5", Game: g})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go g.Run(ctx)
	hs := wsTestServer(g, s)
	defer hs.Close()

	c := wsSession(t, hs.URL)
	w := &walker{join: []byte(`{"t":"join","name":"ws","style":"vanguard","loadout":[],"version":"` + m.Version + `"}`)}
	rctx, rcancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer rcancel()
	err := devbot.Run(rctx, w, devbot.Session{Stream: c.Stream(), Send: c.SendDatagram, Receive: c.ReceiveDatagram})
	if err != context.DeadlineExceeded {
		t.Fatalf("run: %v (errors %v)", err, w.errors)
	}
	if w.welcome == nil || w.welcome["token"] == "" || w.size == 0 {
		t.Fatalf("welcome %v", w.welcome)
	}
	if w.snaps < 10 || w.acked < 10 || w.acked > w.seq {
		t.Fatalf("snapshots %d, inputs %d, acked %d", w.snaps, w.seq, w.acked)
	}
	// the WebSocket session turned to delta snapshots once its inputs came, and nothing was missing
	if w.deltas < 5 || w.dec.Missing != 0 {
		t.Fatalf("delta datagrams %d, missing bases %d", w.deltas, w.dec.Missing)
	}
	if d := math.Hypot(float64(w.last[0]-w.first[0]), float64(w.last[1]-w.first[1])); d < 0.5 {
		t.Fatalf("walked %.2f m (%v → %v)", d, w.first, w.last)
	}
	s.mu.Lock()
	var tr []string
	for _, cl := range s.clients {
		tr = append(tr, cl.Transport)
	}
	s.mu.Unlock()
	if len(tr) != 1 || tr[0] != "ws" {
		t.Fatalf("server clients' transports %v", tr)
	}
	c.Close(CloseBye, "bye")
	deadline := time.Now().Add(2 * time.Second)
	for s.NumClients() != 0 {
		if time.Now().After(deadline) {
			t.Fatal("the closed WebSocket session was not unregistered")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// TestWSOversizeFrameClosesSession: a stream frame over maxClientFrame
// (sent in pieces, each WebSocket message under the read limit) is dropped
// at its header: the session gets bad_join and is closed with CloseBadJoin.
func TestWSOversizeFrameClosesSession(t *testing.T) {
	s := testServer()
	hs := wsTestServer(nil, s)
	defer hs.Close()
	c := wsSession(t, hs.URL)
	defer c.Close(CloseBye, "")
	// the frame comes in pieces, each message well under the read limit
	hdr := []byte{netframe.FrJSON, 0, 0, 0, 0}
	binary.LittleEndian.PutUint32(hdr[1:], maxClientFrame+1)
	for _, piece := range [][]byte{hdr, make([]byte, 40<<10), make([]byte, 40<<10)} {
		if _, err := c.Stream().Write(piece); err != nil {
			t.Fatal(err)
		}
	}
	_, p, err := netframe.ReadFrame(c.Stream())
	if err != nil || !strings.Contains(string(p), `"bad_join"`) {
		t.Fatalf("answer %q %v", p, err)
	}
	_, _, err = netframe.ReadFrame(c.Stream())
	var ce *wtserve.WSCloseError
	if !errors.As(err, &ce) || ce.Code != CloseBadJoin {
		t.Fatalf("close %v", err)
	}
}

// wsTestServer is the match's HTTP side with the /ws route as main has it.
func wsTestServer(g *Game, s *Server) *httptest.Server {
	hm := httpMux(&options{static: "nonexistent"}, "", "4567", "twin_river_5", g)
	hm.Handle("/ws", http.HandlerFunc(s.handleWebSocket))
	return httptest.NewServer(hm)
}
