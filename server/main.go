// Command server is the game server: HTTP (/info and the built client) plus
// WebTransport over HTTP/3 for the game sessions.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"ryoiki/data"
	"ryoiki/devbot"
	"ryoiki/mapdata"
	"ryoiki/match"
	"ryoiki/wtserve"
)

// options are the command-line flags.
type options struct {
	httpAddr, wtAddr       string
	masterPath, tuningPath string
	mapDir, mode           string
	warSec                 int // -war-sec: this war's length (0 = the mode's max_duration_sec)
	devBots                int
	devBotCrystals         int
	devStats               bool
	practice               bool
	static, publicHost     string
	transport              string // the page's default transport (/info): ws | wt
	wsDeflate              string // -ws-deflate: off | msg | ctx (wtserve.ParseWSCompression)
	ticketPub, lobbyURL    string
	lobbySecret            string
	certFile, keyFile      string
	allowDirect            bool
	holdSeats              bool
	devCrafted             bool
	devBotCrafted          string  // none|all|even (in-process dev bots' crafted loadouts)
	devBotAI               string  // dev and fill bots' AI (devbot.ParseAISpec)
	devBotDifficulty       float64 // their skill level centre (devbot Config.Difficulty)
	devMaxPerIP            int     // sessions per remote IP (0 = wtserve.MaxSessionsPerIP)
	devWTRefuse            bool    // the WebTransport gate refuses every CONNECT (fallback tests)
	devDrop                bool    // POST /debug/drop closes the human sessions (reconnect tests)
}

// maxWarSec caps -war-sec (an hour).
const maxWarSec = 3600

// errOption is a flag value parseOptions refuses after the flag set took it
// (the flag set did not print it).
var errOption = errors.New("bad option")

