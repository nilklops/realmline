package devbot

import (
	"fmt"
	"testing"
)

// TestPingAnswer: a front bot answers a human teammate's help call near
// it (after a reaction time, for a while, with a target bonus near the
// spot), but not a bot's call, a far call, or one that enough allies
// nearer the spot can answer.
func TestPingAnswer(t *testing.T) {
	call := func(d *driver, from uint32, name, line string, x, z float64) {
		d.frame(fmt.Sprintf(`{"t":"player","id":%d,"name":%q,"team":%d}`, from, name, d.b.team))
		d.frame(fmt.Sprintf(`{"t":"radio","from":%d,"line":%q,"x":%g,"z":%g}`, from, line, x, z))
	}
	d := v2Bot(t, 0, 60, 125)
	b := d.b
	b.br.tr.team = 1 // always answers when it may
	call(d, 500, "ヒト", "help", 80, 125)
	if b.stats.Pings.Answered != 1 {
		t.Fatalf("help 20 m away: answered %d", b.stats.Pings.Answered)
	}
	if b.br.pingNow() != nil {
		t.Fatal("answered at once (no reaction time)")
	}
	b.br.ticks = b.br.ping.at
	p := b.br.pingNow()
	if p == nil || p.line != "help" {
		t.Fatalf("after the reaction: %+v", p)
	}
	if e := enemyAt(b, 900, 85, 125); b.br.pingBonus(e) != pingTargetW {
		t.Fatal("no bonus for an enemy at the caller")
	}
	if e := enemyAt(b, 901, 140, 125); b.br.pingBonus(e) != 0 {
		t.Fatal("a bonus for an enemy far from the caller")
	}
	b.br.ticks = b.br.ping.until
	if b.br.pingNow() != nil {
		t.Fatal("the call does not end")
	}

	// a bot's call, a far call: not answered
	d2 := v2Bot(t, 0, 60, 125)
	d2.b.br.tr.team = 1
	call(d2, 501, Name(4), "help", 70, 125)
	call(d2, 502, "ヒト2", "attack", 60, 300)
	if n := d2.b.stats.Pings.Answered; n != 0 {
		t.Fatalf("bot or far calls answered: %d", n)
	}
	// pingCap allies nearer the spot: they answer, not this one
	for k := 0; k < pingCap; k++ {
		allyAt(d2.b, uint32(600+k), 75, 120+2*float64(k))
	}
	call(d2, 503, "ヒト3", "gather", 80, 125)
	if n := d2.b.stats.Pings.Answered; n != 0 {
		t.Fatalf("answered with %d allies nearer: %d", pingCap, n)
	}
	delete(d2.b.ents, 600)
	call(d2, 503, "ヒト3", "gather", 80, 125)
	if n := d2.b.stats.Pings.Answered; n != 1 {
		t.Fatalf("with %d allies nearer: answered %d", pingCap-1, n)
	}
}
