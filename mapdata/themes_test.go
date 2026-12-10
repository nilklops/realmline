package mapdata

import (
	"encoding/json"
	"os"
	"testing"
)

// M10: every war map names a biome theme in its meta.json look (the client draws its sky, ground detail,
// set dressing, backdrop and ambient motion from it). The theme is drawing only: Load ignores it.
func TestWarMapsHaveTheme(t *testing.T) {
	known := map[string]bool{"meadow": true, "birch": true, "marsh": true, "redrock": true, "terraces": true, "volcanic": true,
		"snow": true, "skyisles": true, "delta": true, "ruins": true, "alpine": true, "twilight": true}
	maps := []string{"twin_river_5", "shoro_15", "kirinuma_5", "shirakaba_5", "hoshimi_5", "akatsuchi_5", "yakeishi_5",
		"takane_30", "yatsuhashi_30", "chihiro_30", "homura_50", "shiramo_50", "amatsu_50", "sakaino_100"}
	used := map[string]int{}
	for _, id := range maps {
		b, err := os.ReadFile("../maps/" + id + "/meta.json")
		if err != nil {
			t.Fatal(err)
		}
		var meta struct {
			Look struct {
				Theme string `json:"theme"`
			} `json:"look"`
		}
		if err := json.Unmarshal(b, &meta); err != nil {
			t.Fatalf("%s: %v", id, err)
		}
		if !known[meta.Look.Theme] {
			t.Fatalf("%s: theme %q is not a known theme", id, meta.Look.Theme)
		}
		used[meta.Look.Theme]++
	}
	if len(used) != len(known) {
		t.Fatalf("themes used %v: every theme should have a map", used)
	}
}
