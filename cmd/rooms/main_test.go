package main

import (
	"net/http/httptest"
	"testing"

	"ryoiki/data"
)

// TestWarModes: the sizes offered are the war modes with generated maps,
// 5v5 first, 100v100 (sakaino_100) last; no PvE mode.
func TestWarModes(t *testing.T) {
	m, err := data.Load("../../data/master.json", "../../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	modes := warModes(m, "../../maps")
	if len(modes) < 4 || modes[0].ID != "war_5" || modes[0].Per != 5 || modes[len(modes)-1].Per != 100 || modes[len(modes)-1].Maps[0].ID != "sakaino_100" {
		t.Fatalf("modes %+v", modes)
	}
	for _, md := range modes {
		if md.ID[:4] != "war_" || len(md.Maps) == 0 {
			t.Fatalf("mode %+v", md)
		}
		for _, mp := range md.Maps {
			if m.Maps[mp.ID].ModeID != md.ID || mp.Name == "" {
				t.Fatalf("map %+v in %s", mp, md.ID)
			}
		}
		// 試合時間: the mode's own length is offered, and a new room starts at 15 min unless the mode is shorter
		def := m.Modes[md.ID].MaxDurationSec / 60
		if md.DefaultMin != def || md.Lengths[len(md.Lengths)-1] != def || md.PickMin != min(15, def) {
			t.Fatalf("%s lengths %v default %d pick %d (master %d min)", md.ID, md.Lengths, md.DefaultMin, md.PickMin, def)
		}
	}
}

func TestThumbHandler(t *testing.T) {
	h := thumbHandler("../../maps")
	for path, want := range map[string]int{
		"/maps/kirinuma_5/preview_top.png": 200,
		"/maps/kirinuma_5/meta.json":       404,
		"/maps/../data/preview_top.png":    404,
		"/maps/nope/preview_top.png":       404,
	} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("GET", path, nil))
		if rec.Code != want {
			t.Errorf("%s: %d, want %d", path, rec.Code, want)
		}
	}
}

// TestTutorialOf: the tutorial map is found (war_5, ranger) and is not one of the rooms' battlefields.
func TestTutorialOf(t *testing.T) {
	m, err := data.Load("../../data/master.json", "../../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	tut := tutorialOf(m, "../../maps", []string{"war_5", "war_15"})
	if tut == nil || tut.Mode != "war_5" || tut.Style != "ranger" || tut.Dir != "../../maps/tutorial_1" {
		t.Fatalf("tutorial %+v", tut)
	}
	if tutorialOf(m, "../../maps", []string{"war_15"}) != nil {
		t.Fatal("a tutorial of a mode the rooms do not run")
	}
	for _, md := range warModes(m, "../../maps") {
		for _, mp := range md.Maps {
			if mp.ID == "tutorial_1" {
				t.Fatal("the tutorial map is offered as a battlefield")
			}
		}
	}
}

// TestRangeOf: the practice range map is found (war_5) and is not one of the rooms' battlefields.
func TestRangeOf(t *testing.T) {
	m, err := data.Load("../../data/master.json", "../../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	rng := rangeOf(m, "../../maps", []string{"war_5", "war_15"})
	if rng == nil || rng.Mode != "war_5" || rng.Dir != "../../maps/range_1" {
		t.Fatalf("range %+v", rng)
	}
	for _, md := range warModes(m, "../../maps") {
		for _, mp := range md.Maps {
			if mp.ID == "range_1" {
				t.Fatal("the range map is offered as a battlefield")
			}
		}
	}
}

func TestWarTransportOptions(t *testing.T) {
	for _, c := range []struct{ env, cert, host, want string }{
		{"", "", "", "both"},               // local dev: self-signed + hash
		{"", "/etc/le/full.pem", "", "ws"}, // a real certificate for the Cloudflare host only
		{"", "/etc/le/full.pem", "play1.example.jp", "both"},
		{"ws", "", "", "ws"},
		{"wt", "/c", "", "wt"},
		{"udp", "", "", "both"},
	} {
		if got := defaultWarTransport(c.env, c.cert, c.host); got != c.want {
			t.Errorf("%+v: %q", c, got)
		}
	}
	t.Setenv(WarTransportEnv, "")
	o, err := parseOptions([]string{"-wt-public-host", "play1.example.jp", "-cert-file", "a", "-key-file", "b"})
	if err != nil || o.warTransport != "both" || o.wtPublicHost != "play1.example.jp" {
		t.Fatalf("%+v %v", o, err)
	}
	if _, err := parseOptions([]string{"-war-transport", "udp"}); err == nil {
		t.Fatal("a bad -war-transport must be refused")
	}
}
