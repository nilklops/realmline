package main

import (
	"bytes"
	"fmt"
	"math"
	"testing"

	"ryoiki/combat"
	"ryoiki/devbot"
	"ryoiki/netframe"
	"ryoiki/sim"
	"ryoiki/war"
)

// stepUntil steps g until cond holds (at most max ticks).
func stepUntil(t *testing.T, g *Game, max int, cond func() bool) {
	t.Helper()
	for i := 0; i < max; i++ {
		g.step()
		if cond() {
			return
		}
	}
	t.Fatalf("condition not reached in %d ticks", max)
}

// msgs returns the JSON messages of type typ that client id received.
func (cp *capture) msgs(id uint32, typ string) []map[string]any {
	var out []map[string]any
	for _, v := range cp.json[id] {
		if v["t"] == typ {
			out = append(out, v)
		}
	}
	return out
}

// meleeKill has attacker (team 0) kill victim with one basic_melee swing,
// standing next to each other mid-map.
func meleeKill(t *testing.T, g *Game, cp *capture, attacker, victim *Client, seq *uint32) {
	t.Helper()
	place(g, attacker.ID, 120, 60)
	place(g, victim.ID, 121.5, 60)
	ev := g.ents[victim.ID]
	ev.actor.HP, ev.actor.InvulnUntilMs = 1, 0
	g.ents[attacker.ID].actor.InvulnUntilMs = 0
	yaw := float32(math.Atan2(-1, 0))
	*seq++
	attacker.pushInputs([]sim.InputRec{{Seq: *seq, Buttons: sim.BtnCast, Yaw: yaw, Slot: slotOf(attacker, "basic_melee")}})
	n0 := cp.count(victim.ID, "kill")
	stepUntil(t, g, 60, func() bool { return cp.count(victim.ID, "kill") > n0 })
	*seq++
	attacker.pushInputs([]sim.InputRec{{Seq: *seq, Yaw: yaw}}) // release the button
}

func TestWarDeathOnlyInActive(t *testing.T) {
	g, cp := newTestGame(t)
	g.lobby.count = func() [2]int { return [2]int{5, 5} } // stands in for the other 8 players
	a := addTestClient(t, g, 0, "vanguard", 120, 60)
	b := addTestClient(t, g, 1, "vanguard", 121.5, 60)
	w := g.lobby.war
	var seq uint32
	// Queue/Preparation: a death costs nothing
	meleeKill(t, g, cp, a, b, &seq)
	if w.Phase == war.Active || w.Gauge != [2]int64{w.Full(), w.Full()} {
		t.Fatalf("phase %v gauge %v", w.Phase, w.Gauge)
	}
	stepUntil(t, g, 30*61, func() bool { return w.Phase == war.Active })
	if g.ents[b.ID].actor.Dead || g.ents[b.ID].deaths != 0 {
		t.Fatal("war start did not bring the dead player back")
	}
	cp.reset()
	meleeKill(t, g, cp, a, b, &seq)
	if el := g.nowMs - w.StartMs; el >= 5000 {
		t.Fatalf("kill took until +%d ms (territory tick would mix in)", el)
	}
	if w.Gauge[1] != w.Full()-g.rules.DeathDmgMilli || w.Gauge[0] != w.Full() {
		t.Fatalf("gauge after death %v", w.Gauge)
	}
	if w.Lost[1].Death != g.rules.DeathDmgMilli {
		t.Fatalf("lost %+v", w.Lost[1])
	}
	// the periodic war message carries display units
	stepUntil(t, g, 31, func() bool { return len(cp.msgs(a.ID, "war")) > 0 })
	ms := cp.msgs(a.ID, "war")
	gauge := ms[len(ms)-1]["gauge"].([]any)
	if gauge[1] != float64(10000-g.rules.DeathDmgMilli/1000) || gauge[0] != float64(10000) {
		t.Fatalf("war gauge %v", gauge)
	}
}

