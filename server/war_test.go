package main

import (
	"bytes"
	"fmt"
	"math"
	"sort"
	"testing"
	"time"

	"ryoiki/combat"
	"ryoiki/netframe"
	"ryoiki/sim"
	"ryoiki/war"
)

// --- helpers ---------------------------------------------------------------

// newWarServer is a game behind a Server (real admission, tokens, frames).
func newWarServer(t *testing.T) (*Game, *capture, *Server) {
	g, cp := newTestGame(t)
	s := NewServer(ServerConfig{Version: g.m.Version, Map: "twin_river_5", Mode: "war_5", Game: g})
	return g, cp, s
}

// joinAs joins through Server.Join (team -1 = no preference). On success
// it returns the welcome message; on refusal the error message.
func joinAs(t *testing.T, s *Server, team int, style, token string) (*Client, map[string]any) {
	t.Helper()
	tm, tk := "", ""
	if team >= 0 {
		tm = fmt.Sprintf(`,"team":%d`, team)
	}
	if token != "" {
		tk = `,"token":"` + token + `"`
	}
	var st bytes.Buffer
	c := s.Join(&fakeConn{}, &st, []byte(`{"t":"join","name":"p","style":"`+style+`","loadout":[],"version":"`+s.cfg.Version+`"`+tm+tk+`}`))
	if c == nil {
		return nil, readJSON(t, &st)
	}
	t.Cleanup(c.Stop)
	if err := c.q.Drain(&st); err != nil {
		t.Fatal(err)
	}
	return c, readJSON(t, &st)
}

func frame(s *Server, c *Client, js string) { s.handleFrame(c, netframe.FrJSON, []byte(js)) }

func (cp *capture) last(id uint32, typ string) map[string]any {
	ms := cp.msgs(id, typ)
	if len(ms) == 0 {
		return nil
	}
	return ms[len(ms)-1]
}

// steps runs n ticks.
func steps(g *Game, n int) {
	for i := 0; i < n; i++ {
		g.step()
	}
}

func toActive(t *testing.T, g *Game) {
	t.Helper()
	stepUntil(t, g, 30*62, func() bool { return g.lobby.war.Phase == war.Active })
}

// decodeBoxes turns a captured boxes message back into sim.Boxes (float32
// from the JSON double, as the browser does with Math.fround).
func decodeBoxes(t *testing.T, g *Game, m map[string]any) []sim.Box {
	t.Helper()
	var out []sim.Box
	// keep (M11): the recipient keeps its first keep boxes, the map's props
	if k, ok := m["keep"].(float64); ok && k > 0 {
		if int(k) != len(g.mp.Props) {
			t.Fatalf("boxes keep %v, the map has %d props", k, len(g.mp.Props))
		}
		out = append(out, g.mp.BoxesWith(nil)[:int(k)]...)
	}
	for _, v := range m["boxes"].([]any) {
		o := v.(map[string]any)
		var b sim.Box
		mn, mx := o["min"].([]any), o["max"].([]any)
		for k := 0; k < 3; k++ {
			lo, hi := mn[k].(float64), mx[k].(float64)
			b.Min[k], b.Max[k] = float32(lo), float32(hi)
			if float64(b.Min[k]) != lo || float64(b.Max[k]) != hi {
				t.Fatalf("box coordinate %v/%v is not a float32 value", lo, hi)
			}
		}
		b.ID = uint32(o["id"].(float64))
		out = append(out, b)
	}
	return out
}

func sameBoxes(a, b []sim.Box) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// findBuild has client c try `typ` at candidate points around its own base
// (teleported onto each point, so it stands inside the footprint) through
// build messages until one is accepted; it returns the building ID.
func findBuild(t *testing.T, g *Game, cp *capture, s *Server, c *Client, typ string) (uint32, float64, float64) {
	t.Helper()
	base := g.mp.Bases[c.Team]
	k := 0
	for r := 8.0; r <= 28; r += 2.5 {
		for a := 0; a < 16; a++ {
			ang := float64(a) * math.Pi / 8
			x, z := base.X+r*math.Cos(ang), base.Z+r*math.Sin(ang)
			place(g, c.ID, x, z)
			k++
			req := fmt.Sprintf("b%d", k)
			frame(s, c, fmt.Sprintf(`{"t":"build","req":%q,"type":%q,"x":%v,"z":%v,"rot":0}`, req, typ, x, z))
			g.step()
			for _, m := range cp.msgs(c.ID, "reqResult") {
				if m["req"] == req && m["ok"] == true {
					return uint32(m["id"].(float64)), x, z
				}
			}
		}
	}
	t.Fatal("no build spot found")
	return 0, 0, 0
}

// --- brief tests -------------------------------------------------------------

// TestDisconnectMidCast: a disconnect does not remove the character, so a
// hit scheduled during the caster's startup still lands, and a victim who
// disconnects during an enemy's startup is still hit (Review Focus 2).
func TestDisconnectMidCast(t *testing.T) {
	for _, leaver := range []string{"caster", "victim"} {
		t.Run(leaver, func(t *testing.T) {
			g, _ := newTestGame(t)
			a := addTestClient(t, g, 0, "vanguard", 120, 60)
			b := addTestClient(t, g, 1, "vanguard", 121.5, 60)
			ea, eb := g.ents[a.ID], g.ents[b.ID]
			ea.actor.InvulnUntilMs, eb.actor.InvulnUntilMs = 0, 0
			a.pushInputs([]sim.InputRec{{Seq: 1, Buttons: sim.BtnCast, Yaw: float32(math.Atan2(-1, 0)), Slot: slotOf(a, "basic_melee")}})
			g.step()
			if ea.actor.State != combat.Startup {
				t.Fatalf("not in startup: %v", ea.actor.State)
			}
			if leaver == "caster" {
				g.RemoveClient(a)
			} else {
				g.RemoveClient(b)
			}
			hp := eb.actor.HP
			steps(g, 15) // startup 200 ms + active
			if eb.actor.HP >= hp {
				t.Fatalf("scheduled hit lost after the %s disconnected (hp %d)", leaver, eb.actor.HP)
			}
			e := ea
			if leaver == "victim" {
				e = eb
			}
			if !e.offline || g.eng.Actor(e.id) == nil || g.ents[e.id] != e {
				t.Fatal("character removed on disconnect")
			}
		})
	}
}

