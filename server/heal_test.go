package main

import (
	"testing"

	"ryoiki/combat"
	"ryoiki/war"
)

// TestHealMessageAndCount: the healer's 癒しの光 on an ally sends a heal
// message (to the healed ally too) and counts toward the healer's healing
// while Active; the lobby's reward effort adds it to the damage.
func TestHealMessageAndCount(t *testing.T) {
	g, cp := newTestGame(t)
	h := addTestClient(t, g, 0, "mender", 120, 60)
	a := addTestClient(t, g, 0, "guardian", 126, 60)
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	w := g.lobby.war
	stepUntil(t, g, 30*80, func() bool { return w.Phase == war.Active })
	place(g, h.ID, 120, 60)
	place(g, a.ID, 126, 60)
	ea, eh := g.ents[a.ID], g.ents[h.ID]
	ea.actor.HP = 300
	eh.actor.InvulnUntilMs, ea.actor.InvulnUntilMs = 0, 0
	cp.reset()
	g.cast(eh, "mend", combat.Aim{GX: 126, GZ: 60}, g.nowMs, 1, int(slotOf(h, "mend")))
	stepUntil(t, g, 60, func() bool { return len(cp.msgs(a.ID, "heal")) > 0 })
	m := cp.msgs(a.ID, "heal")[0]
	heal := g.m.Skills["mend"].Heal
	if uint32(m["src"].(float64)) != h.ID || uint32(m["dst"].(float64)) != a.ID || m["skill"] != "mend" || int(m["amount"].(float64)) != heal {
		t.Fatalf("heal message %v", m)
	}
	if ea.actor.HP != 300+heal || eh.healed != heal || eh.effort() != eh.damage+heal {
		t.Fatalf("HP %d healed %d", ea.actor.HP, eh.healed)
	}
}