func TestWarMessages(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "ranger", 40, 40)
	// the joiner gets the current war and territory
	if ws := cp.msgs(a.ID, "war"); len(ws) == 0 || ws[0]["phase"] != "queue" || ws[0]["need"] != float64(5) {
		t.Fatalf("war on join %v", ws)
	}
	cnt := 0
	g.lobby.count = func() [2]int { return [2]int{cnt, cnt} }
	cnt = 5
	cp.reset()
	g.step()
	ws := cp.msgs(a.ID, "war")
	if len(ws) != 1 || ws[0]["phase"] != "preparation" || ws[0]["phaseUntilMs"] != float64(g.nowMs+60000) || ws[0]["nowMs"] != float64(g.nowMs) {
		t.Fatalf("phase change %v", ws)
	}
	w := g.lobby.war
	stepUntil(t, g, 30*61, func() bool { return w.Phase == war.Active })
	cp.reset()
	for i := 0; i < 90; i++ {
		g.step()
	}
	if n := len(cp.msgs(a.ID, "war")); n != 3 {
		t.Fatalf("%d war messages in 3 s of Active", n)
	}
	// resolution carries the result
	w.Gauge[0] = 1
	w.AddDeath(0)
	cp.reset()
	g.step()
	ws = cp.msgs(a.ID, "war")
	if len(ws) != 1 || ws[0]["phase"] != "resolution" {
		t.Fatalf("resolution %v", ws)
	}
	res := ws[0]["result"].(map[string]any)
	if res["winner"] != float64(1) || res["reason"] != "gauge" {
		t.Fatalf("result %v", res)
	}
	// practice: no war layer at all
	g2, cp2 := newTestGame(t)
	g2.EnablePractice()
	p := addTestClient(t, g2, 0, "ranger", 40, 40)
	for i := 0; i < 40; i++ {
		g2.step()
	}
	if len(cp2.msgs(p.ID, "war"))+len(cp2.msgs(p.ID, "territory")) != 0 {
		t.Fatal("practice sends war messages")
	}
}

func TestTerritoryOnJoinAndChange(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "ranger", 40, 40)
	ts := cp.msgs(a.ID, "territory")
	if len(ts) != 1 {
		t.Fatalf("%d territory messages on join", len(ts))
	}
	rows := ts[0]["rows"].([]any)
	if len(rows) != 256 || ts[0]["grid"] != float64(256) {
		t.Fatalf("rows %d", len(rows))
	}
	// decode and compare with Owner at the base centres
	cell := func(x, z float64) int {
		i, j := g.mp.GridOf(x, z)
		row := rows[j].([]any)
		for k := 0; k+1 < len(row); k += 2 {
			n := int(row[k+1].(float64))
			if i < n {
				return int(row[k].(float64))
			}
			i -= n
		}
		return -1
	}
	if v := cell(g.mp.Bases[0].X, g.mp.Bases[0].Z); v != 1 {
		t.Fatalf("base A cell %d", v)
	}
	if v := cell(g.mp.Bases[1].X, g.mp.Bases[1].Z); v != 2 {
		t.Fatalf("base B cell %d", v)
	}
	area := ts[0]["area"].([]any)
	wa, wb := g.lobby.war.Terr.Area()
	if area[0] != wa || area[1] != wb || wa <= 0 {
		t.Fatalf("area %v want %v %v", area, wa, wb)
	}
	_, _, total := g.lobby.war.Terr.Counts()
	t.Logf("base areas %.4f %.4f of %d mask cells", wa, wb, total)
	// a change goes to everyone on the next tick, once
	cp.reset()
	g.lobby.war.Terr.SetCircle(0, 77, 125, 125, 10)
	g.step()
	g.step()
	if n := len(cp.msgs(a.ID, "territory")); n != 1 {
		t.Fatalf("%d territory messages after a change", n)
	}
	// a mid-joiner gets the current state (with the new circle)
	b := addTestClient(t, g, 1, "ranger", 200, 200)
	bt := cp.msgs(b.ID, "territory")
	if len(bt) != 1 {
		t.Fatalf("joiner got %d territory messages", len(bt))
	}
	rows = bt[0]["rows"].([]any)
	if v := cell(125, 125); v != 1 {
		t.Fatalf("new circle cell %d", v)
	}
}