// TestReconnectSameState: 60 s after a disconnect the token brings the
// player back to the same character: HP, Pw, crystals, item budget and
// position unchanged; a wrong token is an ordinary join.
func TestReconnectSameState(t *testing.T) {
	g, cp, s := newWarServer(t)
	c, w := joinAs(t, s, 0, "vanguard", "")
	tok, _ := w["token"].(string)
	if len(tok) != 32 || w["rejoin"] != nil {
		t.Fatalf("welcome %v", w)
	}
	g.step()
	e := g.ents[c.ID]
	place(g, c.ID, 120, 60)
	act, ep := e.actor, e.econ
	hp := act.MaxHP - 123
	act.HP, act.Pw = hp, act.MaxPw // Pw full: natural regen cannot change it
	ep.Held, ep.ItemSpent = 7, 5
	body := e.body
	g.step()
	s.Leave(c)
	g.step()
	if !e.offline || s.NumClients() != 0 {
		t.Fatalf("offline %v clients %d", e.offline, s.NumClients())
	}
	steps(g, 30*60)
	// a wrong token: a new character
	c2, w2 := joinAs(t, s, 0, "vanguard", "0123456789abcdef0123456789abcdef")
	if c2 == nil || c2.ID == c.ID || w2["rejoin"] != nil {
		t.Fatalf("wrong token: %v", w2)
	}
	// the right token (asking for the other team): the same character
	cp.reset()
	c3, w3 := joinAs(t, s, 1, "ranger", tok)
	tok3, _ := w3["token"].(string)
	if c3 == nil || c3.ID != c.ID || c3.Team != 0 || w3["rejoin"] != true || w3["team"] != float64(0) || w3["style"] != "vanguard" || len(tok3) != 32 || tok3 == tok {
		t.Fatalf("rejoin welcome %v", w3)
	}
	g.step()
	if g.ents[c.ID] != e || e.c != c3 || e.offline || e.actor != act || e.econ != ep {
		t.Fatal("not bound to the same character")
	}
	if act.HP != hp || act.Pw != act.MaxPw || ep.Held != 7 || ep.ItemSpent != 5 {
		t.Fatalf("state changed: hp %d pw %d/%d held %d spent %d", act.HP, act.Pw, act.MaxPw, ep.Held, ep.ItemSpent)
	}
	if e.body.X != body.X || e.body.Y != body.Y || e.body.Z != body.Z {
		t.Fatalf("moved: %v,%v,%v -> %v,%v,%v", body.X, body.Y, body.Z, e.body.X, e.body.Y, e.body.Z)
	}
	if m := cp.last(c.ID, "econ"); m == nil || m["held"] != float64(7) || m["budget"] != float64(g.rules.ItemBudget-5) {
		t.Fatalf("econ on rejoin %v", m)
	}
	for _, typ := range []string{"war", "territory", "boxes", "buildings", "player", "nodes"} {
		if cp.count(c.ID, typ) == 0 {
			t.Fatalf("no %s on rejoin", typ)
		}
	}
	if !sameBoxes(decodeBoxes(t, g, cp.last(c.ID, "boxes")), g.mp.World.Boxes) {
		t.Fatal("boxes on rejoin differ from World.Boxes")
	}
	// the new session numbers its inputs from 1
	c3.pushInputs([]sim.InputRec{{Seq: 1, Buttons: sim.BtnFwd}})
	g.step()
	if e.lastSeq != 1 || (e.body.X == body.X && e.body.Z == body.Z) {
		t.Fatal("rejoined session's inputs not applied")
	}
	// the old token is dead after the rotation: an ordinary join
	if c5, w5 := joinAs(t, s, 0, "vanguard", tok); c5 == nil || c5.ID == c.ID || w5["rejoin"] != nil {
		t.Fatalf("old token reused: %v", w5)
	}
	// the current token while online takes the character over
	c4, w4 := joinAs(t, s, -1, "vanguard", tok3)
	if c4 == nil || c4.ID != c.ID || w4["rejoin"] != true || w4["token"] == tok3 {
		t.Fatalf("takeover %v", w4)
	}
	g.step()
	if e.c != c4 {
		t.Fatal("takeover not bound")
	}
	if code, _ := c3.conn.(*fakeConn).waitClosed(t); code != CloseReplaced {
		t.Fatalf("replaced session close code %d", code)
	}
	s.Leave(c3) // the replaced session ends: the character stays bound to c4
	g.step()
	if e.offline || e.c != c4 || s.NumClients() != 3 {
		t.Fatalf("replaced session's leave: offline %v clients %d", e.offline, s.NumClients())
	}
}

// TestReserveExpiry: 91 s after a disconnect the character is gone, its
// crystals vanished and its team has one vacancy; at 89 s it still held
// the slot.
func TestReserveExpiry(t *testing.T) {
	g, _, s := newWarServer(t)
	var cs [2][]*Client
	for i := 0; i < 5; i++ {
		for team := 0; team < 2; team++ {
			c, w := joinAs(t, s, team, "vanguard", "")
			if c == nil {
				t.Fatalf("join refused: %v", w)
			}
			cs[team] = append(cs[team], c)
		}
	}
	toActive(t, g)
	lv := cs[1][0]
	e := g.ents[lv.ID]
	ep := e.econ
	ep.Held = 9
	s.Leave(lv)
	g.step()
	t0 := e.discAtMs
	stepUntil(t, g, 30*90, func() bool { return g.nowMs >= t0+89000 })
	if g.ents[lv.ID] != e || ep.Held != 9 {
		t.Fatal("character gone before the reserve ended")
	}
	if c, m := joinAs(t, s, 1, "vanguard", ""); c != nil || m["code"] != "full" {
		t.Fatalf("reserved slot given away: %v", m)
	}
	stepUntil(t, g, 30*3, func() bool { return g.nowMs >= t0+91000 })
	if g.ents[lv.ID] != nil || g.eng.Actor(lv.ID) != nil || ep.Held != 0 {
		t.Fatalf("after 91 s: entity %v actor %v held %d", g.ents[lv.ID] != nil, g.eng.Actor(lv.ID) != nil, ep.Held)
	}
	if hc := g.headCount(); hc != [2]int{5, 4} {
		t.Fatalf("head count %v", hc)
	}
	// the expired token is an ordinary join, but on its old side (team lock)
	c, m := joinAs(t, s, 0, "vanguard", lv.Token)
	if c == nil || c.ID == lv.ID || c.Team != 1 || m["rejoin"] != nil {
		t.Fatalf("expired token join: %v", m)
	}
	if c, m := joinAs(t, s, -1, "vanguard", ""); c != nil || m["code"] != "full" {
		t.Fatalf("vacancy counted twice: %v", m)
	}
}

// TestLoadoutOnlyInPrep: loadout in Active -> error{code:"phase"}; an
// invalid loadout in Preparation -> error{code:"loadout"}; a valid one in
// Preparation is applied.
func TestLoadoutOnlyInPrep(t *testing.T) {
	g, cp, s := newWarServer(t)
	c, _ := joinAs(t, s, 0, "vanguard", "")
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	stepUntil(t, g, 3, func() bool { return g.lobby.war.Phase == war.Preparation })
	frame(s, c, `{"t":"loadout","style":"infiltrator","skills":["fire_bolt"]}`)
	g.step()
	if m := cp.last(c.ID, "error"); m == nil || m["code"] != "loadout" {
		t.Fatalf("invalid in preparation: %v", m)
	}
	frame(s, c, `{"t":"loadout","style":"ranger","skills":[]}`)
	g.step()
	if g.ents[c.ID].style != "ranger" {
		t.Fatal("valid loadout in preparation not applied")
	}
	toActive(t, g)
	cp.reset()
	place(g, c.ID, 120, 60) // away from the home base: a war's change is a restyle there only (restyle_test.go)
	frame(s, c, `{"t":"loadout","style":"vanguard","skills":[]}`)
	g.step()
	if m := cp.last(c.ID, "error"); m == nil || m["code"] != "restyle" || g.ents[c.ID].style != "ranger" {
		t.Fatalf("active: %v", m)
	}
	// a rejoin's welcome carries the changed style
	s.Leave(c)
	g.step()
	c2, w := joinAs(t, s, -1, "vanguard", c.Token)
	if c2 == nil || w["style"] != "ranger" {
		t.Fatalf("rejoin style %v", w)
	}
}

// TestDeathFeedsGauge: an Active death costs the victim's side 100 gauge
// and gives the killer kill_crystal_gain (3); the victim loses up to 3.
func TestDeathFeedsGauge(t *testing.T) {
	g, cp := newTestGame(t)
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	b := addTestClient(t, g, 1, "vanguard", 121.5, 60)
	ea, eb := g.ents[a.ID], g.ents[b.ID]
	var seq uint32
	// outside Active a kill moves no crystals and counts no kill
	ea.econ.Held, eb.econ.Held = 4, 2
	meleeKill(t, g, cp, a, b, &seq)
	if ea.econ.Held != 4 || eb.econ.Held != 2 || ea.kills != 0 {
		t.Fatalf("queue kill: held %d/%d kills %d", ea.econ.Held, eb.econ.Held, ea.kills)
	}
	toActive(t, g)
	w := g.lobby.war
	ea.econ.Held, eb.econ.Held = 4, 2
	meleeKill(t, g, cp, a, b, &seq)
	if w.Gauge[1] != w.Full()-g.rules.DeathDmgMilli || w.Gauge[0] != w.Full() || g.rules.DeathDmgMilli != 90000 { // 100 x war_pace death_cost_mul 0.9 (M16)
		t.Fatalf("gauge %v", w.Gauge)
	}
	if ea.econ.Held != 4+g.m.Config.KillCrystalGain || eb.econ.Held != 0 || ea.kills != 1 || eb.deaths != 1 {
		t.Fatalf("held %d/%d kills %d deaths %d", ea.econ.Held, eb.econ.Held, ea.kills, eb.deaths)
	}
	g.step()
	if m := cp.last(a.ID, "econ"); m == nil || m["held"] != float64(7) {
		t.Fatalf("killer econ %v", m)
	}
}

