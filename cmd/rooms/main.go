// Command rooms is the battle-room prototype: a name, a room list, rooms with
// two sides, and the owner's 開始, which starts a war on the match server
// (bin/server, started by the match package's pool) with army bots in the empty
// seats. HTTP serves /info (kind "rooms"), the built client, the matches'
// HTTP under /m/<port>/, their reports at /internal/match/<id> (loopback
// only), the map thumbnails and the WebSocket /ws; the room sessions run over
// it by default (-transport ws) or over WebTransport (/play) first.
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
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"

	"ryoiki/data"
	"ryoiki/match"
	"ryoiki/rooms"
	"ryoiki/wtserve"
)

type options struct {
	httpAddr, wtAddr       string
	masterPath, tuningPath string
	mapsDir, static        string
	publicHost             string
	ticketKey, serverBin   string
	matchPorts, matchUDP   string
	certFile, keyFile      string
	transport              string // the page's default transport (/info): ws | wt
	wtPublicHost           string // the matches' WebTransport host ("" = publicHost)
	warTransport           string // how pages reach a war (sortie Info.Offer): ws | both | wt
	devWTRefuse, devDrop   bool
	ticketTTL              time.Duration
	devMatchMaster         string
}

func parseOptions(args []string) (*options, error) {
	o := &options{}
	fs := flag.NewFlagSet("rooms", flag.ContinueOnError)
	fs.StringVar(&o.httpAddr, "http", ":8300", "HTTP address for /info, the built client, the match proxy and /ws")
	fs.StringVar(&o.wtAddr, "addr", ":4700", "WebTransport (UDP/QUIC) listen address of the room sessions")
	fs.StringVar(&o.masterPath, "master", "data/master.json", "master data file")
	fs.StringVar(&o.tuningPath, "tuning", "data/tuning.json", "tuning data file")
	fs.StringVar(&o.mapsDir, "maps", "maps", "directory of the map directories (a war map with meta.json is offered)")
	fs.StringVar(&o.static, "static", "client/dist", "directory of the built client")
	fs.StringVar(&o.publicHost, "public-host", defaultPublicHost(), "host the browser should use for WebTransport (empty = same as page)")
	fs.StringVar(&o.ticketKey, "ticket-key", "rooms-ticket.key", "Ed25519 key that signs the battle tickets (created with mode 0600 if missing)")
	fs.StringVar(&o.serverBin, "server-bin", "bin/server", "match server binary")
	fs.StringVar(&o.matchPorts, "match-ports", "8310-8329", "HTTP ports of the match processes")
	fs.StringVar(&o.matchUDP, "match-udp", "4710-4729", "WebTransport UDP ports of the match processes (same offsets)")
	fs.StringVar(&o.certFile, "cert-file", "", "PEM certificate for WebTransport (empty = self-signed + hash, local dev)")
	fs.StringVar(&o.keyFile, "key-file", "", "PEM private key of -cert-file")
	fs.StringVar(&o.transport, "transport", wtserve.DefaultTransport(), "the transport pages start on: ws (the WebSocket through this HTTP origin; works behind Cloudflare's proxy or Tunnel) or wt (WebTransport over UDP first, the WebSocket after it fails); default $"+wtserve.TransportEnv+" or ws. A page's ?transport=ws|wt overrides it")
	fs.DurationVar(&o.ticketTTL, "ticket-ttl", 90*time.Second, "how long a battle ticket is valid (the page must load the war in this time)")
	fs.StringVar(&o.devMatchMaster, "dev-match-master", "", "development only: the matches read this master file (e.g. a shorter preparation and war for a media run)")
	fs.StringVar(&o.wtPublicHost, "wt-public-host", "", "host the browser opens the matches' WebTransport on: a DNS-only name (not proxied by Cloudflare) of this machine, covered by -cert-file (empty = -public-host, else the page's host)")
	fs.StringVar(&o.warTransport, "war-transport", "", "how pages reach a war: both (WebTransport to -wt-public-host and the -match-udp port first, the WebSocket through this origin after it fails), ws (the WebSocket only) or wt (WebTransport only); default $"+WarTransportEnv+", else both unless -cert-file is set without -wt-public-host (then ws: the page's host is Cloudflare's)")
	fs.BoolVar(&o.devWTRefuse, "dev-wt-refuse", false, "development only: the matches refuse every WebTransport session (pages fall back to the WebSocket)")
	fs.BoolVar(&o.devDrop, "dev-drop", false, "development only: the matches serve POST /debug/drop on their own HTTP port (this machine only), which closes the human sessions as lost connections")
	if err := fs.Parse(args); err != nil {
		return nil, err
	}
	if err := wtserve.CheckTransport(o.transport); err != nil {
		fmt.Fprintln(fs.Output(), err)
		return nil, err
	}
	if o.warTransport == "" {
		o.warTransport = defaultWarTransport(os.Getenv(WarTransportEnv), o.certFile, o.wtPublicHost)
	}
	switch o.warTransport {
	case "ws", "both", "wt":
	default:
		err := fmt.Errorf("-war-transport %q: want ws, both or wt", o.warTransport)
		fmt.Fprintln(fs.Output(), err)
		return nil, err
	}
	return o, nil
}