func TestWarStartResetsPlayers(t *testing.T) {
	g, cp := newTestGame(t)
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	a := addTestClient(t, g, 0, "vanguard", 125, 125)
	b := addTestClient(t, g, 1, "vanguard", 126, 125)
	ea, eb := g.ents[a.ID], g.ents[b.ID]
	w := g.lobby.war
	// a player killed 5 s before the start (respawn timer 14 s) is still dead
	stepUntil(t, g, 30*61, func() bool { return w.Phase == war.Preparation && g.nowMs >= w.PhaseUntilMs-5000 })
	var seq uint32
	meleeKill(t, g, cp, a, b, &seq)
	// last Preparation tick: a is hurt, drained, slowed and mid-cast
	stepUntil(t, g, 30*6, func() bool { return g.nowMs+40 > w.PhaseUntilMs })
	if w.Phase != war.Preparation || !eb.actor.Dead {
		t.Fatalf("phase %v, b dead %v", w.Phase, eb.actor.Dead)
	}
	ea.actor.HP, ea.actor.Pw, ea.deaths = 10, 20, 3
	if !g.eng.ApplyStatus(g.nowMs, ea.actor, "slow", 0.2) || len(ea.actor.Statuses) == 0 {
		t.Fatal("status not applied")
	}
	if err := g.eng.Cast(g.nowMs, ea.actor, "basic_melee", combat.Aim{Yaw: float64(ea.body.Yaw)}); err != nil || !ea.actor.State.Attacking() {
		t.Fatalf("cast: %v state %v", err, ea.actor.State)
	}
	ea.actor.Pw = 20
	stepUntil(t, g, 3, func() bool { return w.Phase == war.Active })
	for _, e := range []*entity{ea, eb} {
		a := e.actor
		if a.Dead || a.HP != a.MaxHP || a.Pw != a.MaxPw || e.deaths != 0 || e.respawnAt != 0 || len(a.Statuses) != 0 || a.State != combat.Idle {
			t.Fatalf("%d: dead %v hp %d/%d pw %d/%d deaths %d statuses %v state %v", a.ID, a.Dead, a.HP, a.MaxHP, a.Pw, a.MaxPw, e.deaths, a.Statuses, a.State)
		}
		base := g.mp.Bases[a.Team]
		if d := math.Hypot(float64(e.body.X)-base.X, float64(e.body.Z)-base.Z); d > 8 {
			t.Fatalf("%d: %.1f m from own base", a.ID, d)
		}
	}
	// the dead player's old respawn timer does not fire again later
	for i := 0; i < 30*15; i++ {
		g.step()
	}
	if eb.actor.Dead || cp.count(b.ID, "kill") != 1 {
		t.Fatal("b died or respawned oddly after the start")
	}
}

func TestLoadoutPhases(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 40, 40)
	// Queue: accepted
	g.RequestLoadout(a, "ranger", nil)
	g.step()
	if g.ents[a.ID].style != "ranger" || len(cp.msgs(a.ID, "loadout")) != 1 {
		t.Fatalf("queue: style %q, errors %v", g.ents[a.ID].style, cp.msgs(a.ID, "error"))
	}
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	g.step()
	if g.lobby.war.Phase != war.Preparation {
		t.Fatal("not preparing")
	}
	// invalid: a skill of another style
	cp.reset()
	g.RequestLoadout(a, "infiltrator", []string{"fire_bolt"})
	g.step()
	if e := cp.msgs(a.ID, "error"); len(e) != 1 || e[0]["code"] != "loadout" {
		t.Fatalf("invalid: %v", e)
	}
	// valid; several requests in one tick coalesce to the last one
	cp.reset()
	g.ents[a.ID].actor.HP = 5
	g.RequestLoadout(a, "guardian", nil)
	g.RequestLoadout(a, "infiltrator", []string{"ambush"})
	g.RequestLoadout(a, "vanguard", nil)
	g.mu.Lock()
	n := len(g.lobby.loadReqs)
	g.mu.Unlock()
	if n != 1 {
		t.Fatalf("%d queued requests", n)
	}
	g.step()
	ack := cp.msgs(a.ID, "loadout")
	ea := g.ents[a.ID]
	if len(ack) != 1 || ack[0]["style"] != "vanguard" || ea.style != "vanguard" || ea.actor.Style != g.m.Styles["vanguard"] || len(cp.msgs(a.ID, "error")) != 0 {
		t.Fatalf("ack %v style %q", ack, ea.style)
	}
	if len(ea.actor.Loadout) == 0 || fmt.Sprint(ack[0]["skills"]) != fmt.Sprint(toAny(ea.actor.Loadout)) {
		t.Fatalf("skills %v vs %v", ack[0]["skills"], ea.actor.Loadout)
	}
	if ea.actor.MaxHP != g.m.Styles["vanguard"].HP || ea.actor.HP != ea.actor.MaxHP {
		t.Fatalf("hp %d/%d", ea.actor.HP, ea.actor.MaxHP)
	}
	pl := cp.msgs(a.ID, "player")
	if len(pl) != 1 || pl[0]["style"] != "vanguard" {
		t.Fatalf("player broadcast %v", pl)
	}
	// a request sent during the last Preparation tick is still applied
	w := g.lobby.war
	stepUntil(t, g, 30*61, func() bool { return g.nowMs+40 > w.PhaseUntilMs })
	s := NewServer(ServerConfig{Version: g.m.Version, Game: g})
	cp.reset()
	s.handleFrame(a, 1, []byte(`{"t":"loadout","style":"ranger","skills":[]}`))
	g.step()
	if w.Phase != war.Active || g.ents[a.ID].style != "ranger" || len(cp.msgs(a.ID, "error")) != 0 {
		t.Fatalf("final tick: phase %v style %q errors %v", w.Phase, g.ents[a.ID].style, cp.msgs(a.ID, "error"))
	}
	// Active: refused away from the home base (a restyle there: restyle_test.go)
	cp.reset()
	place(g, a.ID, g.mp.Size/2, g.mp.Size/2)
	g.RequestLoadout(a, "guardian", nil)
	g.step()
	if e := cp.msgs(a.ID, "error"); len(e) != 1 || e[0]["code"] != "restyle" || g.ents[a.ID].style != "ranger" {
		t.Fatalf("active: %v", e)
	}
}

