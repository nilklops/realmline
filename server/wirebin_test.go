package main

import (
	"encoding/hex"
	"encoding/json"
	"flag"
	"math"
	"math/rand"
	"os"
	"reflect"
	"slices"
	"testing"

	"ryoiki/devbot"
	"ryoiki/netframe"
)

func TestRadarBinRoundTrip(t *testing.T) {
	for _, full := range []bool{false, true} {
		for _, list := range [][]radarEntryJSON{
			{},
			{{ID: 0, X: 0, Z: 0}},
			{{ID: 1, X: -12.3, Z: 4096.7, S: true}, {ID: 2, X: 0.1, Z: -0.1, F: true}, {ID: 900, X: 3000, Z: 1.5, S: true, F: true}, {ID: math.MaxUint32, X: 99999.9, Z: -99999.9}},
		} {
			p := encodeRadarBin(full, list)
			if frameType(p) != netframe.FrBinary || binName(p) != "radar" {
				t.Fatal("not a binary radar frame")
			}
			gf, got, err := devbot.DecodeRadarBin(p)
			if err != nil || gf != full || len(got) != len(list) {
				t.Fatalf("%v %v %d", err, gf, len(got))
			}
			for i, e := range list {
				g := got[i]
				if g.ID != e.ID || g.X != e.X || g.Z != e.Z || g.S != e.S || g.F != e.F {
					t.Fatalf("entry %d: %+v want %+v", i, g, e)
				}
			}
			// JSON of the decoded list is the JSON the server would send
			a, _ := json.Marshal(radarMsg{T: "radar", Full: full, List: list})
			b, _ := json.Marshal(struct {
				T    string              `json:"t"`
				Full bool                `json:"full"`
				List []devbot.RadarEntry `json:"list"`
			}{"radar", full, got})
			if string(a) != string(b) {
				t.Fatalf("json %s != %s", a, b)
			}
			for n := 0; n < len(p); n++ {
				if _, _, err := devbot.DecodeRadarBin(p[:n]); err == nil {
					t.Fatalf("truncated to %d accepted", n)
				}
			}
			if _, _, err := devbot.DecodeRadarBin(append(slices.Clone(p), 0)); err == nil {
				t.Fatal("padding accepted")
			}
		}
	}
}

func bldEqual(t *testing.T, got []devbot.BldRecord, want []buildingJSON) {
	t.Helper()
	a, _ := json.Marshal(want)
	b, _ := json.Marshal(got)
	if len(want) == 0 && len(got) == 0 {
		return
	}
	if string(a) != string(b) {
		t.Fatalf("list\n got %s\nwant %s", b, a)
	}
}

func randBld(r *rand.Rand, id uint32) buildingJSON {
	types := []string{"territory_tower", "wall", "cannon", "siege_foundry", "門"}
	fl := func() float64 {
		switch r.Intn(4) {
		case 0:
			return float64(r.Intn(8000)) / 64
		case 1:
			return r.NormFloat64() * 300
		case 2:
			return -float64(r.Intn(400))
		}
		return 0
	}
	return buildingJSON{
		ID: id, Type: types[r.Intn(len(types))], Team: r.Intn(4) - 1, HP: r.Intn(5000) - 10, MaxHP: r.Intn(5000),
		X: fl(), Y: fl(), Z: fl(), Rot: r.Intn(4), Done: r.Intn(2) == 0, DoneAtMs: r.Int63n(1 << 40), Owner: r.Uint32(),
		SeenAtMs: r.Int63n(1<<35) * int64(r.Intn(2)),
	}
}