// --- carried-over obligations -------------------------------------------------

// TestEventCulling: cast/hit/status/proj/move events about enemies farther
// than enemy_visible_m are not sent; own and ally events always are.
func TestEventCulling(t *testing.T) {
	g, cp := newTestGame(t)
	g.EnablePractice() // no war phases in the way
	v := addTestClient(t, g, 0, "ranger", 40, 40)
	far := addTestClient(t, g, 1, "vanguard", 40, 140)   // enemy 100 m away
	far2 := addTestClient(t, g, 1, "vanguard", 42, 141)  // its neighbour
	near := addTestClient(t, g, 1, "vanguard", 40, 100)  // enemy 60 m away
	ally := addTestClient(t, g, 0, "vanguard", 200, 200) // ally far away
	if g.m.Tuning.EnemyVisibleM != 80 {
		t.Fatalf("enemy_visible_m %v", g.m.Tuning.EnemyVisibleM)
	}
	cp.reset()
	for _, c := range []*Client{far, near, ally} {
		c.pushInputs([]sim.InputRec{{Seq: 1, Buttons: sim.BtnCast, Slot: slotOf(c, "basic_melee")}})
	}
	g.step()
	got := map[uint32]bool{}
	for _, m := range cp.msgs(v.ID, "cast") {
		got[uint32(m["id"].(float64))] = true
	}
	if got[far.ID] || !got[near.ID] || !got[ally.ID] {
		t.Fatalf("casts seen %v (far %d near %d ally %d)", got, far.ID, near.ID, ally.ID)
	}
	if cp.count(far2.ID, "cast") < 2 { // the far pair sees its own side's cast and the near one
		t.Fatalf("far enemy got %d casts", cp.count(far2.ID, "cast"))
	}
	// hits/status/proj/move between two far enemies: not sent; one
	// involving the viewer or an ally: sent
	cp.reset()
	now := g.nowMs
	g.handleEvents([]combat.Event{
		{Kind: combat.EvHit, Src: far.ID, Dst: far2.ID, Amount: 1},
		{Kind: combat.EvStatusOn, Src: far.ID, Dst: far2.ID, Status: "slow"},
		{Kind: combat.EvProjSpawn, Src: far.ID, Proj: 9, Skill: "basic_bow", Pos: [3]float64{40, 10, 140}},
		{Kind: combat.EvProjEnd, Src: far.ID, Proj: 9, Pos: [3]float64{40, 10, 145}},
		{Kind: combat.EvMove, Src: far2.ID, Skill: "leap_strike", Pos: [3]float64{42, 10, 141}},
		{Kind: combat.EvHit, Src: far.ID, Dst: ally.ID, Amount: 1},
		{Kind: combat.EvHit, Src: near.ID, Dst: v.ID, Amount: 1},
	}, now)
	g.flush()
	if n := cp.count(v.ID, "status") + cp.count(v.ID, "proj") + cp.count(v.ID, "projEnd") + cp.count(v.ID, "move"); n != 0 {
		t.Fatalf("far enemy events leaked: %d", n)
	}
	hits := cp.msgs(v.ID, "hit")
	if len(hits) != 2 || hits[0]["dst"] != float64(ally.ID) || hits[1]["dst"] != float64(v.ID) {
		t.Fatalf("hits seen %v", hits)
	}
	if cp.count(far2.ID, "status")+cp.count(far2.ID, "move") != 2 || cp.count(far2.ID, "hit") < 1 {
		t.Fatal("events about one's own side culled")
	}
	// hits by far2's side on players it cannot see (the far ally, the
	// viewer 101 m away, both outside its radar) name no target to it
	for _, m := range cp.msgs(far2.ID, "hit") {
		if d := m["dst"]; d == float64(ally.ID) || d == float64(v.ID) {
			t.Fatalf("far enemy learnt a hit on an unseen player: %v", m)
		}
	}
}

// TestEconGlue: mining needs crouching at a node (crystals and the econ
// message follow), an accepted hit interrupts it, an offline character
// does not mine; the war start resets crystals, budget and nodes.
func TestEconGlue(t *testing.T) {
	g, cp := newTestGame(t)
	n := g.mp.Crystals[0]
	a := addTestClient(t, g, 0, "vanguard", n.X+1, n.Z)
	e := g.ents[a.ID]
	seq := uint32(0)
	crouch := func(ticks int) {
		for i := 0; i < ticks; i++ {
			seq++
			a.pushInputs([]sim.InputRec{{Seq: seq, Buttons: sim.BtnCrouch}})
			g.step()
		}
	}
	need := g.rules.MiningMs(0)
	crouch(need*30/1000 + 3)
	if e.econ.Held != 1 || g.ledger.NodeLeft(n.ID) != n.Reserve-1 {
		t.Fatalf("held %d node %d", e.econ.Held, g.ledger.NodeLeft(n.ID))
	}
	if m := cp.last(a.ID, "econ"); m == nil || m["held"] != float64(1) || m["budget"] != float64(g.rules.ItemBudget) {
		t.Fatalf("econ %v", m)
	}
	// an accepted hit resets the progress
	crouch(30)
	if e.econ.MineMs < 900 {
		t.Fatalf("progress %d", e.econ.MineMs)
	}
	en := addTestClient(t, g, 1, "vanguard", n.X+2, n.Z)
	e.actor.InvulnUntilMs = 0
	if _, ok := g.eng.ApplyHit(g.nowMs, g.ents[en.ID].actor, e.actor, g.m.Skills["basic_melee"]); !ok {
		t.Fatal("hit refused")
	}
	seq++
	a.pushInputs([]sim.InputRec{{Seq: seq, Buttons: sim.BtnCrouch}})
	g.step()
	if e.econ.MineMs != 0 {
		t.Fatalf("hit did not interrupt: %d", e.econ.MineMs)
	}
	g.remove(g.ents[en.ID])
	// standing up stops it
	crouch(30)
	seq++
	a.pushInputs([]sim.InputRec{{Seq: seq}})
	g.step()
	if e.econ.Mining || e.econ.MineMs != 0 {
		t.Fatal("standing did not stop mining")
	}
	// offline: no mining (the body is stepped with empty inputs, so it
	// stands up; the econ view also never crouches while offline)
	crouch(5)
	held := e.econ.Held
	g.RemoveClient(a)
	steps(g, 30*8)
	if e.body.Crouch || e.econ.Held != held || e.econ.Mining || e.econ.Moving {
		t.Fatalf("offline mining: crouch %v held %d->%d moving %v", e.body.Crouch, held, e.econ.Held, e.econ.Moving)
	}
	// war start: crystals 0, full budget, nodes refilled
	b := addTestClient(t, g, 0, "vanguard", 40, 40)
	eb := g.ents[b.ID]
	eb.econ.Held, eb.econ.ItemSpent = 12, 20
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	toActive(t, g)
	if eb.econ.Held != g.rules.Mode.InitialCrystals || eb.econ.ItemSpent != 0 || g.ledger.NodeLeft(n.ID) != n.Reserve || e.econ.Held != 0 {
		t.Fatalf("war start: held %d spent %d node %d", eb.econ.Held, eb.econ.ItemSpent, g.ledger.NodeLeft(n.ID))
	}
	g.step()
	if m := cp.last(b.ID, "econ"); m["held"] != float64(0) || m["budget"] != float64(g.rules.ItemBudget) {
		t.Fatalf("econ after start %v", m)
	}
}