func toAny(ss []string) []any {
	out := make([]any, len(ss))
	for i, s := range ss {
		out[i] = s
	}
	return out
}

func TestJoinFullTeam(t *testing.T) {
	m, r, mp := loadFixture(t)
	g := NewGame(m, r, mp)
	g.sendJSON = func(*Client, []byte) {}
	g.sendDgram = func(*Client, []byte) {}
	s := NewServer(ServerConfig{Version: m.Version, Map: "twin_river_5", Mode: "war_5", Game: g})
	join := func(team string) (*Client, *fakeConn, *bytes.Buffer) {
		cn, st := &fakeConn{}, &bytes.Buffer{}
		tm := ""
		if team != "" {
			tm = `,"team":` + team
		}
		c := s.Join(cn, st, []byte(`{"t":"join","name":"p","style":"ranger","loadout":[],"version":"`+m.Version+`"`+tm+`}`))
		if c != nil {
			t.Cleanup(c.Stop)
		}
		return c, cn, st
	}
	var bs []*Client
	for i := 0; i < 5; i++ {
		if c, _, _ := join("0"); c == nil || c.Team != 0 {
			t.Fatal("A join refused")
		}
		if i < 4 {
			c, _, _ := join("1")
			if c == nil || c.Team != 1 {
				t.Fatal("B join refused")
			}
			bs = append(bs, c)
		}
	}
	g.lobby.count = func() [2]int { return [2]int{5, 5} } // pretend B is full enough to start
	stepUntil(t, g, 30*61, func() bool { return g.lobby.war.Phase == war.Active })
	// A is full: asking for A is refused
	c, cn, st := join("0")
	if c != nil {
		t.Fatal("joined the full team")
	}
	if msg := readJSON(t, st); msg["code"] != "full" {
		t.Fatalf("got %v", msg)
	}
	if code, _ := cn.waitClosed(t); code != CloseFull {
		t.Fatalf("close code %d", code)
	}
	// no team asked: the vacancy on B
	c, _, _ = join("")
	if c == nil || c.Team != 1 {
		t.Fatalf("vacancy join: %v", c)
	}
	// now both full
	if c, _, st := join(""); c != nil || readJSON(t, st)["code"] != "full" {
		t.Fatal("joined a full war")
	}
	// a leaver keeps the slot for the reconnect reserve, then frees it
	s.Leave(bs[0])
	if c, _, st := join("1"); c != nil || readJSON(t, st)["code"] != "full" {
		t.Fatal("a reserved slot was given away")
	}
	for i := 0; i < 30*m.Config.ReconnectReserveSec+1; i++ {
		g.step()
	}
	if c, _, _ := join("1"); c == nil || c.Team != 1 {
		t.Fatal("slot not freed")
	}
	// a dev bot is an ordinary joined client: it takes a slot like a human
	s.Leave(bs[1])
	for i := 0; i < 30*m.Config.ReconnectReserveSec+1; i++ {
		g.step()
	}
	mc := newMemConn()
	go mc.serve(s)
	t.Cleanup(func() { mc.Close(CloseBye, "test") })
	bot := devbot.New(devbot.Config{Index: 1, Master: m, Map: g.mp, Mode: "war_5"})
	if err := netframe.WriteFrame(mc.cli, netframe.FrJSON, bot.JoinFrame()); err != nil {
		t.Fatal(err)
	}
	if ft, p, err := netframe.ReadFrame(mc.cli); err != nil || ft != netframe.FrJSON || !bytes.Contains(p, []byte(`"welcome"`)) {
		t.Fatalf("bot join: %s %v", p, err)
	}
	g.step()
	if c, _, st := join(""); c != nil || readJSON(t, st)["code"] != "full" {
		t.Fatal("the bot's slot was given away")
	}
	if hc := g.headCount(); hc != [2]int{5, 5} {
		t.Fatalf("head count %v", hc)
	}
}