// WarTransportEnv names the environment variable that sets -war-transport's default.
const WarTransportEnv = "RYOIKI_WAR_TRANSPORT"

// defaultWarTransport is -war-transport's default: env when it is ws, both or
// wt; else both, except with a real certificate and no -wt-public-host: the
// WebTransport host would be the page's, which behind Cloudflare does not
// carry UDP to this machine (ws, no wasted attempt).
func defaultWarTransport(env, certFile, wtPublicHost string) string {
	switch env {
	case "ws", "both", "wt":
		return env
	}
	if certFile != "" && wtPublicHost == "" {
		return "ws"
	}
	return "both"
}

func main() {
	o, err := parseOptions(os.Args[1:])
	if errors.Is(err, flag.ErrHelp) {
		os.Exit(0)
	} else if err != nil {
		os.Exit(2)
	}
	m, err := data.Load(o.masterPath, o.tuningPath)
	if err != nil {
		log.Fatalf("load data: %v", err)
	}
	modes := warModes(m, o.mapsDir)
	if len(modes) == 0 {
		log.Fatalf("no war mode has a map with geometry under %s", o.mapsDir)
	}
	var ids []string
	for _, md := range modes {
		ids = append(ids, md.ID)
		log.Printf("rooms: %s (%d a side): %d maps", md.ID, md.Per, len(md.Maps))
	}
	tut := tutorialOf(m, o.mapsDir, ids)
	if tut != nil {
		log.Printf("rooms: tutorial on %s (%s)", tut.Dir, tut.Mode)
	}
	rng := rangeOf(m, o.mapsDir, ids)
	if rng != nil {
		log.Printf("rooms: practice range on %s (%s)", rng.Dir, rng.Mode)
	}
	lobby := rooms.NewLobby(rooms.Config{Modes: modes, Styles: m.Tuning.OfferedStyles, Tutorial: tut, Range: rng})
	srv := rooms.NewServer(lobby, nil, m.Version)
	so, err := newSortie(o, m, ids, srv)
	if err != nil {
		log.Fatal(err)
	}
	srv.SetSortie(so)
	stop := make(chan struct{})
	soDone := make(chan struct{})
	go func() { so.Run(stop); close(soDone) }()
	go srv.Run(stop)

	tlsConf, hashB64, err := wtserve.ServerTLS(o.certFile, o.keyFile)
	if err != nil {
		log.Fatalf("certificate: %v", err)
	}
	wt, err := wtserve.ListenTLS(o.wtAddr, tlsConf, "/play", srv.ServeWebTransport)
	if err != nil {
		log.Fatalf("webtransport: %v", err)
	}
	_, wtPort, _ := net.SplitHostPort(o.wtAddr)
	mux := httpMux(o, hashB64, wtPort)
	mux.Handle("/internal/match/", so.Handler())
	mux.HandleFunc("/ws", srv.ServeWebSocket)
	hs := &http.Server{Addr: o.httpAddr, Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	httpErr := make(chan error, 1)
	go func() {
		if err := hs.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			httpErr <- err
		}
	}()
	log.Printf("rooms: data version %s, HTTP %s, WebTransport udp %s/play, matches %s / udp %s", m.Version, o.httpAddr, wt.Addr(), o.matchPorts, o.matchUDP)
	if o.publicHost != "" {
		log.Printf("WSL detected: open http://localhost%s in Chrome (WebTransport -> %s)", o.httpAddr, o.publicHost)
	}

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	code := 0
	select {
	case s := <-sig:
		log.Printf("rooms: %v", s)
	case err := <-httpErr:
		log.Printf("rooms: http: %v", err)
		code = 1
	}
	close(stop)
	<-soDone // match processes killed
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	hs.Shutdown(ctx)
	wt.Close()
	os.Exit(code)
}