// TestDoTKeepsMining: a DoT tick (an EvHit carrying a Status) does not
// interrupt mining; a direct hit does (GDD §4.1 被弾 = direct hits).
func TestDoTKeepsMining(t *testing.T) {
	g, _ := newTestGame(t)
	n := g.mp.Crystals[0]
	a := addTestClient(t, g, 0, "vanguard", n.X+1, n.Z)
	e := g.ents[a.ID]
	en := addTestClient(t, g, 1, "vanguard", n.X+2, n.Z)
	seq := uint32(0)
	crouch := func(ticks int) {
		for i := 0; i < ticks; i++ {
			seq++
			a.pushInputs([]sim.InputRec{{Seq: seq, Buttons: sim.BtnCrouch}})
			g.step()
		}
	}
	crouch(15)
	before := e.econ.MineMs
	if !e.econ.Mining || before == 0 {
		t.Fatalf("not mining: %v %d", e.econ.Mining, before)
	}
	hp := e.actor.HP
	if _, ok := g.eng.ApplyDoT(g.nowMs, en.ID, e.actor, 5, "burn"); !ok {
		t.Fatal("dot refused")
	}
	crouch(1)
	if e.actor.HP >= hp {
		t.Fatalf("dot did no damage: %d -> %d", hp, e.actor.HP)
	}
	if !e.econ.Mining || e.econ.MineMs <= before {
		t.Fatalf("DoT tick interrupted mining: %v %d -> %d", e.econ.Mining, before, e.econ.MineMs)
	}
	e.actor.InvulnUntilMs = 0
	if _, ok := g.eng.ApplyHit(g.nowMs, g.ents[en.ID].actor, e.actor, g.m.Skills["basic_melee"]); !ok {
		t.Fatal("hit refused")
	}
	crouch(1)
	if e.econ.MineMs != 0 {
		t.Fatalf("direct hit did not interrupt: %d", e.econ.MineMs)
	}
}

// TestItemGlue: item{seq,id} heals (capped), stiffens for
// item_use_recovery_ms (no cast, no movement, mirrored in snapshot
// modFlags), is refused while stiff or busy, and a repeated seq is ignored.
func TestItemGlue(t *testing.T) {
	g, cp, s := newWarServer(t)
	c, _ := joinAs(t, s, 0, "vanguard", "")
	g.step()
	place(g, c.ID, 120, 60)
	e := g.ents[c.ID]
	a := e.actor
	a.HP = 100
	frame(s, c, `{"t":"item","seq":1,"id":"meal"}`)
	g.step()
	r := cp.last(c.ID, "itemResult")
	lock := g.nowMs + int64(g.m.Config.ItemUseRecoveryMS)
	if r == nil || r["ok"] != true || a.HP != 250 || r["lockUntilMs"] != float64(lock) {
		t.Fatalf("item %v hp %d", r, a.HP)
	}
	if ss := g.selfState(e); ss.ModFlags&(sim.ModRooted|sim.ModNoStep) != sim.ModRooted|sim.ModNoStep {
		t.Fatalf("snapshot modFlags %b during stiffness", ss.ModFlags)
	}
	x, z := e.body.X, e.body.Z
	c.pushInputs([]sim.InputRec{{Seq: 1, Buttons: sim.BtnFwd | sim.BtnCast | sim.BtnStepL, Slot: slotOf(c, "basic_melee")}})
	frame(s, c, `{"t":"item","seq":2,"id":"bread"}`)
	frame(s, c, `{"t":"item","seq":1,"id":"bread"}`) // repeated seq: ignored
	g.step()
	if f := cp.last(c.ID, "castFail"); f == nil || f["reason"] != "item_lock" || a.State != combat.Idle {
		t.Fatalf("cast during stiffness: %v state %v", f, a.State)
	}
	if e.body.X != x || e.body.Z != z || e.body.Stepping() {
		t.Fatal("moved during stiffness")
	}
	rs := cp.msgs(c.ID, "itemResult")
	if len(rs) != 2 || rs[1]["seq"] != float64(2) || rs[1]["code"] != "stiff" {
		t.Fatalf("item results %v", rs)
	}
	steps(g, 20)
	if ss := g.selfState(e); ss.ModFlags&sim.ModRooted != 0 {
		t.Fatal("still rooted after the stiffness")
	}
	// busy (casting)
	c.pushInputs([]sim.InputRec{{Seq: 2}, {Seq: 3, Buttons: sim.BtnCast, Slot: slotOf(c, "basic_melee")}})
	g.step()
	g.step()
	frame(s, c, `{"t":"item","seq":3,"id":"bread"}`)
	g.step()
	if !a.State.Attacking() && a.State != combat.Idle {
		t.Fatalf("state %v", a.State)
	}
	if r := cp.last(c.ID, "itemResult"); r["seq"] != float64(3) || r["code"] != "busy" {
		t.Fatalf("busy item %v", r)
	}
	steps(g, 30)
	// capped at max HP; budget in the econ message
	a.HP = a.MaxHP - 10
	frame(s, c, `{"t":"item","seq":4,"id":"bread"}`)
	g.step()
	if a.HP != a.MaxHP {
		t.Fatalf("hp %d/%d", a.HP, a.MaxHP)
	}
	if m := cp.last(c.ID, "econ"); m["budget"] != float64(g.rules.ItemBudget-5-2) {
		t.Fatalf("budget %v", m)
	}
	// a Pw regen ticks into combat
	steps(g, 20)
	a.Pw = 0
	frame(s, c, `{"t":"item","seq":5,"id":"pw_potion"}`)
	g.step()
	steps(g, 46) // first tick 1500 ms after use
	if a.Pw < 20 {
		t.Fatalf("pw regen %d", a.Pw)
	}
}

// TestTradeAndWarehouse: the receiver is notified once per offer (a
// replayed trade request does not notify again), accept moves crystals,
// a replayed accept changes nothing; warehouse deposits show in econ.
func TestTradeAndWarehouse(t *testing.T) {
	g, cp, s := newWarServer(t)
	a, _ := joinAs(t, s, 0, "vanguard", "")
	b, _ := joinAs(t, s, 0, "vanguard", "")
	g.step()
	place(g, a.ID, 120, 60)
	place(g, b.ID, 122, 60)
	ea, eb := g.ents[a.ID], g.ents[b.ID]
	ea.econ.Held = 10
	tr := fmt.Sprintf(`{"t":"trade","req":"t1","to":%d,"n":4}`, b.ID)
	frame(s, a, tr)
	g.step()
	frame(s, a, tr)
	g.step()
	if n := len(cp.msgs(b.ID, "tradeOffer")); n != 1 {
		t.Fatalf("receiver notified %d times", n)
	}
	if o := cp.last(b.ID, "tradeOffer"); o["from"] != float64(a.ID) || o["n"] != float64(4) || o["req"] != "t1" {
		t.Fatalf("offer %v", o)
	}
	if rs := cp.msgs(a.ID, "reqResult"); len(rs) != 2 || rs[0]["ok"] != true || rs[1]["ok"] != true {
		t.Fatalf("sender results %v", rs)
	}
	frame(s, b, `{"t":"tradeAccept","req":"t1"}`)
	g.step()
	frame(s, b, fmt.Sprintf(`{"t":"tradeAccept","req":"t1","from":%d}`, a.ID))
	g.step()
	if ea.econ.Held != 6 || eb.econ.Held != 4 {
		t.Fatalf("held %d/%d", ea.econ.Held, eb.econ.Held)
	}
	if ans := cp.msgs(a.ID, "tradeAnswer"); len(ans) != 1 || ans[0]["ok"] != true {
		t.Fatalf("answers %v", ans)
	}
	if m := cp.last(b.ID, "econ"); m["held"] != float64(4) {
		t.Fatalf("receiver econ %v", m)
	}
	// warehouse at the own base; the team stock shows in both players' econ
	base := g.mp.Bases[0]
	place(g, a.ID, base.X+2, base.Z)
	frame(s, a, `{"t":"warehouse","req":"w1","n":3,"deposit":true}`)
	g.step()
	if ea.econ.Held != 3 || g.ledger.Stock(0) != 3 || cp.last(b.ID, "econ")["warehouse"] != float64(3) {
		t.Fatalf("warehouse: held %d stock %d", ea.econ.Held, g.ledger.Stock(0))
	}
	// out of range
	place(g, a.ID, 120, 60)
	frame(s, a, `{"t":"warehouse","req":"w2","n":1,"deposit":true}`)
	g.step()
	if r := cp.last(a.ID, "reqResult"); r["req"] != "w2" || r["code"] != "range" {
		t.Fatalf("remote warehouse %v", r)
	}
}

