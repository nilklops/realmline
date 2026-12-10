package main

// Smoothness of the other bodies as a browser would draw them (per
// transport): what reaches a client late is what a player sees stutter.
//
//   - snapshot jitter: |arrival gap − server tick gap| between two
//     snapshots of successive ticks (ms);
//   - entity gap: the server-time gap (ms) between two samples of the same
//     body within near_m (the replication rate it actually got);
//   - late samples: the share of those samples that arrived after the
//     browser's interpolation would have needed them. The browser draws a
//     body at server time − D, D = interp_delay_ms + (gap − near spacing)
//     (interpdelay.ts), on the browser's server clock (scene.ts ServerClock:
//     the offset jumps to a snapshot that came early and drifts 1 % per
//     snapshot toward later ones). Sample k is needed once the drawn time
//     passes sample k−1: late = arrival_k + offset − D > t_{k−1}.

import (
	"sync"
	"time"
)

const (
	smoothWarm     = 10 * time.Second // the clock offset settles first
	smoothGapMaxMs = 600              // longer: the body came back into view
)

type smoothAcc struct {
	start    time.Time
	off      float64 // ServerClock offset: server time − local time, ms
	offOK    bool
	prevArr  float64
	prevTick uint32
	havePrev bool
	ent      map[uint32]uint32 // last sample tick per entity
	jit      []float64
	gaps     []float64
	near     int
	late     int
	lateness []float64
}

type smoothRes struct {
	SnapJitterMs quant   `json:"snapJitterMs"`
	EntityGapMs  quant   `json:"entityGapMs"`
	NearSamples  int     `json:"nearSamples"`
	LateShare    float64 `json:"lateShare"`
	LateMs       quant   `json:"lateMs"` // how late the late ones were
}

// add takes one delivered snapshot at now; tickMs is the server tick
// period, interpMs and nearGapMs the browser's base delay and near
// spacing; near(id) reports whether entity id is within near_m.
func (a *smoothAcc) add(now time.Time, tick uint32, ids []uint32, near func(i int) bool, tickMs, interpMs, nearGapMs float64) {
	if a.start.IsZero() {
		a.start = now
		a.ent = map[uint32]uint32{}
	}
	arr := float64(now.UnixNano()) / 1e6
	st := float64(tick) * tickMs
	if sv := st - arr; !a.offOK || sv > a.off {
		a.off, a.offOK = sv, true
	} else {
		a.off += (sv - a.off) * 0.01
	}
	warm := now.Sub(a.start) >= smoothWarm
	if a.havePrev && tick > a.prevTick && warm {
		d := (arr - a.prevArr) - float64(tick-a.prevTick)*tickMs
		if d < 0 {
			d = -d
		}
		a.jit = append(a.jit, d)
	}
	if !a.havePrev || tick > a.prevTick {
		a.prevArr, a.prevTick, a.havePrev = arr, tick, true
	}
	for i, id := range ids {
		prev, ok := a.ent[id]
		a.ent[id] = tick
		if !ok || tick <= prev || !warm || !near(i) {
			continue
		}
		gap := float64(tick-prev) * tickMs
		if gap > smoothGapMaxMs {
			continue
		}
		a.gaps = append(a.gaps, gap)
		a.near++
		D := interpMs + max(0, gap-nearGapMs)
		if l := arr + a.off - D - float64(prev)*tickMs; l > 0 {
			a.late++
			a.lateness = append(a.lateness, l)
		}
	}
}

// smoothSet gathers the clients' accumulators per transport.
type smoothSet struct {
	mu  sync.Mutex
	acc map[string][]*smoothAcc
}

func (s *smoothSet) put(tr string, a *smoothAcc) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.acc == nil {
		s.acc = map[string][]*smoothAcc{}
	}
	s.acc[tr] = append(s.acc[tr], a)
}

func (s *smoothSet) report() map[string]smoothRes {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := map[string]smoothRes{}
	for tr, as := range s.acc {
		var jit, gaps, late []float64
		near, nl := 0, 0
		for _, a := range as {
			jit, gaps, late = append(jit, a.jit...), append(gaps, a.gaps...), append(late, a.lateness...)
			near += a.near
			nl += a.late
		}
		x := smoothRes{SnapJitterMs: quantOf(jit), EntityGapMs: quantOf(gaps), NearSamples: near, LateMs: quantOf(late)}
		if near > 0 {
			x.LateShare = float64(nl) / float64(near)
		}
		r[tr] = x
	}
	return r
}
