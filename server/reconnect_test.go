package main

import (
	"testing"

	"ryoiki/sim"
)

// TestRejoinAfterDeadSessionKeepsSeat: a phone switched networks; its old
// session is still open on the server (no idle timeout yet) when the rejoin
// with the token arrives. The new session takes the seat (same character,
// team, state), the old one is closed with CloseReplaced, there is exactly
// one body, and the old session's late Leave does not take the character
// offline.
func TestRejoinAfterDeadSessionKeepsSeat(t *testing.T) {
	g, _, s := newWarServer(t)
	other, _ := joinAs(t, s, 1, "vanguard", "") // someone else on the field
	c, w := joinAs(t, s, 0, "vanguard", "")
	tok := w["token"].(string)
	g.step()
	e := g.ents[c.ID]
	act, ep := e.actor, e.econ
	act.HP = act.MaxHP - 50
	ep.Held = 4
	bodies := len(g.order)
	g.step()

	// the old session never said goodbye and was not dropped: still online
	if e.offline || e.c != c {
		t.Fatal("old session not bound before the rejoin")
	}
	c2, w2 := joinAs(t, s, 0, "vanguard", tok)
	if c2 == nil || c2.ID != c.ID || c2.Team != 0 || w2["rejoin"] != true || w2["token"] == tok {
		t.Fatalf("rejoin welcome %v", w2)
	}
	g.step()
	if g.ents[c.ID] != e || e.c != c2 || e.offline || e.actor != act || e.econ != ep {
		t.Fatal("new session not bound to the same character")
	}
	if act.HP != act.MaxHP-50 || ep.Held != 4 {
		t.Fatalf("state changed: hp %d held %d", act.HP, ep.Held)
	}
	if code, _ := c.conn.(*fakeConn).waitClosed(t); code != CloseReplaced {
		t.Fatalf("old session close code %d", code)
	}
	if len(g.order) != bodies || s.NumClients() != 2 {
		t.Fatalf("bodies %d -> %d, clients %d", bodies, len(g.order), s.NumClients())
	}
	n := 0
	for _, o := range g.order {
		if o.id == c.ID {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("%d bodies with id %d", n, c.ID)
	}

	// the old session's goroutine ends later: the character stays with c2
	s.Leave(c)
	g.step()
	if e.offline || e.c != c2 || s.NumClients() != 2 || g.ents[other.ID] == nil {
		t.Fatalf("old Leave: offline %v clients %d", e.offline, s.NumClients())
	}
	// and the new session plays
	x, z := e.body.X, e.body.Z
	c2.pushInputs([]sim.InputRec{{Seq: 1, Buttons: sim.BtnFwd}})
	g.step()
	if e.lastSeq != 1 || (e.body.X == x && e.body.Z == z) {
		t.Fatal("new session's inputs not applied")
	}
}
