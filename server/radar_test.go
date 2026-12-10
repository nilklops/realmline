package main

import (
	"math"
	"testing"
)

// radarList returns the entries of a captured radar message.
func radarList(t *testing.T, m map[string]any) []map[string]any {
	t.Helper()
	raw, ok := m["list"].([]any)
	if !ok {
		t.Fatalf("radar without a list: %v", m)
	}
	out := make([]map[string]any, len(raw))
	for i, v := range raw {
		out[i] = v.(map[string]any)
	}
	return out
}

// radarEntry is id's entry in m, or nil.
func radarEntry(t *testing.T, m map[string]any, id uint32) map[string]any {
	t.Helper()
	for _, e := range radarList(t, m) {
		if e["id"] == float64(id) {
			return e
		}
	}
	return nil
}

// stepToFull runs ticks until the next one is a full-list tick.
func stepToFull(g *Game) {
	every := radarFarEvery(g)
	for (g.tick+1)%every != 0 {
		g.step()
	}
}

func countCircles(cs []radarCircle) (inf, other int) {
	for _, c := range cs {
		if c.Infantry {
			inf++
		} else {
			other++
		}
	}
	return
}

func hasCircle(cs []radarCircle, x, z, r float64) bool {
	for _, c := range cs {
		if !c.Infantry && math.Abs(c.X-x) < 1e-9 && math.Abs(c.Z-z) < 1e-9 && math.Abs(c.R-r) < 1e-9 {
			return true
		}
	}
	return false
}

func TestRadarCircles(t *testing.T) {
	// like summonWar, with two more allies (d, e) to build with: findBuild
	// names its requests b1, b2, ... per call and the server answers a
	// repeated request name with its first answer, so one build per builder
	g, cp, s := newWarServer(t)
	a, _ := joinAs(t, s, 0, "guardian", "")
	c, _ := joinAs(t, s, 0, "vanguard", "")
	d, _ := joinAs(t, s, 0, "vanguard", "")
	e, _ := joinAs(t, s, 0, "vanguard", "")
	joinAs(t, s, 1, "vanguard", "")
	g.step()
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	toActive(t, g)
	atBase(g, a)
	place(g, d.ID, 100, 20)
	place(g, e.ID, 100, 30)
	cs := g.radarCircles(0)
	inf, other := countCircles(cs)
	if inf != 4 || other != 1 {
		t.Fatalf("circles %+v: %d infantry %d other, want 4 and 1 (base)", cs, inf, other)
	}
	for _, ci := range cs {
		if ci.Infantry && ci.R != 20 {
			t.Fatalf("infantry circle %+v, want R 20", ci)
		}
	}
	base := g.mp.Bases[0]
	if !hasCircle(cs, base.X, base.Z, 46.875) {
		t.Fatalf("no base circle R 46.875 at %v: %+v", base, cs)
	}

	tt := builtFor(t, g, cp, s, a, "territory_tower")
	ft := builtFor(t, g, cp, s, c, "frontier_tower")
	wall := builtFor(t, g, cp, s, d, "wall")
	g.ents[e.ID].econ.Held = 100
	unfinished, _, _ := findBuild(t, g, cp, s, e, "guard_tower")
	for _, x := range []*Client{d, e} { // a and c stay the radar sources
		g.RemoveClient(x)
	}
	g.step()
	if wall.Type != "wall" || g.site.Building(unfinished).Type != "guard_tower" {
		t.Fatalf("built %s and %s", wall.Type, g.site.Building(unfinished).Type)
	}
	if g.site.Building(unfinished).Done {
		t.Fatal("guard tower completed at once")
	}
	cs = g.radarCircles(0)
	if !hasCircle(cs, tt.X, tt.Z, 46.875) {
		t.Fatalf("no territory tower circle R 46.875: %+v", cs)
	}
	if !hasCircle(cs, ft.X, ft.Z, 31.25) {
		t.Fatalf("no frontier tower circle R 31.25: %+v", cs)
	}
	for _, ci := range cs {
		if !ci.Infantry && ((ci.X == wall.X && ci.Z == wall.Z) || ci.X == g.site.Building(unfinished).X && ci.Z == g.site.Building(unfinished).Z) {
			t.Fatalf("wall or unfinished tower has a circle: %+v", ci)
		}
	}
	if inf, other := countCircles(cs); inf != 2 || other != 3 {
		t.Fatalf("circles %+v: %d infantry %d other, want 2 and 3", cs, inf, other)
	}
	// the enemy team's buildings are not ours
	if _, other := countCircles(g.radarCircles(1)); other != 1 {
		t.Fatalf("team 1 circles %+v, want only its base", g.radarCircles(1))
	}

	// a dead ally gives none
	ec := g.ents[c.ID].actor
	ec.HP, ec.Dead = 0, true
	if inf, _ := countCircles(g.radarCircles(0)); inf != 1 {
		t.Fatalf("dead ally still a radar source: %+v", g.radarCircles(0))
	}
}

