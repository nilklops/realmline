package econ

import (
	"errors"
	"testing"

	"ryoiki/data"
	"ryoiki/mapdata"
)

func rules(t *testing.T) *data.Rules {
	t.Helper()
	m, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.Rules("war_5")
	if err != nil {
		t.Fatal(err)
	}
	return r
}

// ledger with one node "n" at the origin holding `reserve`, base A at (100,0,0)
// and base B at (-100,0,0).
func ledger(t *testing.T, reserve int) *Ledger {
	t.Helper()
	l, err := New(rules(t), []Node{{ID: "n", Reserve: reserve}}, [2]Vec3{{X: 100}, {X: -100}})
	if err != nil {
		t.Fatal(err)
	}
	return l
}

func tickMs(tick int64) int64 { return tick * 1000 / 30 }

// mineUntil runs MineTick for ps (in order) every tick from `from` up to and
// including tick `to`.
func mineTicks(l *Ledger, from, to int64, ps ...*Player) {
	for k := from; k <= to; k++ {
		for _, p := range ps {
			l.MineTick(tickMs(k), p, "n")
		}
	}
}

func miner(id uint32) *Player {
	return &Player{ID: id, Alive: true, X: 1, Crouch: true}
}

func TestFiveMinersNoNegative(t *testing.T) {
	l := ledger(t, 2)
	var ps []*Player
	for i := range 5 {
		ps = append(ps, miner(uint32(i+1)))
	}
	need := int64(l.r.MiningMs(0)) // 3000 ms in war_5
	mineTicks(l, 0, need*30/1000, ps...)
	if got := l.NodeLeft("n"); got != 0 {
		t.Fatalf("node left %d, want 0", got)
	}
	total := 0
	for _, p := range ps {
		total += p.Held
	}
	if total != 2 || ps[0].Held != 1 || ps[1].Held != 1 {
		t.Fatalf("mined total %d (%d %d), want 2 to the first two", total, ps[0].Held, ps[1].Held)
	}
	mineTicks(l, need*30/1000+1, 3*need*30/1000, ps...)
	if l.NodeLeft("n") != 0 || ps[0].Held+ps[1].Held+ps[2].Held+ps[3].Held+ps[4].Held != 2 {
		t.Fatalf("mined past depletion")
	}
}

func TestDepletedStops(t *testing.T) {
	l := ledger(t, 0)
	p := miner(1)
	var last MineResult
	for k := int64(0); k <= 300; k++ {
		last = l.MineTick(tickMs(k), p, "n")
	}
	if p.Held != 0 || last.Mined || last.Reason != ErrDepleted {
		t.Fatalf("held %d result %+v", p.Held, last)
	}
	if last.HealHP != 0 || p.MineMs != 0 {
		t.Fatalf("depleted node still progresses: %+v mineMs %d", last, p.MineMs)
	}
}

func TestMiningInterrupt(t *testing.T) {
	l := ledger(t, 10)
	p := miner(1)
	mineTicks(l, 0, 60, p) // 2000 ms in
	if p.MineMs != 2000 {
		t.Fatalf("mineMs %d, want 2000", p.MineMs)
	}
	p.Moving = true
	r := l.MineTick(tickMs(61), p, "n")
	if p.MineMs != 0 || r.Mined {
		t.Fatalf("move did not reset: mineMs %d %+v", p.MineMs, r)
	}
	p.Moving = false
	mineTicks(l, 62, 62+60, p) // only 2000 ms since resuming: nothing yet
	if p.Held != 0 {
		t.Fatalf("timer was not reset, held %d", p.Held)
	}
	l.Interrupt(p) // hit
	if p.MineMs != 0 {
		t.Fatal("interrupt did not reset")
	}
	// standing up also resets, and so does a skipped tick
	mineTicks(l, 200, 260, p)
	p.Crouch = false
	l.MineTick(tickMs(261), p, "n")
	if p.MineMs != 0 {
		t.Fatal("standing did not reset")
	}
	p.Crouch = true
	mineTicks(l, 300, 360, p)
	mineTicks(l, 362, 362, p) // tick 361 was not processed for p
	if p.MineMs != 0 {
		t.Fatalf("gap did not reset: %d", p.MineMs)
	}
	// uninterrupted 3000 ms mines one
	mineTicks(l, 400, 490, p)
	if p.Held != 1 || l.NodeLeft("n") != 9 {
		t.Fatalf("held %d left %d", p.Held, l.NodeLeft("n"))
	}
}

