package match

import (
	"bytes"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

func TestMain(m *testing.M) {
	if os.Getenv("SORTIE_SPAWN_HELPER") == "1" { // TestExecSpawnerDiesWithLobby's "lobby"
		p, err := ExecSpawner{}.Spawn("sleep", []string{"60"})
		if err != nil {
			os.Exit(2)
		}
		fmt.Println(p.Pid())
		select {}
	}
	log.SetOutput(io.Discard)
	os.Exit(m.Run())
}

// fakeProc is a match process that never runs.
type fakeProc struct {
	pid    int
	args   []string
	killed bool
	exited bool
}

func (p *fakeProc) Pid() int     { return p.pid }
func (p *fakeProc) Kill() error  { p.killed = true; p.exited = true; return nil }
func (p *fakeProc) Exited() bool { return p.exited }

type fakeSpawner struct {
	mu    sync.Mutex
	procs []*fakeProc
}

func (f *fakeSpawner) Spawn(bin string, args []string) (Process, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	p := &fakeProc{pid: 1000 + len(f.procs), args: append([]string{bin}, args...)}
	f.procs = append(f.procs, p)
	return p, nil
}

// world is a Sortie on a fake clock, spawner and lobby.
type world struct {
	t       *testing.T
	s       *Sortie
	sp      *fakeSpawner
	pub     ed25519.PublicKey
	now     time.Time
	mu      sync.Mutex
	online  map[string]bool
	msgs    map[string][]map[string]any
	fills   []string            // POST /internal/fill calls: "port team n"
	fillErr error               // the fake match server's answer to a fill
	rels    []string            // POST /internal/release calls: "port acct"
	relErr  error               // the fake match server's answer to a release
	weapons map[string][]string // Config.Weapons: owned weapons by account
}

func newWorld(t *testing.T) *world { return newWorldWith(t, nil) }

// newWorldWith is newWorld with edit applied to the Sortie config.
func newWorldWith(t *testing.T, edit func(*Config)) *world {
	t.Helper()
	pub, priv := testKey(t)
	w := &world{t: t, sp: &fakeSpawner{}, pub: pub, now: time.Unix(1_800_000_000, 0),
		online: map[string]bool{}, msgs: map[string][]map[string]any{}}
	clock := func() time.Time { return w.now }
	pool := NewPool(PoolConfig{
		Spawner: w.sp, Bin: "bin/server",
		HTTPPorts: PortRange{8210, 8229}, UDPPorts: PortRange{4610, 4629},
		TicketPub: "PUB", LobbyURL: "http://127.0.0.1:8200/internal/match/", PublicHost: "10.0.0.5",
		FetchInfo: func(port int) (Info, error) {
			return Info{Hash: "H", Port: fmt.Sprint(port - 8210 + 4610), Path: "/play", Host: "10.0.0.5"}, nil
		},
		Fill: func(port int, secret string, team, n int) error {
			w.mu.Lock()
			defer w.mu.Unlock()
			w.fills = append(w.fills, fmt.Sprintf("%d %d %d", port, team, n))
			return w.fillErr
		},
		Release: func(port int, secret, acct string) error {
			w.mu.Lock()
			defer w.mu.Unlock()
			w.rels = append(w.rels, fmt.Sprintf("%d %s", port, acct))
			return w.relErr
		},
		Clock: clock,
	})
	cfg := Config{
		Heads: map[string]int{"war_5": 10, "war_15": 30}, TicketTTL: 60 * time.Second,
		Key: priv, Pool: pool, Clock: clock,
		Notify: func(acct string, v any) bool {
			w.mu.Lock()
			defer w.mu.Unlock()
			if !w.online[acct] {
				return false
			}
			b, _ := json.Marshal(v)
			var m map[string]any
			json.Unmarshal(b, &m)
			w.msgs[acct] = append(w.msgs[acct], m)
			return true
		},
		Look: func(acct, style string) string { return "name-" + acct },
		Weapons: func(acct string) []string {
			w.mu.Lock()
			defer w.mu.Unlock()
			return w.weapons[acct]
		},
	}
	if edit != nil {
		edit(&cfg)
	}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	w.s = s
	t.Cleanup(pool.Close)
	return w
}

// join starts a war_5 for accts (teams alternate: 0, 1, 0, …) on the
// mode's default map.
func (w *world) join(accts ...string) {
	w.t.Helper()
	var es []Entry
	for i, a := range accts {
		w.setOnline(a, true)
		es = append(es, Entry{Acct: a, Style: "guardian", Loadout: []string{"s1"}, Team: i % 2, Nation: NoNation})
	}
	if _, err := w.s.StartWar("war_5", "", es); err != nil {
		w.t.Fatal(err)
	}
}

// setOnline: acct's lobby session is (not) connected (Notify reaches it).
func (w *world) setOnline(acct string, on bool) {
	w.mu.Lock()
	w.online[acct] = on
	w.mu.Unlock()
}

// take returns and forgets acct's messages of type typ.
func (w *world) take(acct, typ string) []map[string]any {
	w.mu.Lock()
	defer w.mu.Unlock()
	var out, rest []map[string]any
	for _, m := range w.msgs[acct] {
		if m["t"] == typ {
			out = append(out, m)
		} else {
			rest = append(rest, m)
		}
	}
	w.msgs[acct] = rest
	return out
}

func (w *world) tick(d time.Duration) {
	w.now = w.now.Add(d)
	w.s.Tick(w.now)
}

// live advances d one second at a time while match id keeps reporting r.
func (w *world) live(id string, d time.Duration, r Report) {
	w.t.Helper()
	for ; d > 0; d -= time.Second {
		w.report(id, r)
		w.tick(time.Second)
	}
}

func (w *world) report(id string, r Report) {
	w.t.Helper()
	if err := w.s.Report(id, r); err != nil {
		w.t.Fatalf("report %s: %v", id, err)
	}
}

// matchID is the id in the -lobby-url of the n-th spawned process.
func (w *world) matchID(n int) string {
	w.t.Helper()
	p := w.sp.procs[n]
	for i, a := range p.args {
		if a == "-lobby-url" {
			u := p.args[i+1]
			return u[len("http://127.0.0.1:8200/internal/match/"):]
		}
	}
	w.t.Fatal("no -lobby-url")
	return ""
}

func players(n int) []string {
	var out []string
	for i := 0; i < n; i++ {
		out = append(out, fmt.Sprintf("p%02d", i))
	}
	return out
}

// sortieOf returns the verified ticket acct got.
func (w *world) sortieOf(acct string) (map[string]any, TicketPayload) {
	w.t.Helper()
	ms := w.take(acct, "sortie")
	if len(ms) != 1 {
		w.t.Fatalf("%s: %d sortie messages", acct, len(ms))
	}
	tp, err := VerifyTicket(w.pub, ms[0]["ticket"].(string), w.now)
	if err != nil {
		w.t.Fatalf("%s: ticket: %v", acct, err)
	}
	return ms[0], tp
}

// startMatch fills war_5 with ps, lets the process report ready and hands
// out the tickets; it returns the match id.
func (w *world) startMatch(ps []string, proc int) string {
	w.t.Helper()
	w.join(ps...)
	w.tick(time.Second)
	if len(w.sp.procs) != proc+1 {
		w.t.Fatalf("%d processes, want %d", len(w.sp.procs), proc+1)
	}
	id := w.matchID(proc)
	if got := w.take(ps[0], "sortie"); len(got) != 0 {
		w.t.Fatal("sortie before the match process reported")
	}
	w.report(id, Report{Phase: "queue", Free: [2]int{5, 5}})
	w.tick(time.Second)
	return id
}

// TestPoolURLIsPath: the browser reaches a match's HTTP (/info, map files)
// through the lobby's same-origin proxy, never at http://host:port (mixed
// content on an https page).
func TestPoolURLIsPath(t *testing.T) {
	p := NewPool(PoolConfig{PublicHost: "play.example"})
	if got := p.URL(&Match{HTTPPort: 8181}); got != "/m/8181" {
		t.Fatalf("URL %q, want /m/8181", got)
	}
}

// TestSortieOffer: the lobby's PoolConfig.Offer goes with every sortie's info.
func TestSortieOffer(t *testing.T) {
	w := newWorld(t)
	w.s.cfg.Pool.cfg.Offer = "both"
	w.startMatch(players(10), 0)
	m, _ := w.sortieOf("p00")
	if info := m["info"].(map[string]any); info["offer"] != "both" || info["host"] != "10.0.0.5" {
		t.Fatalf("sortie info %v", info)
	}
}

// TestSpawnArgsCertFiles: the lobby hands its certificate files to every match.
func TestSpawnArgsCertFiles(t *testing.T) {
	sp := &fakeSpawner{}
	p := NewPool(PoolConfig{Spawner: sp, Bin: "bin/server", HTTPPorts: PortRange{8180, 8181}, UDPPorts: PortRange{4580, 4581},
		CertFile: "/etc/rw/play.crt", KeyFile: "/etc/rw/play.key"})
	if _, err := p.Acquire("war_5", 5); err != nil {
		t.Fatal(err)
	}
	args := sp.procs[0].args
	i := slices.Index(args, "-cert-file")
	j := slices.Index(args, "-key-file")
	if i < 0 || j < 0 || args[i+1] != "/etc/rw/play.crt" || args[j+1] != "/etc/rw/play.key" {
		t.Fatalf("args %q", args)
	}
}

func TestSpawnArgs(t *testing.T) {
	w := newWorld(t)
	w.startMatch(players(10), 0)
	secret := w.s.cfg.Pool.matches[w.matchID(0)].secret
	if len(secret) != 32 {
		t.Fatalf("secret %q", secret)
	}
	want := []string{"bin/server", "-mode", "war_5", "-http", ":8210", "-addr", ":4610", "-ticket-pub", "PUB",
		"-lobby-url", "http://127.0.0.1:8200/internal/match/" + w.matchID(0), "-lobby-secret", secret, "-public-host", "10.0.0.5"}
	if got := w.sp.procs[0].args; !slices.Equal(got, want) {
		t.Fatalf("args\n got %q\nwant %q", got, want)
	}
	m, tp := w.sortieOf("p00")
	info := m["info"].(map[string]any)
	if _, ok := info["offer"]; ok {
		t.Fatalf("no Offer configured: none in the sortie (%v)", info)
	}
	if m["mode"] != "war_5" || info["port"] != "4610" || info["hash"] != "H" || info["path"] != "/play" ||
		m["url"] != "/m/8210" {
		t.Fatalf("sortie %v", m)
	}
	if tp.Acct != "p00" || tp.Name != "name-p00" || tp.Style != "guardian" || tp.Mode != "war_5" ||
		!slices.Equal(tp.Loadout, []string{"s1"}) ||
		tp.Exp != w.now.Add(60*time.Second).Unix() || tp.Team != 0 {
		t.Fatalf("ticket %+v", tp)
	}
	if _, tp1 := w.sortieOf("p01"); tp1.Team != 1 || tp1.Match != tp.Match {
		t.Fatalf("p01 ticket %+v", tp1)
	}
}

func TestMatchProcessDeath(t *testing.T) {
	w := newWorld(t)
	ps := players(10)
	id := w.startMatch(ps, 0)
	w.report(id, Report{Phase: "preparation", Seated: ps})
	for _, p := range ps {
		w.take(p, "sortie")
		w.take(p, "queue")
	}
	w.tick(9 * time.Second)
	if w.sp.procs[0].killed || len(w.sp.procs) != 1 {
		t.Fatal("killed too early")
	}
	w.tick(time.Second) // 10 s without a report
	if !w.sp.procs[0].killed {
		t.Fatal("dead match not killed")
	}
	if len(w.sp.procs) != 1 {
		t.Fatalf("%d processes, want none started (the room decides)", len(w.sp.procs))
	}
	if err := w.s.Report(id, Report{Phase: "active"}); err == nil {
		t.Fatal("dead match still accepts reports")
	}
	// the same ten may start again: a new process with a new id
	w.join(ps...)
	w.tick(time.Second)
	if id2 := w.matchID(1); id2 == id {
		t.Fatal("new match reuses the dead id")
	}
}

func TestExitedProcessIsDead(t *testing.T) {
	w := newWorld(t)
	ps := players(10)
	w.join(ps...)
	w.tick(time.Second)
	w.sp.procs[0].exited = true // crashed while starting
	w.tick(time.Second)
	if _, err := w.s.StartWar("war_5", "", []Entry{{Acct: ps[0], Team: 0}}); !errors.Is(err, ErrBackoff) {
		t.Fatalf("start within the backoff: %v", err)
	}
	w.tick(4 * time.Second)
	if len(w.sp.procs) != 1 {
		t.Fatal("restarted within the backoff")
	}
	w.tick(time.Second)
	if _, err := w.s.StartWar("war_5", "", []Entry{{Acct: ps[0], Team: 0}}); err != nil || len(w.sp.procs) != 2 {
		t.Fatalf("%d processes (%v), want a restart after the backoff", len(w.sp.procs), err)
	}
}

// takeFills returns and clears the fill calls so far.
func (w *world) takeFills() []string {
	w.mu.Lock()
	defer w.mu.Unlock()
	out := w.fills
	w.fills = nil
	return out
}

// TestBotFillCallsFill: a batch short of the head count makes the lobby
// POST /internal/fill {team,n} to its match once the match is ready (the
// tickets go out at the same tick), once per team, never again.
func TestBotFillCallsFill(t *testing.T) {
	w := newWorld(t)
	w.join("a", "b", "c")
	w.tick(time.Second)
	if len(w.sp.procs) != 1 {
		t.Fatal("no match")
	}
	if f := w.takeFills(); len(f) != 0 {
		t.Fatalf("fill before the match reported: %v", f)
	}
	w.report(w.matchID(0), Report{Phase: "queue", Free: [2]int{5, 5}})
	w.tick(time.Second)
	if f := w.takeFills(); !slices.Equal(f, []string{"8210 0 3", "8210 1 4"}) {
		t.Fatalf("fills %v, want [8210 0 3, 8210 1 4] (a,c on team 0, b on team 1)", f)
	}
	w.sortieOf("a")
	w.live(w.matchID(0), 3*time.Second, Report{Phase: "preparation", Seated: []string{"a", "b", "c"}})
	if f := w.takeFills(); len(f) != 0 {
		t.Fatalf("fill repeated: %v", f)
	}
}

// TestBotFillRetried: a fill the match server refused is asked again on
// the next tick, and only until it succeeds.
func TestBotFillRetried(t *testing.T) {
	w := newWorld(t)
	w.join("a", "b", "c")
	w.tick(time.Second)
	id := w.matchID(0)
	w.report(id, Report{Phase: "queue", Free: [2]int{5, 5}})
	w.fillErr = errors.New("503")
	w.tick(time.Second)
	if f := w.takeFills(); len(f) != 2 {
		t.Fatalf("fills %v", f)
	}
	w.fillErr = nil
	w.live(id, time.Second, Report{Phase: "queue", Free: [2]int{5, 5}})
	if f := w.takeFills(); !slices.Equal(f, []string{"8210 0 3", "8210 1 4"}) {
		t.Fatalf("retry %v", f)
	}
	w.live(id, 2*time.Second, Report{Phase: "queue", Free: [2]int{5, 5}})
	if f := w.takeFills(); len(f) != 0 {
		t.Fatalf("fill after success: %v", f)
	}
}

// TestFullBatchNoFill: a full batch asks for no bots.
func TestFullBatchNoFill(t *testing.T) {
	w := newWorld(t)
	w.startMatch(players(10), 0)
	w.tick(time.Second)
	if f := w.takeFills(); len(f) != 0 {
		t.Fatalf("fills for a full batch: %v", f)
	}
}

// TestFillHTTP: the default Fill POSTs {"team","n"} to
// 127.0.0.1:<port>/internal/fill.
func TestFillHTTP(t *testing.T) {
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		got = append(got, r.Method+" "+r.URL.Path+" "+r.Header.Get(SecretHeader)+" "+string(b))
		if r.URL.Path != "/internal/fill" {
			http.NotFound(rw, r)
		}
	}))
	defer srv.Close()
	port := srv.Listener.Addr().(*net.TCPAddr).Port
	if err := fillBots(port, "s3cret", 1, 4); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(got, []string{`POST /internal/fill s3cret {"team":1,"n":4}`}) {
		t.Fatalf("requests %q", got)
	}
}