// TestBuildGlue: boxes on join equal World.Boxes; a build request pays,
// the building list follows, completion pushes the builder out of the box
// (EvDisplaced applied to the sim body) and the boxes message equals
// World.Boxes again; killing the building is no player death and gives no
// kill crystals.
func TestBuildGlue(t *testing.T) {
	g, cp, s := newWarServer(t)
	a, _ := joinAs(t, s, 0, "vanguard", "")
	b, _ := joinAs(t, s, 1, "vanguard", "")
	g.step()
	bx := cp.last(a.ID, "boxes")
	if bx == nil || !sameBoxes(decodeBoxes(t, g, bx), g.mp.World.Boxes) || len(g.mp.World.Boxes) == 0 {
		t.Fatal("boxes on join differ from World.Boxes")
	}
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	// before Active: building refused, nothing paid
	ea, eb := g.ents[a.ID], g.ents[b.ID]
	ea.econ.Held = 10
	frame(s, a, `{"t":"build","req":"early","type":"wall","x":1,"z":1,"rot":0}`)
	g.step()
	if r := cp.last(a.ID, "reqResult"); r["code"] != "phase" || ea.econ.Held != 10 {
		t.Fatalf("early build %v", r)
	}
	toActive(t, g)
	ea.econ.Held = 10
	id, _, _ := findBuild(t, g, cp, s, a, "territory_tower")
	bl := g.site.Building(id)
	if ea.econ.Held != 0 || bl == nil || bl.Done {
		t.Fatalf("held %d building %+v", ea.econ.Held, bl)
	}
	if l := cp.last(a.ID, "buildings"); l == nil || len(l["list"].([]any)) != 1 {
		t.Fatalf("own buildings %v", l)
	}
	// the far enemy does not learn of the construction
	if l := cp.last(b.ID, "buildings"); l == nil || len(l["list"].([]any)) != 0 {
		t.Fatalf("far enemy sees the construction: %v", l)
	}
	areaA, _ := g.lobby.war.Terr.Area()
	cp.reset()
	stepUntil(t, g, 30*16, func() bool { return bl.Done })
	if l := cp.last(b.ID, "buildings"); l == nil || len(l["list"].([]any)) != 1 {
		t.Fatalf("completed building not revealed: %v", l)
	}
	bx = cp.last(b.ID, "boxes")
	if bx == nil || !sameBoxes(decodeBoxes(t, g, bx), g.mp.World.Boxes) || len(g.mp.World.Boxes) != len(g.mp.Props)+1 {
		t.Fatal("boxes after completion differ from World.Boxes")
	}
	box := bl.Box
	r := float32(g.m.Tuning.CapsuleRadius)
	if ea.body.X > box.Min[0]-r && ea.body.X < box.Max[0]+r && ea.body.Z > box.Min[2]-r && ea.body.Z < box.Max[2]+r && ea.body.Y < box.Max[1] {
		t.Fatalf("builder left inside the box: %v,%v", ea.body.X, ea.body.Z)
	}
	if float64(ea.body.X) != ea.actor.X || float64(ea.body.Z) != ea.actor.Z {
		t.Fatal("body and actor disagree after displacement")
	}
	if a2, _ := g.lobby.war.Terr.Area(); a2 <= areaA {
		t.Fatalf("territory %v -> %v", areaA, a2)
	}
	// the enemy destroys it: building loss, no player death, no kill crystals
	w := g.lobby.war
	held := eb.econ.Held
	bl.Actor.HP = 1
	if _, ok := g.eng.ApplyHit(g.nowMs, eb.actor, bl.Actor, g.m.Skills["basic_melee"]); !ok {
		t.Fatal("hit on building refused")
	}
	cp.reset()
	g.step()
	g.step()
	if g.site.Building(id) != nil || w.Lost[0].Death != 0 || w.Lost[0].Building == 0 || eb.econ.Held != held || eb.kills != 0 {
		t.Fatalf("destroyed: lost %+v held %d kills %d", w.Lost[0], eb.econ.Held, eb.kills)
	}
	if l := cp.last(a.ID, "buildings"); l == nil || len(l["list"].([]any)) != 0 {
		t.Fatalf("buildings after destruction %v", l)
	}
	if bx := cp.last(a.ID, "boxes"); bx == nil || !sameBoxes(decodeBoxes(t, g, bx), g.mp.World.Boxes) || len(g.mp.World.Boxes) != len(g.mp.Props) {
		t.Fatal("boxes after destruction differ")
	}
}

// TestTeamLock: from Preparation on, a join asking for the larger side is
// refused (in Queue it may fill either side); teams never change.
func TestTeamLock(t *testing.T) {
	g, _, s := newWarServer(t)
	for _, team := range []int{0, 0, 1} {
		if c, _ := joinAs(t, s, team, "vanguard", ""); c == nil {
			t.Fatal("join refused")
		}
	}
	if c, _ := joinAs(t, s, 0, "vanguard", ""); c == nil || c.Team != 0 {
		t.Fatal("queue: larger side refused")
	}
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	stepUntil(t, g, 3, func() bool { return g.lobby.war.Phase == war.Preparation })
	g.step()
	if c, m := joinAs(t, s, 0, "vanguard", ""); c != nil || m["code"] != "full" {
		t.Fatalf("preparation: joined the larger side %v", m)
	}
	if c, _ := joinAs(t, s, 1, "vanguard", ""); c == nil || c.Team != 1 {
		t.Fatal("smaller side refused")
	}
	if c, _ := joinAs(t, s, -1, "vanguard", ""); c == nil || c.Team != 1 {
		t.Fatal("no preference did not go to the smaller side")
	}
}

// --- the whole war ---------------------------------------------------------------