func TestPreparationCancelNotice(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "ranger", 40, 40)
	cnt := [2]int{5, 5}
	g.lobby.count = func() [2]int { return cnt }
	g.step()
	w := g.lobby.war
	if w.Phase != war.Preparation {
		t.Fatal("not preparing")
	}
	cnt = [2]int{5, 4} // a leaver, not replaced
	for i := 0; i < 30*30; i++ {
		g.step()
	}
	if w.Phase != war.Preparation {
		t.Fatalf("short mid-preparation: %v", w.Phase)
	}
	cp.reset()
	stepUntil(t, g, 30*31, func() bool { return w.Phase != war.Preparation })
	ws := cp.msgs(a.ID, "war")
	last := ws[len(ws)-1]
	if w.Phase != war.Queue || last["phase"] != "queue" || last["notice"] != war.NoticeCancelled {
		t.Fatalf("cancel: %v %v", w.Phase, last)
	}
}

// TestStylesTeamOnlyBeforeWar: in Queue and Preparation a player's style
// reaches only its own team (the 出撃準備 composition); the enemy gets the
// player message without it — on join, on a loadout change and in the
// newcomer's roster — until the war starts, when everyone gets every style.
func TestStylesTeamOnlyBeforeWar(t *testing.T) {
	g, cp := newTestGame(t)
	a := addTestClient(t, g, 0, "vanguard", 40, 40)
	b := addTestClient(t, g, 0, "ranger", 42, 40)
	c := addTestClient(t, g, 1, "guardian", 200, 200)
	g.step()
	styleSeen := func(rcpt, about *Client) []any {
		var out []any
		for _, m := range cp.msgs(rcpt.ID, "player") {
			if uint32(m["id"].(float64)) == about.ID {
				out = append(out, m["style"])
			}
		}
		return out
	}
	check := func(when string) {
		t.Helper()
		for _, about := range []*Client{a, b} {
			for _, st := range styleSeen(c, about) {
				if st != nil {
					t.Fatalf("%s: the enemy got %d's style %v", when, about.ID, st)
				}
			}
		}
		for _, st := range styleSeen(a, c) {
			if st != nil {
				t.Fatalf("%s: team 0 got the enemy's style %v", when, st)
			}
		}
	}
	check("queue joins")
	// a joiner's roster: the enemy's styles left out, the own team's in
	late := addTestClient(t, g, 1, "pyromancer", 205, 200)
	g.step()
	for _, st := range styleSeen(late, a) {
		if st != nil {
			t.Fatalf("roster: the enemy's style %v", st)
		}
	}
	if s := styleSeen(late, c); len(s) == 0 || s[len(s)-1] != "guardian" {
		t.Fatalf("roster: own team's style %v", s)
	}
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	g.step()
	if g.lobby.war.Phase != war.Preparation {
		t.Fatal("not preparing")
	}
	cp.reset()
	g.RequestLoadout(a, "frostbinder", nil)
	g.step()
	check("preparation change")
	if s := styleSeen(b, a); len(s) != 1 || s[0] != "frostbinder" {
		t.Fatalf("the own team sees the change: %v", s)
	}
	w := g.lobby.war
	cp.reset()
	stepUntil(t, g, 30*70, func() bool { return w.Phase == war.Active })
	if s := styleSeen(c, a); len(s) == 0 || s[len(s)-1] != "frostbinder" {
		t.Fatalf("active: the enemy sees the style on the field: %v", s)
	}
}
