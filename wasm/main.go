//go:build js && wasm

// Client Wasm: the same sim package as the server, for client-side prediction.
//
// JS API (globals, set when main starts):
//
//	simInit(height: Float32Array, n, size, cell, tuningJSON: string, configJSON: string) -> null | error string
//	simInitWorld(x0, z0, x1, z1, tuningJSON: string, configJSON: string) -> null | error string
//	    a paged world (open world): bounds in world metres, no pages yet (they read height 0)
//	simSetPage(i, j, height: Float32Array(257*257) | null) -> null | error string
//	    page (i, j) covers x 256i..256i+256, z 256j..256j+256 (absolute indices); null clears it
//	simHasPages(x, z, r) -> bool  // every page under the square of half-size r is set (unpaged: true)
//	simSetBoxes(boxes: Float32Array)  // 7 floats per box: minX minY minZ maxX maxY maxZ id
//	simStep(state: Float32Array(18), input: Float32Array(3), mods: Float32Array(3 or 6)) -> null | error string
//
// state (in/out): X Y Z VY Yaw OnGround(0/1) StepMs StepDirX StepDirZ Crouch(0/1) PrevButtons
//
//	Mounted(0/1) RideV RideYaw HopWaitMs StaminaUsed StaminaWaitMs Winded(0/1)
//
// input:          buttons yaw pitch
// mods:           speedMul rooted(0/1) noStep(0/1) [rideSpeed rideAccel rideTurn] (absent: 1)
//
// Floats cross the boundary as raw bytes, so no value is rounded on the way.
// sim never touches files; parameters arrive as JSON.
package main

import (
	"encoding/binary"
	"errors"
	"math"
	"syscall/js"

	"ryoiki/sim"
)

const (
	stateLen = sim.BodyStateLen
	boxLen   = 7
)

var (
	world  *sim.World
	params *sim.Params
	le     = binary.LittleEndian
	u8     = js.Global().Get("Uint8Array")
	f32    = js.Global().Get("Float32Array")
	buf    []byte
)

// floats copies a Float32Array's contents (as bytes) into Go.
func floats(v js.Value) ([]float32, error) {
	if !v.InstanceOf(f32) {
		return nil, errors.New("want Float32Array")
	}
	n := v.Get("length").Int()
	b := bytesOf(v, n)
	out := make([]float32, n)
	for i := range out {
		out[i] = math.Float32frombits(le.Uint32(b[i*4:]))
	}
	return out, nil
}

// bytesOf copies the n float32s of v into the shared scratch buffer.
func bytesOf(v js.Value, n int) []byte {
	if cap(buf) < n*4 {
		buf = make([]byte, n*4)
	}
	b := buf[:n*4]
	js.CopyBytesToGo(b, u8.New(v.Get("buffer"), v.Get("byteOffset"), n*4))
	return b
}

func writeFloats(v js.Value, f []float32) {
	b := buf[:len(f)*4]
	for i, x := range f {
		le.PutUint32(b[i*4:], math.Float32bits(x))
	}
	js.CopyBytesToJS(u8.New(v.Get("buffer"), v.Get("byteOffset"), len(b)), b)
}

func simInit(a []js.Value) any {
	if len(a) < 6 {
		return "simInit: want 6 arguments"
	}
	h, err := floats(a[0])
	if err != nil {
		return "simInit height: " + err.Error()
	}
	n := a[1].Int()
	if n < 1 || len(h) != n*n {
		return "simInit: height length must be n*n"
	}
	p, err := sim.ParamsFromJSON([]byte(a[4].String()), []byte(a[5].String()))
	if err != nil {
		return err.Error()
	}
	world = &sim.World{Size: float32(a[2].Float()), Cell: float32(a[3].Float()), H: h, N: n}
	params = p
	return nil
}

func simInitWorld(a []js.Value) any {
	if len(a) < 6 {
		return "simInitWorld: want 6 arguments"
	}
	var bd [4]float32
	for k := range bd {
		bd[k] = float32(a[k].Float())
	}
	if !(bd[0] >= 0 && bd[1] >= 0 && bd[2] > bd[0] && bd[3] > bd[1]) {
		return "simInitWorld: want 0 <= x0 < x1, 0 <= z0 < z1"
	}
	p, err := sim.ParamsFromJSON([]byte(a[4].String()), []byte(a[5].String()))
	if err != nil {
		return err.Error()
	}
	world = sim.NewPagedWorld(bd)
	params = p
	return nil
}

func simSetPage(a []js.Value) any {
	if world == nil || !world.Paged() {
		return "simSetPage: no simInitWorld"
	}
	if len(a) < 3 {
		return "simSetPage: want i, j, height"
	}
	var h []float32
	if !a[2].IsNull() && !a[2].IsUndefined() {
		var err error
		if h, err = floats(a[2]); err != nil || len(h) != sim.PageN*sim.PageN {
			return "simSetPage: want Float32Array(257*257) or null"
		}
	}
	if !world.SetPage(a[0].Int(), a[1].Int(), h) {
		return "simSetPage: page outside the bounds"
	}
	return nil
}

func simHasPages(a []js.Value) any {
	if world == nil || len(a) < 3 {
		return false
	}
	return world.HasPagesAround(float32(a[0].Float()), float32(a[1].Float()), float32(a[2].Float()))
}

func simSetBoxes(a []js.Value) any {
	if world == nil {
		return "simSetBoxes: no simInit"
	}
	f, err := floats(a[0])
	if err != nil || len(f)%boxLen != 0 {
		return "simSetBoxes: want Float32Array of 7 floats per box"
	}
	boxes := make([]sim.Box, 0, len(f)/boxLen)
	for i := 0; i < len(f); i += boxLen {
		boxes = append(boxes, sim.Box{
			Min: [3]float32{f[i], f[i+1], f[i+2]},
			Max: [3]float32{f[i+3], f[i+4], f[i+5]},
			ID:  uint32(f[i+6]),
		})
	}
	world.SetBoxes(boxes)
	return nil
}

func simStep(a []js.Value) any {
	if world == nil {
		return "simStep: no simInit"
	}
	if len(a) < 3 {
		return "simStep: want state, input, mods"
	}
	s, err1 := floats(a[0])
	in, err2 := floats(a[1])
	m, err3 := floats(a[2])
	if err1 != nil || err2 != nil || err3 != nil || len(s) != stateLen || len(in) < 3 || len(m) < 3 {
		return "simStep: want Float32Array state(18), input(3), mods(3 or 6)"
	}
	var st [sim.BodyStateLen]float32
	copy(st[:], s)
	b := sim.BodyFromState(st)
	mods := sim.Mods{SpeedMul: m[0], Rooted: m[1] != 0, NoStep: m[2] != 0}
	if len(m) >= 6 {
		mods.Ride = sim.RideMods{Speed: m[3], Accel: m[4], Turn: m[5]}
	}
	sim.Step(&b, sim.Input{Buttons: uint16(in[0]), Yaw: in[1], Pitch: in[2]}, world, mods, params)
	out := sim.BodyState(&b)
	writeFloats(a[0], out[:])
	return nil
}

func main() {
	g := js.Global()
	for name, f := range map[string]func([]js.Value) any{
		"simInit": simInit, "simSetBoxes": simSetBoxes, "simStep": simStep,
		"simInitWorld": simInitWorld, "simSetPage": simSetPage, "simHasPages": simHasPages,
	} {
		g.Set(name, js.FuncOf(func(_ js.Value, a []js.Value) any { return f(a) }))
	}
	g.Set("simReady", true)
	select {}
}
