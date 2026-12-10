// Package sim holds the code shared by the server and the browser client
// (via Wasm): the wire protocol and, from Task 3, movement.
package sim

// Wire protocol (little-endian).
//
// Datagram (unreliable, unordered, no head-of-line blocking):
//
//	C->S MsgInput : u8 type | u8 n | n x InputRec
//	InputRec      : u32 seq | u16 buttons | f32 yaw | f32 pitch | u8 slot | f32 gx | f32 gz   (23 bytes)
//
// The client sends its latest n inputs redundantly so a lost datagram costs nothing.
// Reliable stream frames are defined in package netframe.
//
// Reliable JSON (netframe FrJSON frames, an object with a "t" field). The
// P0 messages (join/welcome/error/player/left/cast/castFail/hit/kill/
// respawn/spawn/status/move/proj/projEnd) are written in server/game.go and
// server/session.go. War layer (Task 9, server/lobby.go):
//
//	S->C war{phase, phaseUntilMs, nowMs, gauge[2], area[2], players[2], need, result?}
//	  phase: "queue" | "preparation" | "active" | "resolution". phaseUntilMs
//	  is the server game time (ms) the phase ends (0 in queue); nowMs the
//	  server time when sent (remaining = phaseUntilMs - nowMs). gauge[team]
//	  in display units (full 10000; the server keeps milli int64). area[team]
//	  = controlled share of the Territory mask (0..1, contested excluded).
//	  players = head count per team (humans + dev bots), need =
//	  min_humans_per_team. notice (queue only) = "cancelled_short" after a
//	  preparation that ended with a team short (leavers may be replaced
//	  during preparation; it is called off only if still short at its end). result (resolution only) = {winner: -1 draw | 0
//	  A | 1 B, reason: "gauge" | "both_zero" | "timeout" | "timeout_tie",
//	  lost[team]{territory, death, building} display units}.
//	  Sent to a joiner, on every phase change, every second of Active, and
//	  when the head count changes outside Active.
//	S->C territory{grid, area[2], rows[grid][]}
//	  rows[j] (z cell j, top to bottom of masks.png) run-length encodes cells
//	  i = 0..grid-1 as [v0, n0, v1, n1, ...]: v 0 none, 1 A, 2 B, 3 both
//	  (contested), n > 0 cells; the Territory mask is not applied. Sent to a
//	  joiner and to everyone whenever a territory source changes.
//	C->S loadout{style, skills[]}
//	  Style/skill change in queue and preparation (any time in -practice);
//	  the last request per client per tick counts. Empty
//	  skills = the style's default. Answer: loadout{style, skills} to the
//	  sender plus a player broadcast, or error{code:"phase"|"loadout", msg}
//	  (the session stays open).
//	S->C error{code:"full"} at join (then close code 5) when the asked team,
//	  or every team, has no vacancy (team size min_humans_per_team), or —
//	  from preparation on — the asked team is the larger one.
//
// Economy, buildings, reconnect (Task 12; server/warglue.go,
// server/reconnect.go). The plan's phase{phase,untilMs},
// gauge{a,b,areaA,areaB} and result{winner,reason,stats} are the war
// message above: phase/phaseUntilMs, gauge[0..1]/area[0..1] (every second
// of active) and result{winner, reason, lost, stats}, where
// stats = [{id, name, team, kills, assists, deaths, builds, mined}] for every player on the field
// (ascending id).
//
//	C->S join{..., token?}
//	  A token from an earlier welcome whose character is still within its
//	  reconnect reserve (config reconnect_reserve_sec, 90 s of game time
//	  after the disconnect) returns to that character: welcome{..., id,
//	  team, style, loadout of the character, token (a NEW one: the old token
//	  stops working), rejoin:true}; the character keeps
//	  HP/Pw/position/crystals/item budget, and pending tradeOffers are sent
//	  again. A token whose character is still online takes it over (the old
//	  session is closed with code 6). Any other token is an ordinary join
//	  (an expired token of the current war is admitted only to its old
//	  team). While offline the character is stepped with empty inputs (it
//	  lands, finishes a step, stands still).
//	S->C welcome.token: 128-bit crypto/rand, 32 hex digits.
//	S->C player{..., offline?:true} when a session drops (the character
//	  stays on the field, is hit and dies normally); player without offline
//	  on rejoin; left{id} only when the reserve expires.
//	S->C econ{held, budget, warehouse}: crystals carried, item budget left
//	  this war, own team's warehouse stock. To the player on join/rejoin and
//	  whenever a value changes.
//	S->C nodes{left:{nodeID: reserve}}: every crystal node's remaining
//	  reserve. To a joiner/rejoiner and to everyone when a reserve changes
//	  (a crystal mined, the war start refill). Presentation only.
//	S->C boxes{boxes:[{min[3], max[3], id}]}: exactly the server's
//	  World.Boxes (map props, then completed buildings by ID; same order).
//	  Coordinates are float32 values written as doubles, so a JSON double is
//	  exactly the float32 (Math.fround is the identity). To a joiner and to
//	  everyone when the set changes; the client passes them to simSetBoxes.
//	S->C buildings{list:[{id, type, team, hp, maxHp, x, y, z, rot, done,
//	  doneAtMs, owner}]}: the standing buildings the recipient may see
//	  (ascending id): its own side's and every completed one; an enemy
//	  building under construction only within enemy_visible_m. Sent per
//	  recipient on join/rejoin and whenever its visible set (ids, done)
//	  changes. HP changes in between come as hit{dst: building id}.
//	S->C towerShot{id, dst, amount, hit}: a guard tower fired (culled like
//	  hit).
//	C->S build{req, type, x, z, rot}  -> reqResult{op:"build", req, ok,
//	  code?, id?}. Codes: request_id, phase, rule, dead, range, mask, slope,
//	  occupied, cap, per_player, funds.
//	C->S trade{req, to, n}  -> reqResult{op:"trade"} to the sender; on the
//	  first execution of req only, tradeOffer{req, from, n} to the receiver.
//	C->S tradeAccept{req, from?} -> reqResult{op:"tradeAccept"} to the
//	  receiver; on its first execution tradeAnswer{req, to, ok, code?} to
//	  the sender. from omitted: the newest offer with that req.
//	C->S tradeDecline{req, from?} -> tradeAnswer{req, to, ok:false,
//	  code:"declined"} to the sender, only if such an offer was pending.
//	  The decliner normally gets no reply; only when the sender is unknown
//	  (no such player, or from omitted and no pending offer with that req)
//	  does the decliner get reqResult{op:"tradeDecline", code:"no_offer"}.
//	  from omitted (accept/decline): the pending offer with that req to
//	  this player (lowest sender id if several).
//	C->S warehouse{req, n, deposit} -> reqResult{op:"warehouse"}.
//	  Econ codes: request_id, amount, dead, team, target, range, not_enough,
//	  cap, no_offer, cooldown; "phase" in -practice (no economy).
//	C->S item{seq, id} -> itemResult{seq, id, ok, code?, lockUntilMs?}.
//	  seq increases per session (a repeated or older seq is ignored). Codes:
//	  item, dead, busy (attacking or stunned), stiff, budget, slot_busy.
//	  Until lockUntilMs (item_use_recovery_ms) the player is stiff: no
//	  walking, no step (snapshot modFlags rooted|noStep), no cast
//	  (castFail{reason:"item_lock"}).
//	Requests (build/trade/tradeAccept/tradeDecline/warehouse/item) run on
//	  the next tick in arrival order. Beyond tuning requests_per_tick_max
//	  per client per tick, or from a session not bound to the character
//	  (replaced), they are answered reqResult/itemResult{code:"busy"} and
//	  not run. Strings longer than tuning request_max_len are ignored.
//	Crystals and kill stats move on kills only while the war is active.
//
// Event culling: cast, castFail (own only), hit, status, move, proj,
// projEnd and towerShot are sent to a recipient only if one of the actors
// (or the projectile position) involved is on the recipient's team or
// within tuning enemy_visible_m (horizontal) of it — the snapshot rule.
// kill, respawn, spawn, player, left, war, territory, boxes, buildings go to
// everyone.

