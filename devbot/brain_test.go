package devbot

import (
	"encoding/json"
	"fmt"
	"math"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"unicode/utf8"

	"ryoiki/data"
	"ryoiki/mapdata"
	"ryoiki/netframe"
	"ryoiki/sim"
)

// TestBotUsesWireOnly: the bot packages depend on no server code and no
// server-side game state (combat, war, economy, building): only the wire
// (netframe, sim protocol) and the static data a browser downloads too.
func TestBotUsesWireOnly(t *testing.T) {
	out, err := exec.Command("go", "list", "-deps", "ryoiki/devbot", "ryoiki/cmd/devbot").CombinedOutput()
	if err != nil {
		t.Fatalf("go list: %v\n%s", err, out)
	}
	forbidden := []string{"ryoiki/server", "ryoiki/combat", "ryoiki/war", "ryoiki/econ", "ryoiki/build"}
	deps := strings.Fields(string(out))
	if len(deps) == 0 {
		t.Fatal("no dependencies listed")
	}
	for _, d := range deps {
		for _, f := range forbidden {
			if d == f {
				t.Errorf("devbot depends on %s", d)
			}
		}
	}
}

var (
	fixOnce sync.Once
	fixM    *data.Master
	fixMap  *mapdata.Map
	fixErr  error
)

func fixture(t *testing.T) (*data.Master, *mapdata.Map) {
	t.Helper()
	fixOnce.Do(func() {
		if fixM, fixErr = data.Load("../data/master.json", "../data/tuning.json"); fixErr != nil {
			return
		}
		p, err := fixM.SimParams()
		if err != nil {
			fixErr = err
			return
		}
		fixMap, fixErr = mapdata.Load("../maps/twin_river_5", fixM.Maps["twin_river_5"], p)
	})
	if fixErr != nil {
		t.Fatal(fixErr)
	}
	return fixM, fixMap
}

func TestRolesAndNames(t *testing.T) {
	_, _ = fixture(t)
	var n [3]int
	seen := map[string]bool{}
	for i := 0; i < 10; i++ {
		n[RoleOf(i)]++
		name := Name(i)
		if utf8.RuneCountInString(name) > 16 || name == "" || seen[name] || name != Name(i) {
			t.Fatalf("name %d %q", i, name)
		}
		seen[name] = true
	}
	// per team (even/odd joiners): 2 front, 2 builders, 1 carrier
	if n != [3]int{4, 4, 2} {
		t.Fatalf("roles %v", n)
	}
	for team := 0; team < 2; team++ {
		var k [3]int
		for i := team; i < 10; i += 2 {
			k[RoleOf(i)]++
		}
		if k != [3]int{2, 2, 1} {
			t.Fatalf("team %d roles %v", team, k)
		}
	}
}

// TestInputPacing: one InputRec per Tick, Seq from 1, the last
// MaxInputsPerDgm records redundantly, nothing before welcome.
func TestInputPacing(t *testing.T) {
	m, mp := fixture(t)
	b := New(Config{Index: 3, Master: m, Map: mp})
	if d, f := b.Tick(); d != nil || f != nil {
		t.Fatal("sent before welcome")
	}
	b.HandleFrame(netframe.FrJSON, []byte(`{"t":"welcome","id":7,"team":1,"loadout":["basic_melee"],"mapInfo":{"bases":[[30,125],[220,125]]}}`))
	for k := uint32(1); k <= 6; k++ {
		d, _ := b.Tick()
		recs, err := sim.DecodeInputs(d, nil)
		if err != nil {
			t.Fatal(err)
		}
		if want := min(int(k), sim.MaxInputsPerDgm); len(recs) != want || recs[len(recs)-1].Seq != k || recs[0].Seq != k-uint32(want)+1 {
			t.Fatalf("tick %d: %+v", k, recs)
		}
	}
	if st := b.Stats(); st.ID != 7 || st.Team != 1 || st.Inputs != 6 {
		t.Fatalf("stats %+v", st)
	}
}

