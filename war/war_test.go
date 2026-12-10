package war

import (
	"math"
	"sync"
	"testing"

	"ryoiki/data"
	"ryoiki/mapdata"
)

var (
	rulesOnce sync.Once
	fixRules  *data.Rules
	fixErr    error
)

func testRules(t *testing.T) *data.Rules {
	t.Helper()
	rulesOnce.Do(func() {
		var m *data.Master
		if m, fixErr = data.Load("../data/master.json", "../data/tuning.json"); fixErr != nil {
			return
		}
		// the GDD §7 calibration with master's death_damage; the M16 war
		// pace (death_cost_mul) is checked in package data
		m.Tuning.WarPace = nil
		fixRules, fixErr = m.Rules("war_5")
	})
	if fixErr != nil {
		t.Fatal(fixErr)
	}
	return fixRules
}

func fullMask() mapdata.Bitset {
	b := mapdata.NewBitset()
	for i := range b {
		b[i] = ^uint64(0)
	}
	return b
}

// synthMap is a flat stand-in for a real map: only what the war layer reads.
func synthMap(size float64, mask mapdata.Bitset, bases [2]mapdata.Vec2) *mapdata.Map {
	return &mapdata.Map{Size: size, Cell: size / mapdata.Grid, Masks: mapdata.Masks{Territory: mask}, Bases: bases}
}

var symBases = [2]mapdata.Vec2{{X: 30, Z: 30}, {X: 220, Z: 220}}

// clock drives a War with the server's tick times (nowMs = tick*1000/30).
type clock struct{ tick int64 }

func (c *clock) now() int64 { return c.tick * 1000 / 30 }

func (c *clock) step(w *War) int64 {
	c.tick++
	w.Tick(c.now(), [2]int64{})
	return c.now()
}

// until steps until cond holds (at most max ticks) and returns the time.
func (c *clock) until(t *testing.T, w *War, max int, cond func() bool) int64 {
	t.Helper()
	for i := 0; i < max; i++ {
		c.step(w)
		if cond() {
			return c.now()
		}
	}
	t.Fatalf("condition not reached in %d ticks (phase %v)", max, w.Phase)
	return 0
}

// toActive fills both teams and runs through Preparation.
func toActive(t *testing.T, w *War, c *clock) {
	t.Helper()
	w.SetPlayers(5, 5)
	c.until(t, w, 30*70, func() bool { return w.Phase == Active })
}