import (
	"encoding/binary"
	"errors"
	"math"
)

const (
	MsgInput = 1

	// InputRecSize is the encoded size of one InputRec.
	InputRecSize = 4 + 2 + 4 + 4 + 1 + 4 + 4
	// MaxInputsPerDgm is the most records one MsgInput datagram may carry.
	MaxInputsPerDgm = 4
	// MaxDatagram is the largest datagram either side sends.
	MaxDatagram = 1100
)

// InputRec is one client input sample. GX/GZ is the ground aim point (metres).
type InputRec struct {
	Seq     uint32
	Buttons uint16
	Yaw     float32
	Pitch   float32
	Slot    uint8
	GX, GZ  float32
}

var le = binary.LittleEndian

// EncodeInputs appends a MsgInput datagram holding the last (at most
// MaxInputsPerDgm) records of recs to dst.
func EncodeInputs(dst []byte, recs []InputRec) []byte {
	if len(recs) > MaxInputsPerDgm {
		recs = recs[len(recs)-MaxInputsPerDgm:]
	}
	dst = append(dst, MsgInput, uint8(len(recs)))
	for _, r := range recs {
		dst = le.AppendUint32(dst, r.Seq)
		dst = le.AppendUint16(dst, r.Buttons)
		dst = le.AppendUint32(dst, math.Float32bits(r.Yaw))
		dst = le.AppendUint32(dst, math.Float32bits(r.Pitch))
		dst = append(dst, r.Slot)
		dst = le.AppendUint32(dst, math.Float32bits(r.GX))
		dst = le.AppendUint32(dst, math.Float32bits(r.GZ))
	}
	return dst
}

