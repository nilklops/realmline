package devbot

import (
	"os"
	"testing"
)

// TestMain: the unit tests edit b.ents and entity fields directly, which
// the enemies()/allies() cache does not see; TestListCache covers it.
func TestMain(m *testing.M) {
	noListCache = true
	os.Exit(m.Run())
}

// TestListCache: enemies() and allies() are listed again after a snapshot,
// a frame, a brain tick or an own move, and reused otherwise.
func TestListCache(t *testing.T) {
	noListCache = false
	defer func() { noListCache = true }()
	d := fightBot(t, 0, 60, 125, nil)
	b := d.b
	enemyAt(b, 900, 70, 125)
	b.entsGen++
	es := b.enemies()
	if len(es) != 1 {
		t.Fatalf("%d enemies", len(es))
	}
	b.ents[900].hp = 0 // unseen by the cache until something comes in
	if len(b.enemies()) != 1 {
		t.Fatal("listed again without a reason")
	}
	for name, bump := range map[string]func(){
		"frame": func() { b.HandleFrame(0, nil) },
		"tick":  func() { b.br.ticks++ },
		"move":  func() { b.pos[0] += 0.5 },
	} {
		b.ents[900].hp = 1500
		bump()
		if len(b.enemies()) != 1 {
			t.Fatalf("%s: not listed again", name)
		}
		b.ents[900].hp = 0
		bump()
		if len(b.enemies()) != 0 {
			t.Fatalf("%s: not listed again", name)
		}
	}
}