func TestCalibration(t *testing.T) {
	r := testRules(t)
	// Find cells inside B's base circle and cells outside both base circles,
	// then build a territory mask of exactly 400 B cells + 600 free cells:
	// B holds 40% of the mask, A holds nothing.
	probe := NewTerritory(synthMap(250, fullMask(), symBases))
	probe.SetCircle(0, 1, symBases[0].X, symBases[0].Z, r.Mode.BaseRadiusM)
	probe.SetCircle(1, 2, symBases[1].X, symBases[1].Z, r.Mode.BaseRadiusM)
	mask := mapdata.NewBitset()
	nb, nf := 0, 0
	cell := 250.0 / mapdata.Grid
	for j := 0; j < mapdata.Grid; j++ {
		for i := 0; i < mapdata.Grid; i++ {
			a, b := probe.Owner((float64(i)+0.5)*cell, (float64(j)+0.5)*cell)
			switch {
			case b && !a && nb < 400:
				mask.Set(i, j)
				nb++
			case !a && !b && nf < 600:
				mask.Set(i, j)
				nf++
			}
		}
	}
	if nb != 400 || nf != 600 {
		t.Fatalf("mask %d+%d", nb, nf)
	}
	w := NewWar(r, synthMap(250, mask, symBases))
	if a, b := w.Terr.Area(); a != 0 || math.Abs(b-0.4) > 1e-12 {
		t.Fatalf("area %v %v", a, b)
	}
	var c clock
	toActive(t, w, &c)
	start := w.StartMs
	deaths, builds := 0, 0
	for w.Phase == Active {
		now := c.step(w)
		el := now - start
		// 25 deaths and building losses of total weight 4, spread over the war
		if deaths < 25 && el >= int64(10000+deaths*20000) {
			w.AddDeath(0)
			deaths++
		}
		if builds < 4 && el >= int64(50000+builds*120000) {
			w.AddBuildingLoss(0, 1)
			builds++
		}
		if c.tick > 30*700 {
			t.Fatal("war did not end")
		}
	}
	if end := c.now(); end < start+600000 || end-start-600000 >= 34 {
		t.Fatalf("ended at +%d ms", end-start)
	}
	l := w.Lost[0]
	if l.Territory != 6000000 || l.Death != 2500000 || l.Building != 1500000 {
		t.Fatalf("losses %+v", l)
	}
	total := float64(l.Territory + l.Death + l.Building)
	if total != 10000000 || w.Gauge[0] != 0 {
		t.Fatalf("total %v gauge %v", total, w.Gauge)
	}
	for k, want := range map[int64]float64{l.Territory: 0.60, l.Death: 0.25, l.Building: 0.15} {
		if math.Abs(float64(k)/total-want) > 0.001 {
			t.Fatalf("share %v want %v", float64(k)/total, want)
		}
	}
	if w.Gauge[1] != w.Full() || w.Result != (Result{Winner: 1, Reason: ReasonGauge}) {
		t.Fatalf("gauge %v result %+v", w.Gauge, w.Result)
	}
	if DisplayUnits(w.Full()) != 10000 {
		t.Fatalf("full gauge %v display units", DisplayUnits(w.Full()))
	}
}

func TestTerritoryRoundingHalfUp(t *testing.T) {
	r := testRules(t)
	// 16 mask cells, B owns one: 125000/16 = 7812.5 -> 7813 milli per tick.
	mask := mapdata.NewBitset()
	for i := 0; i < 16; i++ {
		mask.Set(i, 0)
	}
	w := NewWar(r, synthMap(256, mask, [2]mapdata.Vec2{{X: 200, Z: 200}, {X: 0.5, Z: 0.5}}))
	var c clock
	toActive(t, w, &c) // registers the base circles again
	w.Terr.Remove(BaseID(0))
	w.Terr.Remove(BaseID(1))
	w.Terr.SetCircle(1, 7, 0.5, 0.5, 0.1) // cell (0,0) only
	if a, b, n := w.Terr.Counts(); a != 0 || b != 1 || n != 16 {
		t.Fatalf("counts %d %d %d", a, b, n)
	}
	c.until(t, w, 30*6, func() bool { return w.Gauge[0] != w.Full() })
	if got := w.Full() - w.Gauge[0]; got != 7813 || c.now()-w.StartMs < 5000 || c.now()-w.StartMs >= 5034 {
		t.Fatalf("first territory tick took %d at +%d ms", got, c.now()-w.StartMs)
	}
}

func TestBothZeroSameTickDraw(t *testing.T) {
	w := NewWar(testRules(t), synthMap(250, fullMask(), symBases))
	var c clock
	toActive(t, w, &c)
	w.Gauge = [2]int64{50000, 80000} // both below one death (100000)
	w.AddDeath(0)
	w.AddDeath(1)
	c.step(w)
	if w.Phase != Resolution || w.Gauge != [2]int64{0, 0} || w.Result != (Result{Winner: -1, Reason: ReasonBothZero}) {
		t.Fatalf("phase %v gauge %v result %+v", w.Phase, w.Gauge, w.Result)
	}
}