// TestSeatedTicketKept: a player listed in the match's seated is not
// given back to the queue when its ticket's exp passes.
func TestSeatedTicketKept(t *testing.T) {
	w := newWorld(t)
	ps := players(10)
	id := w.startMatch(ps, 0)
	for _, p := range ps {
		w.sortieOf(p)
	}
	w.live(id, 120*time.Second, Report{Phase: "active", Seated: ps})
	for _, p := range ps {
		if ms := w.take(p, "sortie"); len(ms) != 0 {
			t.Fatalf("%s got a second ticket", p)
		}
	}
}

func TestReuseIdleMatch(t *testing.T) {
	w := newWorld(t)
	ps := players(10)
	id := w.startMatch(ps, 0)
	w.report(id, Report{Phase: "resolution", Result: &Result{Winner: 0}})
	w.report(id, Report{Phase: "queue", Free: [2]int{5, 5}})
	qs := players(20)[10:]
	w.join(qs...)
	w.tick(time.Second)
	if len(w.sp.procs) != 1 {
		t.Fatalf("%d processes, want the idle one reused", len(w.sp.procs))
	}
	if _, tp := w.sortieOf(qs[0]); tp.Match[:len(id)] != id {
		t.Fatalf("ticket for %s", tp.Match)
	}
}