// TrimInputs is the MsgInput datagram b with only the records whose seq
// is after `after` (seq order as the client numbers them: wrap-safe), nil
// when none is left or b is not one. On a reliable transport (the
// WebSocket) every record sent arrives, so each needs sending once; on
// WebTransport the last MaxInputsPerDgm go out again with every datagram.
func TrimInputs(b []byte, after uint32) []byte {
	if len(b) < 2 || b[0] != MsgInput {
		return nil
	}
	n := int(b[1])
	if n == 0 || len(b) != 2+n*InputRecSize {
		return nil
	}
	k := 0 // records to drop
	for k < n && int32(le.Uint32(b[2+k*InputRecSize:])-after) <= 0 {
		k++
	}
	if k == n {
		return nil
	}
	if k == 0 {
		return b
	}
	out := make([]byte, 2, 2+(n-k)*InputRecSize)
	out[0], out[1] = MsgInput, byte(n-k)
	return append(out, b[2+k*InputRecSize:]...)
}

var (
	ErrBadInput    = errors.New("sim: malformed input datagram")
	ErrNonFinite   = errors.New("sim: non-finite value in input")
	errNotMsgInput = errors.New("sim: not a MsgInput datagram")
)

// DecodeInputs parses a MsgInput datagram and appends its records to dst.
// The whole datagram is rejected (dst returned unchanged) if its type or
// length is wrong, it holds 0 or more than MaxInputsPerDgm records, or any
// float is NaN or infinite.
func DecodeInputs(b []byte, dst []InputRec) ([]InputRec, error) {
	if len(b) < 2 {
		return dst, ErrBadInput
	}
	if b[0] != MsgInput {
		return dst, errNotMsgInput
	}
	n := int(b[1])
	if n == 0 || n > MaxInputsPerDgm || len(b) != 2+n*InputRecSize {
		return dst, ErrBadInput
	}
	start := len(dst)
	for i := 0; i < n; i++ {
		p := b[2+i*InputRecSize:]
		r := InputRec{
			Seq:     le.Uint32(p),
			Buttons: le.Uint16(p[4:]),
			Yaw:     math.Float32frombits(le.Uint32(p[6:])),
			Pitch:   math.Float32frombits(le.Uint32(p[10:])),
			Slot:    p[14],
			GX:      math.Float32frombits(le.Uint32(p[15:])),
			GZ:      math.Float32frombits(le.Uint32(p[19:])),
		}
		if !finite(r.Yaw) || !finite(r.Pitch) || !finite(r.GX) || !finite(r.GZ) {
			return dst[:start], ErrNonFinite
		}
		dst = append(dst, r)
	}
	return dst, nil
}

