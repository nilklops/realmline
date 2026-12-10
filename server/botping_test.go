package main

import (
	"testing"

	"ryoiki/devbot"
	"ryoiki/war"
)

// TestBotsHearRadio: the server's team radio reaches the dev bots like any
// teammate (bot-brain round), and the front bots near a human's help call
// answer it (a few, not all); a bot's own call is heard by nobody as a
// human's.
func TestBotsHearRadio(t *testing.T) {
	// a map of its own: the war's buildings add boxes to the game's map
	m, r, _ := loadFixture(t)
	smp, err := loadBotData("../data/master.json", "../data/tuning.json", "../maps/twin_river_5", "twin_river_5", "war_5")
	if err != nil {
		t.Fatal(err)
	}
	g := NewGame(m, r, smp.mp)
	s := NewServer(ServerConfig{Version: m.Version, Map: "twin_river_5", Mode: "war_5", Game: g})
	g.sendJSON = func(c *Client, p []byte) { c.SendFrame(frameType(p), p) }
	g.sendDgram = func(c *Client, b []byte) { c.conn.SendDatagram(b) }
	bd := botFixture(t)
	var bots []*lockBot
	for i := 0; i < 10; i++ {
		cfg := devbot.Config{Index: i, Master: bd.master, Map: bd.mp, Mode: bd.mode}
		if i == 0 {
			cfg.Name = "ひと" // plays the human: not a bot name
		}
		bots = append(bots, joinLockBotCfg(t, s, cfg))
	}
	w := g.lobby.war
	human := bots[0]
	called := false
	for tick := 0; tick < 30*(g.m.Config.PreparationSec+120); tick++ {
		g.step()
		for _, lb := range bots {
			lb.exchange(t, s)
		}
		if w.Phase != war.Active {
			continue
		}
		if !called {
			if e := g.ents[human.c.ID]; e != nil && e.respawnAt == 0 && tick%60 == 0 {
				g.Radio(human.c, "help", "")
				called = true
			}
		}
	}
	if !called {
		t.Fatal("the war never became Active")
	}
	heard, answered, enemyHeard := 0, 0, 0
	team := g.ents[human.c.ID].actor.Team
	for _, lb := range bots[1:] {
		st := lb.bot.Stats()
		if g.ents[lb.c.ID].actor.Team != team {
			enemyHeard += st.Pings.Heard
			continue
		}
		heard += st.Pings.Heard
		answered += st.Pings.Answered
	}
	t.Logf("heard %d, answered %d", heard, answered)
	if heard == 0 || enemyHeard != 0 {
		t.Fatalf("heard by teammates %d, by enemies %d", heard, enemyHeard)
	}
	if answered > 4 {
		t.Fatalf("%d bots answered one call", answered)
	}
}