// TestTerritoryAndOffers: the territory RLE is decoded per cell, and every
// trade offer is accepted with a tradeAccept on the next tick.
func TestTerritoryAndOffers(t *testing.T) {
	m, mp := fixture(t)
	b := New(Config{Index: 0, Master: m, Map: mp})
	b.HandleFrame(netframe.FrJSON, []byte(`{"t":"welcome","id":1,"team":0,"loadout":[]}`))
	b.HandleFrame(netframe.FrJSON, []byte(`{"t":"territory","grid":4,"rows":[[0,4],[1,2,3,1,2,1],[2,4],[0,1,1,3]]}`))
	want := []uint8{0, 0, 0, 0, 1, 1, 3, 2, 2, 2, 2, 2, 0, 1, 1, 1}
	if string(b.terr) != string(want) || b.terrGrid != 4 {
		t.Fatalf("terr %v", b.terr)
	}
	b.HandleFrame(netframe.FrJSON, []byte(`{"t":"tradeOffer","req":"r1","from":5,"n":3}`))
	_, f := b.Tick()
	if len(f) != 1 || !strings.Contains(string(f[0]), `"t":"tradeAccept"`) || !strings.Contains(string(f[0]), `"from":5`) || !strings.Contains(string(f[0]), `"req":"r1"`) {
		t.Fatalf("frames %q", f)
	}
	if _, f := b.Tick(); len(f) != 0 {
		t.Fatalf("accepted twice: %q", f)
	}
}

func TestStyleOfSpreadsAll(t *testing.T) {
	m, _ := fixture(t)
	offered := map[string]bool{}
	for _, s := range m.Tuning.OfferedStyles {
		offered[s] = true
	}
	seen := map[string]bool{}
	for i := 0; i < 10; i++ {
		s := StyleOf(i)
		if !offered[s] {
			t.Fatalf("StyleOf(%d)=%q not offered", i, s)
		}
		seen[s] = true
	}
	if len(seen) != len(offered) {
		t.Fatalf("bots 0..9 use %v, want all %d offered styles", seen, len(offered))
	}
}

// TestSummonedEnemyIsATarget: an enemy in a summon body (kind 3) is chosen like
// infantry, the bot's own team's summon is not, and player.summon is read.
func TestSummonedEnemyIsATarget(t *testing.T) {
	m, mp := fixture(t)
	b := New(Config{Index: 0, Master: m, Map: mp})
	b.HandleFrame(netframe.FrJSON, []byte(`{"t":"welcome","id":1,"team":0,"loadout":[]}`))
	b.ents[8] = &entity{id: 8, team: 1, kind: KindSummon, x: 5, z: 5, hp: 2730}
	b.ents[9] = &entity{id: 9, team: 0, kind: KindSummon, x: 1, z: 1, hp: 2730}
	b.HandleFrame(netframe.FrJSON, []byte(`{"t":"player","id":8,"name":"x","team":1,"kind":3,"style":"blade","summon":"cavalier"}`))
	if e := b.br.threat(50); e == nil || e.id != 8 {
		t.Fatalf("threat %+v", e)
	}
	if b.ents[8].summon != "cavalier" {
		t.Fatalf("summon %q", b.ents[8].summon)
	}
	b.HandleFrame(netframe.FrJSON, []byte(`{"t":"player","id":8,"name":"x","team":1,"kind":0,"style":"blade"}`))
	if b.ents[8].summon != "" {
		t.Fatalf("summon not cleared: %q", b.ents[8].summon)
	}
}

// --- summons (P2b) ---------------------------------------------------------

// driver runs one bot in lockstep with a sim body on the bot's own map: the
// bot is welcomed on team, the war is Active, its own state is set directly
// (no snapshots) and every Tick's input moves the body.
type driver struct {
	t    *testing.T
	b    *Bot
	body sim.Body
	p    *sim.Params
}

func newDriver(t *testing.T, index, team int, x, z float64) *driver {
	t.Helper()
	m, mp := fixture(t)
	p, err := m.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	b := New(Config{Index: index, Master: m, Map: mp})
	b.HandleFrame(netframe.FrJSON, []byte(fmt.Sprintf(`{"t":"welcome","id":%d,"team":%d,"loadout":["basic_melee"],"mapInfo":{"bases":[[%g,%g],[%g,%g]]}}`,
		100+index, team, mp.Bases[0].X, mp.Bases[0].Z, mp.Bases[1].X, mp.Bases[1].Z)))
	b.HandleFrame(netframe.FrJSON, []byte(`{"t":"war","phase":"active","phaseUntilMs":0,"nowMs":0}`))
	d := &driver{t: t, b: b, p: p}
	d.body = sim.Body{X: float32(x), Y: mp.World.HeightAt(float32(x), float32(z)), Z: float32(z), OnGround: true}
	b.haveSelf, b.state = true, StateIdle
	b.hp, b.maxHP, b.pw = 1500, 1500, 100
	d.sync()
	return d
}