// parseOptions reads the flags (args without the program name).
func parseOptions(args []string) (*options, error) {
	o := &options{}
	fs := flag.NewFlagSet("server", flag.ContinueOnError)
	fs.StringVar(&o.httpAddr, "http", ":8100", "HTTP address for /info and the static client")
	fs.StringVar(&o.wtAddr, "addr", ":4500", "WebTransport (UDP/QUIC) listen address")
	fs.StringVar(&o.masterPath, "master", "data/master.json", "master data file")
	fs.StringVar(&o.tuningPath, "tuning", "data/tuning.json", "tuning data file")
	fs.StringVar(&o.mapDir, "map", "maps/twin_river_5", "map directory (its base name is the master map id)")
	fs.StringVar(&o.mode, "mode", "war_5", "mode id from master.json modes")
	fs.IntVar(&o.warSec, "war-sec", 0, "the war's length in seconds (a battle room's 試合時間): the gauge damage is scaled so the war drains as far as one of the mode's own length (0 = the mode's max_duration_sec)")
	fs.IntVar(&o.devBots, "dev-bots", 0, "development only: number of test bots that join as clients (0 = none)")
	fs.IntVar(&o.devBotCrystals, "dev-bot-crystals", 0, "development only: crystals each dev bot holds at the war start, at most personal_crystal_cap (0 = initial_crystals like everyone; humans are never affected)")
	fs.BoolVar(&o.devStats, "dev-stats", false, "development only: serve tick and economy statistics at /debug/stats (load test)")
	fs.BoolVar(&o.practice, "practice", false, "place two practice dummies near each base")
	fs.StringVar(&o.static, "static", "client/dist", "directory of the built client (optional)")
	fs.StringVar(&o.publicHost, "public-host", defaultPublicHost(), "host the browser should use for WebTransport (empty = same as page)")
	fs.StringVar(&o.wsDeflate, "ws-deflate", "off", "WebSocket permessage-deflate: off, msg (each message on its own) or ctx (a 32 KB window per session, about 1.3 MB of memory each)")
	fs.StringVar(&o.transport, "transport", wtserve.DefaultTransport(), "the transport a page opened on this server starts on: ws (the WebSocket through this HTTP origin) or wt (WebTransport first); default $"+wtserve.TransportEnv+" or ws")
	fs.StringVar(&o.ticketPub, "ticket-pub", "", "lobby ticket key (Ed25519 public key, std base64): a join needs a ticket signed by it (empty = no tickets, direct joins)")
	fs.BoolVar(&o.allowDirect, "allow-direct", false, "with -ticket-pub: also take joins without a ticket")
	fs.BoolVar(&o.holdSeats, "hold-seats", false, "with -ticket-pub (battle rooms): a ticket holder's seat is held for the whole war, and a fresh ticket of its account takes it back (reconnect.go)")
	fs.StringVar(&o.lobbySecret, "lobby-secret", "", "sent with every report and required on POST /internal/fill (the lobby makes one per match)")
	fs.StringVar(&o.lobbyURL, "lobby-url", "", "report phase, free seats, seated accounts and results to this lobby URL (its last path element is the match id); enables POST /internal/fill")
	fs.StringVar(&o.certFile, "cert-file", "", "PEM certificate (chain) for WebTransport, reloaded when it changes (the lobby passes its own; empty = self-signed + hash, local dev)")
	fs.StringVar(&o.keyFile, "key-file", "", "PEM private key of -cert-file")
	fs.BoolVar(&o.devCrafted, "dev-crafted", false, "development only: a join without a ticket (not a lobby fill bot) owns every crafted weapon")
	fs.Float64Var(&o.devBotDifficulty, "dev-bot-difficulty", 0, "development only: v2 dev bots' skill level centre, 0..1 (0 = the default)")
	fs.StringVar(&o.devBotAI, "dev-bot-ai", "", "development only: dev bots' AI: v1, v2 (team tactics), or per team v2/v1; empty = the default")
	fs.StringVar(&o.devBotCrafted, "dev-bot-crafted", "none", "development only: dev bots join with a crafted loadout: none, all or even (even bot index)")
	fs.IntVar(&o.devMaxPerIP, "dev-max-per-ip", 0, "development only: open sessions allowed per remote IP (0 = 20; a local load test from one IP needs more)")
	fs.BoolVar(&o.devWTRefuse, "dev-wt-refuse", false, "development only: refuse every WebTransport session at the CONNECT (pages fall back to the WebSocket)")
	fs.BoolVar(&o.devDrop, "dev-drop", false, "development only: POST /debug/drop (this machine only) closes every human session as a lost connection (?transport=wt|ws: only those)")
	if err := fs.Parse(args); err != nil {
		return nil, err
	}
	if o.warSec < 0 || o.warSec > maxWarSec {
		return nil, fmt.Errorf("%w: -war-sec %d: want 0..%d", errOption, o.warSec, maxWarSec)
	}
	if (o.certFile == "") != (o.keyFile == "") {
		return nil, fmt.Errorf("%w: -cert-file and -key-file go together", errOption)
	}
	if o.devBotDifficulty < 0 || o.devBotDifficulty > 1 {
		return nil, fmt.Errorf("%w: -dev-bot-difficulty %g: want 0..1", errOption, o.devBotDifficulty)
	}
	if _, _, err := devbot.ParseAISpec(o.devBotAI); err != nil {
		return nil, fmt.Errorf("%w: -dev-bot-ai: %v", errOption, err)
	}
	switch o.devBotCrafted {
	case "none", "all", "even":
	default:
		return nil, fmt.Errorf("%w: -dev-bot-crafted %q: want none, all or even", errOption, o.devBotCrafted)
	}
	if o.devBotCrafted != "none" && !o.devCrafted {
		// the bots' crafted loadouts would be refused at join (they own nothing)
		return nil, fmt.Errorf("%w: -dev-bot-crafted %s needs -dev-crafted", errOption, o.devBotCrafted)
	}
	if _, err := wtserve.ParseWSCompression(o.wsDeflate); err != nil {
		return nil, fmt.Errorf("%w: %v", errOption, err)
	}
	if err := wtserve.CheckTransport(o.transport); err != nil {
		return nil, fmt.Errorf("%w: -transport: %v", errOption, err)
	}
	return o, nil
}

