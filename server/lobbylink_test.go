package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"ryoiki/combat"
	"ryoiki/match"
	"ryoiki/war"
)

// lobbyRecorder is a fake lobby: it records the reports it is sent.
type lobbyRecorder struct {
	srv *httptest.Server

	mu      sync.Mutex
	reports []match.Report
	at      []time.Time
	// answer, when set, is the status and body for a report (else 204)
	answer func(match.Report) (int, string)
}

func newLobbyRecorder(t *testing.T) *lobbyRecorder {
	tr := &lobbyRecorder{}
	tr.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var rep match.Report
		if r.Method != http.MethodPost || !strings.HasSuffix(r.URL.Path, "/internal/match/m1") || json.NewDecoder(r.Body).Decode(&rep) != nil {
			t.Errorf("bad report %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		tr.mu.Lock()
		tr.reports = append(tr.reports, rep)
		tr.at = append(tr.at, time.Now())
		answer := tr.answer
		tr.mu.Unlock()
		if answer != nil {
			if code, body := answer(rep); code != 0 {
				w.WriteHeader(code)
				w.Write([]byte(body))
				return
			}
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(tr.srv.Close)
	return tr
}

func (tr *lobbyRecorder) url() string { return tr.srv.URL + "/internal/match/m1" }

func (tr *lobbyRecorder) all() ([]match.Report, []time.Time) {
	tr.mu.Lock()
	defer tr.mu.Unlock()
	return slices.Clone(tr.reports), slices.Clone(tr.at)
}

// wait polls until a report received from index from on satisfies ok and
// returns it.
func (tr *lobbyRecorder) wait(t *testing.T, from int, what string, ok func(match.Report) bool) (match.Report, int) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		rs, _ := tr.all()
		for i := from; i < len(rs); i++ {
			if ok(rs[i]) {
				return rs[i], i
			}
		}
		time.Sleep(5 * time.Millisecond)
	}
	rs, _ := tr.all()
	t.Fatalf("no report %s; got %+v", what, rs[min(from, len(rs)):])
	return match.Report{}, 0
}

// linkGame wires a running lobby link to f's game.
func linkGame(t *testing.T, g *Game, url string) {
	l := newLobbyLink(url)
	g.link = l
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go l.run(ctx)
}

func TestReportsPhasesAndResult(t *testing.T) {
	tr := newLobbyRecorder(t)
	f := newTicketServer(t, false)
	g := f.g
	linkGame(t, g, tr.url())
	vg := func(p *match.TicketPayload) { p.Style = "vanguard" } // has basic_melee
	a, w, _ := f.join(t, f.ticket("a1", 0, vg), "", -1)
	b, w2, _ := f.join(t, f.ticket("a2", 1, vg), "", -1)
	if a == nil || b == nil {
		t.Fatalf("joins %v %v", w, w2)
	}
	g.step()
	tr.wait(t, 0, "queue with 4+4 free", func(r match.Report) bool { return r.Phase == "queue" && r.Free == [2]int{4, 4} })
	g.lobby.count = func() [2]int { return [2]int{5, 5} } // stands in for the other 8 players
	toActive(t, g)
	var seq uint32
	meleeKill(t, g, f.cp, a, b, &seq)
	wr := g.lobby.war
	wr.Gauge[0] = 1
	wr.AddDeath(0)
	stepUntil(t, g, 5, func() bool { return wr.Phase == war.Resolution })
	res, _ := tr.wait(t, 0, "with the result", func(r match.Report) bool { return r.Result != nil })
	rs, _ := tr.all()
	var phases []string
	for _, r := range rs {
		if len(phases) == 0 || phases[len(phases)-1] != r.Phase {
			phases = append(phases, r.Phase)
		}
		if r.Result != nil && r.Phase != "resolution" {
			t.Fatalf("result outside resolution: %+v", r)
		}
	}
	if !slices.Equal(phases, []string{"queue", "preparation", "active", "resolution"}) {
		t.Fatalf("phases %v", phases)
	}
	if res.Phase != "resolution" || res.Result.Winner != 1 || len(res.Result.Players) != 2 {
		t.Fatalf("result %+v", res.Result)
	}
	if res.Result.Players[0].Damage <= 0 { // the killing swing (TestLobbyResultHasContribution has the rules)
		t.Fatalf("a1 dealt no damage: %+v", res.Result.Players[0])
	}
	res.Result.Players[0].Damage = 0
	want := []match.PlayerResult{{Acct: "a1", Team: 0, Kills: 1, Deaths: 0}, {Acct: "a2", Team: 1, Kills: 0, Deaths: 1}}
	if !slices.Equal(res.Result.Players, want) {
		t.Fatalf("players %+v, want %+v", res.Result.Players, want)
	}
	// back to Queue: no result, nobody seated (the war is over)
	g.lobby.count = nil
	stepUntil(t, g, 30*16, func() bool { return wr.Phase == war.Queue })
	_, i := tr.wait(t, 0, "queue again", func(r match.Report) bool {
		return r.Phase == "queue" && r.Result == nil && len(r.Seated) == 0 && r.Free == [2]int{4, 4}
	})
	if i < 4 {
		t.Fatalf("queue report %d", i)
	}
}

func TestReportsSeated(t *testing.T) {
	tr := newLobbyRecorder(t)
	f := newTicketServer(t, true)
	g := f.g
	linkGame(t, g, tr.url())
	g.step()
	tr.wait(t, 0, "first", func(r match.Report) bool { return r.Phase == "queue" && r.Seated == nil })
	a, w, _ := f.join(t, f.ticket("a1", 0), "", -1)
	if a == nil {
		t.Fatal(w)
	}
	d, w, _ := f.join(t, "", "", 1) // direct
	if d == nil {
		t.Fatal(w)
	}
	fl := newBotFiller(f.s, botFixture(t))
	t.Cleanup(fl.stop)
	if err := fl.fill(1, 1); err != nil {
		t.Fatal(err)
	}
	g.step()
	_, i := tr.wait(t, 0, "a1 seated", func(r match.Report) bool {
		return slices.Equal(r.Seated, []string{"a1"}) && r.Free == [2]int{4, 3}
	})
	// disconnected: still seated within the reconnect reserve
	f.s.Leave(a)
	steps(g, 30)
	_, i = tr.wait(t, i+1, "a1 seated while offline", func(r match.Report) bool { return slices.Equal(r.Seated, []string{"a1"}) })
	// the reserve ends: the seat is given up
	expireOffline(g)
	tr.wait(t, i+1, "nobody seated", func(r match.Report) bool { return len(r.Seated) == 0 && r.Free == [2]int{5, 3} })
}

func TestReportHeartbeat(t *testing.T) {
	tr := newLobbyRecorder(t)
	g, _ := newTestGame(t)
	linkGame(t, g, tr.url())
	g.step() // the first report; nothing changes afterwards
	time.Sleep(4*time.Second + 500*time.Millisecond)
	rs, at := tr.all()
	if len(rs) < 3 {
		t.Fatalf("%d reports in 4.5 s", len(rs))
	}
	for i := 1; i < len(at); i++ {
		if d := at[i].Sub(at[i-1]); d < reportEvery-200*time.Millisecond || d > reportEvery+500*time.Millisecond {
			t.Fatalf("report %d came %v after the previous one", i, d)
		}
	}
	for _, r := range rs {
		if r.Phase != "queue" || r.Free != [2]int{5, 5} {
			t.Fatalf("heartbeat %+v", r)
		}
	}
}

func TestFillAddsBots(t *testing.T) {
	f := newTicketServer(t, false)
	g, s := f.g, f.s
	fl := newBotFiller(s, botFixture(t))
	t.Cleanup(fl.stop)
	g.onWarEnd = fl.dropAll
	h := fl.handler()
	post := func(remote, body string) int {
		r := httptest.NewRequest(http.MethodPost, "/internal/fill", strings.NewReader(body))
		r.RemoteAddr = remote
		rw := httptest.NewRecorder()
		h.ServeHTTP(rw, r)
		return rw.Code
	}
	if c := post("10.1.2.3:5000", `{"team":1,"n":3}`); c != http.StatusForbidden {
		t.Fatalf("non-loopback caller: %d", c)
	}
	fl.secret = "s3cret" // M3: with -lobby-secret, loopback alone is not enough
	if c := post("127.0.0.1:5000", `{"team":1,"n":3}`); c != http.StatusForbidden {
		t.Fatalf("caller without the secret: %d", c)
	}
	fl.secret = ""
	for _, bad := range []string{`{"team":2,"n":1}`, `{"team":0,"n":-1}`, `{"team":0,"n":6}`, `nope`} {
		if c := post("127.0.0.1:5000", bad); c != http.StatusBadRequest {
			t.Fatalf("%s: %d", bad, c)
		}
	}
	if len(clientsOfTeam(s, 1)) != 0 {
		t.Fatal("bots added by a refused call")
	}
	if c := post("127.0.0.1:5000", `{"team":1,"n":3}`); c/100 != 2 {
		t.Fatalf("fill: %d", c)
	}
	// added once the call answered, all on team 1, marked as bots
	bots := clientsOfTeam(s, 1)
	if len(bots) != 3 || len(clientsOfTeam(s, 0)) != 0 {
		t.Fatalf("team 1 has %d clients", len(bots))
	}
	g.step()
	for _, c := range bots {
		if !c.Bot {
			t.Fatalf("client %d is no bot", c.ID)
		}
		if pm := g.playerMsg(g.ents[c.ID]); !pm.Bot || pm.Team != 1 {
			t.Fatalf("player message %+v", pm)
		}
		if b, _ := json.Marshal(g.playerMsg(g.ents[c.ID])); !strings.Contains(string(b), `"bot":true`) {
			t.Fatalf("player json %s", b)
		}
	}
	if hc := g.headCount(); hc != [2]int{0, 3} {
		t.Fatalf("head count %v", hc)
	}
	// [::1] is loopback too; the same call again adds nothing (the team has its 3)
	if c := post("[::1]:5000", `{"team":1,"n":3}`); c/100 != 2 || len(clientsOfTeam(s, 1)) != 3 {
		t.Fatalf("repeated fill: %d, %d bots", c, len(clientsOfTeam(s, 1)))
	}
	// the war goes back to Queue: the fill bots leave at once (no reserve)
	w := g.lobby.war
	w.Phase, w.PhaseUntilMs = war.Resolution, g.nowMs
	g.step()
	deadline := time.Now().Add(2 * time.Second)
	for g.headCount() != [2]int{} && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
		g.step()
	}
	if hc := g.headCount(); hc != [2]int{} || len(clientsOfTeam(s, 1)) != 0 {
		t.Fatalf("after the war: head count %v, %d clients", hc, len(clientsOfTeam(s, 1)))
	}
}