func (d *driver) sync() {
	d.b.pos = [3]float64{float64(d.body.X), float64(d.body.Y), float64(d.body.Z)}
	d.b.onGround = d.body.OnGround
}

func (d *driver) frame(s string) { d.b.HandleFrame(netframe.FrJSON, []byte(s)) }

// summonAs sets the bot's own summon (the player message) and the summon's HP/Pw.
func (d *driver) summonAs(id string) {
	st, ok := d.b.rules.Summon(id)
	if !ok {
		d.t.Fatalf("summon %s", id)
	}
	d.frame(fmt.Sprintf(`{"t":"player","id":%d,"name":"x","team":%d,"kind":3,"style":"vanguard","summon":%q}`, d.b.id, d.b.team, id))
	d.b.hp, d.b.maxHP, d.b.pw = st.HP, st.HP, st.Pw
}

// step runs one Tick: the input record and the command frames sent.
func (d *driver) step() (sim.InputRec, []map[string]any) {
	d.t.Helper()
	dg, fr := d.b.Tick()
	recs, err := sim.DecodeInputs(dg, nil)
	if err != nil {
		d.t.Fatal(err)
	}
	in := recs[len(recs)-1]
	sim.Step(&d.body, sim.Input{Buttons: in.Buttons, Yaw: in.Yaw}, d.b.mp.World, sim.NormalMods, d.p)
	d.sync()
	var cmds []map[string]any
	for _, p := range fr {
		var c map[string]any
		if err := json.Unmarshal(p, &c); err != nil {
			d.t.Fatal(err)
		}
		cmds = append(cmds, c)
	}
	return in, cmds
}

// until steps up to n ticks until a command of type typ is sent; nil if none.
func (d *driver) until(n int, typ string) map[string]any {
	for k := 0; k < n; k++ {
		if _, cmds := d.step(); cmds != nil {
			for _, c := range cmds {
				if c["t"] == typ {
					return c
				}
			}
		}
	}
	return nil
}

func bldJSON(id uint32, typ string, team int, x, z float64, done bool) string {
	return fmt.Sprintf(`{"id":%d,"type":%q,"team":%d,"hp":1000,"x":%g,"z":%g,"rot":0,"done":%t,"owner":0}`, id, typ, team, x, z, done)
}

// boxDist is the horizontal distance from (x, z) to the footprint box of a
// building of type typ at (bx, bz), rotation 0.
func boxDist(m *data.Master, typ string, bx, bz, x, z float64) float64 {
	fp := m.Tuning.Footprints[typ]
	dx := math.Max(0, math.Abs(x-bx)-fp[0]/2)
	dz := math.Max(0, math.Abs(z-bz)-fp[1]/2)
	return math.Hypot(dx, dz)
}

// TestBotSiegeDecision: a front bot with 20 crystals, a completed own siege
// foundry and no summon on its side walks to within summon_facility_range_m
// of the foundry and sends summon{id:"siege_beast"}; with an allied summon
// on the field it does not.
func TestBotSiegeDecision(t *testing.T) {
	m, mp := fixture(t)
	base := mp.Bases[0]
	fx, fz := base.X+40, base.Z-12
	for _, allied := range []bool{false, true} {
		d := newDriver(t, 0, 0, base.X+5, base.Z)
		if d.b.stats.Role != RoleFront {
			t.Fatal("bot 0 is not front")
		}
		d.frame(`{"t":"econ","held":20,"warehouse":0}`)
		d.frame(`{"t":"buildings","list":[` + bldJSON(50, "siege_foundry", 0, fx, fz, true) + `]}`)
		if allied {
			d.b.ents[9] = &entity{id: 9, team: 0, kind: KindSummon, x: base.X, z: base.Z, hp: 2730, summon: "cavalier"}
		}
		c := d.until(900, "summon")
		if allied {
			if c != nil {
				t.Fatalf("summoned with an allied summon on the field: %v", c)
			}
			continue
		}
		if c == nil || c["id"] != "siege_beast" {
			t.Fatalf("no siege_beast summon: %v (bot at %.1f,%.1f)", c, d.b.pos[0], d.b.pos[2])
		}
		if bd := boxDist(m, "siege_foundry", fx, fz, d.b.pos[0], d.b.pos[2]); bd > m.Tuning.SummonFacilityRangeM {
			t.Fatalf("summoned %.2f m from the foundry box", bd)
		}
	}
}