func TestKillCap(t *testing.T) {
	l := ledger(t, 0)
	k := &Player{ID: 1, Alive: true, Held: 49}
	v := &Player{ID: 2, Team: 1, Alive: true, Held: 0}
	l.OnKill(k, v)
	if k.Held != 50 || v.Held != 0 {
		t.Fatalf("killer %d victim %d", k.Held, v.Held)
	}
	v.Held = 2
	l.OnKill(k, v)
	if k.Held != 50 || v.Held != 0 {
		t.Fatalf("killer %d victim %d", k.Held, v.Held)
	}
	k.Held, v.Held = 10, 20
	l.OnKill(k, v)
	if k.Held != 13 || v.Held != 17 {
		t.Fatalf("killer %d victim %d", k.Held, v.Held)
	}
}

func pair() (*Player, *Player) {
	return &Player{ID: 1, Alive: true, Held: 10}, &Player{ID: 2, Alive: true, X: 3, Held: 5}
}

func TestTradeIdempotent(t *testing.T) {
	l := ledger(t, 0)
	a, b := pair()
	for range 2 {
		if err := l.Trade("r1", a, b, 4); err != nil {
			t.Fatal(err)
		}
	}
	for range 2 {
		if err := l.Accept("r1", a, b); err != nil {
			t.Fatal(err)
		}
	}
	if err := l.Trade("r1", a, b, 4); err != nil {
		t.Fatal(err)
	}
	if err := l.Accept("r1", a, b); err != nil {
		t.Fatal(err)
	}
	if a.Held != 6 || b.Held != 9 {
		t.Fatalf("a %d b %d", a.Held, b.Held)
	}
	// a rejected request replays its rejection even after the cause is gone
	if err := l.Trade("r2", a, b, 7); !errors.Is(err, ErrNotEnough) {
		t.Fatalf("r2: %v", err)
	}
	a.Held = 20
	if err := l.Trade("r2", a, b, 7); !errors.Is(err, ErrNotEnough) {
		t.Fatalf("r2 replay: %v", err)
	}
	// no offer, no transfer
	if err := l.Accept("r2", a, b); !errors.Is(err, ErrNoOffer) || a.Held != 20 || b.Held != 9 {
		t.Fatalf("accept r2: %v a %d b %d", err, a.Held, b.Held)
	}
}

