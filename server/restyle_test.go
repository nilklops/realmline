package main

import (
	"strings"
	"testing"

	"ryoiki/combat"
)

// restyleWar: an Active war on twin_river_5 with a ranger of team A at its
// warehouse building (out of reach of the base point) and an enemy far off.
func restyleWar(t *testing.T) (g *Game, cp *capture, s *Server, a, foe *Client) {
	t.Helper()
	g, cp, s = newWarServer(t)
	a, _ = joinAs(t, s, 0, "ranger", "")
	foe, _ = joinAs(t, s, 1, "vanguard", "")
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	toActive(t, g)
	if !g.mp.HasWarehouse(0) {
		t.Fatal("twin_river_5 has no warehouse")
	}
	atShed(t, g, a.ID)
	place(g, foe.ID, 200, 125)
	cp.reset()
	return
}

// atShed puts id 1.5 m behind its team's warehouse building, more than
// warehouse_range_m from the base point.
func atShed(t *testing.T, g *Game, id uint32) {
	t.Helper()
	e := g.ents[id]
	w := g.mp.Warehouses[e.actor.Team]
	f := map[string][2]float64{"n": {0, -1}, "s": {0, 1}, "w": {-1, 0}, "e": {1, 0}}[w.Face]
	place(g, id, w.X-3*f[0], w.Z-3*f[1])
	b := g.mp.Bases[e.actor.Team]
	if d := (float64(e.body.X)-b.X)*(float64(e.body.X)-b.X) + (float64(e.body.Z)-b.Z)*(float64(e.body.Z)-b.Z); d <= float64(g.m.Config.WarehouseRangeM*g.m.Config.WarehouseRangeM) {
		t.Fatalf("the shed's front is within reach of the base point (%.1f m²)", d)
	}
}

func restyleErr(cp *capture, id uint32) string {
	if m := cp.last(id, "error"); m != nil && m["code"] == "restyle" {
		return m["msg"].(string)
	}
	return ""
}

// At the warehouse, out of combat: the style changes, HP/Pw are full for the
// new style, statuses go, the client gets loadout and everyone the player
// message; a second change waits for the cooldown.
func TestRestyleAtBase(t *testing.T) {
	g, cp, s, a, foe := restyleWar(t)
	e := g.ents[a.ID]
	e.actor.HP, e.actor.Pw = 10, 3
	g.eng.ApplyStatus(g.nowMs, e.actor, "slow", 0.5)
	if len(e.actor.Statuses) == 0 {
		t.Fatal("no status to clear")
	}
	frame(s, a, `{"t":"loadout","style":"vanguard","skills":[]}`)
	g.step()
	if why := restyleErr(cp, a.ID); why != "" || e.style != "vanguard" || e.actor.Style.ID != "vanguard" {
		t.Fatalf("refused at the warehouse: %q style %s", why, e.style)
	}
	st := g.m.Styles["vanguard"]
	if e.actor.HP != st.HP || e.actor.MaxHP != st.HP || e.actor.Pw != e.actor.MaxPw || e.actor.MaxPw <= 0 || len(e.actor.Statuses) != 0 {
		t.Fatalf("after: HP %d/%d (style %d) Pw %d/%d statuses %v", e.actor.HP, e.actor.MaxHP, st.HP, e.actor.Pw, e.actor.MaxPw, e.actor.Statuses)
	}
	if m := cp.last(a.ID, "loadout"); m == nil || m["style"] != "vanguard" || len(m["skills"].([]any)) == 0 {
		t.Fatalf("ack %v", m)
	}
	if m := cp.last(foe.ID, "player"); m == nil || m["id"] != float64(a.ID) || m["style"] != "vanguard" {
		t.Fatalf("the others see %v", m)
	}
	// cooldown: refused until restyle_cooldown_ms has passed
	frame(s, a, `{"t":"loadout","style":"ranger","skills":[]}`)
	g.step()
	if why := restyleErr(cp, a.ID); !strings.Contains(why, "続けて") || e.style != "vanguard" {
		t.Fatalf("second change at once: %q %s", why, e.style)
	}
	steps(g, int(g.m.Tuning.RestyleCooldownMs*int64(g.hz)/1000))
	atShed(t, g, a.ID)
	cp.reset()
	frame(s, a, `{"t":"loadout","style":"ranger","skills":[]}`)
	g.step()
	if why := restyleErr(cp, a.ID); why != "" || e.style != "ranger" {
		t.Fatalf("after the cooldown: %q %s", why, e.style)
	}
}