func finite(f float32) bool {
	return !math.IsNaN(float64(f)) && !math.IsInf(float64(f), 0)
}

// Snapshot datagram (S->C, unreliable; little-endian). On every tick where
// some replication rate is due (P0: near_replication_hz 20 of
// server_tick_hz 30; far 5 Hz ticks are a subset) the server sends each
// client one snapshot, or two when the entities due for it do not fit in
// one (SnapMaxDatagrams; server/replicate.go). Both carry the same header
// and self block; their entity lists are disjoint. A client applies the
// self block of the first datagram of a tick it gets (a later one with the
// same tick is ignored, as is an older tick) and the entities of every
// datagram. A lost snapshot is simply superseded by the next one.
//
//	MsgSnap  : u8 type(=2) | u32 tick | u32 ackSeq | SnapSelf | u8 n | n x SnapEntity
//	SnapSelf : u32 id
//	           | 18 x f32 body: X Y Z VY Yaw OnGround StepMs StepDirX StepDirZ Crouch PrevButtons
//	                            Mounted RideV RideYaw HopWaitMs StaminaUsed StaminaWaitMs Winded
//	             (exactly the Wasm simStep state array, so prediction can restart from it)
//	           | u16 hp | u16 maxHp | u16 pw | u16 maxPw
//	           | u8 state (combat.State) | u32 statusBits | u8 modFlags | f32 speedMul
//	           | u16 horseHp | u16 horseMaxHp | u8 horseFlags | u16 horseWait    (101 bytes)
//
// The horse (M14): horseHp/horseMaxHp its HP (0/0: no horse in this mode);
// horseFlags bit0 the mount cast runs, bit1 the horse is down (fallen, not
// summonable yet); horseWait the time left of that cast or cooldown in
// 1/10 s. The gear's ride multipliers (sim.Mods.Ride) come once in the
// reliable horse message.
//
//	SnapEntity: u32 id | u16 x | u16 z | u16 y | u8 yaw | u8 hp | u32 word              (16 bytes)
//
// ackSeq is the Seq of the last input record the server applied (or
// dropped, see below) for this client; 0 = none yet, so the client numbers
// its inputs from 1. The body in SnapSelf is the state right after it, so
// the client drops acknowledged inputs and replays the rest on top of it.
// The server applies one record per tick; a backlog beyond tuning
// input_backlog_max is dropped oldest first and acknowledged without being
// applied (the client simply reconciles to the snapshot body).
// While the self state is Dead the server steps the body with zero buttons,
// the record's Seq, the body's own yaw and Mods{Rooted, NoStep} (it only
// falls); prediction must do the same. A respawn resets the body, so
// PrevButtons is 0 afterwards.
// statusBits: bit k = the k-th status ID in the welcome message's "statuses"
// list (master status IDs, sorted). modFlags: bit0 rooted, bit1 noStep, bit2
// respawn-invulnerable, bit3 primed (a 呼び水 primer waits for the next spell
// with an element: combat.Actor.Primed); speedMul and bits 0-1 are the
// sim.Mods the server used for this client's movement (prediction passes
// them to simStep; bits 2-3 are HUD only).
//
// SnapEntity (Task 36, compact; the own body above stays f32):
//   - x, z: u16 grid over the map square [0, size] (size = welcome
//     mapInfo.size = World.Size): q = round(v/size*65535), v = q*size/65535
//     (1.22 cm at 800 m, 0.38 cm at 250 m).
//   - y: u16, v = SnapYMin + q/SnapYPerM (0.39 cm steps, -64 .. +192 m).
//   - yaw: u8 = yaw/(2π)·256 (wrapped; 1.4° steps).
//   - hp: u8 share of MaxHP in 1/255 (0 only at 0 HP, >= 1 while alive).
//     The absolute MaxHP is in the reliable player message; the HP bar only
//     needs the share.
//   - word: bits 0-19 statusBits (as for self; SnapStatusBits statuses at
//     most), 20-23 state (combat.State), 24-27 flags (bit0 crouch,
//     bit1 onGround, bit2 stepping, bit3 mounted), 28-29 team, 30-31 kind
//     (combat.ActorKind). A mounted entity's yaw is its horse's heading.
//
// An entity missing from a snapshot is not gone: the server refreshes the
// entities due for a client by staleness priority (server/replicate.go), so
// a crowd larger than one tick's datagrams is spread over several ticks.
// The browser hides a remote only after tuning remote_hide_after_ms without
// a sample, and removes it on left{id}.
const (
	MsgSnap = 2

	SnapHeaderSize = 1 + 4 + 4
	SnapSelfSize   = 4 + BodyStateLen*4 + 2*4 + 1 + 4 + 1 + 4 + 2 + 2 + 1 + 2
	SnapEntitySize = 4 + 3*2 + 1 + 1 + 4
	// SnapMaxEntities is how many entities fit in one MaxDatagram snapshot.
	SnapMaxEntities = (MaxDatagram - SnapHeaderSize - SnapSelfSize - 1) / SnapEntitySize
	// SnapMaxDatagrams is the most snapshot datagrams one client gets per tick.
	SnapMaxDatagrams = 2

	// SnapStatusBits is how many statuses an entity record carries.
	SnapStatusBits = 20
	// SnapYMin and SnapYPerM define the entity y grid.
	SnapYMin  = -64
	SnapYPerM = 256

	// BodyStateLen is the number of floats in the Wasm/TS body state array.
	BodyStateLen = 18

	ModRooted = 1 << 0
	ModNoStep = 1 << 1
	ModInvuln = 1 << 2
	ModPrimed = 1 << 3

	EntCrouch   = 1 << 0
	EntOnGround = 1 << 1
	EntStepping = 1 << 2
	EntMounted  = 1 << 3

	HorseCasting = 1 << 0
	HorseDown    = 1 << 1
)