func TestTradeRules(t *testing.T) {
	cases := []struct {
		name string
		edit func(a, b *Player)
		want error
	}{
		{"team", func(a, b *Player) { b.Team = 1 }, ErrTeam},
		{"range", func(a, b *Player) { b.X = 4.1 }, ErrRange},
		{"dead sender", func(a, b *Player) { a.Alive = false }, ErrDead},
		{"dead receiver", func(a, b *Player) { b.Alive = false }, ErrDead},
		{"cap", func(a, b *Player) { b.Held = 47 }, ErrCap},
		{"zero", nil, ErrAmount},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			l := ledger(t, 0)
			a, b := pair()
			n := 4
			if c.edit != nil {
				c.edit(a, b)
			} else {
				n = 0
			}
			ah, bh := a.Held, b.Held
			if err := l.Trade("x", a, b, n); !errors.Is(err, c.want) {
				t.Fatalf("offer: %v, want %v", err, c.want)
			}
			if a.Held != ah || b.Held != bh {
				t.Fatal("rejected trade moved crystals")
			}
			// the same violations are re-checked at acceptance
			a2, b2 := pair()
			if err := l.Trade("y", a2, b2, n|4); err != nil {
				t.Fatal(err)
			}
			if c.edit == nil {
				return
			}
			c.edit(a2, b2)
			ah, bh = a2.Held, b2.Held
			if err := l.Accept("y", a2, b2); !errors.Is(err, c.want) {
				t.Fatalf("accept: %v, want %v", err, c.want)
			}
			if a2.Held != ah || b2.Held != bh {
				t.Fatal("rejected accept moved crystals")
			}
		})
	}
	// 4.0 m is allowed; receiving exactly 50 is allowed
	l := ledger(t, 0)
	a, b := pair()
	b.X, b.Held = 4, 46
	if err := l.Trade("z", a, b, 4); err != nil {
		t.Fatal(err)
	}
	if err := l.Accept("z", a, b); err != nil || b.Held != 50 {
		t.Fatalf("%v held %d", err, b.Held)
	}
}

func TestWarehouseRules(t *testing.T) {
	l := ledger(t, 0)
	p := &Player{ID: 1, Alive: true, X: 100 - 8.1, Held: 40}
	if err := l.Warehouse("d0", p, 10, true, 0); !errors.Is(err, ErrRange) {
		t.Fatalf("far deposit: %v", err)
	}
	p.X = 100 - 8
	if err := l.Warehouse("d1", p, 40, true, 0); err != nil {
		t.Fatal(err)
	}
	if p.Held != 0 || l.Stock(0) != 40 || l.Stock(1) != 0 {
		t.Fatalf("held %d stock %d", p.Held, l.Stock(0))
	}
	// the other team's base is not this player's warehouse
	q := &Player{ID: 2, Team: 1, Alive: true, X: 100}
	if err := l.Warehouse("w", q, 1, false, 0); !errors.Is(err, ErrRange) {
		t.Fatalf("enemy warehouse: %v", err)
	}
	if err := l.Warehouse("w1", p, 10, false, 1000); err != nil {
		t.Fatal(err)
	}
	if err := l.Warehouse("w2", p, 10, false, 1999); !errors.Is(err, ErrCooldown) {
		t.Fatalf("second withdraw within 1 s: %v", err)
	}
	if err := l.Warehouse("w3", p, 10, false, 2000); err != nil {
		t.Fatal(err)
	}
	p.Held = 0
	l.Warehouse("d2", &Player{ID: 3, Alive: true, X: 100, Held: 50}, 50, true, 0)
	if err := l.Warehouse("w4", p, 51, false, 5000); !errors.Is(err, ErrAmount) {
		t.Fatalf("withdraw 51: %v", err)
	}
	if err := l.Warehouse("w5", p, 50, false, 5000); err != nil || p.Held != 50 || l.Stock(0) != 20 {
		t.Fatalf("withdraw 50: %v held %d stock %d", err, p.Held, l.Stock(0))
	}
	// replay: same result, no change
	if err := l.Warehouse("w5", p, 50, false, 9000); err != nil || p.Held != 50 || l.Stock(0) != 20 {
		t.Fatalf("replay: %v held %d stock %d", err, p.Held, l.Stock(0))
	}
	// cap 300
	big := &Player{ID: 4, Alive: true, X: 100, Held: 50}
	for i := range 6 {
		big.Held = 50
		err := l.Warehouse("c"+string(rune('a'+i)), big, 50, true, 0)
		if (l.Stock(0) > 300) || (i < 5 && err != nil) {
			t.Fatalf("deposit %d: %v stock %d", i, err, l.Stock(0))
		}
		if i == 5 && !errors.Is(err, ErrCap) {
			t.Fatalf("over cap: %v stock %d", err, l.Stock(0))
		}
	}
}