func main() {
	o, err := parseOptions(os.Args[1:])
	if errors.Is(err, flag.ErrHelp) {
		os.Exit(0)
	} else if err != nil {
		if errors.Is(err, errOption) {
			fmt.Fprintln(os.Stderr, err)
		}
		os.Exit(2) // the flag set printed the problem and the usage
	}
	wtserve.WSCompression, _ = wtserve.ParseWSCompression(o.wsDeflate) // checked in parseOptions
	m, err := data.Load(o.masterPath, o.tuningPath)
	if err != nil {
		log.Fatalf("load data: %v", err)
	}
	rules, err := m.Rules(o.mode)
	if err != nil {
		log.Fatalf("mode %q: %v", o.mode, err)
	}
	if o.warSec > 0 && o.warSec != rules.Mode.MaxDurationSec {
		rules = rules.WithWarLength(o.warSec)
		log.Printf("war length %d s (mode %d s): territory %.3f/tick, death %.3f, building unit %.3f", o.warSec, m.Modes[o.mode].MaxDurationSec,
			float64(rules.TerritoryDmgMilli)/1000, float64(rules.DeathDmgMilli)/1000, float64(rules.BuildingUnitMilli)/1000)
	}
	mapName := filepath.Base(filepath.Clean(o.mapDir))
	def := m.Maps[mapName]
	if def == nil {
		log.Fatalf("map %q is not in master.json maps", mapName)
	}
	params, err := m.SimParams()
	if err != nil {
		log.Fatalf("sim params: %v", err)
	}
	mp, err := mapdata.Load(o.mapDir, def, params)
	if err != nil {
		log.Fatalf("load map: %v", err)
	}
	game := NewGame(m, rules, mp)
	game.MapID = mapName
	if o.practice {
		game.EnablePractice()
	}
	if def.Tutorial {
		if o.practice {
			log.Fatal("-practice on a tutorial map")
		}
		pts, err := tutorialPoints(o.mapDir)
		if err != nil {
			log.Fatalf("tutorial: %v", err)
		}
		game.EnableTutorial(pts)
		log.Printf("tutorial map: the tutorial director runs")
	}
	if def.Range {
		if o.practice {
			log.Fatal("-practice on a practice range map")
		}
		spec, err := loadRangeSpec(o.mapDir)
		if err != nil {
			log.Fatalf("range: %v", err)
		}
		game.EnableRange(spec)
		log.Printf("range map: the practice range director runs (%d dummies)", len(spec.Dummies))
	}
	game.HoldSeats = o.holdSeats
	if o.holdSeats {
		log.Printf("hold seats: a ticket holder's seat is kept for the whole war")
	}
	cfg := ServerConfig{Version: m.Version, Map: mapName, Mode: o.mode, Game: game, AllowDirect: o.allowDirect, DevCrafted: o.devCrafted, MaxPerIP: o.devMaxPerIP, RefuseWT: o.devWTRefuse}
	if o.devWTRefuse {
		log.Printf("dev wt refuse: every WebTransport CONNECT is refused (development only)")
	}
	if o.devCrafted {
		log.Printf("dev crafted: joins without a ticket own every crafted weapon (development only)")
	}
	if o.ticketPub != "" {
		if o.lobbyURL == "" {
			log.Fatal("-ticket-pub needs -lobby-url (its last path element is the match id tickets are checked against)")
		}
		if cfg.TicketPub, err = parseTicketPub(o.ticketPub); err != nil {
			log.Fatal(err)
		}
		// the UDP port is reached directly (not through Cloudflare): a session needs a ticket or a welcome's pass (wtgate.go)
		// (-allow-direct takes ticketless joins: no gate)
		if !o.allowDirect {
			cfg.WTPass = wtserve.NewPassKey()
		}
		log.Printf("lobby tickets required (allow direct: %v; WebTransport gated: %v)", o.allowDirect, cfg.WTPass != nil)
	}
	if o.lobbyURL != "" {
		if o.practice {
			log.Fatal("-lobby-url needs a war (not -practice)")
		}
		if cfg.MatchID, err = matchIDOf(o.lobbyURL); err != nil {
			log.Fatal(err)
		}
		game.link = newLobbyLink(o.lobbyURL)
		game.link.secret = o.lobbySecret
		game.link.onLost = func() { os.Exit(3) } // an orphan of a lobby that is gone (I3)
		go game.link.run(context.Background())
		log.Printf("reporting to the lobby at %s (match %s)", o.lobbyURL, cfg.MatchID)
	}
	if o.devBotCrystals > 0 {
		game.devBotCrystals = o.devBotCrystals
		log.Printf("dev bot crystals: %d at the war start (development only; bots only)", o.devBotCrystals)
	}
	if o.devStats {
		game.EnableDevStats()
		log.Printf("dev stats at http://localhost%s/debug/stats (development only)", o.httpAddr)
	}
	game.enablePerfProbe() // perf-probe branch: env RYOIKI_PERF
	go game.Run(context.Background())
	srv := NewServer(cfg)
	if game.link != nil { // the lobby's admin /stats sums the matches' counters
		game.link.setStats(func() match.MatchStats { return srv.OpStats(game) })
	}
	log.Printf("data version %s, mode %s, map %s, practice %v", m.Version, o.mode, mapName, o.practice)
	var filler *botFiller
	if o.devBots > 0 || o.lobbyURL != "" || def.Tutorial {
		bd, err := loadBotData(o.masterPath, o.tuningPath, o.mapDir, mapName, o.mode)
		if err != nil {
			log.Fatalf("bots: %v", err)
		}
		bd.ai, bd.aiTeams, _ = devbot.ParseAISpec(o.devBotAI) // checked in parseOptions
		bd.difficulty = o.devBotDifficulty
		if def.Tutorial && bd.difficulty == 0 {
			bd.difficulty = tutorialBotDifficulty
		}
		startDevBots(context.Background(), srv, o.devBots, bd, o.devBotCrafted)
		if o.lobbyURL != "" || def.Tutorial {
			filler = newBotFiller(srv, bd)
			filler.secret = o.lobbySecret
			filler.hold = def.Tutorial || def.Range // the range never has bots
			game.onWarEnd = filler.dropAll
			if !filler.hold {
				game.standIn = filler.standIn // a battle room's seat a player left (standin.go)
			}
			if def.Tutorial {
				game.tut.fill = filler.fill
			}
		}
	}

	tlsConf, hashB64, err := wtserve.ServerTLS(o.certFile, o.keyFile)
	if err != nil {
		log.Fatalf("certificate: %v", err)
	}
	var gate func(*http.Request) bool
	if cfg.WTPass != nil || cfg.RefuseWT || o.devDrop {
		gate = srv.gateWT
	}
	if _, err := wtserve.ListenGated(o.wtAddr, tlsConf, "/play", gate, srv.handleSession); err != nil {
		log.Fatalf("webtransport: %v", err)
	}
	log.Printf("WebTransport listening on udp %s/play", o.wtAddr)

	_, wtPort, _ := net.SplitHostPort(o.wtAddr)
	hm := httpMux(o, hashB64, wtPort, mapName, game)
	// the WebSocket fallback (the lobby proxies it as /m/<port>/ws)
	hm.Handle("/ws", http.HandlerFunc(srv.handleWebSocket))
	game.perfHandlers(hm)
	if o.devDrop {
		hm.Handle("/debug/drop", srv.dropHandler())
		log.Printf("dev drop: POST http://127.0.0.1%s/debug/drop closes the human sessions (development only)", o.httpAddr)
	}
	if filler != nil && o.lobbyURL != "" { // -lobby-url: the lobby asks for bots (loopback callers only)
		hm.Handle("/internal/fill", filler.handler())
		hm.Handle("/internal/release", releaseHandler(game, o.lobbySecret))
	}
	log.Printf("HTTP listening on %s (/info)", o.httpAddr)
	if o.publicHost != "" {
		log.Printf("WSL detected: open http://localhost%s in Chrome (WebTransport -> %s)", o.httpAddr, o.publicHost)
	}
	hs := &http.Server{Addr: o.httpAddr, Handler: hm, BaseContext: func(net.Listener) context.Context { return context.Background() }}
	log.Fatal(hs.ListenAndServe())
}

