package main

import (
	"testing"

	"ryoiki/combat"
)

// assistWar: a war_5 game in Active with a killer and two of its allies on
// team 0, the victim and its ally on team 1.
func assistWar(t *testing.T) (g *Game, cp *capture, a, h, c, v, w *Client) {
	t.Helper()
	g, cp = newTestGame(t)
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	a = addTestClient(t, g, 0, "vanguard", 120, 60)
	h = addTestClient(t, g, 0, "frostbinder", 115, 60)
	c = addTestClient(t, g, 0, "ranger", 110, 60)
	v = addTestClient(t, g, 1, "vanguard", 121.5, 60)
	w = addTestClient(t, g, 1, "guardian", 125, 60)
	toActive(t, g)
	return
}

func astOf(m map[string]any) []uint32 {
	var out []uint32
	if xs, ok := m["ast"].([]any); ok {
		for _, x := range xs {
			out = append(out, uint32(x.(float64)))
		}
	}
	return out
}

// TestAssistDamageAndControl: an ally who damaged the victim and one who
// chilled it within 10 s both assist a real melee kill; the killer does not
// assist its own kill; the kill message names the assisters.
func TestAssistDamageAndControl(t *testing.T) {
	g, cp, a, h, c, v, _ := assistWar(t)
	ev := g.ents[v.ID]
	ev.actor.InvulnUntilMs = 0
	now := g.nowMs
	// c hits v (damage), h chills v (control, no damage); a hits too
	g.handleEvents([]combat.Event{
		{Kind: combat.EvHit, Src: c.ID, Dst: v.ID, Amount: 40, Skill: "basic_bow"},
		{Kind: combat.EvStatusOn, Src: h.ID, Dst: v.ID, Status: "chill"},
		{Kind: combat.EvHit, Src: a.ID, Dst: v.ID, Amount: 40, Skill: "basic_melee"},
	}, now)
	var seq uint32
	meleeKill(t, g, cp, a, v, &seq)
	m := cp.last(v.ID, "kill")
	got := astOf(m)
	if len(got) != 2 || got[0] != h.ID || got[1] != c.ID {
		t.Fatalf("kill %v: want ast [%d %d]", m, h.ID, c.ID)
	}
	if g.ents[a.ID].kills != 1 || g.ents[a.ID].assists != 0 || g.ents[h.ID].assists != 1 || g.ents[c.ID].assists != 1 {
		t.Fatalf("kills %d assists a %d h %d c %d", g.ents[a.ID].kills, g.ents[a.ID].assists, g.ents[h.ID].assists, g.ents[c.ID].assists)
	}
	// the record is gone with the death: the next kill of v has no assists
	steps(g, int(g.hz)*20)
	meleeKill(t, g, cp, a, v, &seq)
	if got := astOf(cp.last(v.ID, "kill")); len(got) != 0 {
		t.Fatalf("second kill ast %v, want none", got)
	}
}

// TestAssistRules: the window, allies, non-control statuses and zero hits.
func TestAssistRules(t *testing.T) {
	g, _, a, h, c, v, w := assistWar(t)
	now := g.nowMs
	ve := g.ents[v.ID]
	g.handleEvents([]combat.Event{
		{Kind: combat.EvHit, Src: h.ID, Dst: v.ID, Amount: 30},                    // too old by the kill
		{Kind: combat.EvHit, Src: w.ID, Dst: v.ID, Amount: 30},                    // the victim's ally
		{Kind: combat.EvStatusOn, Src: c.ID, Dst: v.ID, Status: "burn"},           // not a control status
		{Kind: combat.EvHit, Src: c.ID, Dst: v.ID, Amount: 0, Skill: "basic_bow"}, // no damage
	}, now-assistWindowMs-1)
	if got := g.takeAssists(ve, a.ID, now); len(got) != 0 {
		t.Fatalf("ast %v, want none", got)
	}
	// a DoT tick counts as damage; each control status counts
	for _, st := range []string{"snare", "chill", "stun", "knockdown", "slow", "mark", "disarm"} {
		g.handleEvents([]combat.Event{{Kind: combat.EvStatusOn, Src: h.ID, Dst: v.ID, Status: st}}, now)
		if got := g.takeAssists(ve, a.ID, now+assistWindowMs); len(got) != 1 || got[0] != h.ID {
			t.Fatalf("%s: ast %v", st, got)
		}
	}
	g.handleEvents([]combat.Event{{Kind: combat.EvHit, Src: c.ID, Dst: v.ID, Amount: 12, Status: "burn"}}, now)
	if got := g.takeAssists(ve, 0, now); len(got) != 1 || got[0] != c.ID {
		t.Fatalf("DoT, no kill credit: ast %v", got)
	}
	// the killer is never its own assister
	g.handleEvents([]combat.Event{{Kind: combat.EvHit, Src: a.ID, Dst: v.ID, Amount: 50}}, now)
	if got := g.takeAssists(ve, a.ID, now); len(got) != 0 {
		t.Fatalf("killer assist %v", got)
	}
}

// TestAssistOnlyWhileActive: before Active the kill message still names the
// assisters, but no assist is counted (like the kills).
func TestAssistOnlyWhileActive(t *testing.T) {
	g, cp := newTestGame(t)
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	h := addTestClient(t, g, 0, "frostbinder", 115, 60)
	v := addTestClient(t, g, 1, "vanguard", 121.5, 60)
	g.handleEvents([]combat.Event{{Kind: combat.EvStatusOn, Src: h.ID, Dst: v.ID, Status: "snare"}}, g.nowMs)
	var seq uint32
	meleeKill(t, g, cp, a, v, &seq)
	if got := astOf(cp.last(v.ID, "kill")); len(got) != 1 || got[0] != h.ID {
		t.Fatalf("ast %v", got)
	}
	if g.ents[h.ID].assists != 0 {
		t.Fatalf("assists %d outside Active", g.ents[h.ID].assists)
	}
}
