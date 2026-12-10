package main

import (
	"math"
	"testing"

	"ryoiki/build"
	"ryoiki/combat"
	"ryoiki/war"
)

// bldEntry is building id's entry in the last buildings message viewer
// got, or nil (also when it got none).
func bldEntry(t *testing.T, cp *capture, viewer, id uint32) map[string]any {
	t.Helper()
	m := cp.last(viewer, "buildings")
	if m == nil {
		return nil
	}
	for _, v := range m["list"].([]any) {
		if o := v.(map[string]any); o["id"] == float64(id) {
			return o
		}
	}
	return nil
}

// freshList makes the next tick send v its building list and runs it.
func freshList(g *Game, v *Client) {
	g.ents[v.ID].bldOK = false
	g.step()
}

// requireUnseen fails unless team 0 does not observe (x, z).
func requireUnseen(t *testing.T, g *Game, x, z float64) {
	t.Helper()
	if g.observed(0, g.radarCircles(0), x, z) {
		t.Fatalf("team 0 observes (%v, %v)", x, z)
	}
}

// unfinishedFor has c place typ near its base and keeps it under
// construction.
func unfinishedFor(t *testing.T, g *Game, cp *capture, s *Server, c *Client, typ string) *build.Building {
	t.Helper()
	g.ents[c.ID].econ.Held = 100
	id, _, _ := findBuild(t, g, cp, s, c, typ)
	bl := g.site.Building(id)
	bl.DoneAtMs = g.nowMs + 1e9
	if bl.Done {
		t.Fatal("completed at once")
	}
	return bl
}

// unseenTower is a completed team-1 frontier tower (built by b) that team
// 0 (a and c at their base) does not observe.
func unseenTower(t *testing.T) (g *Game, cp *capture, s *Server, a, c, b *Client, bl *build.Building) {
	t.Helper()
	g, cp, s, a, c, b = summonWar(t)
	atBase(g, c)
	bl = builtFor(t, g, cp, s, b, "frontier_tower")
	g.step()
	requireUnseen(t, g, bl.X, bl.Z)
	return
}

func TestMemoryHidesUnseenHP(t *testing.T) {
	g, cp, _, a, c, _, bl := unseenTower(t)
	cp.reset()
	bl.Actor.HP -= 500
	steps(g, 200)
	freshList(g, a)
	if e := bldEntry(t, cp, a.ID, bl.ID); e == nil || e["done"] != true || e["hp"] != float64(bl.MaxHP) || e["maxHp"] != float64(bl.MaxHP) || e["seenAtMs"] != nil {
		t.Fatalf("unseen tower entry %v", e)
	}
	for _, v := range []*Client{a, c} {
		for _, m := range cp.msgs(v.ID, "buildings") {
			for _, o := range m["list"].([]any) {
				if e := o.(map[string]any); e["id"] == float64(bl.ID) && e["hp"] != float64(bl.MaxHP) {
					t.Fatalf("live HP leaked to %d: %v", v.ID, e)
				}
			}
		}
	}
}

func TestMemoryUpdatesWhenObserved(t *testing.T) {
	g, cp, _, a, _, _, bl := unseenTower(t)
	bl.Actor.HP -= 500
	nearBox(g, a, bl.Box, 10)
	stepUntil(t, g, 200, func() bool {
		e := bldEntry(t, cp, a.ID, bl.ID)
		return e != nil && e["hp"] == float64(bl.Actor.HP)
	})
	if e := bldEntry(t, cp, a.ID, bl.ID); e["seenAtMs"] != float64(g.nowMs) {
		t.Fatalf("observed entry %v, now %d", e, g.nowMs)
	}
	hp1, seen1 := bl.Actor.HP, g.nowMs
	atBase(g, a)
	g.step()
	requireUnseen(t, g, bl.X, bl.Z)
	bl.Actor.HP -= 500
	steps(g, 200)
	freshList(g, a)
	if e := bldEntry(t, cp, a.ID, bl.ID); e == nil || e["hp"] != float64(hp1) || e["seenAtMs"] != float64(seen1) {
		t.Fatalf("after leaving: entry %v, want hp %d seenAtMs %d (live hp %d)", e, hp1, seen1, bl.Actor.HP)
	}
}