// SnapSelf is the receiving client's own state.
type SnapSelf struct {
	ID         uint32
	Body       [BodyStateLen]float32
	HP, MaxHP  uint16
	Pw, MaxPw  uint16
	State      uint8
	StatusBits uint32
	ModFlags   uint8
	SpeedMul   float32
	// M14
	HorseHP, HorseMaxHP uint16
	HorseFlags          uint8
	HorseWait           uint16 // 1/10 s
}

// SnapEntity is one other actor. Encoding quantizes it (see above); a
// decoded entity holds the quantized values.
type SnapEntity struct {
	ID         uint32
	KindTeam   uint8 // bits 0-1 team, bits 2-3 kind
	X, Y, Z    float32
	Yaw        uint8  // QuantYaw8
	HP         uint8  // HPShare
	State      uint8  // < 16
	Flags      uint8  // Ent* (< 16)
	StatusBits uint32 // < 1<<SnapStatusBits
}

// Snapshot is a decoded MsgSnap or MsgSnapW datagram.
type Snapshot struct {
	Tick     uint32
	AckSeq   uint32
	Self     SnapSelf
	Entities []SnapEntity
	// MsgSnapW: the window origin (SnapWinM units); entities are in world metres either way.
	Windowed   bool
	WinX, WinZ uint16
	// MsgSnapD: the datagram had no self block (a later datagram of a tick
	// in delta mode); Self is the decoder's last one.
	NoSelf bool
}

// BodyState packs b into the BodyStateLen-float state layout shared with Wasm.
func BodyState(b *Body) [BodyStateLen]float32 {
	f := func(v bool) float32 {
		if v {
			return 1
		}
		return 0
	}
	return [BodyStateLen]float32{b.X, b.Y, b.Z, b.VY, b.Yaw, f(b.OnGround), b.StepMs, b.StepDirX, b.StepDirZ, f(b.Crouch), float32(b.PrevButtons),
		f(b.Mounted), b.RideV, b.RideYaw, b.HopWaitMs, b.StaminaUsed, b.StaminaWaitMs, f(b.Winded)}
}

// BodyFromState is the inverse of BodyState.
func BodyFromState(s [BodyStateLen]float32) Body {
	return Body{X: s[0], Y: s[1], Z: s[2], VY: s[3], Yaw: s[4], OnGround: s[5] != 0, StepMs: s[6], StepDirX: s[7], StepDirZ: s[8],
		Crouch: s[9] != 0, PrevButtons: uint16(s[10]), Mounted: s[11] != 0, RideV: s[12], RideYaw: s[13], HopWaitMs: s[14],
		StaminaUsed: s[15], StaminaWaitMs: s[16], Winded: s[17] != 0}
}