// TestBotSiegeFires: a siege beast 40 m from an enemy building closes in,
// stops within 36 m and presses the cannon slot aimed at the building.
func TestBotSiegeFires(t *testing.T) {
	m, mp := fixture(t)
	base := mp.Bases[0]
	tx, tz := base.X+55, base.Z
	d := newDriver(t, 0, 0, tx-40, tz)
	d.summonAs("siege_beast")
	d.frame(`{"t":"buildings","list":[` + bldJSON(60, "territory_tower", 1, tx, tz, true) + `]}`)
	cannon := -1
	st, _ := d.b.rules.Summon("siege_beast")
	for i, id := range st.Skills {
		if id == "cannon" {
			cannon = i
		}
	}
	for k := 0; k < 600; k++ {
		in, _ := d.step()
		if in.Buttons&sim.BtnCast == 0 {
			continue
		}
		dist := math.Hypot(tx-d.b.pos[0], tz-d.b.pos[2])
		if int(in.Slot) != cannon || dist > 36 || in.Buttons&sim.BtnFwd != 0 {
			t.Fatalf("cast slot %d (cannon %d) at %.2f m, buttons %x", in.Slot, cannon, dist, in.Buttons)
		}
		if math.Hypot(float64(in.GX)-tx, float64(in.GZ)-tz) > 0.5 {
			t.Fatalf("aimed at (%.1f,%.1f), building at (%.1f,%.1f)", in.GX, in.GZ, tx, tz)
		}
		if dist < 30 {
			t.Fatalf("walked in to %.2f m before firing", dist)
		}
		_ = m
		return
	}
	t.Fatalf("no cannon in 600 ticks (bot at %.1f,%.1f)", d.b.pos[0], d.b.pos[2])
}

// TestBotUnsummonsLowHP: under 30 % of the summon's max HP the next decision
// sends unsummon (once); above it, none.
func TestBotUnsummonsLowHP(t *testing.T) {
	_, mp := fixture(t)
	d := newDriver(t, 0, 0, mp.Bases[0].X+5, mp.Bases[0].Z)
	d.summonAs("siege_beast")
	d.b.hp = d.b.maxHP*3/10 + 5
	if c := d.until(5, "unsummon"); c != nil {
		t.Fatalf("unsummon at %d/%d HP", d.b.hp, d.b.maxHP)
	}
	d.b.hp = d.b.maxHP*3/10 - 5
	_, cmds := d.step()
	if len(cmds) != 1 || cmds[0]["t"] != "unsummon" || cmds[0]["req"] == "" {
		t.Fatalf("frames %v", cmds)
	}
	if c := d.until(10, "unsummon"); c != nil {
		t.Fatalf("unsummon sent twice: %v", c)
	}
}