// Away from the home base, at the enemy's, dead, mounted or in summon form:
// refused, nothing changes.
func TestRestyleRefusedOutsideBase(t *testing.T) {
	g, cp, s, a, foe := restyleWar(t)
	e := g.ents[a.ID]
	try := func(what, want string) {
		t.Helper()
		cp.reset()
		frame(s, a, `{"t":"loadout","style":"vanguard","skills":[]}`)
		g.step()
		if why := restyleErr(cp, a.ID); !strings.Contains(why, want) || e.style != "ranger" {
			t.Fatalf("%s: %q, style %s", what, why, e.style)
		}
	}
	place(g, a.ID, 125, 125)
	try("mid-map", "本拠地")
	eb := g.mp.Warehouses[1]
	place(g, a.ID, eb.X, eb.Z-3.5)
	try("the enemy's warehouse", "本拠地")
	// the other side's player is refused at our base, too
	atShed(t, g, a.ID)
	place(g, foe.ID, float64(e.body.X)+1, float64(e.body.Z))
	cp.reset()
	frame(s, foe, `{"t":"loadout","style":"ranger","skills":[]}`)
	g.step()
	if why := restyleErr(cp, foe.ID); !strings.Contains(why, "本拠地") || g.ents[foe.ID].style != "vanguard" {
		t.Fatalf("enemy at our base: %q", why)
	}
	place(g, foe.ID, 200, 125)
	atShed(t, g, a.ID)
	e.body.Mounted = true
	try("mounted", "馬")
	e.body.Mounted = false
	e.summon = &summonState{}
	try("summoned", "召喚")
	e.summon = nil
	e.actor.Dead = true
	try("dead", "倒れて")
	e.actor.Dead = false
}

// Combat (enemy damage dealt or taken) blocks a change for restyle_peace_ms.
func TestRestyleRefusedInCombat(t *testing.T) {
	g, cp, s, a, foe := restyleWar(t)
	e := g.ents[a.ID]
	try := func() string {
		cp.reset()
		frame(s, a, `{"t":"loadout","style":"vanguard","skills":[]}`)
		g.step()
		return restyleErr(cp, a.ID)
	}
	// taken: an enemy hit on it
	g.noteCombat(foe.ID, a.ID, 30, g.nowMs)
	if why := try(); !strings.Contains(why, "戦闘中") || e.style != "ranger" {
		t.Fatalf("just hit: %q", why)
	}
	// an ally's heal or a hit on a teammate is no combat
	g.ents[a.ID].combatMs = 0
	g.noteCombat(a.ID, a.ID, 30, g.nowMs)
	if e.combatMs != 0 {
		t.Fatal("self damage counted")
	}
	// dealt: its hit on the enemy, through the real event path
	g.handleEvents([]combat.Event{{Kind: combat.EvHit, Src: a.ID, Dst: foe.ID, Amount: 40, AtMs: g.nowMs}}, g.nowMs)
	if why := try(); !strings.Contains(why, "戦闘中") {
		t.Fatalf("just dealt: %q", why)
	}
	steps(g, int(g.m.Tuning.RestylePeaceMs*int64(g.hz)/1000))
	atShed(t, g, a.ID)
	if why := try(); why != "" || e.style != "vanguard" {
		t.Fatalf("after %d ms of peace: %q", g.m.Tuning.RestylePeaceMs, why)
	}
}