func TestResultOnce(t *testing.T) {
	w := newWorld(t)
	ps := players(10)
	id := w.startMatch(ps, 0)
	res := &Result{Winner: 1, Players: []PlayerResult{
		{Acct: "p00", Team: 0, Kills: 2, Deaths: 3},
		{Acct: "p01", Team: 1, Kills: 4, Deaths: 1},
		{Acct: "bot-1", Team: 1, Bot: true},
		{Acct: "stranger", Team: 1, Kills: 99},
	}}
	w.report(id, Report{Phase: "resolution", Result: res})
	w.report(id, Report{Phase: "resolution", Result: res}) // heartbeat repeats it
	if r := w.take("p01", "result"); len(r) != 1 || r[0]["won"] != true || r[0]["kills"] != 4.0 || r[0]["draw"] != nil {
		t.Fatalf("p01 result %v", r)
	}
	if r := w.take("p00", "result"); len(r) != 1 || r[0]["won"] != false || r[0]["deaths"] != 3.0 {
		t.Fatalf("p00 result %v", r)
	}
	if r := w.take("stranger", "result"); len(r) != 0 {
		t.Fatalf("a player without a seat got %v", r)
	}
	w.setOnline("p00", false)
	w.setOnline("p00", true)
	if r := w.take("p00", "result"); len(r) != 0 {
		t.Fatalf("result delivered twice: %v", r)
	}
}