// TestFullWarHeadless: ten scripted fake clients through Server.Join:
// Queue -> Preparation -> Active; a team-A player mines 10 crystals and
// builds a territory tower, after which B's gauge falls faster than A's;
// deaths cost 100 each; at the time limit every client gets the result,
// whose winner follows the gauges. The 660 s of game time run as fast as
// the ticks go; tick p95 is logged.
func TestFullWarHeadless(t *testing.T) {
	g, cp, s := newWarServer(t)
	g.sendDgram = func(*Client, []byte) {}
	var cs [2][]*Client
	for i := 0; i < 5; i++ {
		for team := 0; team < 2; team++ {
			c, w := joinAs(t, s, team, "vanguard", "")
			if c == nil {
				t.Fatalf("join %v", w)
			}
			cs[team] = append(cs[team], c)
		}
	}
	all := append(append([]*Client{}, cs[0]...), cs[1]...)
	w := g.lobby.war
	var durs []time.Duration
	tick := func() {
		t0 := time.Now()
		g.step()
		durs = append(durs, time.Since(t0))
	}
	until := func(max int, cond func() bool) {
		t.Helper()
		for i := 0; i < max; i++ {
			tick()
			if cond() {
				return
			}
		}
		t.Fatalf("not reached in %d ticks (phase %v)", max, w.Phase)
	}
	until(3, func() bool { return w.Phase == war.Preparation })
	until(30*61, func() bool { return w.Phase == war.Active })
	for _, c := range all {
		if m := cp.last(c.ID, "war"); m["phase"] != "active" {
			t.Fatalf("client %d: %v", c.ID, m)
		}
	}
	// territory damage per 5 s tick before any tower: equal (bases only)
	terrStep := func() [2]int64 {
		l0 := [2]int64{w.Lost[0].Territory, w.Lost[1].Territory}
		next := w.StartMs + ((g.nowMs-w.StartMs)/5000+1)*5000
		until(30*6, func() bool { return g.nowMs >= next })
		return [2]int64{w.Lost[0].Territory - l0[0], w.Lost[1].Territory - l0[1]}
	}
	before := terrStep()
	if before[0] != before[1] || before[0] <= 0 {
		t.Fatalf("base-only territory damage %v", before)
	}
	// A1 mines at the node nearest to base A until it holds 10 crystals
	miner := cs[0][0]
	em := g.ents[miner.ID]
	base := g.mp.Bases[0]
	node := g.mp.Crystals[0]
	for _, n := range g.mp.Crystals {
		if math.Hypot(n.X-base.X, n.Z-base.Z) < math.Hypot(node.X-base.X, node.Z-base.Z) {
			node = n
		}
	}
	place(g, miner.ID, node.X+1, node.Z)
	seq := uint32(0)
	cost, _ := g.rules.Building("territory_tower")
	until(30*60, func() bool {
		seq++
		miner.pushInputs([]sim.InputRec{{Seq: seq, Buttons: sim.BtnCrouch}})
		return em.econ.Held >= cost.Cost
	})
	seq++
	miner.pushInputs([]sim.InputRec{{Seq: seq}}) // stand up
	tick()
	id, _, _ := findBuild(t, g, cp, s, miner, "territory_tower")
	bl := g.site.Building(id)
	until(30*16, func() bool { return bl.Done })
	for _, c := range all {
		if l := cp.last(c.ID, "buildings"); l == nil || len(l["list"].([]any)) != 1 || l["list"].([]any)[0].(map[string]any)["done"] != true {
			t.Fatalf("client %d buildings %v", c.ID, l)
		}
	}
	after := terrStep()
	if after[1] <= before[1] || after[1] <= after[0] || after[0] != before[0] {
		t.Fatalf("territory damage before %v after %v", before, after)
	}
	// deaths: two kills each way, 100 gauge each
	var aseq, bseq uint32 = 1000, 1000
	g0 := w.Lost
	meleeKill(t, g, cp, cs[0][1], cs[1][1], &aseq)
	meleeKill(t, g, cp, cs[0][2], cs[1][2], &aseq)
	meleeKill(t, g, cp, cs[1][3], cs[0][3], &bseq)
	if w.Lost[1].Death-g0[1].Death != 2*g.rules.DeathDmgMilli || w.Lost[0].Death-g0[0].Death != g.rules.DeathDmgMilli {
		t.Fatalf("death losses %+v -> %+v", g0, w.Lost)
	}
	// fast-forward to the time limit
	until(30*620, func() bool { return w.Phase == war.Resolution })
	want := int8(-1)
	switch {
	case w.Gauge[0] > w.Gauge[1]:
		want = 0
	case w.Gauge[1] > w.Gauge[0]:
		want = 1
	}
	if w.Gauge[0] == 0 || w.Gauge[1] == 0 {
		t.Fatalf("a gauge hit 0: %v", w.Gauge)
	}
	for _, c := range all {
		m := cp.last(c.ID, "war")
		res, _ := m["result"].(map[string]any)
		if m["phase"] != "resolution" || res == nil || res["winner"] != float64(want) {
			t.Fatalf("client %d result %v (gauges %v)", c.ID, m, w.Gauge)
		}
		if (want >= 0 && res["reason"] != war.ReasonTimeout) || (want < 0 && res["reason"] != war.ReasonTimeoutTie) {
			t.Fatalf("reason %v", res["reason"])
		}
		st := res["stats"].([]any)
		if len(st) != 10 {
			t.Fatalf("stats %v", st)
		}
		for _, x := range st {
			l := x.(map[string]any)
			wantB, minM := 0.0, 0.0
			if l["id"] == float64(miner.ID) {
				wantB, minM = 1, float64(cost.Cost)
			}
			if l["builds"] != wantB || l["mined"].(float64) < minM || (minM == 0 && l["mined"] != 0.0) {
				t.Fatalf("stat line %v (miner %d)", l, miner.ID)
			}
		}
	}
	if want != 0 {
		t.Fatalf("A (tower, fewer deaths) should win: gauges %v", w.Gauge)
	}
	sort.Slice(durs, func(i, j int) bool { return durs[i] < durs[j] })
	t.Logf("%d ticks: p50 %v p95 %v max %v (race %v); gauges %v lost %+v", len(durs), durs[len(durs)/2], durs[len(durs)*95/100], durs[len(durs)-1], raceEnabled, w.Gauge, w.Lost)
}

// --- fix round 1 ------------------------------------------------------------

// TestOfflineBodyStepped: an offline character is stepped with empty
// inputs: a mid-air disconnect lands, a step in progress ends, and the
// econ view is not Moving once it rests.
func TestOfflineBodyStepped(t *testing.T) {
	g, _ := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	b := addTestClient(t, g, 0, "vanguard", 130, 60)
	ea, eb := g.ents[a.ID], g.ents[b.ID]
	ground := ea.body.Y
	ea.body.Y += 5
	ea.body.OnGround = false
	g.syncActor(ea)
	b.pushInputs([]sim.InputRec{{Seq: 1, Buttons: sim.BtnStepL}})
	g.step()
	if !eb.body.Stepping() {
		t.Fatal("b not stepping")
	}
	g.RemoveClient(a)
	g.RemoveClient(b)
	steps(g, 45)
	if !ea.offline || !ea.body.OnGround || ea.body.Y != ground || ea.actor.Y != float64(ground) {
		t.Fatalf("airborne disconnect: onGround %v y %v (ground %v)", ea.body.OnGround, ea.body.Y, ground)
	}
	if eb.body.Stepping() || eb.actor.State == combat.Step {
		t.Fatal("step never ended while offline")
	}
	if ea.econ.Moving || eb.econ.Moving {
		t.Fatal("resting offline players reported Moving")
	}
}

// TestConcurrentRejoin: two joins with the same token at once: exactly one
// gets the character (the token rotates on the first), the other is an
// ordinary join.
func TestConcurrentRejoin(t *testing.T) {
	g, _, s := newWarServer(t)
	c, w := joinAs(t, s, 0, "vanguard", "")
	tok := w["token"].(string)
	g.step()
	s.Leave(c)
	g.step()
	type res struct {
		c *Client
	}
	out := make(chan res, 2)
	for i := 0; i < 2; i++ {
		go func() {
			var st bytes.Buffer
			cl := s.Join(&fakeConn{}, &st, []byte(`{"t":"join","name":"p","style":"vanguard","loadout":[],"version":"`+s.cfg.Version+`","token":"`+tok+`"}`))
			out <- res{cl}
		}()
	}
	r1, r2 := <-out, <-out
	for _, r := range []res{r1, r2} {
		if r.c == nil {
			t.Fatal("a join was refused")
		}
		t.Cleanup(r.c.Stop)
	}
	n := 0
	for _, r := range []res{r1, r2} {
		if r.c.ID == c.ID {
			n++
		}
	}
	if n != 1 || r1.c.Token == r2.c.Token || r1.c.Token == tok || r2.c.Token == tok {
		t.Fatalf("%d rejoins, tokens %q %q", n, r1.c.Token, r2.c.Token)
	}
	g.step()
	if e := g.ents[c.ID]; e.offline || (e.c != r1.c && e.c != r2.c) {
		t.Fatal("character not bound")
	}
}

// TestClaimedSeatNotExpired: a seat claimed by a rejoin whose binding has
// not run yet survives its reserve deadline and is bound afterwards.
func TestClaimedSeatNotExpired(t *testing.T) {
	g, _, s := newWarServer(t)
	c, w := joinAs(t, s, 0, "vanguard", "")
	tok := w["token"].(string)
	g.step()
	e := g.ents[c.ID]
	s.Leave(c)
	g.step()
	stepUntil(t, g, 30*91, func() bool { return g.nowMs+40 >= e.discAtMs+g.reserveMs })
	c2 := NewClient(&fakeConn{}, "p")
	t.Cleanup(c2.Stop)
	if !g.claimSeat(tok, c2) { // Server.rejoin's claim, before its AddClient
		t.Fatal("claim refused")
	}
	steps(g, 3) // past the deadline
	if g.ents[c.ID] != e || g.eng.Actor(c.ID) == nil {
		t.Fatal("claimed seat expired")
	}
	g.AddClient(c2)
	g.step()
	if e.c != c2 || e.offline {
		t.Fatal("claimed seat not bound")
	}
}