func TestRadarNearFar(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 100, 100)
	mate := addTestClient(t, g, 0, "vanguard", 206, 206) // ~143 m from the enemy
	en := addTestClient(t, g, 1, "vanguard", 110, 100)
	place(g, a.ID, 100, 100)
	place(g, mate.ID, 206, 206)
	cp.reset()
	steps(g, 30)
	ps := 0
	for _, m := range cp.msgs(mate.ID, "radar") {
		if m["full"] == true {
			continue
		}
		e := radarEntry(t, m, en.ID)
		if e == nil {
			t.Fatalf("partial without the enemy: %v", m)
		}
		if _, ok := e["f"]; ok {
			t.Fatalf("near entry with f: %v", e)
		}
		if _, ok := e["s"]; ok {
			t.Fatalf("infantry entry with s: %v", e)
		}
		if e["x"] != 110.0 || e["z"] != 100.0 {
			t.Fatalf("entry position %v", e)
		}
		ps++
	}
	if ps == 0 {
		t.Fatal("teammate got no partial radar list")
	}
	if n := appearances(t, cp, mate.ID, en.ID); n != 0 {
		t.Fatalf("enemy in the far teammate's snapshots %d times", n)
	}

	// only inside a building circle: far, full lists only
	g2, cp2, s, ga, gc, gb := summonWar(t)
	cp2.reset()
	tt := builtFor(t, g2, cp2, s, ga, "territory_tower")
	base := g2.mp.Bases[0]
	// allies away from the enemy, which stands 35 m from the tower on the
	// side away from the base
	dx, dz := tt.X-base.X, tt.Z-base.Z
	l := math.Hypot(dx, dz)
	dx, dz = dx/l, dz/l
	ex, ez := tt.X+dx*35, tt.Z+dz*35
	place(g2, ga.ID, base.X-dx*30, base.Z-dz*30)
	place(g2, gc.ID, base.X-dx*30+dz*3, base.Z-dz*30-dx*3)
	place(g2, gb.ID, ex, ez)
	g2.ents[gb.ID].actor.InvulnUntilMs = math.MaxInt64
	if in, near := inRadar(g2.radarCircles(0), ex, ez); !in || near {
		t.Fatalf("setup: in %v near %v", in, near)
	}
	stepToFull(g2)
	cp2.reset()
	g2.step() // the full tick
	steps(g2, int(radarFarEvery(g2))-1)
	fulls, partials := 0, 0
	for _, m := range cp2.msgs(ga.ID, "radar") {
		e := radarEntry(t, m, gb.ID)
		if m["full"] == true {
			fulls++
			if e == nil || e["f"] != true {
				t.Fatalf("full list entry %v in %v, want f:true", e, m)
			}
		} else {
			partials++
			if e != nil {
				t.Fatalf("far enemy in a partial list: %v", m)
			}
		}
	}
	if fulls != 1 || partials == 0 {
		t.Fatalf("fulls %d partials %d", fulls, partials)
	}
}

func TestRadarExcludesStealthDeadDummy(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	hid := addTestClient(t, g, 1, "infiltrator", 125, 60) // 5 m
	dead := addTestClient(t, g, 1, "vanguard", 121.5, 60)
	stealthed(g, hid)
	place(g, hid.ID, 125, 60)
	var seq uint32
	meleeKill(t, g, cp, a, dead, &seq)
	if !g.ents[dead.ID].actor.Dead {
		t.Fatal("not dead")
	}
	place(g, hid.ID, 125, 60)
	g.EnablePractice()
	for _, e := range g.order {
		if e.actor.Team != 0 && e.c == nil {
			place(g, e.id, 120, 70) // a dummy 10 m from a
		}
	}
	cp.reset()
	steps(g, 2*int(radarFarEvery(g)))
	if len(cp.msgs(a.ID, "radar")) == 0 {
		t.Fatal("no radar messages")
	}
	for _, m := range cp.msgs(a.ID, "radar") {
		for _, e := range radarList(t, m) {
			t.Fatalf("listed %v (stealthed %d, dead %d) in %v", e, hid.ID, dead.ID, m)
		}
	}
}