func TestResultDraw(t *testing.T) {
	w := newWorld(t)
	id := w.startMatch(players(10), 0)
	w.report(id, Report{Phase: "resolution", Result: &Result{Winner: -1, Players: []PlayerResult{{Acct: "p00", Team: 0, Kills: 1}}}})
	if r := w.take("p00", "result"); len(r) != 1 || r[0]["won"] != false || r[0]["draw"] != true {
		t.Fatalf("draw result %v", r)
	}
}

func TestReportHandler(t *testing.T) {
	w := newWorld(t)
	w.join(players(10)...)
	w.tick(time.Second)
	id := w.matchID(0)
	h := w.s.Handler()
	secret := w.s.cfg.Pool.matches[id].secret
	post := func(remote, path string, body any) *httptest.ResponseRecorder {
		b, _ := json.Marshal(body)
		r := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(b))
		r.RemoteAddr = remote
		r.Header.Set(SecretHeader, secret)
		rr := httptest.NewRecorder()
		h.ServeHTTP(rr, r)
		return rr
	}
	if rr := post("192.0.2.1:5555", "/internal/match/"+id, Report{Phase: "queue"}); rr.Code != http.StatusForbidden {
		t.Fatalf("remote report: %d", rr.Code)
	}
	if rr := post("127.0.0.1:5555", "/internal/match/nope", Report{Phase: "queue"}); rr.Code != http.StatusNotFound {
		t.Fatalf("unknown id: %d", rr.Code)
	}
	// M3: loopback without the match's secret (a reverse proxy on the same host) is refused
	secret = "0123456789abcdef0123456789abcdef"
	if rr := post("127.0.0.1:5555", "/internal/match/"+id, Report{Phase: "active"}); rr.Code != http.StatusNotFound {
		t.Fatalf("report without the secret: %d", rr.Code)
	}
	secret = w.s.cfg.Pool.matches[id].secret
	rr := post("127.0.0.1:5555", "/internal/match/"+id, Report{Phase: "queue", Free: [2]int{5, 5}})
	if rr.Code != http.StatusNoContent || rr.Body.Len() != 0 {
		t.Fatalf("report: %d %q, want 204 and no body", rr.Code, rr.Body)
	}
}