// EncodeSnapshotHead appends the header and self block (with n = 0
// entities) to dst. Append entities with AppendSnapEntity, then call
// SetSnapCount.
func EncodeSnapshotHead(dst []byte, tick, ackSeq uint32, s *SnapSelf) []byte {
	dst = append(dst, MsgSnap)
	dst = le.AppendUint32(dst, tick)
	dst = le.AppendUint32(dst, ackSeq)
	return appendSnapSelf(dst, s)
}

// appendSnapSelf appends the self block and the entity count byte (0, patched by SetSnapCount).
func appendSnapSelf(dst []byte, s *SnapSelf) []byte {
	dst = le.AppendUint32(dst, s.ID)
	for _, v := range s.Body {
		dst = le.AppendUint32(dst, math.Float32bits(v))
	}
	dst = le.AppendUint16(dst, s.HP)
	dst = le.AppendUint16(dst, s.MaxHP)
	dst = le.AppendUint16(dst, s.Pw)
	dst = le.AppendUint16(dst, s.MaxPw)
	dst = append(dst, s.State)
	dst = le.AppendUint32(dst, s.StatusBits)
	dst = append(dst, s.ModFlags)
	dst = le.AppendUint32(dst, math.Float32bits(s.SpeedMul))
	dst = le.AppendUint16(dst, s.HorseHP)
	dst = le.AppendUint16(dst, s.HorseMaxHP)
	dst = append(dst, s.HorseFlags)
	dst = le.AppendUint16(dst, s.HorseWait)
	return append(dst, 0) // entity count, patched by SetSnapCount
}

func quant16(v float64) uint16 {
	return uint16(max(0, min(math.Round(v), math.MaxUint16)))
}

// QuantPos maps a map coordinate in [0, size] to its u16 grid value.
func QuantPos(v, size float32) uint16 {
	if size <= 0 {
		return 0
	}
	return quant16(float64(v) / float64(size) * math.MaxUint16)
}

// PosOf is the coordinate of the u16 grid value q.
func PosOf(q uint16, size float32) float32 {
	return float32(float64(q) * float64(size) / math.MaxUint16)
}

// QuantY maps a height (m) to its u16 grid value.
func QuantY(y float32) uint16 { return quant16((float64(y) - SnapYMin) * SnapYPerM) }

// YOf is the height of the u16 grid value q.
func YOf(q uint16) float32 { return float32(SnapYMin + float64(q)/SnapYPerM) }

// QuantYaw8 maps radians to the u8 entity yaw.
func QuantYaw8(yaw float32) uint8 {
	t := math.Mod(float64(yaw), 2*math.Pi)
	if t < 0 {
		t += 2 * math.Pi
	}
	return uint8(uint32(math.Round(t/(2*math.Pi)*256)) & 0xff)
}

// HPShare is hp as a share of maxHP in 1/255: 0 only when hp <= 0, at least
// 1 while hp > 0 (a sliver of HP never reads as dead).
func HPShare(hp, maxHP int) uint8 {
	if hp <= 0 {
		return 0
	}
	if maxHP <= 0 || hp >= maxHP {
		return 255
	}
	return uint8(max(1, min(254, (hp*255+maxHP/2)/maxHP)))
}

// AppendSnapEntity appends one entity record, quantized; size is the map
// size (World.Size).
func AppendSnapEntity(dst []byte, e *SnapEntity, size float32) []byte {
	dst = le.AppendUint32(dst, e.ID)
	dst = le.AppendUint16(dst, QuantPos(e.X, size))
	dst = le.AppendUint16(dst, QuantPos(e.Z, size))
	dst = le.AppendUint16(dst, QuantY(e.Y))
	return appendEntityTail(dst, e)
}

// appendEntityTail appends yaw, hp and the word.
func appendEntityTail(dst []byte, e *SnapEntity) []byte {
	dst = append(dst, e.Yaw, e.HP)
	w := e.StatusBits&(1<<SnapStatusBits-1) |
		uint32(e.State&15)<<20 |
		uint32(e.Flags&15)<<24 |
		uint32(e.KindTeam&3)<<28 |
		uint32(e.KindTeam>>2&3)<<30
	return le.AppendUint32(dst, w)
}