func TestItemBudget(t *testing.T) {
	l := ledger(t, 0)
	p := &Player{ID: 1, Alive: true}
	now := int64(0)
	for i := range 12 {
		if _, err := l.UseItem(now, p, "regen"); err != nil {
			t.Fatalf("use %d: %v", i+1, err)
		}
		if i == 0 {
			// while the HP regen runs another HP regen is refused (Pw is a separate slot)
			if _, err := l.UseItem(now+1000, p, "high_regen"); !errors.Is(err, ErrSlotBusy) {
				t.Fatalf("second HP regen: %v", err)
			}
			if _, err := l.UseItem(now+1000, p, "pw_potion"); err != nil {
				t.Fatalf("pw regen alongside: %v", err)
			}
			p.ItemSpent -= 4 // keep the budget arithmetic about regen only
		}
		now = p.HPRegen.EndMs
	}
	if p.ItemSpent != 60 {
		t.Fatalf("spent %d", p.ItemSpent)
	}
	if _, err := l.UseItem(now, p, "regen"); !errors.Is(err, ErrBudget) {
		t.Fatalf("13th: %v", err)
	}
}

func TestItemRules(t *testing.T) {
	l := ledger(t, 0)
	p := &Player{ID: 1, Alive: true}
	eff, err := l.UseItem(0, p, "regen")
	if err != nil {
		t.Fatal(err)
	}
	if eff.LockUntilMs != 600 || eff.Resource != "HP" || eff.Instant != 0 {
		t.Fatalf("%+v", eff)
	}
	// stiffness: nothing else for 600 ms
	if _, err := l.UseItem(599, p, "bread"); !errors.Is(err, ErrStiff) {
		t.Fatalf("during stiffness: %v", err)
	}
	p.Busy = true
	if _, err := l.UseItem(600, p, "bread"); !errors.Is(err, ErrBusy) {
		t.Fatalf("busy: %v", err)
	}
	p.Busy = false
	if eff, err := l.UseItem(600, p, "bread"); err != nil || eff.Instant != 50 {
		t.Fatalf("bread: %+v %v", eff, err)
	}
	// regen: 320 total as 40 every 1500 ms
	hp := 0
	for k := int64(0); k <= 30*20; k++ {
		h, _ := l.ItemTick(tickMs(k), p)
		hp += h
	}
	if hp != 320 {
		t.Fatalf("regen healed %d", hp)
	}
	// death ends effects without refund
	l.UseItem(30000, p, "regen")
	spent := p.ItemSpent
	l.OnKill(nil, p)
	if p.HPRegen.Active() || p.ItemSpent != spent {
		t.Fatalf("death: %+v spent %d", p.HPRegen, p.ItemSpent)
	}
	if h, _ := l.ItemTick(40000, p); h != 0 {
		t.Fatal("dead player still heals")
	}
}

func TestLeave(t *testing.T) {
	l := ledger(t, 0)
	a, b := pair()
	a.X = 100
	l.Warehouse("d", a, 5, true, 0)
	a.X = 0
	l.Trade("t", a, b, 2)
	l.Leave(a)
	if a.Held != 0 || l.Stock(0) != 5 {
		t.Fatalf("held %d stock %d", a.Held, l.Stock(0))
	}
	if err := l.Accept("t", a, b); !errors.Is(err, ErrNoOffer) || b.Held != 5 {
		t.Fatalf("offer survived leave: %v", err)
	}
}

func TestMiningHealAndCap(t *testing.T) {
	l := ledger(t, 100)
	p := miner(1)
	heal := 0
	for k := int64(0); k <= 150; k++ { // 5000 ms
		heal += l.MineTick(tickMs(k), p, "n").HealHP
	}
	if heal != 50 {
		t.Fatalf("heal %d", heal)
	}
	// at the self-mine cap the player can no longer mine (but still heals)
	q := miner(2)
	q.Held = 25
	heal = 0
	var r MineResult
	for k := int64(0); k <= 300; k++ {
		r = l.MineTick(tickMs(k), q, "n")
		heal += r.HealHP
	}
	if q.Held != 25 || r.Reason != ErrSelfCap || heal != 100 {
		t.Fatalf("held %d %+v heal %d", q.Held, r, heal)
	}
	// out of range: nothing
	f := miner(3)
	f.X = 5.1
	for k := int64(0); k <= 300; k++ {
		r = l.MineTick(tickMs(k), f, "n")
	}
	if f.Held != 0 || r.Reason != ErrRange || r.HealHP != 0 {
		t.Fatalf("far %+v", r)
	}
}