func TestExecSpawnerKill(t *testing.T) {
	p, err := ExecSpawner{}.Spawn("sleep", []string{"30"})
	if err != nil {
		t.Skip("no sleep binary:", err)
	}
	if p.Pid() <= 0 || p.Exited() {
		t.Fatalf("pid %d exited %v", p.Pid(), p.Exited())
	}
	if err := p.Kill(); err != nil {
		t.Fatal(err)
	}
	for end := time.Now().Add(2 * time.Second); !p.Exited(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("not exited after kill")
		}
	}
}

func TestLoadOrCreateKey(t *testing.T) {
	path := t.TempDir() + "/k"
	k1, err := LoadOrCreateKey(path)
	if err != nil {
		t.Fatal(err)
	}
	st, _ := os.Stat(path)
	if st.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", st.Mode())
	}
	k2, err := LoadOrCreateKey(path)
	if err != nil || !k1.Equal(k2) {
		t.Fatalf("reload: %v", err)
	}
}

// TestExpiredTicketGetsFillBot (C1): of a 2-player batch, b's ticket
// expires unused. The lobby asks the match for one more bot on b's team, so
// both teams fill and the war can start (Queue → Preparation needs both
// teams full).
func TestExpiredTicketGetsFillBot(t *testing.T) {
	w := newWorld(t)
	w.join("a", "b")
	w.tick(time.Second)
	id := w.matchID(0)
	w.report(id, Report{Phase: "queue", Free: [2]int{5, 5}})
	w.tick(time.Second)
	if f := w.takeFills(); !slices.Equal(f, []string{"8210 0 4", "8210 1 4"}) {
		t.Fatalf("fills %v", f)
	}
	w.sortieOf("a")
	w.sortieOf("b")
	q := Report{Phase: "queue", Free: [2]int{0, 1}, Bots: [2]int{4, 4}, Seated: []string{"a"}}
	w.live(id, 59*time.Second, q)
	if f := w.takeFills(); len(f) != 0 {
		t.Fatalf("fill before b's ticket expired: %v", f)
	}
	w.live(id, 2*time.Second, q)
	if f := w.takeFills(); !slices.Equal(f, []string{"8210 1 5"}) {
		t.Fatalf("fills after b's ticket expired %v, want [8210 1 5]", f)
	}
	w.live(id, 3*time.Second, Report{Phase: "preparation", Bots: [2]int{4, 5}, Seated: []string{"a"}})
	if f := w.takeFills(); len(f) != 0 {
		t.Fatalf("fill repeated: %v", f)
	}
}

