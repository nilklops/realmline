package mapdata

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"flag"
	"math"
	"math/rand/v2"
	"os"
	"testing"

	"ryoiki/data"
	"ryoiki/sim"
)

var updateSimGolden = flag.Bool("update-sim-golden", false, "rewrite testdata/sim-golden.json")

const simGoldenPath = "testdata/sim-golden.json"

// simGolden is one map's recorded Step results: the hash of the map's sim geometry (heights + boxes)
// and the hash of every body state after every tick of a seeded random walk.
type simGolden struct {
	World string `json:"world"`
	Steps string `json:"steps"`
}

func worldHash(w *sim.World) string {
	h := sha256.New()
	var b [4]byte
	put := func(f float32) {
		binary.LittleEndian.PutUint32(b[:], math.Float32bits(f))
		h.Write(b[:])
	}
	put(w.Size)
	put(w.Cell)
	for _, v := range w.H {
		put(v)
	}
	for _, bx := range w.Boxes {
		for k := 0; k < 3; k++ {
			put(bx.Min[k])
			put(bx.Max[k])
		}
		binary.LittleEndian.PutUint32(b[:], bx.ID)
		h.Write(b[:])
	}
	return hex.EncodeToString(h.Sum(nil))
}

// stepsHash walks 120 bodies for 400 ticks each over w with seeded random inputs (walk keys, jumps, steps,
// crouch, sprint, riding, slows and roots) and hashes every state.
func stepsHash(w *sim.World, p *sim.Params, seed uint64) string {
	rng := rand.New(rand.NewPCG(seed, 7))
	h := sha256.New()
	var b [4]byte
	size := w.Size
	for n := 0; n < 120; n++ {
		x, z := rng.Float32()*size, rng.Float32()*size
		if n%10 == 0 { // the map edges
			x = []float32{0, size, rng.Float32() * 2, size - rng.Float32()*2}[n/10%4]
		}
		body := sim.Body{X: x, Z: z, Y: w.HeightAt(x, z) + rng.Float32()*2, OnGround: rng.IntN(2) == 0, Yaw: rng.Float32() * 6}
		if n%3 == 0 {
			body.Mounted = true
		}
		mods := sim.NormalMods
		switch n % 5 {
		case 1:
			mods.SpeedMul = 0.7
		case 2:
			mods.Ride = sim.RideMods{Speed: 1.06, Accel: 1.2, Turn: 0.9}
		case 3:
			mods.NoStep = true
		}
		var btn uint16
		yaw := rng.Float32()*6.3 - 3.15
		for tick := 0; tick < 400; tick++ {
			if tick%15 == 0 {
				btn = uint16(rng.IntN(1 << 11)) // up to BtnSprint
				btn &^= sim.BtnCast
				if rng.IntN(3) > 0 {
					btn &^= sim.BtnMount
				}
				yaw += rng.Float32()*2 - 1
			}
			m := mods
			m.Rooted = tick%97 < 6
			sim.Step(&body, sim.Input{Buttons: btn, Yaw: yaw, Pitch: 0.1}, w, m, p)
			for _, f := range sim.BodyState(&body) {
				binary.LittleEndian.PutUint32(b[:], math.Float32bits(f))
				h.Write(b[:])
			}
		}
	}
	return hex.EncodeToString(h.Sum(nil))
}

// TestSimGolden pins sim.Step bit for bit on real maps (two war maps, with their boxes):
// the paged heightfield (open world P1) must leave the unpaged path unchanged. A map regenerated on
// purpose changes its world hash: rerun with -update-sim-golden (the step hash is only compared while
// the world hash matches).
func TestSimGolden(t *testing.T) {
	ms, err := data.Load("../data/master.json", "../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	p, err := ms.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	maps := map[string]*sim.World{}
	for _, id := range []string{"twin_river_5", "homura_50"} {
		m, err := Load("../maps/"+id, ms.Maps[id], p)
		if err != nil {
			t.Fatal(err)
		}
		maps[id] = m.World
	}
	got := map[string]simGolden{}
	for id, w := range maps {
		if len(w.Boxes) == 0 {
			t.Fatalf("%s: no boxes", id)
		}
		got[id] = simGolden{World: worldHash(w), Steps: stepsHash(w, p, uint64(len(id)))}
	}
	if *updateSimGolden {
		b, _ := json.MarshalIndent(got, "", "  ")
		if err := os.MkdirAll("testdata", 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(simGoldenPath, append(b, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	b, err := os.ReadFile(simGoldenPath)
	if err != nil {
		t.Fatal(err)
	}
	var want map[string]simGolden
	if err := json.Unmarshal(b, &want); err != nil {
		t.Fatal(err)
	}
	for id, g := range got {
		w, ok := want[id]
		switch {
		case !ok:
			t.Errorf("%s: not recorded; run with -update-sim-golden", id)
		case w.World != g.World:
			t.Errorf("%s: the map's geometry changed; if on purpose, rerun with -update-sim-golden", id)
		case w.Steps != g.Steps:
			t.Errorf("%s: sim.Step results changed (want %s, got %s)", id, w.Steps, g.Steps)
		}
	}
}