// TestBotBuildsSummonBuildings: with two completed territory towers on its
// side, the team's first builder sends build{type:"siege_foundry"} on own
// territory and the second build{type:"spirit_gate"} inside the base radius.
func TestBotBuildsSummonBuildings(t *testing.T) {
	m, mp := fixture(t)
	base, eb := mp.Bases[0], mp.Bases[1]
	// territory: 1 (A) within 75 m of base A, 2 (B) within 75 m of base B
	const g = 64
	var rows []string
	for j := 0; j < g; j++ {
		var row []string
		for i := 0; i < g; i++ {
			x, z := (float64(i)+0.5)*mp.Size/g, (float64(j)+0.5)*mp.Size/g
			o := 0
			if math.Hypot(x-base.X, z-base.Z) < 75 {
				o = 1
			} else if math.Hypot(x-eb.X, z-eb.Z) < 75 {
				o = 2
			}
			row = append(row, fmt.Sprintf("%d,1", o))
		}
		rows = append(rows, "["+strings.Join(row, ",")+"]")
	}
	terr := fmt.Sprintf(`{"t":"territory","grid":%d,"rows":[%s]}`, g, strings.Join(rows, ","))
	towers := `{"t":"buildings","list":[` + bldJSON(70, "territory_tower", 0, base.X+30, base.Z+30, true) + "," + bldJSON(71, "territory_tower", 0, base.X+30, base.Z-30, true) + `]}`
	r, _ := m.Rules("war_5")
	for _, c := range []struct {
		index int
		typ   string
	}{{2, "siege_foundry"}, {6, "spirit_gate"}} {
		if RoleOf(c.index) != RoleBuilder {
			t.Fatalf("bot %d is not a builder", c.index)
		}
		d := newDriver(t, c.index, 0, base.X+3, base.Z+3)
		d.frame(terr)
		d.frame(towers)
		d.frame(`{"t":"econ","held":30,"warehouse":0}`)
		cmd := d.until(1500, "build")
		if cmd == nil || cmd["type"] != c.typ {
			t.Fatalf("bot %d: build %v, want %s", c.index, cmd, c.typ)
		}
		x, z := cmd["x"].(float64), cmd["z"].(float64)
		switch c.typ {
		case "spirit_gate":
			if dd := math.Hypot(x-base.X, z-base.Z); dd > r.Mode.BaseRadiusM {
				t.Fatalf("gate at %.1f m from the base centre", dd)
			}
		case "siege_foundry":
			if math.Hypot(x-base.X, z-base.Z) >= 75 {
				t.Fatalf("foundry at (%.1f,%.1f) outside own territory", x, z)
			}
			if math.Hypot(x-eb.X, z-eb.Z) >= math.Hypot(base.X-eb.X, base.Z-eb.Z) {
				t.Fatalf("foundry at (%.1f,%.1f) not toward the enemy base", x, z)
			}
		}
	}
}

// TestBotCavalierDecision: a carrier holding the cavalier's cost that sees an
// enemy summon becomes a cavalier in the base; with no enemy summon it does not.
func TestBotCavalierDecision(t *testing.T) {
	m, mp := fixture(t)
	r, _ := m.Rules("war_5")
	base := mp.Bases[0]
	st, _ := r.Summon("cavalier")
	for _, enemy := range []bool{true, false} {
		d := newDriver(t, 8, 0, base.X+3, base.Z+3)
		if d.b.stats.Role != RoleCarrier {
			t.Fatal("bot 8 is not a carrier")
		}
		d.frame(fmt.Sprintf(`{"t":"econ","held":%d,"warehouse":0}`, st.Cost))
		if enemy {
			d.frame(`{"t":"player","id":40,"name":"e","team":1,"kind":3,"style":"vanguard","summon":"siege_beast"}`)
			d.b.ents[40] = &entity{id: 40, team: 1, kind: KindSummon, x: base.X + 30, z: base.Z, hp: 4550, summon: "siege_beast"}
		}
		c := d.until(300, "summon")
		if !enemy {
			if c != nil {
				t.Fatalf("summoned with no enemy summon: %v", c)
			}
			continue
		}
		if c == nil || c["id"] != "cavalier" {
			t.Fatalf("no cavalier: %v", c)
		}
		if dd := math.Hypot(d.b.pos[0]-base.X, d.b.pos[2]-base.Z); dd > r.Mode.BaseRadiusM {
			t.Fatalf("summoned %.1f m from the base centre", dd)
		}
	}
}

