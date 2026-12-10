package devbot

import (
	"math/rand"
	"testing"
)

// TestEnemySummonAndSideSummonsSame (perf-server): enemySummon (one pass,
// no sort) is the first summon of enemies(), and sideSummons with its
// per-tick memo counts what the scan counts, over random crowds.
func TestEnemySummonAndSideSummonsSame(t *testing.T) {
	b := newWireBot(t)
	br := b.br
	rng := rand.New(rand.NewSource(3))
	for round := 0; round < 400; round++ {
		clear(b.ents)
		clear(b.players)
		b.pos = [3]float64{rng.Float64() * 100, 0, rng.Float64() * 100}
		for i := 0; i < 60; i++ {
			id := uint32(10 + i)
			e := &entity{id: id, team: rng.Intn(3), kind: []int{KindInfantry, KindSummon, KindDummy}[rng.Intn(3)],
				x: float64(rng.Intn(20)) * 5, z: float64(rng.Intn(20)) * 5, hp: rng.Intn(3) * 100, state: StateIdle}
			if rng.Intn(5) == 0 {
				e.state = StateDead
			}
			if rng.Intn(4) == 0 {
				e.summon = "war_spirit"
			}
			if rng.Intn(2) == 0 {
				b.ents[id] = e
			}
			if rng.Intn(2) == 0 {
				p := playerInfo{team: rng.Intn(2)}
				if rng.Intn(3) == 0 {
					p.summon = "siege_beast"
				}
				b.players[id] = p
			}
		}
		var want *entity
		for _, e := range b.enemies() {
			if e.kind == KindSummon || e.summon != "" {
				want = e
				break
			}
		}
		if got := br.enemySummon(); got != want {
			t.Fatalf("round %d: enemySummon %v, want %v", round, got, want)
		}
		scan := br.sideSummons() // outside a tick: no memo
		br.ticks++
		br.inTick = true
		first, second := br.sideSummons(), br.sideSummons()
		br.inTick = false
		if first != scan || second != scan {
			t.Fatalf("round %d: sideSummons %d/%d in a tick, %d by the scan", round, first, second, scan)
		}
	}
}