func TestMemoryConstruction(t *testing.T) {
	g, cp, s, a, c, b := summonWar(t)
	atBase(g, c)
	bl := unfinishedFor(t, g, cp, s, b, "frontier_tower")
	requireUnseen(t, g, bl.X, bl.Z)
	freshList(g, a)
	if e := bldEntry(t, cp, a.ID, bl.ID); e != nil {
		t.Fatalf("unseen construction listed: %v", e)
	}
	nearBox(g, a, bl.Box, 10)
	g.step()
	if e := bldEntry(t, cp, a.ID, bl.ID); e == nil || e["done"] != false || e["seenAtMs"] != float64(g.nowMs) {
		t.Fatalf("observed construction %v", e)
	}
	atBase(g, a)
	steps(g, 10)
	requireUnseen(t, g, bl.X, bl.Z)
	freshList(g, a)
	if e := bldEntry(t, cp, a.ID, bl.ID); e == nil || e["done"] != false {
		t.Fatalf("remembered construction %v", e)
	}
	bl.DoneAtMs = g.nowMs
	stepUntil(t, g, 5, func() bool { return bl.Done })
	bl.Actor.HP = bl.MaxHP - 300
	g.step()
	freshList(g, a)
	if e := bldEntry(t, cp, a.ID, bl.ID); e == nil || e["done"] != true || e["hp"] != float64(bl.MaxHP) || e["seenAtMs"] != nil {
		t.Fatalf("completed unseen: %v", e)
	}
	if g.seen[0][bl.ID] != nil {
		t.Fatalf("construction memory kept: %+v", g.seen[0][bl.ID])
	}
}

func TestMemoryGhostClearedWhenSeen(t *testing.T) {
	g, cp, s, a, c, b := summonWar(t)
	atBase(g, c)
	bl := unfinishedFor(t, g, cp, s, b, "frontier_tower")
	x, z := bl.X, bl.Z
	nearBox(g, a, bl.Box, 10)
	g.step()
	atBase(g, a)
	g.step()
	requireUnseen(t, g, x, z)
	destroyBuilding(t, g, c, bl)
	steps(g, 5)
	freshList(g, a)
	if e := bldEntry(t, cp, a.ID, bl.ID); e == nil || e["done"] != false {
		t.Fatalf("ghost gone before its spot was seen: %v", e)
	}
	place(g, a.ID, x+10, z)
	g.step()
	if e := bldEntry(t, cp, a.ID, bl.ID); e != nil {
		t.Fatalf("ghost still listed with its spot in view: %v", e)
	}
	if g.seen[0][bl.ID] != nil {
		t.Fatal("ghost still remembered")
	}
}

func TestMemoryCompletedDestroyedDropsAtOnce(t *testing.T) {
	g, cp, _, a, c, _, bl := unseenTower(t)
	nearBox(g, a, bl.Box, 10)
	g.step()
	atBase(g, a)
	g.step()
	requireUnseen(t, g, bl.X, bl.Z)
	if g.seen[0][bl.ID] == nil {
		t.Fatal("tower not remembered")
	}
	cp.reset()
	destroyBuilding(t, g, c, bl)
	if m := cp.last(a.ID, "buildings"); m == nil || bldEntry(t, cp, a.ID, bl.ID) != nil {
		t.Fatalf("destroyed tower still listed / no resend: %v", m)
	}
	if g.seen[0][bl.ID] != nil {
		t.Fatal("destroyed tower still remembered")
	}
}

func TestMemoryResetOnNewWar(t *testing.T) {
	g, _, _, a, _, _, bl := unseenTower(t)
	nearBox(g, a, bl.Box, 10)
	g.step()
	if len(g.seen[0]) == 0 {
		t.Fatal("nothing remembered")
	}
	w := g.lobby.war
	stepUntil(t, g, 30*620, func() bool { return w.Phase != war.Active })
	stepUntil(t, g, 30*30, func() bool {
		return g.lobby.war.Phase == war.Queue || g.lobby.war.Phase == war.Preparation
	})
	toActive(t, g)
	if len(g.seen[0]) != 0 || len(g.seen[1]) != 0 {
		t.Fatalf("memory carried into the next war: %v %v", g.seen[0], g.seen[1])
	}
}

func TestMemoryReconnect(t *testing.T) {
	g, cp, s, a, c, b := summonWar(t)
	atBase(g, c)
	tower := builtFor(t, g, cp, s, b, "frontier_tower")
	// findBuild's request names restart per call: a second builder
	b2, _ := joinAs(t, s, 1, "vanguard", "")
	g.step()
	site := unfinishedFor(t, g, cp, s, b2, "guard_tower")
	tower.Actor.HP -= 500
	nearBox(g, a, tower.Box, 10)
	g.step()
	nearBox(g, a, site.Box, 10)
	g.step()
	atBase(g, a)
	g.step()
	requireUnseen(t, g, tower.X, tower.Z)
	requireUnseen(t, g, site.X, site.Z)
	hp1 := tower.Actor.HP
	tower.Actor.HP -= 500
	g.updateSeat(g.ents[a.ID])
	s.Leave(a)
	g.step()
	cp.reset()
	a2, w := joinAs(t, s, 0, "guardian", a.Token)
	if a2 == nil || a2.ID != a.ID || w["rejoin"] != true {
		t.Fatalf("rejoin %v", w)
	}
	g.step()
	if e := bldEntry(t, cp, a.ID, tower.ID); e == nil || e["hp"] != float64(hp1) || e["seenAtMs"] == nil {
		t.Fatalf("rejoin: tower %v, want remembered hp %d (live %d)", e, hp1, tower.Actor.HP)
	}
	if e := bldEntry(t, cp, a.ID, site.ID); e == nil || e["done"] != false {
		t.Fatalf("rejoin: remembered construction %v", e)
	}
}

