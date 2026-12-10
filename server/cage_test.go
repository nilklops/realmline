package main

import (
	"testing"

	"ryoiki/combat"
)

// TestCageHitsBreaksAndExpiresInAWar (Review Focus 4): the neutral cage
// pillars in a real war — the boxes and both teams' building lists carry
// them, a hit on one reaches both teams, and at the end the enemy inside
// is slowed while an ally inside is not.
func TestCageHitsBreaksAndExpiresInAWar(t *testing.T) {
	g, cp := newTestGame(t)
	s := NewServer(ServerConfig{Version: g.m.Version, Map: "twin_river_5", Mode: "war_5", Game: g, DevCrafted: true})
	a, w := joinRaw(t, s, &fakeConn{}, `{"t":"join","name":"p","style":"pyromancer","team":0,"loadout":["basic_magic","focus","frostfire_cage"],"version":"`+g.m.Version+`"}`)
	if a == nil {
		t.Fatalf("pyromancer with the cage refused: %v", w)
	}
	b, _ := joinAs(t, s, 1, "vanguard", "")
	c, _ := joinAs(t, s, 0, "vanguard", "")
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	toActive(t, g)
	props := len(g.mp.World.Boxes)
	cg := g.m.Crafting.Cage

	const cx, cz = 50.0, 125.0 // flat open ground east of base A
	place(g, a.ID, cx, cz-10)
	place(g, b.ID, cx-1, cz)
	place(g, c.ID, cx+1, cz)
	ea, eb, ec := g.ents[a.ID], g.ents[b.ID], g.ents[c.ID]
	cp.reset()
	g.cast(ea, "frostfire_cage", combat.Aim{GX: cx, GZ: cz}, g.nowMs, 1, int(slotOf(a, "frostfire_cage")))
	if m := cp.last(a.ID, "castFail"); m != nil {
		t.Fatalf("cast failed: %v", m)
	}
	cast := g.nowMs
	stepUntil(t, g, 30*2, func() bool { return len(g.site.Buildings()) > 0 })

	// boxes and both teams' building lists carry the 8 pillars
	if len(g.mp.World.Boxes) != props+cg.Pillars {
		t.Fatalf("world boxes %d, want %d", len(g.mp.World.Boxes), props+cg.Pillars)
	}
	g.step()
	var pillar uint32
	for _, cl := range []*Client{a, b, c} {
		bx := cp.last(cl.ID, "boxes")
		if bx == nil || len(decodeBoxes(t, g, bx)) != props+cg.Pillars {
			t.Fatalf("client %d boxes: %v", cl.ID, bx)
		}
		l := cp.last(cl.ID, "buildings")
		if l == nil {
			t.Fatalf("client %d got no building list", cl.ID)
		}
		n := 0
		for _, v := range l["list"].([]any) {
			o := v.(map[string]any)
			if o["type"] == cg.PillarType && o["team"] == float64(combat.TeamNeutral) && o["done"] == true && o["hp"] == float64(cg.PillarHP) {
				n++
				pillar = uint32(o["id"].(float64))
			}
		}
		if n != cg.Pillars {
			t.Fatalf("client %d lists %d pillars: %v", cl.ID, n, l)
		}
	}

	// the enemy hits a pillar: the hit reaches both teams
	cp.reset()
	if _, ok := g.eng.ApplyHit(g.nowMs, eb.actor, g.eng.Actor(pillar), g.m.Skills["basic_melee"]); !ok {
		t.Fatal("enemy hit on a pillar refused")
	}
	g.step()
	for _, cl := range []*Client{a, b} {
		got := false
		for _, m := range cp.msgs(cl.ID, "hit") {
			got = got || (m["dst"] == float64(pillar) && m["src"] == float64(b.ID))
		}
		if !got {
			t.Fatalf("client %d missed the hit on the pillar", cl.ID)
		}
	}

	// a broken pillar: no war loss, the gap shows in the boxes
	lost := g.lobby.war.Lost
	steps(g, 10) // past the pillar's damage overlap window
	if _, ok := g.eng.ApplyTowerHit(g.nowMs, ea.actor, g.eng.Actor(pillar), 1<<20); !ok {
		t.Fatal("ally hit on a pillar refused")
	}
	g.step()
	g.step()
	if g.site.Building(pillar) != nil || g.lobby.war.Lost != lost || len(g.mp.World.Boxes) != props+cg.Pillars-1 {
		t.Fatalf("broken pillar: standing %v lost %+v -> %+v boxes %d", g.site.Building(pillar) != nil, lost, g.lobby.war.Lost, len(g.mp.World.Boxes))
	}

	// the cage runs out: boxes back to the props, the enemy inside is slowed
	cp.reset()
	stepUntil(t, g, 30*5, func() bool { return len(g.site.Buildings()) == 0 })
	if g.nowMs < cast+int64(g.m.Skills["frostfire_cage"].StartupMs)+int64(cg.DurationMs) {
		t.Fatalf("cage gone at %d ms, cast at %d", g.nowMs, cast)
	}
	g.step()
	if bx := cp.last(a.ID, "boxes"); bx == nil || !sameBoxes(decodeBoxes(t, g, bx), g.mp.World.Boxes) || len(g.mp.World.Boxes) != props {
		t.Fatalf("boxes after the cage: %d, want %d", len(g.mp.World.Boxes), props)
	}
	if l := cp.last(b.ID, "buildings"); l == nil || len(l["list"].([]any)) != 0 {
		t.Fatalf("enemy building list after the cage: %v", l)
	}
	if st := eb.actor.Status(cg.EndStatus, g.nowMs); st == nil || st.Magnitude != cg.EndMagnitude {
		t.Fatalf("enemy inside: %s %+v", cg.EndStatus, st)
	}
	if ec.actor.Status(cg.EndStatus, g.nowMs) != nil || ea.actor.Status(cg.EndStatus, g.nowMs) != nil {
		t.Fatal("an ally got the cage's end slow")
	}
	// the -dev-stats counters (balance runs): the crafted cast, the cage
	// raised with its pillars and run out
	if cs := g.devSnapshot().Crafted; cs.Casts["frostfire_cage"] != 1 || cs.Cages != 1 || cs.Pillars != cg.Pillars || cs.CagesExpired != 1 {
		t.Fatalf("dev stats crafted: %+v", cs)
	}
}