// warModes lists the two-side war modes with at least one enabled map that
// has geometry under root, by size; each mode's maps by id and its 試合時間
// choices (rooms.WarLengths of max_duration_sec).
func warModes(m *data.Master, root string) []rooms.ModeInfo {
	var out []rooms.ModeInfo
	for id, md := range m.Modes {
		if !md.Enabled || md.PlayersPerTeam < 1 {
			continue
		}
		mi := rooms.ModeInfo{ID: id, Per: md.PlayersPerTeam}
		mi.Lengths, mi.DefaultMin, mi.PickMin = rooms.WarLengths(md.MaxDurationSec)
		for mid, def := range m.Maps {
			if def.ModeID == id && def.Enabled && hasGeometry(root, mid) {
				mi.Maps = append(mi.Maps, rooms.MapInfo{ID: mid, Name: def.Name, Dir: filepath.Join(root, mid)})
			}
		}
		if len(mi.Maps) == 0 {
			continue
		}
		slices.SortFunc(mi.Maps, func(a, b rooms.MapInfo) int { return strings.Compare(a.ID, b.ID) })
		out = append(out, mi)
	}
	slices.SortFunc(out, func(a, b rooms.ModeInfo) int { return a.Per - b.Per })
	return out
}

// tutorialStyle is the style the tutorial is played with (its course and
// texts are written for the 弓兵's kit).
const tutorialStyle = "ranger"