// TestLinkLostLobby (I3): a match whose lobby does not know it (404, a
// restarted lobby) or does not answer gives up, so an orphan does not hold
// its ports for ever; one failure is no reason.
func TestLinkLostLobby(t *testing.T) {
	var code atomic.Int32
	code.Store(http.StatusNotFound)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(match.SecretHeader) != "s3cret" { // M3: every report carries -lobby-secret
			t.Errorf("report without the secret")
		}
		w.WriteHeader(int(code.Load()))
	}))
	defer srv.Close()
	l := newLobbyLink(srv.URL + "/internal/match/m1")
	l.secret = "s3cret"
	lost := 0
	l.onLost = func() { lost++ }
	ctx := context.Background()
	r := match.Report{Phase: "queue"}
	l.post(ctx, r)
	l.post(ctx, r)
	code.Store(http.StatusNoContent)
	l.post(ctx, r) // answered: the count starts again
	code.Store(http.StatusNotFound)
	l.post(ctx, r)
	l.post(ctx, r)
	if lost != 0 {
		t.Fatal("gave up early")
	}
	l.post(ctx, r)
	l.post(ctx, r)
	if lost != 1 {
		t.Fatalf("onLost ran %d times after 3 404s in a row, want once", lost)
	}

	srv.Close() // no lobby at all
	l2 := newLobbyLink(srv.URL + "/internal/match/m1")
	l2.hc.Timeout = 50 * time.Millisecond
	l2.onLost = func() { lost++ }
	for i := 0; i < lostFails; i++ {
		l2.post(ctx, r)
	}
	if lost != 2 {
		t.Fatalf("onLost after %d failures: %d", lostFails, lost)
	}
}