func TestBldBinRoundTrip(t *testing.T) {
	edge := []buildingJSON{
		{ID: 0},
		{ID: 1, Type: "wall", Team: -1, HP: -5, MaxHP: math.MaxInt32, X: math.Inf(1), Y: math.SmallestNonzeroFloat64, Z: -1e300, Rot: -3, Done: true, DoneAtMs: math.MinInt64, Owner: math.MaxUint32, SeenAtMs: math.MaxInt64},
		{ID: 77, X: 1.0 / 64, Y: -1.0 / 64, Z: math.Copysign(0, -1)},
		{ID: math.MaxUint32, Type: "territory_tower", X: 1 << 43, Y: 1<<44 + 0.5},
	}
	var s devbot.BldState
	if err := s.Apply(encodeBldFull(edge)); err != nil {
		t.Fatal(err)
	}
	bldEqual(t, s.List, edge)
	if math.Float64bits(s.List[2].Z) != math.Float64bits(math.Copysign(0, -1)) {
		t.Fatal("-0 lost")
	}
	// a patch before any full list is refused
	var fresh devbot.BldState
	if fresh.Apply(encodeBldPatch(nil, edge)) == nil {
		t.Fatal("patch without a base accepted")
	}

	r := rand.New(rand.NewSource(7))
	var cur []buildingJSON
	s = devbot.BldState{}
	if err := s.Apply(encodeBldFull(cur)); err != nil {
		t.Fatal(err)
	}
	var fullB, patchB, patches int
	for step := 0; step < 400; step++ {
		next := slices.Clone(cur)
		switch k := r.Intn(10); {
		case k < 2: // add
			next = append(next, randBld(r, uint32(r.Intn(300))))
		case k < 3 && len(next) > 0: // remove
			i := r.Intn(len(next))
			next = slices.Delete(next, i, i+1)
		case k < 9 && len(next) > 0: // values
			for i := 0; i < 1+r.Intn(3); i++ {
				x := &next[r.Intn(len(next))]
				x.HP = r.Intn(5000)
				if r.Intn(3) == 0 {
					x.SeenAtMs = r.Int63n(1 << 30)
				}
				if r.Intn(5) == 0 {
					x.Done = !x.Done
				}
			}
		}
		slices.SortFunc(next, func(a, b buildingJSON) int { return int(a.ID) - int(b.ID) })
		next = slices.CompactFunc(next, func(a, b buildingJSON) bool { return a.ID == b.ID })
		p := encodeBldPatch(cur, next)
		patchB += len(p)
		fullB += len(encodeBldFull(next))
		patches++
		if err := s.Apply(p); err != nil {
			t.Fatalf("step %d: %v", step, err)
		}
		bldEqual(t, s.List, next)
		if step%50 == 0 { // a full list now and then (a new session)
			if err := s.Apply(encodeBldFull(next)); err != nil {
				t.Fatal(err)
			}
			bldEqual(t, s.List, next)
		}
		cur = next
	}
	t.Logf("%d patches: %.1f B mean (full lists %.1f B; JSON of the last list %d B, binary %d B)",
		patches, float64(patchB)/float64(patches), float64(fullB)/float64(patches), len(mustJSON(buildingsMsg{T: "buildings", List: cur})), len(encodeBldFull(cur)))
	// truncations and padding of a full list are refused
	p := encodeBldFull(cur)
	for n := 0; n < len(p); n++ {
		var x devbot.BldState
		if x.Apply(p[:n]) == nil {
			t.Fatalf("truncated to %d accepted", n)
		}
	}
	var x devbot.BldState
	if x.Apply(append(slices.Clone(p), 0)) == nil {
		t.Fatal("padding accepted")
	}
}

// TestBinaryWireGame: in one war, a binary session (c) gets radar and
// building frames that decode to exactly the JSON its JSON teammate (a)
// gets, through construction, damage and a rejoin of the binary session.
func TestBinaryWireGame(t *testing.T) {
	g, cp, s := newWarServer(t)
	a, _ := joinAs(t, s, 0, "guardian", "")
	c, _ := joinAs(t, s, 0, "vanguard", "")
	b, _ := joinAs(t, s, 1, "vanguard", "")
	c.Bin = true
	g.step()
	g.lobby.count = func() [2]int { return [2]int{5, 5} }
	toActive(t, g)
	atBase(g, a)
	place(g, c.ID, g.ents[a.ID].actor.X+1, g.ents[a.ID].actor.Z)
	cp.reset()
	tt := builtFor(t, g, cp, s, a, "territory_tower")
	place(g, b.ID, tt.X+20, tt.Z+5) // an enemy on the radar
	for i := 0; i < 400; i++ {
		if i%40 == 0 {
			tt.HP -= 7 // a value change (sent at most every 5 s)
		}
		if i == 200 { // the binary session's character comes back on a new session
			nc := NewClient(&fakeConn{}, "p")
			nc.ID, nc.Team, nc.Bin = c.ID, c.Team, true
			g.ents[c.ID].c = nc
			g.ents[c.ID].bldOK = false
			c = nc
		}
		g.step()
		// the latest building lists are the same after every tick
		if la, lc := cp.last(a.ID, "buildings"), cp.last(c.ID, "buildings"); la != nil && !reflect.DeepEqual(la["list"], lc["list"]) {
			t.Fatalf("tick %d buildings:\n json %v\n bin  %v", i, la, lc)
		}
	}
	ma, mc := cp.msgs(a.ID, "radar"), cp.msgs(c.ID, "radar")
	if len(ma) < 3 || len(ma) != len(mc) {
		t.Fatalf("radar: %d JSON messages, %d binary", len(ma), len(mc))
	}
	for i := range ma {
		if !reflect.DeepEqual(ma[i], mc[i]) {
			t.Fatalf("radar %d:\n json %v\n bin  %v", i, ma[i], mc[i])
		}
	}
	if ta, tc := cp.last(a.ID, "territory"), cp.last(c.ID, "territory"); ta == nil || !reflect.DeepEqual(ta, tc) {
		t.Fatalf("territory:\n json %v\n bin  %v", ta, tc)
	}
	if cp.tpatch == 0 {
		t.Fatal("no territory patch")
	}
	if n := len(cp.msgs(c.ID, "buildings")); n < 3 {
		t.Fatalf("%d building lists to the binary session", n)
	}
	if fr := cp.bld[c.ID]; fr == nil || len(fr.List) == 0 {
		t.Fatal("no building list on the new session")
	}
}