// SetSnapCount writes the entity count into a snapshot built by
// EncodeSnapshotHead or EncodeSnapshotHeadW (b starts at the type byte).
func SetSnapCount(b []byte, n int) {
	if b[0] == MsgSnapW {
		b[SnapWHeaderSize+SnapSelfSize] = uint8(n)
		return
	}
	b[SnapHeaderSize+SnapSelfSize] = uint8(n)
}

var ErrBadSnap = errors.New("sim: malformed snapshot datagram")

// DecodeSnapshot parses a MsgSnap datagram; size is the map size
// (welcome mapInfo.size) the entity positions are quantized over. It also
// parses a MsgSnapW datagram (world channels; size is then unused, the
// entities come back in world metres and Windowed, WinX, WinZ are set), so
// every snapshot reader takes both.
//
// A MsgSnapD datagram decodes here only in key mode (or a delta-mode one
// that needs no base): use a SnapDecoder per session.
func DecodeSnapshot(b []byte, size float32) (*Snapshot, error) {
	if len(b) > 0 && b[0] == MsgSnapD {
		d := SnapDecoder{strict: true}
		return d.Decode(b, size)
	}
	head := SnapHeaderSize
	if len(b) > 0 && b[0] == MsgSnapW {
		head = SnapWHeaderSize
	}
	base := head + SnapSelfSize + 1
	if len(b) < base || b[0] != MsgSnap && b[0] != MsgSnapW {
		return nil, ErrBadSnap
	}
	n := int(b[base-1])
	if n > SnapMaxEntities || len(b) != base+n*SnapEntitySize {
		return nil, ErrBadSnap
	}
	s := &Snapshot{Tick: le.Uint32(b[1:]), AckSeq: le.Uint32(b[5:])}
	if b[0] == MsgSnapW {
		s.Windowed, s.WinX, s.WinZ = true, le.Uint16(b[9:]), le.Uint16(b[11:])
	}
	p := b[head:]
	f32 := func(o int) float32 { return math.Float32frombits(le.Uint32(p[o:])) }
	s.Self.ID = le.Uint32(p)
	for i := range s.Self.Body {
		s.Self.Body[i] = f32(4 + 4*i)
	}
	o := 4 + 4*BodyStateLen
	s.Self.HP, s.Self.MaxHP = le.Uint16(p[o:]), le.Uint16(p[o+2:])
	s.Self.Pw, s.Self.MaxPw = le.Uint16(p[o+4:]), le.Uint16(p[o+6:])
	s.Self.State = p[o+8]
	s.Self.StatusBits = le.Uint32(p[o+9:])
	s.Self.ModFlags = p[o+13]
	s.Self.SpeedMul = f32(o + 14)
	s.Self.HorseHP, s.Self.HorseMaxHP = le.Uint16(p[o+18:]), le.Uint16(p[o+20:])
	s.Self.HorseFlags = p[o+22]
	s.Self.HorseWait = le.Uint16(p[o+23:])
	s.Entities = make([]SnapEntity, n)
	for i := range s.Entities {
		p = b[base+i*SnapEntitySize:]
		e := &s.Entities[i]
		e.ID = le.Uint32(p)
		if s.Windowed {
			e.X, e.Z = WinPosOf(le.Uint16(p[4:]), s.WinX), WinPosOf(le.Uint16(p[6:]), s.WinZ)
			e.Y = WinYOf(le.Uint16(p[8:]))
		} else {
			e.X, e.Z = PosOf(le.Uint16(p[4:]), size), PosOf(le.Uint16(p[6:]), size)
			e.Y = YOf(le.Uint16(p[8:]))
		}
		e.Yaw, e.HP = p[10], p[11]
		w := le.Uint32(p[12:])
		e.StatusBits = w & (1<<SnapStatusBits - 1)
		e.State = uint8(w >> 20 & 15)
		e.Flags = uint8(w >> 24 & 15)
		e.KindTeam = uint8(w>>28&3) | uint8(w>>30&3)<<2
	}
	return s, nil
}

