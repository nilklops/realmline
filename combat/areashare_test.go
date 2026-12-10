package combat

import (
	"testing"
)

// Mass war (2026-12-08 round 5): a hit over more than AreaShareCap infantry
// shares its power; up to the cap each target takes the full hit.
func TestAreaShare(t *testing.T) {
	whirl := func(n, capN int) (per int, total int) {
		m, e := newEngine(t, flatWorld())
		e.AreaShareCap = capN
		a := fighter(m, 1, 0, "vanguard", 50, 50)
		e.Add(a)
		for i := 0; i < n; i++ {
			x, z := at(50, 50, float64(i)*360/float64(n), 2.5)
			e.Add(fighter(m, uint32(10+i), 1, "vanguard", x, z))
		}
		if err := e.Cast(0, a, "whirlwind", Aim{}); err != nil {
			t.Fatal(err)
		}
		evs, _ := runTo(e, 0, 2000)
		for i := 0; i < n; i++ {
			h := hitsOn(evs, uint32(10+i), "whirlwind")
			if len(h) != 1 {
				t.Fatalf("n=%d target %d hits %d", n, i, len(h))
			}
			if i == 0 {
				per = h[0].Amount
			} else if h[0].Amount != per {
				t.Fatalf("n=%d: unequal shares %d vs %d", n, h[0].Amount, per)
			}
			total += h[0].Amount
		}
		return per, total
	}
	full, _ := whirl(3, 0)
	if p, _ := whirl(6, 6); p != full {
		t.Fatalf("6 targets at cap 6: %d each, want the full %d", p, full)
	}
	p12, t12 := whirl(12, 6)
	_, t6 := whirl(6, 6)
	if p12 >= full*6/10 || p12 < full*4/10 {
		t.Fatalf("12 targets at cap 6: %d each, want about half of %d", p12, full)
	}
	if t12 < t6 {
		t.Fatalf("a blob of 12 took %d in total, less than 6 apart (%d)", t12, t6)
	}
	if p, _ := whirl(12, 0); p != full {
		t.Fatalf("cap 0 (PvE, tests): %d each, want %d", p, full)
	}
}

func TestShareForSkipsShareSkillsAndBuildings(t *testing.T) {
	m, e := newEngine(t, flatWorld())
	e.AreaShareCap = 2
	sk := m.Skills["whirlwind"]
	inf := []*Actor{{Kind: KindInfantry}, {Kind: KindInfantry}}
	bld := &Actor{Kind: KindBuilding}
	if got := e.shareFor(sk, append(inf, bld)); got != sk {
		t.Fatalf("2 infantry + a building at cap 2 must not share")
	}
	if got := e.shareFor(sk, append(inf, &Actor{Kind: KindInfantry})); got.Power != (sk.Power*2+2)/3 {
		t.Fatalf("3 at cap 2: power %d", got.Power)
	}
	sh := *sk
	sh.Share = true
	if got := e.shareFor(&sh, append(inf, &Actor{Kind: KindInfantry})); got != &sh {
		t.Fatalf("a 頭割り skill shares by its own rule")
	}
}