func TestOneZeroOtherWins(t *testing.T) {
	w := NewWar(testRules(t), synthMap(250, fullMask(), symBases))
	var c clock
	toActive(t, w, &c)
	w.Gauge[1] = 150000
	w.AddDeath(1)
	c.step(w)
	if w.Phase != Active || w.Gauge[1] != 50000 {
		t.Fatalf("after one death: %v %v", w.Phase, w.Gauge)
	}
	w.AddDeath(1)
	w.AddBuildingLoss(1, 0.5) // aggregated with the death in the same tick
	c.step(w)
	if w.Phase != Resolution || w.Gauge[1] != 0 || w.Result != (Result{Winner: 0, Reason: ReasonGauge}) {
		t.Fatalf("phase %v gauge %v result %+v", w.Phase, w.Gauge, w.Result)
	}
	if w.Lost[1].Building != 187500 {
		t.Fatalf("building loss %d", w.Lost[1].Building)
	}
}

// runToEnd removes the base circles (no territory decay) and runs out the clock.
func runToEnd(t *testing.T, w *War, c *clock, gauge [2]int64) {
	t.Helper()
	toActive(t, w, c)
	w.Terr.Remove(BaseID(0))
	w.Terr.Remove(BaseID(1))
	w.Gauge = gauge
	c.until(t, w, 30*601, func() bool { return w.Phase != Active })
	if c.now()-w.StartMs < 600000 {
		t.Fatalf("ended early at +%d", c.now()-w.StartMs)
	}
}

func TestTimeoutTieDraw(t *testing.T) {
	w := NewWar(testRules(t), synthMap(250, fullMask(), symBases))
	var c clock
	runToEnd(t, w, &c, [2]int64{w.Full(), w.Full()})
	if w.Result != (Result{Winner: -1, Reason: ReasonTimeoutTie}) {
		t.Fatalf("result %+v", w.Result)
	}
}

func TestTimeoutHigherWins(t *testing.T) {
	for _, tc := range []struct {
		g [2]int64
		w int8
	}{{[2]int64{5000000, 4999000}, 0}, {[2]int64{4999000, 5000000}, 1}} {
		w := NewWar(testRules(t), synthMap(250, fullMask(), symBases))
		var c clock
		runToEnd(t, w, &c, tc.g)
		if w.Result != (Result{Winner: tc.w, Reason: ReasonTimeout}) || w.Gauge != tc.g {
			t.Fatalf("%v: result %+v gauge %v", tc.g, w.Result, w.Gauge)
		}
	}
}

// cells counts the cells whose centres satisfy f.
func cells(tr *Territory, f func(a, b bool) bool) int {
	n := 0
	for j := 0; j < mapdata.Grid; j++ {
		for i := 0; i < mapdata.Grid; i++ {
			if f(tr.Owner(float64(i)+0.5, float64(j)+0.5)) {
				n++
			}
		}
	}
	return n
}

func TestOverlapExcluded(t *testing.T) {
	tr := NewTerritory(synthMap(256, fullMask(), symBases)) // 1 m cells
	tr.SetCircle(0, 1, 100, 100, 10)
	nA := cells(tr, func(a, b bool) bool { return a })
	a0, _ := tr.Area()
	if want := float64(nA) / 65536; a0 != want || nA < 300 || nA > 330 {
		t.Fatalf("area %v want %v (%d cells)", a0, want, nA)
	}
	tr.SetCircle(1, 2, 110, 100, 10)
	both := cells(tr, func(a, b bool) bool { return a && b })
	if a, b := tr.Owner(105, 100); !a || !b || both == 0 {
		t.Fatalf("overlap not held by both (%v %v, %d)", a, b, both)
	}
	a, b := tr.Area()
	if a != float64(nA-both)/65536 || b != float64(nA-both)/65536 {
		t.Fatalf("areas %v %v, want %v", a, b, float64(nA-both)/65536)
	}
	tr.Remove(2)
	if a, _ := tr.Area(); a != a0 {
		t.Fatalf("after remove %v want %v", a, a0)
	}
}