// TestBotNoSummonWithAllySummonOutOfSight: an ally summoned (player message)
// but out of snapshot range still fills the side's summon: a front bot with
// the cost does not request one. A cap refusal backs off for longer than
// another refusal.
func TestBotNoSummonWithAllySummonOutOfSight(t *testing.T) {
	_, mp := fixture(t)
	base := mp.Bases[0]
	d := newDriver(t, 0, 0, base.X+5, base.Z)
	d.frame(`{"t":"econ","held":20,"warehouse":0}`)
	d.frame(`{"t":"buildings","list":[` + bldJSON(50, "siege_foundry", 0, base.X+40, base.Z-12, true) + `]}`)
	d.frame(`{"t":"player","id":33,"name":"x","team":0,"kind":3,"style":"vanguard","summon":"cavalier"}`)
	delete(d.b.ents, 33) // out of sight: dropped from the snapshot view
	if c := d.until(900, "summon"); c != nil {
		t.Fatalf("summoned while an ally out of sight is summoned: %v", c)
	}

	d.frame(`{"t":"player","id":33,"name":"x","team":0,"kind":0,"style":"vanguard"}`) // back on foot
	c := d.until(900, "summon")
	if c == nil {
		t.Fatal("no summon after the ally's summon ended")
	}
	d.frame(fmt.Sprintf(`{"t":"reqResult","op":"summon","req":%q,"ok":false,"code":"cap"}`, c["req"]))
	if d.b.br.sumWait < 300 {
		t.Fatalf("cap refusal: next attempt in %d ticks", d.b.br.sumWait)
	}
}

// TestBotLeavesBuildingRect: a bot standing beside a building it knows (a
// builder next to its tower, inside the grid's avoided area) still finds a
// path out to a goal 30 m away, with either path finder.
func TestBotLeavesBuildingRect(t *testing.T) {
	_, mp := fixture(t)
	base := mp.Bases[0]
	tx, tz := base.X+20, base.Z
	for _, mode := range []PathMode{PathGrid, PathNavmesh} {
		d := newDriver(t, 2, 0, tx+3.4, tz)
		d.b.cfg.Path = mode
		d.frame(`{"t":"buildings","list":[` + bldJSON(70, "territory_tower", 0, tx, tz, true) + `]}`)
		gy := mp.World.HeightAt(float32(tx), float32(tz))
		d.frame(fmt.Sprintf(`{"t":"boxes","boxes":[{"min":[%g,%g,%g],"max":[%g,%g,%g],"id":70}]}`, tx-3, gy-1, tz-3, tx+3, gy+8, tz+3))
		var in sim.InputRec
		d.b.br.walkTo([2]float64{tx + 30, tz + 5}, 1, &in)
		n := &d.b.br.nav
		if mode == PathGrid && (n.path == nil || n.direct) {
			t.Fatalf("grid: no path out of the building's area (direct %v)", n.direct)
		}
		if mode == PathNavmesh && (!n.planned || n.w.Partial() || n.direct) {
			t.Fatalf("navmesh: no route out of the building's side (planned %v direct %v)", n.planned, n.direct)
		}
	}
}

// TestBotWalksAroundBuilding: a completed wall-like building between the bot
// and its goal (in the boxes message and in the world the body moves in):
// the bot walks around it and arrives without getting stuck, with either
// path finder.
func TestBotWalksAroundBuilding(t *testing.T) {
	_, mp := fixture(t)
	base := mp.Bases[0]
	cx, cz := base.X+25, base.Z
	gy := mp.World.HeightAt(float32(cx), float32(cz))
	box := sim.Box{Min: [3]float32{float32(cx) - 1, gy - 1, float32(cz) - 6}, Max: [3]float32{float32(cx) + 1, gy + 6, float32(cz) + 6}, ID: 71}
	w := *mp.World
	w.Boxes = append(append([]sim.Box(nil), mp.World.Boxes...), box)
	for _, mode := range []PathMode{PathGrid, PathNavmesh} {
		d := newDriver(t, 2, 0, cx-8, cz)
		d.b.cfg.Path = mode
		d.frame(`{"t":"buildings","list":[` + bldJSON(71, "wall", 0, cx, cz, true) + `]}`)
		d.frame(fmt.Sprintf(`{"t":"boxes","boxes":[{"min":[%g,%g,%g],"max":[%g,%g,%g],"id":71}]}`,
			box.Min[0], box.Min[1], box.Min[2], box.Max[0], box.Max[1], box.Max[2]))
		goal := [2]float64{cx + 8, cz}
		ticks := 0
		for ; ticks < 30*12; ticks++ {
			var in sim.InputRec
			if d.b.br.walkTo(goal, 1, &in) {
				break
			}
			d.b.br.ticks++
			sim.Step(&d.body, sim.Input{Buttons: in.Buttons, Yaw: in.Yaw}, &w, sim.NormalMods, d.p)
			d.sync()
		}
		ns := d.b.Stats().Nav
		t.Logf("%v: %.1fs, stuck %d, searches %d", mode, float64(ticks)/30, ns.StuckEpisodes, ns.Searches)
		if d.b.dist(goal[0], goal[1]) > 1 {
			t.Errorf("%v: at (%.1f,%.1f), goal %v", mode, d.body.X, d.body.Z, goal)
		}
		if mode == PathNavmesh && ns.StuckEpisodes > 0 {
			t.Errorf("navmesh: %d stuck episodes", ns.StuckEpisodes)
		}
	}
}