// Windowed snapshot (open world channels, spec §7.4 / §16.1). War and lobby
// traffic keeps MsgSnap unchanged.
//
//	MsgSnapW : u8 type(=3) | u32 tick | u32 ackSeq | u16 winX | u16 winZ | SnapSelf | u8 n | n x SnapEntity
//
// winX, winZ: the window origin in SnapWinM (64 m) units, WindowOrigin of
// the viewer's position. SnapSelf is MsgSnap's (f32 body in world metres).
// The entity record has MsgSnap's layout (16 bytes) with
//   - x, z: u16 at 1/SnapWXZPerM m relative to the window origin
//     (v = win·64 + q/128; 0 .. 512 m, 3.9 mm steps);
//   - y: u16, v = SnapWYMin + q/SnapWYPerM (-32 .. +480 m, 7.8 mm steps).
//
// The window starts 4 cells (256 m) west/north of the viewer's 64 m cell, so
// every entity within 256 m of the viewer (the interest radius is 90 m) is
// inside it; positions outside are clamped to its edge.
const (
	MsgSnapW = 3

	SnapWHeaderSize = SnapHeaderSize + 2 + 2
	// SnapWinM is the window origin's unit; SnapWinCells the cells the
	// window starts west/north of the viewer's cell.
	SnapWinM     = 64
	SnapWinCells = 4
	// SnapWXZPerM is the windowed x/z grid (u16 per metre; 512 m span).
	SnapWXZPerM = 128
	// SnapWYMin and SnapWYPerM define the windowed entity y grid.
	SnapWYMin  = -32
	SnapWYPerM = 128
)

// WindowOrigin is the window origin, in SnapWinM units, of a viewer at
// (vx, vz): floor(v/64) - 4 on each axis, at least 0.
func WindowOrigin(vx, vz float32) (wx, wz uint16) {
	o := func(v float32) uint16 {
		c := math.Floor(float64(v)/SnapWinM) - SnapWinCells
		if !(c > 0) { // also NaN
			return 0
		}
		return uint16(min(c, math.MaxUint16))
	}
	return o(vx), o(vz)
}

// QuantWinPos maps a world coordinate to its u16 grid value in the window
// starting at win·SnapWinM (clamped to the window).
func QuantWinPos(v float32, win uint16) uint16 {
	return quant16((float64(v) - float64(win)*SnapWinM) * SnapWXZPerM)
}

// WinPosOf is the world coordinate of the windowed grid value q.
func WinPosOf(q uint16, win uint16) float32 {
	return float32(float64(win)*SnapWinM + float64(q)/SnapWXZPerM)
}

// QuantWinY maps a height (m) to its windowed u16 grid value.
func QuantWinY(y float32) uint16 { return quant16((float64(y) - SnapWYMin) * SnapWYPerM) }

// WinYOf is the height of the windowed u16 grid value q.
func WinYOf(q uint16) float32 { return float32(SnapWYMin + float64(q)/SnapWYPerM) }

// EncodeSnapshotHeadW appends a MsgSnapW header (window origin wx, wz from
// WindowOrigin) and self block with n = 0 entities. Append entities with
// AppendSnapEntityW (the same wx, wz), then call SetSnapCount.
func EncodeSnapshotHeadW(dst []byte, tick, ackSeq uint32, wx, wz uint16, s *SnapSelf) []byte {
	dst = append(dst, MsgSnapW)
	dst = le.AppendUint32(dst, tick)
	dst = le.AppendUint32(dst, ackSeq)
	dst = le.AppendUint16(dst, wx)
	dst = le.AppendUint16(dst, wz)
	return appendSnapSelf(dst, s)
}

// AppendSnapEntityW appends one entity record of a MsgSnapW datagram whose
// window origin is (wx, wz).
func AppendSnapEntityW(dst []byte, e *SnapEntity, wx, wz uint16) []byte {
	dst = le.AppendUint32(dst, e.ID)
	dst = le.AppendUint16(dst, QuantWinPos(e.X, wx))
	dst = le.AppendUint16(dst, QuantWinPos(e.Z, wz))
	dst = le.AppendUint16(dst, QuantWinY(e.Y))
	return appendEntityTail(dst, e)
}