func TestSameTeamNoDouble(t *testing.T) {
	tr := NewTerritory(synthMap(256, fullMask(), symBases))
	tr.SetCircle(0, 1, 100, 100, 10)
	one := cells(tr, func(a, b bool) bool { return a })
	tr.SetCircle(0, 2, 105, 100, 10)
	union := cells(tr, func(a, b bool) bool { return a })
	a, b := tr.Area()
	if a != float64(union)/65536 || b != 0 || union >= 2*one || union <= one {
		t.Fatalf("area %v (union %d, one %d)", a, union, one)
	}
	// SetCircle on an existing id moves it instead of adding one
	tr.SetCircle(0, 2, 100, 100, 10)
	if a, _ := tr.Area(); a != float64(one)/65536 {
		t.Fatalf("moved circle: %v", a)
	}
}

func TestTerritoryMaskDenominator(t *testing.T) {
	mask := mapdata.NewBitset()
	for i := 0; i < 128; i++ { // left half of row 0 and row 1
		mask.Set(i, 0)
		mask.Set(i, 1)
	}
	tr := NewTerritory(synthMap(256, mask, symBases))
	tr.SetCircle(0, 1, 0, 0, 300) // covers the whole map
	a, _ := tr.Area()
	if a != 1 {
		t.Fatalf("area %v want 1 (outside-mask cells are not counted)", a)
	}
}

func TestTerritoryRows(t *testing.T) {
	tr := NewTerritory(synthMap(256, fullMask(), symBases))
	tr.SetCircle(0, 1, 100, 100, 10)
	tr.SetCircle(1, 2, 110, 100, 10)
	v0 := tr.Version()
	rows := tr.Rows()
	if len(rows) != mapdata.Grid {
		t.Fatalf("%d rows", len(rows))
	}
	for j, row := range rows {
		i := 0
		for k := 0; k+1 < len(row); k += 2 {
			v, n := row[k], row[k+1]
			if n <= 0 || (k > 0 && v == row[k-2]) {
				t.Fatalf("row %d: bad run %v", j, row)
			}
			for ; n > 0; n-- {
				a, b := tr.Owner(float64(i)+0.5, float64(j)+0.5)
				want := 0
				if a {
					want |= 1
				}
				if b {
					want |= 2
				}
				if v != want {
					t.Fatalf("cell %d,%d: %d want %d", i, j, v, want)
				}
				i++
			}
		}
		if i != mapdata.Grid {
			t.Fatalf("row %d covers %d cells", j, i)
		}
	}
	tr.SetCircle(1, 2, 110, 100, 10) // no change
	if tr.Version() != v0 {
		t.Fatal("unchanged circle bumped the version")
	}
	tr.Remove(2)
	if tr.Version() == v0 {
		t.Fatal("remove did not bump the version")
	}
}