// TestLobbyResultHasContribution: the result carries builds, mined and the
// damage dealt to the other team; damage to a neutral cage pillar, to an
// ally and DoT ticks are not counted.
func TestLobbyResultHasContribution(t *testing.T) {
	tr := newLobbyRecorder(t)
	f := newTicketServer(t, false)
	g := f.g
	linkGame(t, g, tr.url())
	vg := func(p *match.TicketPayload) { p.Style = "vanguard" }
	a, w1, _ := f.join(t, f.ticket("a1", 0, vg), "", -1)
	b, w2, _ := f.join(t, f.ticket("a2", 1, vg), "", -1)
	c, w3, _ := f.join(t, f.ticket("a3", 0, vg), "", -1)
	if a == nil || b == nil || c == nil {
		t.Fatalf("joins %v %v %v", w1, w2, w3)
	}
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	toActive(t, g)
	ea, eb := g.ents[a.ID], g.ents[b.ID]
	ea.econ.Held = 100
	findBuild(t, g, f.cp, f.s, a, "wall")

	place(g, a.ID, 120, 60)
	place(g, b.ID, 121.5, 60)
	ea.actor.InvulnUntilMs, eb.actor.InvulnUntilMs = 0, 0
	hit, ok := g.eng.ApplyHit(g.nowMs, ea.actor, eb.actor, g.m.Skills["basic_melee"])
	if !ok || hit.Amount <= 0 {
		t.Fatalf("enemy hit %+v %v", hit, ok)
	}
	pillars := g.site.SpawnCage(g.nowMs, c.ID, 50, 125)
	if len(pillars) == 0 {
		t.Fatal("no cage pillars")
	}
	if ev, ok := g.eng.ApplyHit(g.nowMs, ea.actor, g.eng.Actor(pillars[0].ID), g.m.Skills["basic_melee"]); !ok || ev.Amount <= 0 {
		t.Fatalf("pillar hit %+v %v", ev, ok)
	}
	g.step()
	// the engine refuses friendly hits; an accepted one (friendly fire)
	// and a DoT tick on the enemy go through the same accounting
	g.handleEvents([]combat.Event{
		{Kind: combat.EvHit, Src: a.ID, Dst: c.ID, Amount: 40},
		{Kind: combat.EvHit, Src: a.ID, Dst: b.ID, Amount: 30, Status: "burn"},
	}, g.nowMs)
	if ea.damage != hit.Amount {
		t.Fatalf("damage %d, want only the enemy hit %d", ea.damage, hit.Amount)
	}

	wr := g.lobby.war
	wr.Gauge[0] = 1
	wr.AddDeath(0)
	stepUntil(t, g, 5, func() bool { return wr.Phase == war.Resolution })
	res, _ := tr.wait(t, 0, "with the result", func(r match.Report) bool { return r.Result != nil })
	var got *match.PlayerResult
	for i, p := range res.Result.Players {
		if p.Acct == "a1" {
			got = &res.Result.Players[i]
		} else if p.Builds != 0 || p.Damage != 0 {
			t.Fatalf("%s: %+v", p.Acct, p)
		}
	}
	if got == nil || got.Builds != 1 || got.Damage != hit.Amount || got.Mined != 0 {
		t.Fatalf("a1 result %+v, want builds 1 damage %d", got, hit.Amount)
	}
}