// TestLeaverBeforeWarGetsFillBot (C1): a seated player who gives up its
// seat in Queue or Preparation is replaced by a bot; once the war is
// Active nobody is.
func TestLeaverBeforeWarGetsFillBot(t *testing.T) {
	w := newWorld(t)
	ps := players(10)
	id := w.startMatch(ps, 0)
	w.live(id, time.Second, Report{Phase: "queue", Free: [2]int{0, 0}, Seated: ps})
	w.live(id, time.Second, Report{Phase: "queue", Free: [2]int{1, 0}, Seated: ps[1:]}) // p00 (team 0) left
	if f := w.takeFills(); !slices.Equal(f, []string{"8210 0 1"}) {
		t.Fatalf("fills %v, want [8210 0 1]", f)
	}
	w.live(id, time.Second, Report{Phase: "preparation", Free: [2]int{0, 1}, Bots: [2]int{1, 0}, Seated: ps[2:]}) // p01 (team 1)
	if f := w.takeFills(); !slices.Equal(f, []string{"8210 1 1"}) {
		t.Fatalf("fills %v, want [8210 1 1]", f)
	}
	w.live(id, time.Second, Report{Phase: "active", Free: [2]int{1, 0}, Bots: [2]int{1, 1}, Seated: ps[3:]}) // p02 (team 0)
	if f := w.takeFills(); len(f) != 0 {
		t.Fatalf("fill during the war: %v", f)
	}
}

