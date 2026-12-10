package main

import (
	"math"
	"math/rand"
	"testing"

	"ryoiki/combat"
	"ryoiki/sim"
)

// TestReplicationRings: within replication_close_m 20 Hz, beyond it in
// near_m 10 Hz unless in an action, farther allies 5 Hz.
func TestReplicationRings(t *testing.T) {
	g, cp := newTestGame(t)
	cfg := &g.m.Config
	if cfg.MidReplicationHz != 10 || cfg.ReplicationCloseM != 30 || g.m.Tuning.NearM != 60 {
		t.Fatalf("config: mid %d Hz, close %v m, near %v m", cfg.MidReplicationHz, cfg.ReplicationCloseM, g.m.Tuning.NearM)
	}
	v := addTestClient(t, g, 0, "vanguard", 120, 60)
	close := addTestClient(t, g, 1, "vanguard", 130, 60) // enemy 10 m
	mid := addTestClient(t, g, 0, "vanguard", 120, 105)  // ally 45 m, idle
	busy := addTestClient(t, g, 0, "vanguard", 75, 60)   // ally 45 m, in an action
	far := addTestClient(t, g, 0, "vanguard", 120, 160)  // ally 100 m
	cp.reset()
	for i := 0; i < 60; i++ {
		g.ents[busy.ID].actor.State = combat.Startup
		g.step()
	}
	for _, c := range []struct {
		name string
		id   uint32
		want int
	}{{"close", close.ID, 40}, {"mid", mid.ID, 20}, {"busy", busy.ID, 40}, {"far", far.ID, 10}} {
		if n := appearances(t, cp, v.ID, c.id); n < c.want-1 || n > c.want+1 {
			t.Errorf("%s sent %d times in 60 ticks, want %d±1", c.name, n, c.want)
		}
	}
}

// TestDeltaSnapshots: a WebSocket session turns to delta mode after its
// first input; a decoder fed every datagram in order sees exactly the
// quantized state of every body, through a datagram the server dropped;
// a crowd of walkers costs a few bytes each.
func TestDeltaSnapshots(t *testing.T) {
	g, cp := newTestGame(t)
	v := addTestClient(t, g, 0, "ranger", 120, 120)
	v.Transport = "ws"
	rng := rand.New(rand.NewSource(3))
	cs := crowd(t, g, 60, 120, 120, 25)
	drop := false
	g.sendDgram = func(c *Client, b []byte) {
		if drop && c == v {
			c.drops.Add(1) // the send queue was full
			return
		}
		cp.dgrams[c.ID] = append(cp.dgrams[c.ID], b)
	}
	var dec sim.SnapDecoder
	size := g.mp.World.Size
	seq := uint32(0)
	bytesN, lateBytes, recs, deltaDgrams := 0, 0, 0, 0
	for tick := 0; tick < 300; tick++ {
		for i, c := range cs {
			if i%3 == 0 {
				continue // a third stand still
			}
			e := g.ents[c.ID]
			place(g, c.ID, float64(e.body.X)+rng.Float64()*0.4-0.2, float64(e.body.Z)+rng.Float64()*0.4-0.2)
		}
		if tick == 20 {
			seq++
			v.pushInputs([]sim.InputRec{{Seq: seq}})
		}
		drop = tick == 150
		cp.reset()
		g.step()
		for _, b := range cp.dgrams[v.ID] {
			bytesN += len(b)
			if tick > 160 {
				lateBytes += len(b)
			}
			s, err := dec.Decode(b, size)
			if err != nil {
				t.Fatalf("tick %d: %v", tick, err)
			}
			if s.Tick > 30 && !s.NoSelf {
				deltaDgrams++
			}
			for _, e := range s.Entities {
				ent := g.entityState(g.ents[e.ID])
				q := sim.QuantEntity(&ent, size)
				if want := q.Entity(e.ID, size); e != want {
					t.Fatalf("tick %d entity %d: %+v want %+v", tick, e.ID, e, want)
				}
				if tick > 160 {
					recs++
				}
			}
		}
	}
	if dec.Missing != 0 || deltaDgrams == 0 {
		t.Fatalf("missing bases %d, delta datagrams %d", dec.Missing, deltaDgrams)
	}
	// the last 140 ticks: the walkers and the idle ones, everything at 20 Hz within 25 m
	per := float64(lateBytes) / 139 * 30
	t.Logf("60 bodies within 25 m: %.0f B/s, %.1f B per record (headers included) over the last 139 ticks; %d B in all", per, float64(lateBytes)/math.Max(1, float64(recs)), bytesN)
	if per > 6000 {
		t.Fatalf("%.0f B/s to one receiver", per)
	}
}