// TestResultScore: the result's stat lines carry damage and the
// contribution score (data.RewardTable.ContributionScore).
func TestResultScore(t *testing.T) {
	tr := newLobbyRecorder(t)
	f := newTicketServer(t, true)
	g := f.g
	linkGame(t, g, tr.url())
	vg := func(p *match.TicketPayload) { p.Style = "vanguard" }
	a, w1, _ := f.join(t, f.ticket("a1", 0, vg), "", -1)
	b, w2, _ := f.join(t, f.ticket("a2", 1, vg), "", -1)
	d, w3, _ := f.join(t, "", "", 1) // a direct join
	if a == nil || b == nil || d == nil {
		t.Fatalf("joins %v %v %v", w1, w2, w3)
	}
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	toActive(t, g)
	var seq uint32
	meleeKill(t, g, f.cp, a, b, &seq)
	ea := g.ents[a.ID]
	ea.mined, ea.builds = 23, 1
	wr := g.lobby.war
	wr.Gauge[0] = 1
	wr.AddDeath(0)
	stepUntil(t, g, 5, func() bool { return wr.Phase == war.Resolution })
	// the stat lines: damage and score
	res, _ := f.cp.last(a.ID, "war")["result"].(map[string]any)
	if res == nil {
		t.Fatal("no result")
	}
	for _, x := range res["stats"].([]any) {
		l := x.(map[string]any)
		e := g.ents[uint32(l["id"].(float64))]
		want := g.m.Crafting.Rewards.ContributionScore(e.kills, e.builds, e.mined, e.damage).Total
		if l["damage"] != float64(e.damage) || l["score"] != float64(want) {
			t.Fatalf("stat line %v, want damage %d score %d", l, e.damage, want)
		}
		if e == ea && (want < 2+2+2 || e.damage <= 0) {
			t.Fatalf("a1 score %d damage %d (kill 2 + build 2 + mined 2 + damage)", want, e.damage)
		}
	}
}