// TestReuseNeedsFreeTeams (I2): a process whose last war's players still
// hold seats (offline within the reserve) is not given the next batch; a
// new one is started. Fill bots left in it count as free.
func TestReuseNeedsFreeTeams(t *testing.T) {
	w := newWorld(t)
	ps := players(10)
	id := w.startMatch(ps, 0)
	w.report(id, Report{Phase: "resolution", Result: &Result{Winner: 0}})
	w.report(id, Report{Phase: "queue", Free: [2]int{2, 5}}) // 3 of team 0 still reserved
	w.join(players(20)[10:]...)
	w.tick(time.Second)
	if len(w.sp.procs) != 2 {
		t.Fatalf("%d processes, want a new one (the old one has 2+5 free for 5+5)", len(w.sp.procs))
	}

	w2 := newWorld(t)
	id = w2.startMatch(ps, 0)
	w2.report(id, Report{Phase: "resolution", Result: &Result{Winner: 0}})
	w2.report(id, Report{Phase: "queue", Free: [2]int{2, 5}, Bots: [2]int{3, 0}}) // bots of a war nobody came to
	w2.join(players(20)[10:]...)
	w2.tick(time.Second)
	if len(w2.sp.procs) != 1 {
		t.Fatalf("%d processes, want the old one reused", len(w2.sp.procs))
	}
	if f := w2.takeFills(); !slices.Equal(f, []string{"8210 0 0"}) {
		t.Fatalf("fills %v, want the leftover bots sent away [8210 0 0]", f)
	}
}

// TestDeadPortSkipped (I3): a process that dies before its first report
// (its port is held by an orphan or a foreign process) makes the pool try
// the next port pair after the backoff, not the same one for ever.
func TestDeadPortSkipped(t *testing.T) {
	w := newWorld(t)
	w.join(players(10)...)
	w.tick(time.Second)
	w.sp.procs[0].exited = true // bind failed on :8210
	w.tick(time.Second)
	w.tick(5 * time.Second)
	w.join(players(10)...)
	if len(w.sp.procs) != 2 {
		t.Fatalf("%d processes", len(w.sp.procs))
	}
	if got := w.sp.procs[1].args[4]; got != ":8211" {
		t.Fatalf("restarted on %s, want :8211", got)
	}
	// once a process on a port has reported, its port is fine again
	w.report(w.matchID(1), Report{Phase: "queue", Free: [2]int{5, 5}})
	if len(w.s.cfg.Pool.portWait) != 1 {
		t.Fatalf("port waits %v, want only :8210", w.s.cfg.Pool.portWait)
	}
}

// TestExecSpawnerDiesWithLobby (I3): a match process is killed when the
// lobby process dies (here the lobby is a helper copy of this test binary,
// killed with SIGKILL, so no deferred cleanup runs).
func TestExecSpawnerDiesWithLobby(t *testing.T) {
	if _, err := exec.LookPath("sleep"); err != nil || runtime.GOOS != "linux" {
		t.Skip("needs Linux and sleep")
	}
	cmd := exec.Command(os.Args[0], "-test.run=^$")
	cmd.Env = append(os.Environ(), "SORTIE_SPAWN_HELPER=1")
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	var pid int
	if _, err := fmt.Fscan(out, &pid); err != nil || pid <= 0 {
		cmd.Process.Kill()
		t.Fatalf("helper pid: %v", err)
	}
	alive := func() bool { return syscall.Kill(pid, 0) == nil && !zombie(pid) }
	if !alive() {
		t.Fatal("match not running")
	}
	cmd.Process.Kill()
	cmd.Wait()
	for end := time.Now().Add(3 * time.Second); alive(); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			syscall.Kill(pid, syscall.SIGKILL)
			t.Fatal("match process outlived the lobby")
		}
	}
}

// zombie: pid has exited and waits for its (re)parent to reap it.
func zombie(pid int) bool {
	b, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return true
	}
	s := string(b)
	i := strings.LastIndexByte(s, ')')
	return i < 0 || i+2 >= len(s) || s[i+2] == 'Z'
}

func TestTicketWeaponsFromConfig(t *testing.T) {
	w := newWorld(t)
	w.weapons = map[string][]string{"p00": {"storm_staff"}}
	ps := players(10)
	w.startMatch(ps, 0)
	_, tp := w.sortieOf("p00")
	if !reflect.DeepEqual(tp.Weapons, []string{"storm_staff"}) {
		t.Fatalf("p00 ticket weapons = %v, want [storm_staff]", tp.Weapons)
	}
	if _, tp := w.sortieOf("p01"); tp.Weapons != nil {
		t.Fatalf("p01 ticket weapons = %v, want none", tp.Weapons)
	}
}