func TestRequestWindow(t *testing.T) {
	l := ledger(t, 0)
	a, b := pair()
	a.Held = 0
	l.Trade("old", a, b, 1) // ErrNotEnough, remembered
	for i := range l.window {
		l.Trade("f"+string(rune(0x100+i)), a, b, 1)
	}
	a.Held = 1
	if err := l.Trade("old", a, b, 1); err != nil {
		t.Fatalf("evicted id should run again: %v", err)
	}
}

func TestFromMap(t *testing.T) {
	m, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	r, _ := m.Rules("war_5")
	p, err := m.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	mp, err := mapdata.Load("../maps/twin_river_5", m.Maps["twin_river_5"], p)
	if err != nil {
		t.Fatal(err)
	}
	l, err := FromMap(r, mp)
	if err != nil {
		t.Fatal(err)
	}
	c := mp.Crystals[0]
	if l.NodeLeft(c.ID) != c.Reserve || l.nodes[c.ID].Y != float64(mp.World.HeightAt(float32(c.X), float32(c.Z))) {
		t.Fatalf("node %+v", l.nodes[c.ID])
	}
	// a crouching player standing on the node mines with its ground height
	pl := &Player{ID: 1, Alive: true, Crouch: true, X: c.X, Y: l.nodes[c.ID].Y, Z: c.Z}
	for k := int64(0); k <= 90; k++ {
		l.MineTick(tickMs(k), pl, c.ID)
	}
	if pl.Held != 1 {
		t.Fatalf("held %d", pl.Held)
	}
}

// TestResetAndSeen: Reset refills nodes, empties warehouses and forgets
// offers and request results; Seen reports a request's earlier execution.
func TestResetAndSeen(t *testing.T) {
	l := ledger(t, 5)
	p := miner(1)
	mineTicks(l, 0, int64(l.r.MiningMs(0))*30/1000, p)
	if p.Held != 1 || l.NodeLeft("n") != 4 || l.Depleted() != 1 {
		t.Fatalf("held %d node %d depleted %d", p.Held, l.NodeLeft("n"), l.Depleted())
	}
	q := &Player{ID: 2, Alive: true, X: 1}
	if l.Seen(1, "r1") {
		t.Fatal("seen before running")
	}
	if err := l.Trade("r1", p, q, 1); err != nil {
		t.Fatal(err)
	}
	if !l.Seen(1, "r1") || l.Seen(2, "r1") {
		t.Fatal("Seen wrong after Trade")
	}
	a := &Player{ID: 3, Alive: true, X: 100, Held: 5}
	if err := l.Warehouse("w", a, 5, true, 0); err != nil || l.Stock(0) != 5 {
		t.Fatalf("deposit %v stock %d", err, l.Stock(0))
	}
	l.Reset()
	if l.NodeLeft("n") != 5 || l.Stock(0) != 0 || l.Seen(1, "r1") || l.Depleted() != 0 {
		t.Fatalf("after reset: node %d stock %d seen %v", l.NodeLeft("n"), l.Stock(0), l.Seen(1, "r1"))
	}
	if err := l.Accept("r1", p, q); !errors.Is(err, ErrNoOffer) {
		t.Fatalf("offer survived reset: %v", err)
	}
}