func TestRadarCadence(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	cp.reset()
	start := g.tick
	steps(g, 300)
	fulls, partials := 0, 0
	for _, m := range cp.msgs(a.ID, "radar") {
		if _, ok := m["list"].([]any); !ok {
			t.Fatalf("radar list missing or null: %v", m)
		}
		if m["full"] == true {
			fulls++
		} else {
			partials++
		}
	}
	// 5 Hz over 10 s = 50 message ticks; the two full ticks (every 150)
	// fall on near-due ticks and replace their partials
	want := 0
	for tk := start + 1; tk <= start+300; tk++ {
		if due(tk, 5, 30) || tk%150 == 0 {
			want++
		}
	}
	if fulls != 2 || fulls+partials != want || want != 50 {
		t.Fatalf("fulls %d partials %d, want 2 and %d in total", fulls, partials, want)
	}
}

// mentions reports whether v (decoded JSON) holds an object that names id
// together with a position: {id, x|pos} (actors, radar entries), or
// {src|dst: id, pos|to|aim} (proj, projEnd and the like).
func mentions(v any, id uint32) bool {
	switch o := v.(type) {
	case map[string]any:
		if o["id"] == float64(id) {
			if _, ok := o["x"]; ok {
				return true
			}
			if _, ok := o["pos"]; ok {
				return true
			}
		}
		if o["src"] == float64(id) || o["dst"] == float64(id) {
			for _, k := range []string{"pos", "to", "aim", "x"} {
				if _, ok := o[k]; ok {
					return true
				}
			}
		}
		for _, w := range o {
			if mentions(w, id) {
				return true
			}
		}
	case []any:
		for _, w := range o {
			if mentions(w, id) {
				return true
			}
		}
	}
	return false
}

// nearPos reports whether v (decoded JSON) holds a coordinate within r
// metres (horizontal) of (x, z): an [x, y, z] array (pos, to, vel aside),
// an object with x and z, or an aim with gx and gz.
func nearPos(v any, x, z, r float64) bool {
	near := func(px, pz any) bool {
		fx, ok1 := px.(float64)
		fz, ok2 := pz.(float64)
		return ok1 && ok2 && math.Hypot(fx-x, fz-z) <= r
	}
	switch o := v.(type) {
	case map[string]any:
		if near(o["x"], o["z"]) || near(o["gx"], o["gz"]) {
			return true
		}
		for k, w := range o {
			if k == "vel" {
				continue
			}
			if nearPos(w, x, z, r) {
				return true
			}
		}
	case []any:
		if len(o) == 3 && near(o[0], o[2]) {
			return true
		}
		for _, w := range o {
			if nearPos(w, x, z, r) {
				return true
			}
		}
	}
	return false
}

// leaks reports whether m names enemy en with a position or carries a
// coordinate within 3 m of (x, z), where en stands.
func leaks(m map[string]any, en uint32, x, z float64) bool {
	return mentions(m, en) || nearPos(m, x, z, 3)
}