// TestTradeDeclineAndBusy: a decline without a matching offer answers no
// one; a real one answers once; a rejoin gets its pending offers again and
// can accept without `from`; requests over the per-tick cap and from a
// replaced session are answered "busy".
func TestTradeDeclineAndBusy(t *testing.T) {
	g, cp, s := newWarServer(t)
	a, _ := joinAs(t, s, 0, "vanguard", "")
	b, wb := joinAs(t, s, 0, "vanguard", "")
	en, _ := joinAs(t, s, 1, "vanguard", "")
	g.step()
	place(g, a.ID, 120, 60)
	place(g, b.ID, 122, 60)
	g.ents[a.ID].econ.Held = 10
	frame(s, en, fmt.Sprintf(`{"t":"tradeDecline","req":"x","from":%d}`, a.ID))
	g.step()
	if n := len(cp.msgs(a.ID, "tradeAnswer")); n != 0 {
		t.Fatalf("forged decline answered %d", n)
	}
	frame(s, a, fmt.Sprintf(`{"t":"trade","req":"d1","to":%d,"n":2}`, b.ID))
	g.step()
	frame(s, b, `{"t":"tradeDecline","req":"d1"}`)
	g.step()
	frame(s, b, `{"t":"tradeDecline","req":"d1"}`)
	g.step()
	if ans := cp.msgs(a.ID, "tradeAnswer"); len(ans) != 1 || ans[0]["code"] != "declined" {
		t.Fatalf("decline answers %v", ans)
	}
	// a pending offer survives b's reconnect and is shown again
	frame(s, a, fmt.Sprintf(`{"t":"trade","req":"t2","to":%d,"n":3}`, b.ID))
	g.step()
	s.Leave(b)
	g.step()
	cp.reset()
	b2, _ := joinAs(t, s, -1, "vanguard", wb["token"].(string))
	g.step()
	if o := cp.last(b.ID, "tradeOffer"); b2.ID != b.ID || o == nil || o["req"] != "t2" || o["from"] != float64(a.ID) {
		t.Fatalf("offer after rejoin %v", o)
	}
	frame(s, b2, `{"t":"tradeAccept","req":"t2"}`)
	g.step()
	if g.ents[b.ID].econ.Held != 3 {
		t.Fatalf("accept after rejoin: held %d", g.ents[b.ID].econ.Held)
	}
	// the replaced session's request: busy
	cp.reset()
	frame(s, b, `{"t":"warehouse","req":"old","n":1,"deposit":true}`)
	g.step()
	if r := cp.last(b.ID, "reqResult"); r == nil || r["req"] != "old" || r["code"] != "busy" {
		t.Fatalf("stale session request %v", r)
	}
	// over the per-tick cap: answered busy right away on the client's queue
	cap := g.m.Tuning.RequestsPerTickMax
	for i := 1; i <= cap+1; i++ {
		frame(s, a, fmt.Sprintf(`{"t":"item","seq":%d,"id":"bread"}`, 100+i))
	}
	var buf bytes.Buffer
	if err := a.q.Drain(&buf); err != nil {
		t.Fatal(err)
	}
	var busy map[string]any
	for buf.Len() > 0 {
		if m := readJSON(t, &buf); m["t"] == "itemResult" {
			busy = m
		}
	}
	if busy == nil || busy["seq"] != float64(100+cap+1) || busy["code"] != "busy" {
		t.Fatalf("over-cap reply %v", busy)
	}
	g.mu.Lock()
	n := len(g.reqs)
	g.mu.Unlock()
	if n != cap {
		t.Fatalf("%d queued", n)
	}
}

// --- stealth ends on logistics actions ----------------------------------------

// stealthWar is an Active war with a stealthed infiltrator on team 0 (and a
// plain team-0 vanguard), both at the given points.
func stealthWar(t *testing.T) (g *Game, cp *capture, s *Server, e, b *Client) {
	t.Helper()
	g, cp, s = newWarServer(t)
	e, _ = joinAs(t, s, 0, "infiltrator", "")
	b, _ = joinAs(t, s, 0, "vanguard", "")
	g.step()
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	toActive(t, g)
	return
}

func isStealthed(g *Game, c *Client) bool {
	return g.ents[c.ID].actor.Status("stealth", g.nowMs) != nil
}

func TestStealthBreaksOnBuild(t *testing.T) {
	g, cp, s, e, _ := stealthWar(t)
	ee := g.ents[e.ID]
	// rejected (no crystals): stealth stays
	ee.econ.Held = 0
	base := g.mp.Bases[e.Team]
	place(g, e.ID, base.X+8, base.Z)
	stealthed(g, e)
	frame(s, e, fmt.Sprintf(`{"t":"build","req":"nope","type":"wall","x":%v,"z":%v,"rot":0}`, base.X+8, base.Z))
	g.step()
	if r := cp.last(e.ID, "reqResult"); r == nil || r["req"] != "nope" || r["ok"] == true {
		t.Fatalf("build should be rejected: %v", r)
	}
	if !isStealthed(g, e) {
		t.Fatal("rejected build broke stealth")
	}
	// accepted: stealth ends
	ee.econ.Held = 10
	stealthed(g, e)
	findBuild(t, g, cp, s, e, "territory_tower")
	if isStealthed(g, e) {
		t.Fatal("accepted build kept stealth")
	}
}

func TestStealthBreaksOnMiningStart(t *testing.T) {
	g, _, _, e, _ := stealthWar(t)
	n := g.mp.Crystals[0]
	place(g, e.ID, n.X+1, n.Z)
	stealthed(g, e)
	ee := g.ents[e.ID]
	seq := uint32(1000)
	for i := 0; i < 60 && !ee.econ.Mining; i++ {
		if !isStealthed(g, e) {
			t.Fatal("stealth ended before mining started")
		}
		seq++
		e.pushInputs([]sim.InputRec{{Seq: seq, Buttons: sim.BtnCrouch}})
		g.step()
	}
	if !ee.econ.Mining {
		t.Fatal("mining never started")
	}
	if isStealthed(g, e) {
		t.Fatal("mining start kept stealth")
	}
}

func TestStealthBreaksOnTrade(t *testing.T) {
	g, cp, s, e, b := stealthWar(t)
	ee, eb := g.ents[e.ID], g.ents[b.ID]
	place(g, e.ID, 120, 60)
	place(g, b.ID, 122, 60)
	ee.econ.Held = 10
	// giving: sender breaks
	stealthed(g, e)
	frame(s, e, fmt.Sprintf(`{"t":"trade","req":"t1","to":%d,"n":4}`, b.ID))
	g.step()
	if r := cp.last(e.ID, "reqResult"); r == nil || r["ok"] != true {
		t.Fatalf("trade %v", r)
	}
	if isStealthed(g, e) {
		t.Fatal("giving kept stealth")
	}
	// receiving: stealthed receiver breaks on accept, not on decline
	eb.econ.Held = 10
	frame(s, b, fmt.Sprintf(`{"t":"trade","req":"t2","to":%d,"n":2}`, e.ID))
	frame(s, b, fmt.Sprintf(`{"t":"trade","req":"t3","to":%d,"n":2}`, e.ID))
	g.step()
	stealthed(g, e)
	frame(s, e, fmt.Sprintf(`{"t":"tradeDecline","req":"t2","from":%d}`, b.ID))
	g.step()
	if !isStealthed(g, e) {
		t.Fatal("declining broke stealth")
	}
	frame(s, e, fmt.Sprintf(`{"t":"tradeAccept","req":"t3","from":%d}`, b.ID))
	g.step()
	if r := cp.last(e.ID, "reqResult"); r == nil || r["req"] != "t3" || r["ok"] != true {
		t.Fatalf("accept %v", r)
	}
	if isStealthed(g, e) {
		t.Fatal("accepting kept stealth")
	}
}

func TestStealthBreaksOnWarehouse(t *testing.T) {
	g, cp, s, e, _ := stealthWar(t)
	ee := g.ents[e.ID]
	base := g.mp.Bases[e.Team]
	place(g, e.ID, base.X+2, base.Z)
	ee.econ.Held = 5
	stealthed(g, e)
	// rejected (more than held): stays
	frame(s, e, `{"t":"warehouse","req":"w0","n":99,"deposit":true}`)
	g.step()
	if r := cp.last(e.ID, "reqResult"); r == nil || r["req"] != "w0" || r["ok"] == true {
		t.Fatalf("expected rejection %v", r)
	}
	if !isStealthed(g, e) {
		t.Fatal("rejected warehouse broke stealth")
	}
	frame(s, e, `{"t":"warehouse","req":"w1","n":3,"deposit":true}`)
	g.step()
	if r := cp.last(e.ID, "reqResult"); r == nil || r["req"] != "w1" || r["ok"] != true {
		t.Fatalf("warehouse %v", r)
	}
	if isStealthed(g, e) {
		t.Fatal("warehouse kept stealth")
	}
}

