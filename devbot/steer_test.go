package devbot

import (
	"math"
	"testing"

	"ryoiki/sim"
)

// holdRun drives d's brain through holdPlace for n ticks, the place at
// place(tick); the brain thinks every `every` ticks and a quiet tick repeats
// the last input (as brain.quiet). It returns the body's positions.
func holdRun(d *driver, n, every int, place func(k int) [2]float64) [][2]float64 {
	br := &d.b.br
	br.lodEvery = every
	face := func() float32 { return yawTo(1, 0) }
	var in sim.InputRec
	var out [][2]float64
	for k := 0; k < n; k++ {
		br.ticks++
		if k%every == 0 {
			in = sim.InputRec{}
			br.holdPlace(place(k), 1.2, face, &in)
			br.moveGuard(&in)
			br.lastAt = br.ticks
		}
		if k%every != 0 {
			br.quietIdle(&in)
		}
		sim.Step(&d.body, sim.Input{Buttons: in.Buttons, Yaw: in.Yaw}, d.b.mp.World, sim.NormalMods, d.p)
		d.sync()
		out = append(out, [2]float64{d.b.pos[0], d.b.pos[2]})
	}
	return out
}

// motion measures a track as noteBehave and noteFlow do: the reversals
// between half-second displacements of at least revMinM, and the longest
// run of half-second windows under flowSlowMps (seconds).
func motion(track [][2]float64) (revs int, longestStop float64) {
	var last [2]float64
	have := false
	run := 0
	for k := revEvery; k < len(track); k += revEvery {
		d := [2]float64{track[k][0] - track[k-revEvery][0], track[k][1] - track[k-revEvery][1]}
		l := math.Hypot(d[0], d[1])
		if l/0.5 < flowSlowMps {
			run++
			longestStop = math.Max(longestStop, float64(run)*0.5)
		} else {
			run = 0
		}
		if l < revMinM {
			continue
		}
		if have && last[0]*d[0]+last[1]*d[1] < math.Cos(2*math.Pi/3)*l*math.Hypot(last[0], last[1]) {
			revs++
		}
		last, have = d, true
	}
	return revs, longestStop
}

// At a still place the bot keeps shifting round it: never stands for long,
// stays near it, and its steps never double back (at every think rate).
func TestKeepMovingLoiters(t *testing.T) {
	for _, every := range []int{1, 2, 3, 6} {
		d := v2Bot(t, 0, 60, 125)
		at := [2]float64{62, 125}
		track := holdRun(d, 900, every, func(int) [2]float64 { return at })
		far := 0.0
		for _, p := range track[150:] { // once there
			far = math.Max(far, math.Hypot(p[0]-at[0], p[1]-at[1]))
		}
		revs, stop := motion(track[150:])
		t.Logf("every %d: farthest %.2f m, reversals %d, longest stop %.1f s", every, far, revs, stop)
		if far > 2.5 {
			t.Errorf("every %d: strayed %.1f m from its place", every, far)
		}
		if stop > 1.5 {
			t.Errorf("every %d: stood %.1f s", every, stop)
		}
		if revs > 2 {
			t.Errorf("every %d: %d reversals in 25 s", every, revs)
		}
	}
}

// A place that moves slowly (an army creeping on) is followed at its pace,
// not walked to at full speed and waited at.
func TestKeepMovingFollows(t *testing.T) {
	for _, every := range []int{1, 3, 6} {
		d := v2Bot(t, 0, 40, 125)
		const mps = 1.4 // (open ground from x 40 to 68 on the fixture map)
		place := func(k int) [2]float64 { return [2]float64{41 + mps*float64(k)/30, 125} }
		track := holdRun(d, 600, every, place)
		_, stop := motion(track[60:])
		end := track[len(track)-1]
		gap := math.Hypot(end[0]-place(len(track))[0], end[1]-place(len(track))[1])
		v := (track[len(track)-1][0] - track[300][0]) / 10
		t.Logf("every %d: speed %.2f m/s, gap %.2f m, longest stop %.1f s", every, v, gap, stop)
		if math.Abs(v-mps) > 0.4 {
			t.Errorf("every %d: walked at %.2f m/s, want the place's %.1f", every, v, mps)
		}
		if gap > 2.5 {
			t.Errorf("every %d: %.1f m behind its place", every, gap)
		}
		if stop > 1.0 {
			t.Errorf("every %d: stood %.1f s while its place moved", every, stop)
		}
	}
}