// TestOffersAndDecline: OffersTo lists pending offers deterministically,
// Decline reports whether it dropped one, AcceptKey is the Seen key.
func TestOffersAndDecline(t *testing.T) {
	l := ledger(t, 0)
	a := &Player{ID: 1, Alive: true, Held: 10}
	b := &Player{ID: 2, Alive: true, Held: 10}
	c := &Player{ID: 3, Alive: true}
	if err := l.Trade("x", b, c, 2); err != nil {
		t.Fatal(err)
	}
	if err := l.Trade("y", a, c, 1); err != nil {
		t.Fatal(err)
	}
	got := l.OffersTo(3)
	if len(got) != 2 || got[0] != (Offer{1, "y", 1}) || got[1] != (Offer{2, "x", 2}) {
		t.Fatalf("offers %v", got)
	}
	if l.Decline("x", a, c) || !l.Decline("x", b, c) || l.Decline("x", b, c) {
		t.Fatal("Decline result wrong")
	}
	if err := l.Accept("y", a, c); err != nil || !l.Seen(3, AcceptKey(1, "y")) {
		t.Fatalf("accept %v", err)
	}
	if len(l.OffersTo(3)) != 0 {
		t.Fatal("offers left")
	}
}

// TestStopRegens: stopping regens mid-way (a summon starts) delivers
// nothing more and refunds no budget, while the player stays alive.
func TestStopRegens(t *testing.T) {
	l := ledger(t, 0)
	p := &Player{ID: 1, Alive: true}
	if _, err := l.UseItem(0, p, "regen"); err != nil {
		t.Fatal(err)
	}
	if _, err := l.UseItem(600, p, "pw_potion"); err != nil {
		t.Fatal(err)
	}
	if h, _ := l.ItemTick(1500, p); h != 40 {
		t.Fatalf("first tick %d", h)
	}
	spent := p.ItemSpent
	l.StopRegens(p)
	if p.HPRegen.Active() || p.PwRegen.Active() || p.ItemSpent != spent {
		t.Fatalf("after stop: %+v %+v spent %d", p.HPRegen, p.PwRegen, p.ItemSpent)
	}
	for ms := int64(1500); ms <= 20000; ms += 100 {
		if h, w := l.ItemTick(ms, p); h != 0 || w != 0 {
			t.Fatalf("tick at %d gave %d/%d", ms, h, w)
		}
	}
	if p.ItemSpent != spent {
		t.Fatalf("budget refunded: %d", p.ItemSpent)
	}
}

// The warehouse building (SetWarehouse) adds a second place in reach: near
// the base point or near the building, never the other team's.
func TestWarehouseBuildingReach(t *testing.T) {
	l := ledger(t, 0)
	l.SetWarehouse(0, Vec3{X: 100, Z: 11})
	p := &Player{ID: 1, Alive: true, X: 100, Z: 11 + 8.1, Held: 40}
	if err := l.Warehouse("a", p, 5, true, 0); !errors.Is(err, ErrRange) {
		t.Fatalf("past the building: %v", err)
	}
	p.Z = 11 + 7.9 // 18.9 m from the base point, 7.9 m from the building
	if err := l.Warehouse("b", p, 5, true, 0); err != nil || l.Stock(0) != 5 {
		t.Fatalf("by the building: %v stock %d", err, l.Stock(0))
	}
	p.Z = 0 // the base point still works
	if err := l.Warehouse("c", p, 5, true, 0); err != nil {
		t.Fatal(err)
	}
	q := &Player{ID: 2, Team: 1, Alive: true, X: 100, Z: 11}
	if err := l.Warehouse("d", q, 1, false, 0); !errors.Is(err, ErrRange) || l.AtWarehouse(1, 100, 0, 11) {
		t.Fatalf("the other team at our building: %v", err)
	}
	if !l.AtWarehouse(0, 100, 0, 18) || l.AtWarehouse(0, 100, 0, 30) || l.AtWarehouse(2, 100, 0, 0) {
		t.Fatal("AtWarehouse")
	}
}