// TestNearCountInfantry: the stomp counts enemy infantry only; dark_aura any enemy.
func TestNearCountInfantry(t *testing.T) {
	_, mp := fixture(t)
	d := newDriver(t, 0, 0, mp.Bases[0].X+5, mp.Bases[0].Z)
	x, z := d.b.pos[0], d.b.pos[2]
	d.b.ents[41] = &entity{id: 41, team: 1, kind: KindSummon, x: x + 1, z: z, hp: 100, summon: "cavalier"}
	d.b.ents[42] = &entity{id: 42, team: 1, kind: KindInfantry, x: x - 1, z: z, hp: 100}
	if n := d.b.br.nearCount(3.5, true); n != 1 {
		t.Fatalf("infantry near %d, want 1", n)
	}
	if n := d.b.br.nearCount(3.5, false); n != 2 {
		t.Fatalf("enemies near %d, want 2", n)
	}
}

// newWireBot is a bot that has only seen the welcome of team 0.
func newWireBot(t *testing.T) *Bot {
	t.Helper()
	m, mp := fixture(t)
	b := New(Config{Index: 0, Master: m, Map: mp, Mode: "war_5"})
	b.HandleFrame(netframe.FrJSON, []byte(`{"t":"welcome","id":7,"team":0}`))
	return b
}

// TestBotIgnoresRadar: a radar message changes nothing the bot keeps.
func TestBotIgnoresRadar(t *testing.T) {
	b := newWireBot(t)
	b.HandleFrame(netframe.FrJSON, []byte(`{"t":"buildings","list":[{"id":3,"type":"territory_tower","team":0,"hp":10,"x":1,"z":2,"done":true}]}`))
	before := fmt.Sprintf("%+v|%v|%v|%v", b.Stats(), b.ents, b.blds, b.players)
	b.HandleFrame(netframe.FrJSON, []byte(`{"t":"radar","full":true,"list":[{"id":5,"x":1,"z":2,"f":true}]}`))
	if after := fmt.Sprintf("%+v|%v|%v|%v", b.Stats(), b.ents, b.blds, b.players); after != before {
		t.Fatalf("radar changed the bot:\n%s\n%s", before, after)
	}
}

// TestBotBuildingsWithSeenAt: seenAtMs on remembered buildings is accepted.
func TestBotBuildingsWithSeenAt(t *testing.T) {
	a, b := newWireBot(t), newWireBot(t)
	a.HandleFrame(netframe.FrJSON, []byte(`{"t":"buildings","list":[{"id":3,"type":"territory_tower","team":1,"hp":10,"x":1,"z":2,"rot":0,"done":true,"owner":0},{"id":4,"type":"cannon","team":1,"hp":5,"x":3,"z":4,"rot":1,"done":false,"owner":0}]}`))
	b.HandleFrame(netframe.FrJSON, []byte(`{"t":"buildings","list":[{"id":3,"type":"territory_tower","team":1,"hp":10,"x":1,"z":2,"rot":0,"done":true,"owner":0,"seenAtMs":1234},{"id":4,"type":"cannon","team":1,"hp":5,"x":3,"z":4,"rot":1,"done":false,"owner":0,"seenAtMs":99}]}`))
	if len(a.blds) != 2 || fmt.Sprint(a.blds) != fmt.Sprint(b.blds) {
		t.Fatalf("buildings differ: %v vs %v", a.blds, b.blds)
	}
	if b.Stats().TowersDone != a.Stats().TowersDone {
		t.Fatal("towers differ")
	}
}