// httpMux is the HTTP side: /info, the map files, the built client and,
// with -dev-stats only, /debug/stats.
func httpMux(o *options, hashB64, wtPort, mapName string, game *Game) *http.ServeMux {
	hm := http.NewServeMux()
	hm.Handle("/info", infoHandler(hashB64, wtPort, o.publicHost, o.transport))
	hm.Handle("/maps/"+mapName+"/", revalidate(mapFilesHandler(o.mapDir, mapName)))
	if o.devStats && game.dev != nil {
		hm.Handle("/debug/stats", devStatsHandler(game))
	}
	if st, err := os.Stat(o.static); err == nil && st.IsDir() {
		hm.Handle("/", revalidate(http.FileServer(http.Dir(o.static))))
		log.Printf("serving client from %s", o.static)
	}
	return hm
}

// infoHandler serves {hash,port,path,host}. Any origin may read it: under
// `vite dev` the page is on another port.
func infoHandler(hashB64, port, host, transport string) http.Handler {
	return wtserve.InfoHandler(hashB64, port, host, "", transport)
}

// mapFilesHandler serves the map's files (height.png, masks.png, meta.json,
// props.json, ...) at /maps/<id>/ to any origin, like /info.
func mapFilesHandler(dir, id string) http.Handler {
	fs := http.StripPrefix("/maps/"+id+"/", http.FileServer(http.Dir(dir)))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		if strings.HasSuffix(r.URL.Path, "/") { // no directory listings
			http.NotFound(w, r)
			return
		}
		fs.ServeHTTP(w, r)
	})
}

// defaultPublicHost: on WSL2 (NAT) UDP to localhost is not forwarded from
// Windows, so the page is opened on localhost (a secure context) and only
// WebTransport goes to the WSL IP.
func defaultPublicHost() string {
	v, _ := os.ReadFile("/proc/version")
	if !strings.Contains(strings.ToLower(string(v)), "microsoft") {
		return ""
	}
	if ifc, err := net.InterfaceByName("eth0"); err == nil {
		addrs, _ := ifc.Addrs()
		for _, a := range addrs {
			if n, ok := a.(*net.IPNet); ok && n.IP.To4() != nil {
				return n.IP.String()
			}
		}
	}
	return ""
}

// revalidate makes browsers check a file again on every load (no-cache; the
// file server answers 304 when unchanged), so a rebuilt map or client is never
// drawn from a stale copy that differs from the server's collision.
func revalidate(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		h.ServeHTTP(w, r)
	})
}
