package combat

import "testing"

// TestHorseTakesHits (M14): a mounted rider's horse takes the damage of
// direct hits and DoT ticks; the rider's HP stays and it takes no hitstun.
// The hit that empties the horse ends the ride (EvHorseDown, Mounted off);
// damage past 0 is lost; the next hit lands on the rider.
func TestHorseTakesHits(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	d := &Actor{ID: 5, Team: 1, Kind: KindDummy, X: 50, Z: 50, MaxHP: 50000, HP: 50000}
	p := fighter(m, 1, 0, "vanguard", 50, 48)
	e.Add(d)
	e.Add(p)
	sk := m.Skills["basic_melee"]
	p.Mounted, p.HorseHP = true, 1000
	hp := p.HP
	ev, ok := e.ApplyHit(0, d, p, sk)
	if !ok || !ev.Horse || ev.Amount <= 0 || p.HP != hp || p.HorseHP != 1000-ev.Amount || p.State == Hitstun {
		t.Fatalf("mounted hit %+v: hp %d horse %d state %v", ev, p.HP, p.HorseHP, p.State)
	}
	one := ev.Amount
	dot, _ := e.ApplyDoT(500, d.ID, p, 40, "burn")
	if !dot.Horse || p.HorseHP != 1000-one-40 || p.HP != hp {
		t.Fatalf("mounted dot %+v horse %d", dot, p.HorseHP)
	}
	// the falling hit: the overflow is lost, the ride ends
	p.HorseHP = 1
	e.Tick(900) // drain earlier events
	if ev, _ = e.ApplyHit(1000, d, p, sk); !ev.Horse || p.HorseHP != 0 || p.Mounted || p.HP != hp {
		t.Fatalf("falling hit %+v: horse %d mounted %v hp %d", ev, p.HorseHP, p.Mounted, p.HP)
	}
	var downs int
	for _, x := range e.Tick(1000) {
		if x.Kind == EvHorseDown && x.Dst == p.ID && x.Src == d.ID {
			downs++
		}
	}
	if downs != 1 {
		t.Fatalf("EvHorseDown %d times", downs)
	}
	// on foot again: the rider takes the next hit (and hitstun)
	if ev, _ = e.ApplyHit(2000, d, p, sk); ev.Horse || p.HP != hp-ev.Amount || p.State != Hitstun {
		t.Fatalf("after the fall %+v hp %d state %v", ev, p.HP, p.State)
	}
	// a horse kept by a rider on foot (dismissed) never takes damage
	q := fighter(m, 2, 0, "vanguard", 52, 48)
	e.Add(q)
	q.HorseHP = 500
	hq := q.HP
	if ev, _ = e.ApplyHit(3000, d, q, sk); ev.Horse || q.HorseHP != 500 || q.HP != hq-ev.Amount {
		t.Fatalf("dismissed horse %+v", ev)
	}
}
