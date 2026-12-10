package main

import (
	"slices"
	"sync/atomic"

	"ryoiki/sim"
)

// Snapshot encoding (perf-net; layout in sim/snapd.go): every session has
// a sim.SnapEncoder, in delta mode on the WebSocket (TCP: ordered and
// never lost; a datagram the server itself drops on a full send queue
// restarts the session's bases) and key mode elsewhere (WebTransport
// datagrams and in-process bots may lose a datagram). A WebSocket session
// starts in key mode and turns to delta mode once the server applied an
// input of it: a client sends inputs only once it decodes every snapshot
// (the browser's scene exists), so the datagrams that came before (which
// it may have dropped, e.g. ahead of the welcome) are never a base. sendSnapshots packs
// the due entities into the session's datagrams of the tick by their
// encoded size: by staleness priority when they do not all fit, then each
// datagram sorted by id.

type snapSession struct {
	enc  *sim.SnapEncoder
	seq0 uint32 // the viewer's lastSeq when the session's encoder was made
}

type snapWire struct {
	enc map[*Client]*snapSession
	n   int
	// deferred: due entities that did not fit this tick (all sessions,
	// since the start; the perf probe reads it)
	deferred atomic.Int64
}

// begin runs once per replicated tick: forgets the encoders of sessions
// that are gone and old bases, now and then.
func (w *snapWire) begin(g *Game) {
	if w.enc == nil {
		w.enc = map[*Client]*snapSession{}
	}
	if w.n++; w.n%64 != 0 {
		return
	}
	live := map[*Client]bool{}
	for _, e := range g.order {
		if e.online() {
			live[e.c] = true
		}
	}
	for c, ss := range w.enc {
		if !live[c] {
			delete(w.enc, c)
		} else {
			ss.enc.Prune(uint32(g.tick))
		}
	}
}

// snapDelta reports whether session c gets delta snapshots: its
// datagrams travel on an ordered, reliable transport.
func snapDelta(c *Client) bool { return c.Transport == "ws" }

// of is viewer v's encoder (its session's).
func (w *snapWire) of(v *entity) *sim.SnapEncoder {
	ss := w.enc[v.c]
	if ss == nil {
		ss = &snapSession{enc: sim.NewSnapEncoder(false), seq0: v.lastSeq}
		w.enc[v.c] = ss
	}
	if !ss.enc.Delta && snapDelta(v.c) && v.lastSeq != ss.seq0 {
		ss.enc.Delta = true // no bases yet: the next datagram is all full
	}
	return ss.enc
}

// sendSnapshots sends viewer v this tick's datagrams: the self block and
// as many of cand as fit (see the top of replicate.go). replicate fills
// g.repl (replBegin) and grows v.sent to g.slots first.
func (g *Game) sendSnapshots(v *entity, cand []candidate) {
	rs := &g.repl
	enc := g.snapW.of(v)
	tick := uint32(g.tick)
	total := 0
	for i := range cand {
		c := &cand[i]
		c.q = g.replQuant(rs, c.i)
		c.n = enc.RecordLen(c.e.id, c.q, tick)
		total += c.n
	}
	self := g.selfState(v)
	first, at0 := enc.AppendHead(rs.head[:0], tick, v.lastSeq, &self)
	rs.head = first
	maxDg := enc.MaxDatagrams()
	headN := len(first)
	if !enc.SelfEvery() {
		var pb [32]byte
		probe, _ := enc.AppendHead(pb[:0], tick, v.lastSeq, nil) // no self: no encoder state
		headN = len(probe)
	}
	room := func(k int) int {
		if k == 0 {
			return sim.MaxDatagram - len(first)
		}
		return sim.MaxDatagram - headN
	}
	if total > room(0)+(maxDg-1)*room(1) {
		slices.SortFunc(cand, candCmp)
	}
	// first fit, in priority order
	buckets := &rs.buckets
	for k := range buckets {
		buckets[k] = buckets[k][:0]
	}
	var used [sim.SnapDMaxDatagramsDelta]int
	for i := range cand {
		c := &cand[i]
		placed := false
		for k := 0; k < maxDg; k++ {
			if used[k]+c.n <= room(k) {
				buckets[k] = append(buckets[k], c)
				used[k] += c.n
				placed = true
				break
			}
		}
		if !placed {
			g.snapW.deferred.Add(1)
		}
	}
	d0 := v.c.Drops()
	for k := 0; k < maxDg; k++ {
		part := buckets[k]
		if k > 0 && len(part) == 0 {
			break
		}
		var b []byte
		var at int
		if k == 0 {
			b = append(rs.dgramBuf(len(first)+used[0]), first...)
			at = at0
		} else {
			var s *sim.SnapSelf
			if enc.SelfEvery() {
				s = &self
			}
			b, at = enc.AppendHead(rs.dgramBuf(headN+used[k]), tick, v.lastSeq, s)
		}
		slices.SortFunc(part, func(a, b *candidate) int {
			if a.e.id < b.e.id {
				return -1
			}
			if a.e.id > b.e.id {
				return 1
			}
			return 0
		})
		var prev uint32
		for _, c := range part {
			b = enc.AppendEntity(b, prev, c.e.id, c.q, tick)
			prev = c.e.id
			v.sent[c.e.slot] = sentRec{id: c.e.id, set: true, tick: g.tick}
		}
		sim.SetCount(b, at, len(part))
		g.sendDgram(v.c, b)
	}
	if enc.Delta && v.c.Drops() != d0 {
		enc.Reset()
	}
}