// TestSnapshotTwoDatagrams (Task 36): a tick split over two datagrams
// gives the entities of both; the self block counts once; an older tick is
// ignored. Positions are decoded over the welcome's map size.
func TestSnapshotTwoDatagrams(t *testing.T) {
	m, mp := fixture(t)
	b := New(Config{Index: 0, Master: m, Map: mp})
	b.HandleFrame(netframe.FrJSON, []byte(`{"t":"welcome","id":1,"team":0,"loadout":[],"mapInfo":{"size":400,"bases":[[30,125],[220,125]]}}`))
	dg := func(tick uint32, hp uint16, ids ...uint32) []byte {
		self := sim.SnapSelf{ID: 1, HP: hp, MaxHP: 1000}
		d := sim.EncodeSnapshotHead(nil, tick, 0, &self)
		for _, id := range ids {
			d = sim.AppendSnapEntity(d, &sim.SnapEntity{ID: id, KindTeam: 1, X: 300, Z: 10, HP: 200}, 400)
		}
		sim.SetSnapCount(d, len(ids))
		return d
	}
	b.HandleDatagram(dg(10, 900, 5, 6))
	b.HandleDatagram(dg(10, 900, 7))
	b.HandleDatagram(dg(9, 100, 8))
	if b.stats.Snaps != 1 || b.hp != 900 || len(b.ents) != 3 || b.ents[8] != nil {
		t.Fatalf("snaps %d hp %d ents %d", b.stats.Snaps, b.hp, len(b.ents))
	}
	if e := b.ents[7]; e == nil || math.Abs(e.x-300) > 0.01 || e.team != 1 || e.hp == 0 {
		t.Fatalf("entity 7 %+v", e)
	}
}

// TestFaceWalking: turning to aim keeps the walk direction walkTo chose
// (re-expressed with the move buttons relative to the new yaw): each tick
// within one sector (45°), and on average (M12: alternating between the two
// sectors around it) within 2°.
func TestFaceWalking(t *testing.T) {
	m, mp := fixture(t)
	br := &New(Config{Index: 0, Master: m, Map: mp}).br
	p, _ := m.SimParams()
	dir := func(in sim.InputRec) (float64, float64) {
		b := sim.Body{X: 500, Z: 500, OnGround: true} // not at the world's edge (bodies are clamped to it)
		sim.Step(&b, sim.Input{Buttons: in.Buttons, Yaw: in.Yaw}, &sim.World{Size: 1000}, sim.NormalMods, p)
		l := math.Hypot(float64(b.X-500), float64(b.Z-500))
		return float64(b.X-500) / l, float64(b.Z-500) / l
	}
	for _, walk := range []float32{0, 0.7, 2, -2.5, 3.1} {
		for _, aim := range []float32{0, 1, -1.6, 2.9} {
			var sx, sz float64
			var wx, wz float64
			for k := 0; k < 40; k++ {
				br.ticks++
				br.nav.walkTick = br.ticks
				in := sim.InputRec{Yaw: walk, Buttons: sim.BtnFwd}
				wx, wz = dir(in)
				br.faceWalking(&in, aim)
				if in.Yaw != aim {
					t.Fatalf("yaw %v, want %v", in.Yaw, aim)
				}
				gx, gz := dir(in)
				if wx*gx+wz*gz < math.Cos(46*math.Pi/180) {
					t.Errorf("walk %.1f aim %.1f: direction (%.2f,%.2f), want (%.2f,%.2f)", walk, aim, gx, gz, wx, wz)
				}
				sx, sz = sx+gx, sz+gz
			}
			l := math.Hypot(sx, sz)
			if (wx*sx+wz*sz)/l < math.Cos(2*math.Pi/180) {
				t.Errorf("walk %.1f aim %.1f: mean direction (%.3f,%.3f), want (%.3f,%.3f)", walk, aim, sx/l, sz/l, wx, wz)
			}
		}
	}
	// no walk this tick: only the yaw
	br.ticks++
	in := sim.InputRec{Yaw: 0, Buttons: sim.BtnFwd}
	br.faceWalking(&in, 1)
	if in.Yaw != 1 || in.Buttons != sim.BtnFwd {
		t.Fatalf("%+v", in)
	}
}