// TestMatchStatsSumsReports: the counters the matches report are summed
// for the admin /stats (sessions of the live matches, bytes and refusals
// since the start, the highest tick p95); a dead match's sessions leave
// the sum but its bytes and refusals stay.
func TestMatchStatsSumsReports(t *testing.T) {
	w := newWorld(t)
	if st := w.s.MatchStats(); st.Sessions != 0 || st.BytesIn != 0 || len(st.Refusals) != 0 {
		t.Fatalf("fresh: %+v", st)
	}
	a := w.startMatch(players(10), 0)
	w.report(a, Report{Phase: "active", Stats: &MatchStats{Sessions: 10, SessionsWS: 1, BytesIn: 100, BytesOut: 1000,
		TickP95Ms: 2, Refusals: map[string]uint64{"per_ip": 1}}})
	b := w.startMatch(players(20)[10:], 1)
	w.report(b, Report{Phase: "active", Stats: &MatchStats{Sessions: 8, BytesIn: 50, BytesOut: 500, TickP95Ms: 3.5,
		Refusals: map[string]uint64{"per_ip": 2}}})
	st := w.s.MatchStats()
	if st.Sessions != 18 || st.SessionsWS != 1 || st.BytesIn != 150 || st.BytesOut != 1500 || st.TickP95Ms != 3.5 ||
		st.Refusals["per_ip"] != 3 {
		t.Fatalf("two matches: %+v", st)
	}
	// a newer report replaces the match's counters (they are totals, not deltas)
	w.report(a, Report{Phase: "active", Stats: &MatchStats{Sessions: 9, BytesIn: 120, BytesOut: 1100, TickP95Ms: 1,
		Refusals: map[string]uint64{"per_ip": 1}}})
	if st := w.s.MatchStats(); st.Sessions != 17 || st.BytesIn != 170 || st.Refusals["per_ip"] != 3 {
		t.Fatalf("newer report: %+v", st)
	}
	// a report without stats (an older match) keeps the last counters
	w.report(a, Report{Phase: "active"})
	if st := w.s.MatchStats(); st.Sessions != 17 {
		t.Fatalf("report without stats: %+v", st)
	}
	// b dies: its sessions leave the sum, its bytes and refusals stay
	w.sp.procs[1].exited = true
	w.report(a, Report{Phase: "active"})
	w.tick(time.Second)
	st = w.s.MatchStats()
	if st.Sessions != 9 || st.SessionsWS != 0 || st.BytesIn != 170 || st.BytesOut != 1600 || st.TickP95Ms != 1 ||
		st.Refusals["per_ip"] != 3 {
		t.Fatalf("after b died: %+v", st)
	}
	// the snapshot is a copy: changing it does not change the pool's
	st.Refusals["per_ip"] = 99
	if w.s.MatchStats().Refusals["per_ip"] != 3 {
		t.Fatal("MatchStats shares its refusals map")
	}
}

// TestTicketHorseFromConfig (M14): a war ticket carries the account's
// equipped horse gear; a trial (PvE) ticket never does.
func TestTicketHorseFromConfig(t *testing.T) {
	set := map[string]string{"saddle": "saddle_war", "shoes": "shoes_plain", "barding": "barding_iron", "reins": "reins_plain"}
	horse := func(c *Config) {
		c.Horse = func(acct string) map[string]string {
			if acct == "p00" {
				return set
			}
			return nil
		}
	}
	w := newWorldWith(t, horse)
	w.startMatch(players(10), 0)
	if _, tp := w.sortieOf("p00"); !reflect.DeepEqual(tp.Horse, set) {
		t.Fatalf("p00 ticket horse = %v", tp.Horse)
	}
	if _, tp := w.sortieOf("p01"); tp.Horse != nil {
		t.Fatalf("p01 ticket horse = %v, want none (starters)", tp.Horse)
	}
}

// Acquire is AcquireMap on the server's default map with per seats a team.
func (p *Pool) Acquire(mode string, per int) (*Match, error) {
	return p.AcquireMap(mode, "", [2]int{per, per})
}
