// Command devbot runs development test bots against a running server over
// WebTransport, exactly like browsers: it reads /info for the certificate
// hash, port and host, opens one WebTransport session per bot, and plays
// them with package devbot. Development only (the server can also start
// bots in-process with -dev-bots N).
//
//	go run ./cmd/devbot -server http://localhost:8100 -n 4
//
// With -ws the bots connect over the WebSocket fallback (<server>/ws, a
// sortie's match at <server>/m/<port>/ws) instead of WebTransport.
package main

import (
	"context"
	"flag"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"sync"
	"time"

	"ryoiki/data"
	"ryoiki/devbot"
	"ryoiki/mapdata"
)

func main() {
	server := flag.String("server", "http://localhost:8100", "server HTTP base URL (serves /info)")
	n := flag.Int("n", 1, "number of bots")
	first := flag.Int("index", 0, "index of the first bot (role, name and seed come from the index)")
	masterPath := flag.String("master", "data/master.json", "master data file (the same the server uses)")
	tuningPath := flag.String("tuning", "data/tuning.json", "tuning data file")
	mapDir := flag.String("map", "maps/twin_river_5", "map directory")
	mode := flag.String("mode", "war_5", "mode id")
	crafted := flag.Bool("crafted", false, "bots join with crafted loadouts (devbot.CraftedLoadout; the server needs -dev-crafted)")
	ws := flag.Bool("ws", false, "connect over the WebSocket fallback instead of WebTransport")
	pathFlag := flag.String("path", "navmesh", "bot path finder: navmesh (botnav) or grid (mapdata A*, the earlier one)")
	difficulty := flag.Float64("difficulty", 0, "v2 bots' skill level centre, 0..1 (0 = devbot.DefaultDifficulty); each bot's level is drawn around it")
	aiFlag := flag.String("ai", "", "war bot AI: v1, v2 (team tactics), or per team v2/v1 (team 0/team 1); empty = the default")
	flag.Parse()

	m, err := data.Load(*masterPath, *tuningPath)
	if err != nil {
		log.Fatalf("load data: %v", err)
	}
	p, err := m.SimParams()
	if err != nil {
		log.Fatal(err)
	}
	mapName := filepath.Base(filepath.Clean(*mapDir))
	mp, err := mapdata.Load(*mapDir, m.Maps[mapName], p)
	if err != nil {
		log.Fatalf("load map: %v", err)
	}
	inf, err := devbot.FetchInfo(*server)
	if err != nil {
		log.Fatalf("/info: %v", err)
	}
	pathMode, err := devbot.ParsePathMode(*pathFlag)
	if err != nil {
		log.Fatal(err)
	}
	ai, aiTeams, err := devbot.ParseAISpec(*aiFlag)
	if err != nil {
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	var wg sync.WaitGroup
	army := devbot.NewArmyHub() // the team commanders of this process's bots (big modes)
	for i := 0; i < *n; i++ {
		idx := *first + i
		wg.Add(1)
		go func() {
			defer wg.Done()
			for ctx.Err() == nil {
				b := devbot.New(devbot.Config{Index: idx, Master: m, Map: mp, Mode: *mode, Crafted: *crafted, Path: pathMode, AI: ai, AITeams: aiTeams, Difficulty: *difficulty, Army: army, Logf: log.Printf})
				err := play(ctx, *server, inf, b, *ws)
				log.Printf("bot %d (%s): session ended: %v", idx, b.Name(), err)
				select {
				case <-time.After(5 * time.Second):
				case <-ctx.Done():
				}
			}
		}()
		time.Sleep(150 * time.Millisecond) // join one by one: the server alternates teams
	}
	wg.Wait()
}

// play dials one session (WebTransport with the certificate pinned by its
// SHA-256 like serverCertificateHashes, or the WebSocket with ws) and runs
// the bot on it.
func play(ctx context.Context, base string, inf *devbot.Info, b *devbot.Bot, ws bool) error {
	c, err := devbot.DialConn(ctx, base, inf, ws)
	if err != nil {
		return err
	}
	defer c.Close()
	return devbot.Run(ctx, b, c.Session(0))
}
