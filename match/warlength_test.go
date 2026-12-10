package match

import (
	"slices"
	"testing"
)

// A battle room's 試合時間 reaches the process as -war-sec; an idle process
// is reused only for the same length (the mode's own length: no flag).
func TestAcquireMapWarLength(t *testing.T) {
	sp := &fakeSpawner{}
	p := NewPool(PoolConfig{Spawner: sp, Bin: "bin/server", HTTPPorts: PortRange{8180, 8183}, UDPPorts: PortRange{4580, 4583}})
	a, err := p.AcquireMapLen("war_5", "/m/kirinuma_5", 300, [2]int{5, 5})
	if err != nil {
		t.Fatal(err)
	}
	if args := sp.procs[0].args; slices.Index(args, "-war-sec") < 0 || args[slices.Index(args, "-war-sec")+1] != "300" || a.WarSec != 300 {
		t.Fatalf("args %q, WarSec %d", args, a.WarSec)
	}
	a.busy, a.reported, a.phase, a.free = false, true, "queue", [2]int{5, 5}
	b, err := p.AcquireMap("war_5", "/m/kirinuma_5", [2]int{5, 5})
	if err != nil {
		t.Fatal(err)
	}
	if b == a || slices.Contains(sp.procs[1].args, "-war-sec") {
		t.Fatalf("a 5 min process was reused for a default-length war (args %q)", sp.procs[1].args)
	}
	b.busy, b.reported, b.phase, b.free = false, true, "queue", [2]int{5, 5}
	if c, _ := p.AcquireMapLen("war_5", "/m/kirinuma_5", 300, [2]int{5, 5}); c != a {
		t.Fatal("the idle 5 min process was not reused for a 5 min war")
	}
}