func TestPhaseFlow(t *testing.T) {
	r := testRules(t)
	w := NewWar(r, synthMap(250, fullMask(), symBases))
	var c clock
	if w.Phase != Queue {
		t.Fatalf("start phase %v", w.Phase)
	}
	w.SetPlayers(5, 4)
	for i := 0; i < 300; i++ {
		c.step(w)
	}
	if w.Phase != Queue {
		t.Fatalf("4 players on B: %v", w.Phase)
	}
	w.SetPlayers(5, 5)
	prep := c.until(t, w, 1, func() bool { return w.Phase == Preparation })
	if w.PhaseUntilMs != prep+60000 {
		t.Fatalf("preparation until %d, started %d", w.PhaseUntilMs, prep)
	}
	// short at the deadline: called off, back to Queue with a notice
	w.SetPlayers(5, 4)
	for c.now() < prep+30000 {
		c.step(w)
	}
	if w.Phase != Preparation {
		t.Fatalf("short mid-preparation: %v", w.Phase)
	}
	q0 := c.until(t, w, 30*31, func() bool { return w.Phase != Preparation })
	if w.Phase != Queue || w.Notice != NoticeCancelled || q0 < prep+60000 || q0-prep-60000 >= 34 {
		t.Fatalf("short at deadline: %v %q at +%d", w.Phase, w.Notice, q0-prep)
	}
	// a leaver refilled before the deadline: the war starts on time
	w.SetPlayers(5, 5)
	prep = c.until(t, w, 1, func() bool { return w.Phase == Preparation })
	if w.Notice != "" {
		t.Fatalf("notice kept: %q", w.Notice)
	}
	w.SetPlayers(4, 5)
	for c.now() < prep+20000 {
		c.step(w)
	}
	if w.Phase != Preparation {
		t.Fatalf("short mid-preparation: %v", w.Phase)
	}
	w.SetPlayers(5, 5)
	act := c.until(t, w, 30*61, func() bool { return w.Phase == Active })
	if act < prep+60000 || act-prep-60000 >= 34 || w.PhaseUntilMs != act+600000 || w.StartMs != act {
		t.Fatalf("active at +%d, until %d", act-prep, w.PhaseUntilMs)
	}
	if w.Gauge != [2]int64{w.Full(), w.Full()} {
		t.Fatalf("gauges at start %v", w.Gauge)
	}
	res := c.until(t, w, 30*601, func() bool { return w.Phase != Active })
	if w.Phase != Resolution || res < act+600000 || res-act-600000 >= 34 {
		t.Fatalf("phase %v at +%d", w.Phase, res-act)
	}
	if w.PhaseUntilMs != res+15000 {
		t.Fatalf("resolution until %d", w.PhaseUntilMs)
	}
	// symmetric bases: equal decay, timeout tie
	if w.Gauge[0] != w.Gauge[1] || w.Gauge[0] == w.Full() || w.Result.Winner != -1 {
		t.Fatalf("gauge %v result %+v", w.Gauge, w.Result)
	}
	q := c.until(t, w, 30*16, func() bool { return w.Phase == Queue })
	if q < res+15000 || q-res-15000 >= 34 {
		t.Fatalf("queue at +%d", q-res)
	}
	// still 5v5: the next war starts with fresh gauges
	c.until(t, w, 1, func() bool { return w.Phase == Preparation })
	c.until(t, w, 30*61, func() bool { return w.Phase == Active })
	if w.Gauge != [2]int64{w.Full(), w.Full()} || w.Result != (Result{}) {
		t.Fatalf("second war gauge %v result %+v", w.Gauge, w.Result)
	}
}

func TestDamageOnlyInActive(t *testing.T) {
	w := NewWar(testRules(t), synthMap(250, fullMask(), symBases))
	var c clock
	w.AddDeath(0)
	w.AddBuildingLoss(1, 2)
	toActive(t, w, &c)
	c.step(w)
	if w.Gauge != [2]int64{w.Full(), w.Full()} {
		t.Fatalf("pre-war damage carried over: %v", w.Gauge)
	}
	w.AddDeath(0)
	c.step(w)
	if w.Full()-w.Gauge[0] != 100000 {
		t.Fatalf("death in Active: %v", w.Gauge)
	}
}

func TestMidJoinOnlyVacancy(t *testing.T) {
	w := NewWar(testRules(t), synthMap(250, fullMask(), symBases))
	var c clock
	toActive(t, w, &c)
	if w.TeamSize() != 5 {
		t.Fatalf("team size %d", w.TeamSize())
	}
	n := [2]int{5, 4}
	if _, ok := w.Admit(0, n); ok {
		t.Fatal("joined the full team A")
	}
	if team, ok := w.Admit(1, n); !ok || team != 1 {
		t.Fatalf("vacancy on B refused: %d %v", team, ok)
	}
	if team, ok := w.Admit(-1, n); !ok || team != 1 {
		t.Fatalf("no hint: %d %v", team, ok)
	}
	if _, ok := w.Admit(-1, [2]int{5, 5}); ok {
		t.Fatal("joined a full war")
	}
	if team, ok := w.Admit(-1, [2]int{3, 3}); !ok || team != 0 {
		t.Fatalf("tie goes to A: %d %v", team, ok)
	}
}