func TestBuildingsResendThrottled(t *testing.T) {
	g, cp, s, a, c, _, bl := unseenTower(t)
	nearBox(g, a, bl.Box, 10)
	g.step()
	cp.reset()
	for i := 0; i < 300; i++ {
		bl.Actor.HP -= 5
		g.step()
	}
	if n := cp.count(a.ID, "buildings"); n > 2 || n == 0 {
		t.Fatalf("%d building lists in 300 ticks of hits, want 1..2", n)
	}
	cp.reset()
	g.ents[c.ID].econ.Held = 100
	id, _, _ := findBuild(t, g, cp, s, c, "wall")
	if e := bldEntry(t, cp, a.ID, id); e == nil {
		t.Fatal("new own building not sent on its tick")
	}
}

// Hits on an enemy building the team does not observe carry no amount to
// that team, so its clients cannot work out the live HP the memory hides.
// d (c), a dead teammate 30 m from the tower, is within enemy_visible_m (the old
// culling rule would send it every hit) but is no radar source, so the team
// does not observe the tower. The damage comes from a third party and then
// from d itself (an ally source no longer outvotes the unobserved building).
func TestNoHitLeakForUnseenBuilding(t *testing.T) {
	g, cp, s, a, c, b := summonWar(t)
	bl := builtFor(t, g, cp, s, b, "guard_tower")
	d := c
	dx := bl.X - float64(bl.Box.Max[0]-bl.Box.Min[0])/2 - 30
	place(g, d.ID, dx, bl.Z)
	da := g.ents[d.ID].actor
	da.HP, da.Dead = 0, true
	g.step()
	requireUnseen(t, g, bl.X, bl.Z)
	if math.Hypot(dx-bl.X, 0) > g.m.Tuning.EnemyVisibleM {
		t.Fatal("setup: d not within enemy_visible_m of the tower")
	}
	src := thirdParty(g, bl.X+float64(bl.Box.Max[0]-bl.Box.Min[0])/2+2, bl.Z)
	t.Cleanup(func() { g.eng.Remove(src.ID) })
	cp.reset()
	for i, from := range []*combat.Actor{src, src, da, da} {
		if _, ok := g.eng.ApplyHit(g.nowMs, from, bl.Actor, g.m.Skills["basic_melee"]); !ok {
			t.Fatalf("hit %d on building refused", i)
		}
		steps(g, 30)
	}
	if bl.Actor.HP >= bl.MaxHP {
		t.Fatal("the tower took no damage")
	}
	requireUnseen(t, g, bl.X, bl.Z)
	freshList(g, a)
	freshList(g, d)
	for _, v := range []*Client{a, d} {
		for _, typ := range []string{"hit", "towerShot"} {
			for _, m := range cp.msgs(v.ID, typ) {
				if m["src"] == float64(bl.ID) || m["dst"] == float64(bl.ID) || m["id"] == float64(bl.ID) {
					t.Fatalf("%s about the unseen tower reached %d: %v", typ, v.ID, m)
				}
			}
		}
		for _, m := range cp.msgs(v.ID, "buildings") {
			for _, o := range m["list"].([]any) {
				if e := o.(map[string]any); e["id"] == float64(bl.ID) && e["hp"] != float64(bl.MaxHP) {
					t.Fatalf("live HP leaked to %d: %v", v.ID, e)
				}
			}
		}
	}
	if n := cp.count(b.ID, "hit"); n < 4 { // the hits happened and were sent to those who may see them
		t.Fatalf("%d hits reached the tower's own team, want 4", n)
	}

	// once d is alive again the team observes the tower: hits flow
	da.HP, da.Dead = da.MaxHP, false
	cp.reset()
	if _, ok := g.eng.ApplyHit(g.nowMs, src, bl.Actor, g.m.Skills["basic_melee"]); !ok {
		t.Fatal("hit refused")
	}
	steps(g, 2)
	n := 0
	for _, m := range cp.msgs(d.ID, "hit") {
		if m["dst"] == float64(bl.ID) {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("observing teammate got %d hits on the tower, want 1", n)
	}
}

// thirdParty is a combat actor of neither team at (x, z): a damage source
// that is no team's radar source.
func thirdParty(g *Game, x, z float64) *combat.Actor {
	a := &combat.Actor{ID: dummyIDBase - 77, Team: 2, X: x, Z: z, Y: float64(g.mp.World.HeightAt(float32(x), float32(z)))}
	g.eng.Add(a)
	return a
}