func TestStealthKeptOnItem(t *testing.T) {
	g, cp, s, e, _ := stealthWar(t)
	a := g.ents[e.ID].actor
	place(g, e.ID, 120, 60)
	a.HP = 100
	stealthed(g, e)
	frame(s, e, `{"t":"item","seq":1,"id":"meal"}`)
	g.step()
	if r := cp.last(e.ID, "itemResult"); r == nil || r["ok"] != true || a.HP <= 100 {
		t.Fatalf("item %v hp %d", r, a.HP)
	}
	if !isStealthed(g, e) {
		t.Fatal("potion broke stealth")
	}
}

func TestStealthKeptOnDoT(t *testing.T) {
	g, _, _, e, _ := stealthWar(t)
	place(g, e.ID, 120, 60)
	stealthed(g, e)
	g.eng.ApplyStatus(g.nowMs, g.ents[e.ID].actor, "poison", 5)
	steps(g, 30*8)
	if !isStealthed(g, e) {
		t.Fatal("poison tick broke stealth")
	}
}

// TestStealthKeptOnReplay: a resent, already-executed request returns the
// cached result and does not break stealth again.
func TestStealthKeptOnReplay(t *testing.T) {
	g, cp, s, e, b := stealthWar(t)
	ee, eb := g.ents[e.ID], g.ents[b.ID]
	base := g.mp.Bases[e.Team]
	ee.econ.Held = 20
	// build
	id, x, z := findBuild(t, g, cp, s, e, "territory_tower")
	_ = id
	req := cp.last(e.ID, "reqResult")["req"].(string)
	stealthed(g, e)
	frame(s, e, fmt.Sprintf(`{"t":"build","req":%q,"type":"territory_tower","x":%v,"z":%v,"rot":0}`, req, x, z))
	g.step()
	if !isStealthed(g, e) {
		t.Fatal("replayed build broke stealth")
	}
	// trade (sender)
	place(g, e.ID, 120, 60)
	place(g, b.ID, 122, 60)
	ee.econ.Held = 20
	tr := fmt.Sprintf(`{"t":"trade","req":"r1","to":%d,"n":2}`, b.ID)
	frame(s, e, tr)
	g.step()
	stealthed(g, e)
	frame(s, e, tr)
	g.step()
	if !isStealthed(g, e) {
		t.Fatal("replayed trade broke stealth")
	}
	// tradeAccept
	frame(s, b, fmt.Sprintf(`{"t":"trade","req":"r2","to":%d,"n":2}`, e.ID))
	g.step()
	_ = eb
	acc := fmt.Sprintf(`{"t":"tradeAccept","req":"r2","from":%d}`, b.ID)
	frame(s, e, acc)
	g.step()
	stealthed(g, e)
	frame(s, e, acc)
	g.step()
	if !isStealthed(g, e) {
		t.Fatal("replayed tradeAccept broke stealth")
	}
	// warehouse
	place(g, e.ID, base.X+2, base.Z)
	wh := `{"t":"warehouse","req":"rw","n":1,"deposit":true}`
	frame(s, e, wh)
	g.step()
	if r := cp.last(e.ID, "reqResult"); r["req"] != "rw" || r["ok"] != true {
		t.Fatalf("warehouse %v", r)
	}
	stealthed(g, e)
	frame(s, e, wh)
	g.step()
	if !isStealthed(g, e) {
		t.Fatal("replayed warehouse broke stealth")
	}
}

func TestStealthBreaksWhenHidingWhileMining(t *testing.T) {
	g, _, _, e, _ := stealthWar(t)
	n := g.mp.Crystals[0]
	place(g, e.ID, n.X+1, n.Z)
	ee := g.ents[e.ID]
	seq := uint32(2000)
	for i := 0; i < 60 && !ee.econ.Mining; i++ {
		seq++
		e.pushInputs([]sim.InputRec{{Seq: seq, Buttons: sim.BtnCrouch}})
		g.step()
	}
	if !ee.econ.Mining {
		t.Fatal("mining never started")
	}
	// cast hide while still crouching
	seq += 2
	e.pushInputs([]sim.InputRec{
		{Seq: seq, Buttons: sim.BtnCrouch},
		{Seq: seq + 1, Buttons: sim.BtnCrouch | sim.BtnCast, Slot: slotOf(e, "hide")},
	})
	g.step()
	for i := 0; i < 40; i++ {
		seq += 2
		e.pushInputs([]sim.InputRec{{Seq: seq, Buttons: sim.BtnCrouch}})
		g.step()
	}
	if isStealthed(g, e) {
		t.Fatal("stealth survived while mining")
	}
	if !ee.econ.Mining {
		t.Fatal("mining stopped")
	}
}

// TestNodesMsg: nodes{left} reaches a joiner with every node's reserve,
// goes to everyone when a reserve changes (a crystal mined, the war start
// refill) and is not resent while nothing changes; a rejoin gets it again.
func TestNodesMsg(t *testing.T) {
	g, cp := newTestGame(t)
	n := g.mp.Crystals[0]
	a := addTestClient(t, g, 0, "vanguard", n.X+1, n.Z)
	b := addTestClient(t, g, 1, "vanguard", 40, 40)
	g.step()
	left := func(id uint32) map[string]any {
		m := cp.last(id, "nodes")
		if m == nil {
			t.Fatalf("no nodes message for %d", id)
		}
		return m["left"].(map[string]any)
	}
	for _, c := range g.mp.Crystals {
		if l := left(b.ID); l[c.ID] != float64(c.Reserve) {
			t.Fatalf("joiner nodes %v want %s=%d", l, c.ID, c.Reserve)
		}
	}
	steps(g, 10)
	if k := cp.count(b.ID, "nodes"); k != 1 {
		t.Fatalf("nodes resent without a change: %d", k)
	}
	seq := uint32(0)
	need := g.rules.MiningMs(0)
	for i := 0; i < need*30/1000+3; i++ {
		seq++
		a.pushInputs([]sim.InputRec{{Seq: seq, Buttons: sim.BtnCrouch}})
		g.step()
	}
	if l := left(b.ID); l[n.ID] != float64(n.Reserve-1) || cp.count(b.ID, "nodes") != 2 {
		t.Fatalf("after mining: %v (%d messages)", l, cp.count(b.ID, "nodes"))
	}
	if l := left(a.ID); l[n.ID] != float64(n.Reserve-1) {
		t.Fatalf("miner nodes %v", l)
	}
}

// TestSelfPrimedFlag: the self block's modFlags carry ModPrimed while a 呼び水
// primer waits (combat.Actor.Primed), and not once it fades (mass_war.prime_ms).
func TestSelfPrimedFlag(t *testing.T) {
	g, _, s := newWarServer(t)
	c, _ := joinAs(t, s, 0, "pyromancer", "")
	g.step()
	place(g, c.ID, 120, 60)
	e := g.ents[c.ID]
	if ss := g.selfState(e); ss.ModFlags&sim.ModPrimed != 0 {
		t.Fatal("primed before 呼び水")
	}
	e.actor.InvulnUntilMs = 0
	if err := g.eng.Cast(g.nowMs, e.actor, "focus", combat.Aim{}); err != nil {
		t.Fatal(err)
	}
	steps(g, 30) // startup 500 ms
	if ss := g.selfState(e); ss.ModFlags&sim.ModPrimed == 0 {
		t.Fatalf("not primed after 呼び水: modFlags %b", ss.ModFlags)
	}
	steps(g, g.m.Tuning.MassWar.PrimeMs*g.m.Config.ServerTickHz/1000+5)
	if ss := g.selfState(e); ss.ModFlags&sim.ModPrimed != 0 {
		t.Fatal("still primed after prime_ms")
	}
}