var updateWire = flag.Bool("update-wirebin", false, "rewrite client/src/testdata/wirebin-fixture.json")

// TestWireBinFixture pins the binary frames for client/src/wirebin.test.ts:
// payloads (hex) and the JSON each stands for (a building list: after
// applying it to the previous one).
func TestWireBinFixture(t *testing.T) {
	type step struct {
		Hex  string          `json:"hex"`
		JSON json.RawMessage `json:"json"`
	}
	var fx struct {
		About     string   `json:"about"`
		Radar     []step   `json:"radar"`
		Buildings []step   `json:"buildings"`
		Bad       []string `json:"bad"`
	}
	fx.About = "server/wirebin_test.go TestWireBinFixture (-update-wirebin): binary radar and building frames (FrBinary payloads) and the JSON message each stands for; buildings apply in order; bad: payloads a fresh decoder refuses"
	radars := [][]radarEntryJSON{{}, {{ID: 3, X: 10.5, Z: -2.1, S: true}, {ID: 4, X: 4095.9, Z: 0, F: true}, {ID: math.MaxUint32, X: -0.1, Z: 123456.7, S: true, F: true}}}
	for i, l := range radars {
		p := encodeRadarBin(i == 1, l)
		fx.Radar = append(fx.Radar, step{hex.EncodeToString(p), mustJSON(radarMsg{T: "radar", Full: i == 1, List: l})})
	}
	r := rand.New(rand.NewSource(3))
	lists := [][]buildingJSON{
		{{ID: 2, Type: "territory_tower", Team: 0, HP: 900, MaxHP: 1000, X: 100.5, Y: 12.25, Z: 80, Rot: 1, Done: true, DoneAtMs: 120000, Owner: 7},
			{ID: 9, Type: "門", Team: -1, HP: -3, MaxHP: 50, X: 0.1, Y: math.Copysign(0, -1), Z: -1e-300, Rot: -1, DoneAtMs: -5, Owner: math.MaxUint32, SeenAtMs: 1 << 40}},
	}
	l2 := slices.Clone(lists[0])
	l2[0].HP, l2[0].SeenAtMs = 850, 5000
	l2 = append(l2, randBld(r, 40), buildingJSON{ID: math.MaxUint32, Type: "wall", X: 1 << 45})
	lists = append(lists, l2)
	l3 := slices.Clone(l2[1:]) // id 2 gone
	l3[0].Done = true
	lists = append(lists, l3, nil)
	var prev []buildingJSON
	for i, l := range lists {
		var p []byte
		if i == 0 {
			p = encodeBldFull(l)
		} else {
			p = encodeBldPatch(prev, l)
		}
		if l == nil {
			l = []buildingJSON{}
		}
		fx.Buildings = append(fx.Buildings, step{hex.EncodeToString(p), mustJSON(buildingsMsg{T: "buildings", List: l})})
		prev = l
	}
	full := encodeBldFull(l2)
	fx.Bad = []string{"", "01", "0102", "01010000", "010200", hex.EncodeToString(full[:len(full)-1]), hex.EncodeToString(append(slices.Clone(full), 0)),
		hex.EncodeToString(encodeBldPatch(nil, l2)), "04", "0101010000"}
	// the Go decoder agrees with the fixture
	var st devbot.BldState
	for i, s := range fx.Buildings {
		p, _ := hex.DecodeString(s.Hex)
		if err := st.Apply(p); err != nil {
			t.Fatalf("step %d: %v", i, err)
		}
		list := st.List
		if list == nil {
			list = []devbot.BldRecord{}
		}
		if got := mustJSON(struct {
			T    string             `json:"t"`
			List []devbot.BldRecord `json:"list"`
		}{"buildings", list}); string(got) != string(s.JSON) {
			t.Fatalf("step %d:\n got %s\nwant %s", i, got, s.JSON)
		}
	}
	for _, h := range fx.Bad {
		p, _ := hex.DecodeString(h)
		var x devbot.BldState
		_, _, rerr := devbot.DecodeRadarBin(p)
		if x.Apply(p) == nil || (len(p) > 0 && p[0] == binRadar && rerr == nil) {
			t.Fatalf("bad payload %s accepted", h)
		}
	}
	b, _ := json.MarshalIndent(fx, "", " ")
	path := "../client/src/testdata/wirebin-fixture.json"
	if *updateWire {
		if err := os.WriteFile(path, append(b, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	old, err := os.ReadFile(path)
	if err != nil || string(old) != string(b)+"\n" {
		t.Fatalf("%s is stale (go test ./server -run TestWireBinFixture -update-wirebin): %v", path, err)
	}
}