// tutorialOf is the tutorial map (a master map with tutorial set and
// geometry under root, of one of the offered modes), or nil.
func tutorialOf(m *data.Master, root string, modes []string) *rooms.TutorialInfo {
	var ids []string
	for id, def := range m.Maps {
		if def.Tutorial && slices.Contains(modes, def.ModeID) && hasGeometry(root, id) {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	slices.Sort(ids)
	def := m.Maps[ids[0]]
	return &rooms.TutorialInfo{Mode: def.ModeID, Dir: filepath.Join(root, ids[0]), Style: tutorialStyle}
}

// rangeOf is the practice range map (a master map with range set and
// geometry under root, of one of the offered modes), or nil.
func rangeOf(m *data.Master, root string, modes []string) *rooms.TutorialInfo {
	var ids []string
	for id, def := range m.Maps {
		if def.Range && slices.Contains(modes, def.ModeID) && hasGeometry(root, id) {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	slices.Sort(ids)
	def := m.Maps[ids[0]]
	return &rooms.TutorialInfo{Mode: def.ModeID, Dir: filepath.Join(root, ids[0])}
}

func hasGeometry(root, id string) bool {
	st, err := os.Stat(filepath.Join(root, id, "meta.json"))
	return err == nil && !st.IsDir()
}

// newSortie makes the match pool and the sortie the rooms start their wars
// with: no queues are used, no rewards are granted, every ticket owns every
// crafted weapon (all skills selectable).
func newSortie(o *options, m *data.Master, modes []string, srv *rooms.Server) (*match.Sortie, error) {
	key, err := match.LoadOrCreateKey(o.ticketKey)
	if err != nil {
		return nil, fmt.Errorf("ticket key: %w", err)
	}
	hp, err := match.ParsePortRange(o.matchPorts)
	if err != nil {
		return nil, err
	}
	up, err := match.ParsePortRange(o.matchUDP)
	if err != nil {
		return nil, err
	}
	if up.Hi-up.Lo != hp.Hi-hp.Lo {
		return nil, fmt.Errorf("-match-ports %s and -match-udp %s differ in length", o.matchPorts, o.matchUDP)
	}
	heads, err := match.ModeHeads(m, modes)
	if err != nil {
		return nil, err
	}
	_, port, err := net.SplitHostPort(o.httpAddr)
	if err != nil {
		return nil, fmt.Errorf("-http %s: %w", o.httpAddr, err)
	}
	abs := func(p string) (string, error) {
		if p == "" {
			return "", nil
		}
		return filepath.Abs(p)
	}
	certFile, err := abs(o.certFile)
	if err != nil {
		return nil, err
	}
	keyFile, err := abs(o.keyFile)
	if err != nil {
		return nil, err
	}
	// a room's player keeps its seat for the whole war (a reload, a closed tab) and takes it back with a fresh ticket
	extra := []string{"-hold-seats"}
	if o.devWTRefuse {
		extra = append(extra, "-dev-wt-refuse")
		log.Printf("rooms: matches refuse WebTransport (development only)")
	}
	if o.devDrop {
		extra = append(extra, "-dev-drop")
	}
	if o.devMatchMaster != "" {
		p, err := abs(o.devMatchMaster)
		if err != nil {
			return nil, err
		}
		extra = append(extra, "-master", p)
		log.Printf("rooms: matches read %s (development only)", p)
	}
	wtHost := o.wtPublicHost
	if wtHost == "" {
		wtHost = o.publicHost
	}
	log.Printf("rooms: wars over %s (WebTransport host %q, empty = the page's)", o.warTransport, wtHost)
	pool := match.NewPool(match.PoolConfig{
		Spawner: match.ExecSpawner{}, Bin: o.serverBin, HTTPPorts: hp, UDPPorts: up,
		TicketPub: match.PublicKeyB64(key), LobbyURL: "http://127.0.0.1:" + port + "/internal/match/",
		PublicHost: wtHost, CertFile: certFile, KeyFile: keyFile, ExtraArgs: extra, Offer: o.warTransport,
	})
	weapons := m.WeaponIDs()
	return match.New(match.Config{
		Heads: heads, TicketTTL: o.ticketTTL, Key: key, Pool: pool,
		Notify:  srv.Notify,
		Look:    func(acct, style string) string { return srv.Name(acct) },
		Weapons: func(string) []string { return weapons },
		WarOver: srv.WarOver,
	})
}

// httpMux: /info, the matches' HTTP under /m/<port>/, the map thumbnails and
// the built client.
func httpMux(o *options, hashB64, wtPort string) *http.ServeMux {
	hm := http.NewServeMux()
	hm.Handle("/info", wtserve.InfoHandler(hashB64, wtPort, o.publicHost, "rooms", o.transport))
	if pr, err := match.ParsePortRange(o.matchPorts); err == nil {
		hm.Handle("/m/", match.MatchProxy(pr, wtserve.ClientIP, nil))
	}
	hm.Handle("/maps/", thumbHandler(o.mapsDir))
	if st, err := os.Stat(o.static); err == nil && st.IsDir() {
		hm.Handle("/", wtserve.Revalidate(http.FileServer(http.Dir(o.static))))
		log.Printf("serving client from %s", o.static)
	} else {
		log.Printf("no built client at %s (make rooms builds it)", o.static)
	}
	return hm
}

// thumbHandler serves only /maps/<id>/preview_top.png (the room's map
// picture).
func thumbHandler(root string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rest, _ := strings.CutPrefix(r.URL.Path, "/maps/")
		id, file, ok := strings.Cut(rest, "/")
		if !ok || file != "preview_top.png" || id == "" || strings.ContainsAny(id, `/\.`) {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "max-age=3600")
		http.ServeFile(w, r, filepath.Join(root, id, file))
	})
}

// defaultPublicHost: on WSL2 (NAT) UDP to localhost is not forwarded from
// Windows, so the page is opened on localhost and only WebTransport goes to
// the WSL IP (as the match servers).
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