func TestRadarNoLeakOutsideRadar(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 40, 125)
	b := addTestClient(t, g, 0, "vanguard", 50, 140)
	en := addTestClient(t, g, 1, "vanguard", 200, 40)
	for _, ci := range g.radarCircles(0) {
		if math.Hypot(ci.X-200, ci.Z-40) <= ci.R+150 && ci.Infantry {
			t.Fatalf("setup: source %+v within 150 m", ci)
		}
	}
	if in, _ := inRadar(g.radarCircles(0), 200, 40); in {
		t.Fatal("setup: enemy inside the radar")
	}
	cp.reset()
	// the enemy is busy: a swing and a projectile every second (its
	// cast/proj/projEnd events must not reach a or b either)
	seq := uint32(10)
	for i := 0; i < 10; i++ {
		skill := "basic_melee"
		if i%2 == 1 {
			skill = "wind_cut"
		}
		castSlot(g, en, seq, skill)
		seq += 2
		steps(g, 29)
	}
	if cp.count(en.ID, "cast") == 0 || cp.count(en.ID, "proj") == 0 {
		t.Fatalf("setup: the enemy cast %d times, %d projectiles", cp.count(en.ID, "cast"), cp.count(en.ID, "proj"))
	}
	ex, ez := g.ents[en.ID].actor.X, g.ents[en.ID].actor.Z
	for _, v := range []*Client{a, b} {
		if len(cp.msgs(v.ID, "radar")) == 0 {
			t.Fatal("no radar messages")
		}
		for _, m := range cp.msgs(v.ID, "radar") {
			if radarEntry(t, m, en.ID) != nil {
				t.Fatalf("enemy outside the radar listed: %v", m)
			}
		}
		if n := appearances(t, cp, v.ID, en.ID); n != 0 {
			t.Fatalf("enemy in snapshots %d times", n)
		}
		for _, m := range cp.json[v.ID] {
			if leaks(m, en.ID, ex, ez) {
				t.Fatalf("message carries the enemy's position: %v", m)
			}
		}
	}
}

// The 20 m infantry radar is not the 80 m ally vision: an enemy 50 m from
// an ally, in no radar circle (with a building site, so the base circle
// exists), reaches that ally's snapshots but not the team radar, and no
// message to a far teammate carries it.
func TestRadarNoLeakAllyVision(t *testing.T) {
	g, cp, _, a, c, b := summonWar(t) // a at its base
	place(g, c.ID, 120, 60)
	place(g, b.ID, 170, 60) // 50 m from c, ~154 m from a and from base 0
	g.ents[b.ID].actor.InvulnUntilMs = math.MaxInt64
	cs := g.radarCircles(0)
	if _, other := countCircles(cs); other == 0 {
		t.Fatalf("setup: no base circle %+v", cs)
	}
	if in, _ := inRadar(cs, 170, 60); in {
		t.Fatal("setup: enemy inside the radar")
	}
	if !g.observed(0, cs, 170, 60) {
		t.Fatal("setup: the enemy is not within the ally's vision")
	}
	stepToFull(g)
	cp.reset()
	steps(g, 2*int(radarFarEvery(g))+1)
	if appearances(t, cp, c.ID, b.ID) == 0 {
		t.Fatal("setup: the enemy is not in the ally's snapshots")
	}
	ex, ez := g.ents[b.ID].actor.X, g.ents[b.ID].actor.Z
	for _, v := range []*Client{a, c} {
		fulls, partials := 0, 0
		for _, m := range cp.msgs(v.ID, "radar") {
			if m["full"] == true {
				fulls++
			} else {
				partials++
			}
			if radarEntry(t, m, b.ID) != nil {
				t.Fatalf("enemy in ally vision but outside the radar listed for %d: %v", v.ID, m)
			}
		}
		if fulls < 2 || partials == 0 {
			t.Fatalf("%d: fulls %d partials %d", v.ID, fulls, partials)
		}
	}
	if n := appearances(t, cp, a.ID, b.ID); n != 0 {
		t.Fatalf("enemy in the far teammate's snapshots %d times", n)
	}
	for _, m := range cp.json[a.ID] {
		if leaks(m, b.ID, ex, ez) {
			t.Fatalf("message to the far teammate carries the enemy's position: %v", m)
		}
	}
}

func TestRadarOfflineAllyNoSource(t *testing.T) {
	g, _ := newTestGame(t)
	addTestClient(t, g, 0, "vanguard", 120, 60)
	b := addTestClient(t, g, 0, "vanguard", 120, 120)
	g.RemoveClient(b)
	steps(g, 3)
	if !g.ents[b.ID].offline {
		t.Fatal("b not offline")
	}
	if inf, _ := countCircles(g.radarCircles(0)); inf != 1 {
		t.Fatalf("offline ally gives a circle: %+v", g.radarCircles(0))
	}
	if g.observed(0, g.radarCircles(0), 120, 180) {
		t.Fatal("observed near the offline ally (60 m from it, 120 m from the online one)")
	}
	if !g.observed(0, g.radarCircles(0), 120, 130) {
		t.Fatal("not observed 70 m from the online ally")
	}
}
