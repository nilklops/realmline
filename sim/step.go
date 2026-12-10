package sim

// Movement: one tick of a vertical cylinder (radius Params.Radius, height
// Params.Height, feet at Body.Y) against the heightmap and the boxes.
//
// Determinism: every value is float32. Transcendentals go through float64
// and are rounded back (sincos, sqrt32). Products that feed an add are
// wrapped in float32(...) so the compiler cannot fuse them into an FMA. The
// math package's own float64 code (Sincos, Tan) is not wrapped, so bit
// equality with the browser (Wasm, no FMA) is only guaranteed for a server
// built GOARCH=amd64 GOAMD64=v1 (the Makefile does this); other targets may
// fuse inside package math.
//
// Rules:
//   - Walking: Fwd/Back/Left/Right relative to the input yaw (three.js style:
//     yaw 0 faces -Z, right is +X), normalised so diagonals are not faster,
//     speed Params.Speed × Mods.SpeedMul (× SprintMul while sprinting,
//     sprint.go). Full control in the air.
//   - Jump: only from the ground, not while crouching, stepping or rooted.
//   - Step (StepL/StepR): starts on a press edge (button set now, not in
//     Body.PrevButtons), only from the ground, not crouching, rooted or
//     NoStep. Sideways relative to the yaw at the start. Nothing moves for
//     StepStartupMs, then StepDist is covered linearly over StepMoveMs, then
//     StepRecoveryMs of nothing. Walk/jump/crouch input is ignored for the
//     whole step. Holding the button does not chain steps.
//   - A NaN or infinite input yaw is ignored: the previous yaw is kept.
//   - Crouch: while held on the ground the body does not walk, jump or step.
//   - Rooted: no horizontal movement and no jump/step; a step in progress
//     keeps its timer but does not move. Gravity still applies.
//   - Terrain steeper than MaxSlopeTan blocks walking up it. The slope is
//     the 2D gradient magnitude over a fixed window (± Radius on X and Z
//     around the destination), so it depends on neither speed, substep size
//     nor the direction relative to the grid.
//   - Terrain steeper than MaxSlopeTan is not ground: a body on it cannot
//     jump or step and slides down the gradient. It falls under gravity and
//     is moved downhill horizontally by however far it sank into the
//     surface (so it follows the face), until it reaches walkable ground.
//   - Box tops up to Params.StepUp above the feet are walked onto, also in
//     the air; higher box faces stop the body flush against them.
//   - No move may put the head into a box: walking up a slope or onto a
//     ledge under a deck stops where the head would touch it.
//   - Walking down a drop of at most StepUp keeps the body on the ground;
//     larger drops fall under gravity.
//   - A box whose bottom is at or above the head is passed under; any box
//     above the feet stops a rise (jumping into a deck bumps the head, even
//     if the head already overlaps it). A body already overlapping a box (in
//     3D) may move out of it but not further up into it.
//   - Bodies are clamped to [0, World.Size] on X and Z (a paged World: to
//     its Bounds).
//   - Auto hop: walking on the ground (or sliding on too-steep terrain),
//     not crouching, stepping, rooted, mounted (the horse hops on Jump only)
//     or jumping, Mods.NoHop unset, with HopWaitMs at 0: when the tick's
//     walk makes less than hopBlocked of its wanted progress, the body
//     looks ahead along the walk direction (samples every hopSample m up to
//     HopProbe) for the first spot it could stand on (a box top, or terrain
//     not too steep; too-steep spots are the bank and are passed over; a box
//     top narrower than the body, a railing or a wall's crest, is no landing
//     and stops the search). If
//     that spot is more than StepUp above the feet (less, walking takes it:
//     sliding along a wall or cutting across a bank's corner is no hop) and
//     at most HopMax above them, has head room there, nothing on the way
//     rises past feet + HopMax (a wall or cliff)
//     and no box over the body is in the way of the rise, the body hops:
//     VY = sqrt(2·|Gravity|·(rise + HopClear)), so the apex clears the
//     landing by HopClear (a box top is stepped onto in the air once within
//     StepUp, keeping the upward speed, so over a box ledge the hop peaks
//     higher), and HopWaitMs = HopCooldownMs rounded up to whole ticks
//     (counted down a tick at a time; a hop needs it at 0). The walk input
//     carries the body onto the top. A ledge of at most StepUp is walked
//     onto and never blocks, so it is no hop; neither is a rise beyond
//     HopMax (walls and cliffs need a real jump or stay impassable).
//   - Mounted (M14): a press of Mount, Cast or Crouch gets off (this tick
//     then runs on foot). Riding, the walk keys give a wanted direction
//     (relative to the input yaw, as walking); the horse turns its heading
//     RideYaw toward it at a rate from RideTurnSlow (standing) down to
//     RideTurnFast (top speed), and its speed RideV goes toward the top
//     speed × max(0.3, cos(angle left to turn)) at RideAccel, or down at
//     RideBrake (no keys: toward 0). It moves along its heading, so it
//     carries momentum and turns wide at speed. Jump is a hop (JumpVel ×
//     RideHopMul) from the ground. No steps, no crouch. Rooted stops the
//     horse dead. A move cut short by a wall or a slope bleeds RideV to the
//     speed actually made. Collision is the same cylinder as on foot.

const skin = float32(1e-3) // gap kept between a stopped body and a box face

// ceilSkin is the gap kept between a head stopped by a ceiling and the box
// underside, so float32 rounding of Y+Height never puts the head inside it.
const ceilSkin = float32(1e-4)

// slideObserver, when non-nil (tests only), is called at the end of every
// slide with the body and how the slide ended: caught by a box top, or
// wedged (did not move: box side or map edge).
var slideObserver func(b *Body, caught, wedged bool)

// Step advances b by one tick (1/Params.Hz s).
func Step(b *Body, in Input, w *World, m Mods, p *Params) {
	yaw := in.Yaw
	if !finite(yaw) {
		yaw = b.Yaw
		if !finite(yaw) {
			yaw = 0
		}
	}
	b.Yaw = yaw
	btn := in.Buttons
	pressed := btn &^ b.PrevButtons
	b.PrevButtons = btn
	s, c := sincos(yaw)
	fx, fz := -s, -c // forward
	rx, rz := -fz, fx
	if b.OnGround && steepUnder(b, w, p) {
		b.OnGround = false
	}
	wasGround := b.OnGround
	jumped := false
	var dx, dz float32
	if k := int32(float32(b.HopWaitMs*float32(p.Hz))/1000 + 0.5); k > 0 { // ticks left (as advanceStep)
		b.HopWaitMs = p.tickMs(k - 1)
	} else {
		b.HopWaitMs = 0
	}

	if b.Mounted && pressed&(BtnMount|BtnCast|BtnCrouch) != 0 {
		b.Dismount()
	}
	if b.Mounted {
		b.Crouch = false
		jumped = ride(b, btn, m, p, fx, fz, rx, rz)
		rs, rc := sincos(b.RideYaw)
		v := float32(b.RideV * p.Dt)
		dx, dz = float32(-rs*v), float32(-rc*v)
		x0, z0 := b.X, b.Z
		moveHoriz(b, w, p, dx, dz)
		if v > 0 {
			ex, ez := b.X-x0, b.Z-z0
			if got := sqrt32(float32(ex*ex) + float32(ez*ez)); got < float32(v*0.98) {
				b.RideV = got / p.Dt
			}
		}
		moveVert(b, w, p, wasGround && !jumped)
		staminaTick(b, p, false)
		return
	}
	// a body on the surface of too-steep terrain (sliding) may also auto hop
	sliding := !wasGround && b.VY <= 0 && b.Y <= w.HeightAt(b.X, b.Z)+climbEps && steepUnder(b, w, p)
	walking, sprinted := false, false

	if !b.Stepping() {
		b.Crouch = btn&BtnCrouch != 0 && b.OnGround
		side := float32(0)
		if pressed&BtnStepL != 0 {
			side--
		}
		if pressed&BtnStepR != 0 {
			side++
		}
		switch {
		case b.Crouch || m.Rooted:
		case side != 0 && b.OnGround && !m.NoStep:
			b.StepDirX, b.StepDirZ = rx*side, rz*side
		default:
			var mx, mz float32
			if btn&BtnFwd != 0 {
				mx, mz = mx+fx, mz+fz
			}
			if btn&BtnBack != 0 {
				mx, mz = mx-fx, mz-fz
			}
			if btn&BtnRight != 0 {
				mx, mz = mx+rx, mz+rz
			}
			if btn&BtnLeft != 0 {
				mx, mz = mx-rx, mz-rz
			}
			if l := sqrt32(float32(mx*mx) + float32(mz*mz)); l > 0 {
				speed := float32(p.Speed * m.SpeedMul)
				if sprinted = sprintWanted(b, btn, m, p); sprinted {
					speed = float32(speed * p.SprintMul)
				}
				v := float32(speed * p.Dt)
				dx, dz = float32(mx/l*v), float32(mz/l*v)
				walking = true
			}
			if btn&BtnJump != 0 && b.OnGround {
				b.VY = p.JumpVel
				b.OnGround = false
				jumped = true
			}
		}
	}
	if b.Stepping() || b.StepDirX != 0 || b.StepDirZ != 0 {
		b.Crouch = false
		d := advanceStep(b, p)
		if !m.Rooted {
			dx, dz = float32(b.StepDirX*d), float32(b.StepDirZ*d)
		}
	}

	x0, z0 := b.X, b.Z
	moveHoriz(b, w, p, dx, dz)
	if walking && !jumped && !m.NoHop && b.HopWaitMs == 0 && (wasGround || sliding) && !b.Stepping() {
		jumped = autoHop(b, w, p, x0, z0, dx, dz)
	}
	moveVert(b, w, p, wasGround && !jumped)
	staminaTick(b, p, sprinted)
}

// hopCooldownTicks is HopCooldownMs rounded up to whole ticks.
func (p *Params) hopCooldownTicks() int32 {
	k := float32(p.HopCooldownMs*float32(p.Hz)) / 1000
	n := int32(k)
	if float32(n) < k {
		n++
	}
	return n
}

// hopBlocked is the share of a tick's wanted walk below which the walk
// counts as blocked (made progress along the wanted direction / wanted).
// Sliding along a wall at 45° makes 0.5, so it counts; grazing one does not.
const hopBlocked = float32(0.75)

// hopSample is the spacing (m) of the samples the landing search takes.
const hopSample = float32(0.125)

// autoHop starts an auto hop when the walk from (x0, z0) by (dx, dz) was
// blocked by a ledge or a steep bank that a landing within HopMax tops (see
// hopRise). It reports whether the body hopped.
func autoHop(b *Body, w *World, p *Params, x0, z0, dx, dz float32) bool {
	l := sqrt32(float32(dx*dx) + float32(dz*dz))
	if l == 0 {
		return false
	}
	ex, ez := b.X-x0, b.Z-z0
	if float32(ex*dx)+float32(ez*dz) >= float32(float32(hopBlocked*l)*l) {
		return false
	}
	rise, ok := hopRise(b, w, p, dx/l, dz/l)
	if !ok {
		return false
	}
	// apex = rise + HopClear above the feet: v = sqrt(2·|g|·(rise+clear))
	b.VY = sqrt32(float32(float32(-2*p.Gravity) * (rise + p.HopClear)))
	b.OnGround = false
	b.HopWaitMs = p.tickMs(p.hopCooldownTicks())
	return true
}

// hopRise searches ahead of the body along the unit direction (ux, uz), in
// steps of hopSample up to HopProbe, for the first spot where the body could
// stand: a box top, or terrain that is not too steep. Spots on too-steep
// terrain are passed over (the bank being climbed). It fails at a spot whose
// ground or box (top above feet + HopMax, bottom below the body's head when
// standing at the landing) rises past HopMax — a wall or cliff — at a spot
// outside the map, when the first standable spot is at most StepUp above
// the feet (nothing to hop onto: walking takes it), when nothing
// standable lies within HopProbe, or when a box over the body would bump
// the head before the landing height is reached. rise is the landing height
// above the feet.
func hopRise(b *Body, w *World, p *Params, ux, uz float32) (rise float32, ok bool) {
	feet, top := b.Y, b.Y+p.HopMax
	bd := w.Bounds()
	n := int(p.HopProbe/hopSample + 0.5)
	for k := 1; k <= n; k++ {
		d := float32(float32(k) * hopSample)
		x, z := b.X+float32(ux*d), b.Z+float32(uz*d)
		if x < bd[0] || x > bd[2] || z < bd[1] || z > bd[3] {
			return 0, false
		}
		ground := w.HeightAt(x, z)
		if ground > top {
			return 0, false
		}
		sup, narrow := hopSupport(w, p, x, z, top)
		land := max(ground, sup)
		// a rail or a wall's crest (narrower than the body) is no landing: a bridge's railing keeps its walkers
		if narrow && sup >= ground {
			return 0, false
		}
		if hopBoxBlocks(w, p, x, z, top, land+p.Height) {
			return 0, false
		}
		if land == ground && tooSteep(w, p, x, z) {
			continue // on the bank
		}
		// nothing worth a hop: within StepUp, which walking takes (the walk
		// was blocked by something else, e.g. sliding along a wall, or the
		// line cuts across the corner of a bank onto gentler ground)
		if land <= feet+p.StepUp {
			return 0, false
		}
		// no box between the head now and the head at the landing (plus the clearance)
		if hopBoxBlocks(w, p, b.X, b.Z, feet+p.Height, land+p.HopClear+p.Height) {
			return 0, false
		}
		return land - feet, true
	}
	return 0, false
}

// hopSupport is boxSupport for the landing search: the highest XZ-overlapping
// box top at or below maxY (or -inf), and whether that box is narrower than
// the body (its smaller XZ extent below 2·Radius: a railing, a wall's crest).
func hopSupport(w *World, p *Params, x, z, maxY float32) (top float32, narrow bool) {
	top = -noLimit
	cand, all := w.boxesNear(x, z, p.Radius)
	n := len(cand)
	if all {
		n = len(w.Boxes)
	}
	d := float32(2 * p.Radius)
	for k := 0; k < n; k++ {
		i := k
		if !all {
			i = int(cand[k])
		}
		bx := &w.Boxes[i]
		if bx.Max[1] <= maxY && bx.overlapXZ(x, z, p.Radius) {
			nw := bx.Max[0]-bx.Min[0] < d || bx.Max[2]-bx.Min[2] < d
			if bx.Max[1] > top || (bx.Max[1] == top && !nw) {
				top, narrow = bx.Max[1], nw
			}
		}
	}
	return top, narrow
}

// hopBoxBlocks reports whether a box overlapping the cylinder at (x, z) has
// its top above lo and its bottom below hi.
func hopBoxBlocks(w *World, p *Params, x, z, lo, hi float32) bool {
	cand, all := w.boxesNear(x, z, p.Radius)
	n := len(cand)
	if all {
		n = len(w.Boxes)
	}
	for k := 0; k < n; k++ {
		i := k
		if !all {
			i = int(cand[k])
		}
		bx := &w.Boxes[i]
		if bx.Max[1] > lo && bx.Min[1] < hi && bx.overlapXZ(x, z, p.Radius) {
			return true
		}
	}
	return false
}

// ride turns and speeds the horse for one tick (see the rules above) and
// reports whether it hopped.
func ride(b *Body, btn uint16, m Mods, p *Params, fx, fz, rx, rz float32) bool {
	if m.Rooted {
		b.RideV = 0
		return false
	}
	top := float32(float32(float32(p.Speed*p.RideSpeedMul)*orOne(m.Ride.Speed)) * m.SpeedMul)
	var mx, mz float32
	if btn&BtnFwd != 0 {
		mx, mz = mx+fx, mz+fz
	}
	if btn&BtnBack != 0 {
		mx, mz = mx-fx, mz-fz
	}
	if btn&BtnRight != 0 {
		mx, mz = mx+rx, mz+rz
	}
	if btn&BtnLeft != 0 {
		mx, mz = mx-rx, mz-rz
	}
	want := float32(0)
	if mx != 0 || mz != 0 {
		d := wrapPi(atan2(-mx, -mz) - b.RideYaw)
		frac := float32(0)
		if top > 0 {
			frac = clamp(b.RideV/top, 0, 1)
		}
		rate := float32(lerp(p.RideTurnSlow, p.RideTurnFast, frac) * orOne(m.Ride.Turn))
		turn := float32(rate * p.Dt)
		b.RideYaw = wrapPi(b.RideYaw + clamp(d, -turn, turn))
		_, c := sincos(d)
		want = float32(top * max(0.3, c))
	}
	if b.RideV < want {
		b.RideV = min(want, b.RideV+float32(float32(p.RideAccel*orOne(m.Ride.Accel))*p.Dt))
	} else {
		b.RideV = max(want, b.RideV-float32(p.RideBrake*p.Dt))
	}
	if btn&BtnJump != 0 && b.OnGround {
		b.VY = float32(p.JumpVel * p.RideHopMul)
		b.OnGround = false
		return true
	}
	return false
}

// advanceStep runs one tick of the step timer and returns the distance moved
// in it. It ends the step (StepMs = 0, direction cleared) on its last tick.
func advanceStep(b *Body, p *Params) float32 {
	k := int32(float32(b.StepMs*float32(p.Hz))/1000 + 0.5) // ticks already done
	t0, t1 := p.tickMs(k), p.tickMs(k+1)
	d := float32(stepCovered(p, t1) - stepCovered(p, t0))
	if t1 >= p.StepTotalMs() {
		b.StepMs, b.StepDirX, b.StepDirZ = 0, 0, 0
	} else {
		b.StepMs = t1
	}
	return d
}

// stepCovered is the step distance covered t ms after the step started.
func stepCovered(p *Params, t float32) float32 {
	a := clamp(t, p.StepStartupMs, p.StepStartupMs+p.StepMoveMs) - p.StepStartupMs
	return float32(p.StepDist * float32(a/p.StepMoveMs))
}

// moveHoriz moves by (dx, dz) in substeps of at most half the radius, X then
// Z each substep, so the body slides along walls and never tunnels.
func moveHoriz(b *Body, w *World, p *Params, dx, dz float32) {
	l := sqrt32(float32(dx*dx) + float32(dz*dz))
	if l == 0 {
		return
	}
	n := min(int(l/float32(p.Radius*0.5))+1, 32)
	sx, sz := dx/float32(n), dz/float32(n)
	for i := 0; i < n; i++ {
		moveAxis(b, w, p, 0, sx)
		moveAxis(b, w, p, 2, sz)
	}
}

const noLimit = float32(1e30)

// climbEps: the rise (m) per probe below which moving is not climbing.
const climbEps = float32(0.01)

// inside3D reports whether the body at its current position overlaps bx.
func inside3D(bx *Box, b *Body, p *Params) bool {
	return bx.overlapXZ(b.X, b.Z, p.Radius) && bx.Min[1] < b.Y+p.Height && bx.Max[1] > b.Y
}

// gradient returns the terrain rise across x±Radius and z±Radius.
func gradient(w *World, p *Params, x, z float32) (gx, gz float32) {
	l := p.Radius
	return w.HeightAt(x+l, z) - w.HeightAt(x-l, z), w.HeightAt(x, z+l) - w.HeightAt(x, z-l)
}

// tooSteep reports whether the terrain at (x, z) is steeper than MaxSlopeTan.
func tooSteep(w *World, p *Params, x, z float32) bool {
	gx, gz := gradient(w, p, x, z)
	lim := float32(float32(2*p.Radius) * p.MaxSlopeTan)
	return float32(gx*gx)+float32(gz*gz) > float32(lim*lim)
}

// boxSupport is the highest XZ-overlapping box top at or below maxY (or -inf).
func boxSupport(w *World, p *Params, x, z, maxY float32) float32 {
	s := -noLimit
	cand, all := w.boxesNear(x, z, p.Radius)
	n := len(cand)
	if all {
		n = len(w.Boxes)
	}
	for k := 0; k < n; k++ {
		i := k
		if !all {
			i = int(cand[k])
		}
		bx := &w.Boxes[i]
		if bx.Max[1] <= maxY && bx.overlapXZ(x, z, p.Radius) {
			s = max(s, bx.Max[1])
		}
	}
	return s
}

// steepUnder reports whether the body stands on too-steep terrain (not on a
// box top at or above it).
func steepUnder(b *Body, w *World, p *Params) bool {
	return w.HeightAt(b.X, b.Z) >= boxSupport(w, p, b.X, b.Z, b.Y+p.StepUp) && slideGradient(w, p, b.X, b.Z)
}

// bodyGradient is the gradient that makes a body at (x, z) slide: the map
// edge acts as a wall, so a downhill component pointing out of the map is
// dropped (a body pinned at the edge of a face that runs into it is grounded).
func bodyGradient(w *World, p *Params, x, z float32) (gx, gz float32) {
	gx, gz = gradient(w, p, x, z)
	bd := w.Bounds()
	if (x <= bd[0] && gx > 0) || (x >= bd[2] && gx < 0) {
		gx = 0
	}
	if (z <= bd[1] && gz > 0) || (z >= bd[3] && gz < 0) {
		gz = 0
	}
	return gx, gz
}

// slideGradient reports whether a body at (x, z) stands on too-steep terrain.
func slideGradient(w *World, p *Params, x, z float32) bool {
	gx, gz := bodyGradient(w, p, x, z)
	lim := float32(float32(2*p.Radius) * p.MaxSlopeTan)
	return float32(gx*gx)+float32(gz*gz) > float32(lim*lim)
}

// probe checks the body moving to (x, z). ok=false means it would intersect
// terrain or a box, or climb terrain that is too steep; limit is then the
// furthest coordinate along axis (moving in the sign of d) at which the
// blocking box faces are just touched, or ±noLimit when no face applies
// (terrain, headroom). newY is the feet height there: raised onto terrain
// or a box top within StepUp.
func probe(b *Body, w *World, p *Params, x, z float32, axis int, d float32) (ok bool, newY, limit float32) {
	reach := b.Y + p.StepUp
	support := w.HeightAt(x, z)
	// a rise of at most climbEps is not a climb: at the foot of a cliff the
	// gradient (sampled a radius away) is steep, and the faint slope of the
	// ground beside it pinned a body there in every direction (M8)
	if support > reach || (support > b.Y+climbEps && tooSteep(w, p, x, z)) {
		return false, 0, noLimit
	}
	r := p.Radius
	ok, limit = true, noLimit
	if d < 0 {
		limit = -noLimit
	}
	cand, all := w.boxesNear(x, z, r)
	n := len(cand)
	if all {
		n = len(w.Boxes)
	}
	for k := 0; k < n; k++ {
		i := k
		if !all {
			i = int(cand[k])
		}
		bx := &w.Boxes[i]
		if !bx.overlapXZ(x, z, r) {
			continue
		}
		if top := bx.Max[1]; top <= reach {
			support = max(support, top)
			continue
		}
		if bx.Min[1] >= b.Y+p.Height || inside3D(bx, b, p) {
			continue // overhead (headroom checked below), or already inside it (let the body out)
		}
		ok = false
		if d > 0 {
			limit = min(limit, bx.Min[axis]-r-skin)
		} else {
			limit = max(limit, bx.Max[axis]+r+skin)
		}
	}
	if !ok {
		return false, 0, limit
	}
	newY = max(b.Y, support)
	for k := 0; k < n; k++ { // headroom at the new height (the same candidates: same x, z, r)
		i := k
		if !all {
			i = int(cand[k])
		}
		bx := &w.Boxes[i]
		if bx.overlapXZ(x, z, r) && bx.Min[1] < newY+p.Height && bx.Max[1] > newY &&
			!(newY == b.Y && inside3D(bx, b, p)) {
			return false, 0, noLimit
		}
	}
	return true, newY, limit
}

func moveAxis(b *Body, w *World, p *Params, axis int, d float32) {
	if d == 0 {
		return
	}
	x, z := b.X, b.Z
	bd := w.Bounds()
	old, lo, hi := x, bd[0], bd[2]
	if axis == 2 {
		old, lo, hi = z, bd[1], bd[3]
	}
	nc := clamp(old+d, lo, hi)
	set := func(v float32) {
		if axis == 0 {
			x = v
		} else {
			z = v
		}
	}
	set(nc)
	ok, ny, lim := probe(b, w, p, x, z, axis, d)
	if !ok {
		if lim == noLimit || lim == -noLimit {
			return
		}
		if d > 0 {
			nc = max(min(nc, lim), old)
		} else {
			nc = min(max(nc, lim), old)
		}
		if nc == old {
			return
		}
		set(nc)
		if ok, ny, _ = probe(b, w, p, x, z, axis, d); !ok {
			return
		}
	}
	b.X, b.Z = x, z
	if ny > b.Y {
		b.Y = ny // walk up a slope or onto a low ledge
		if b.VY < 0 {
			b.VY = 0
		}
	}
}

// moveVert applies gravity, ceilings, landing and (when the body was on the
// ground and did not jump) snapping down small drops. Every box above the
// feet that is not a walkable top caps the rise at its underside (never
// pushing the body down).
func moveVert(b *Body, w *World, p *Params, snap bool) {
	r := p.Radius
	reach := b.Y + p.StepUp
	support := w.HeightAt(b.X, b.Z)
	ceil := noLimit
	cand, all := w.boxesNear(b.X, b.Z, r)
	n := len(cand)
	if all {
		n = len(w.Boxes)
	}
	for k := 0; k < n; k++ {
		i := k
		if !all {
			i = int(cand[k])
		}
		bx := &w.Boxes[i]
		if !bx.overlapXZ(b.X, b.Z, r) {
			continue
		}
		if bx.Max[1] <= reach {
			support = max(support, bx.Max[1])
		} else if bx.Min[1] > b.Y {
			ceil = min(ceil, bx.Min[1])
		}
	}
	b.VY += float32(p.Gravity * p.Dt)
	y := b.Y + float32(b.VY*p.Dt)
	if y+p.Height > ceil {
		y = min(y, max(ceil-p.Height-ceilSkin, b.Y))
		if b.VY > 0 {
			b.VY = 0
		}
	}
	onSteep := support == w.HeightAt(b.X, b.Z) && slideGradient(w, p, b.X, b.Z)
	switch {
	case onSteep && (y <= support || snap && b.VY <= 0 && y-support <= p.StepUp):
		slide(b, w, p, y, support)
	case y <= support, snap && b.VY <= 0 && y-support <= p.StepUp:
		y, b.VY, b.OnGround = support, 0, true
		b.Y = y
	default:
		b.OnGround = false
		b.Y = y
	}
}

// slide moves a body that fell to y on too-steep terrain (surface height
// support) downhill by the horizontal distance at which the face is at y.
// The move is collided from the surface height, so boxes block it as walls
// or (tops within StepUp of it) catch it: the body never ends inside a box.
// Caught by a box top, or wedged (box side, map edge), the body lands.
func slide(b *Body, w *World, p *Params, y, support float32) {
	b.OnGround = false
	gx, gz := bodyGradient(w, p, b.X, b.Z)
	g2 := float32(gx*gx) + float32(gz*gz) // > 0: the terrain is steep here
	// distance = sink / slope = (support-y) * 2r / |g|; direction -g/|g|.
	k := float32(float32((support-y)*float32(2*p.Radius)) / g2)
	ox, oz := b.X, b.Z
	b.Y = support
	moveHoriz(b, w, p, -float32(gx*k), -float32(gz*k))
	ground := max(y, w.HeightAt(b.X, b.Z))
	top := boxSupport(w, p, b.X, b.Z, b.Y+p.StepUp) // includes a top moveHoriz stepped onto
	caught, wedged := top > ground, b.X == ox && b.Z == oz
	switch {
	case caught:
		b.Y, b.VY, b.OnGround = top, 0, true
	case wedged:
		b.Y, b.VY, b.OnGround = ground, 0, true // do not build up speed
	default:
		b.Y = ground
	}
	if slideObserver != nil {
		slideObserver(b, caught, wedged)
	}
}

// TooSteep reports whether the terrain at (x, z) is steeper than
// p.MaxSlopeTan under the same rule Step uses (2D gradient over ±Radius).
// Exposed for map tooling and path finding.
func TooSteep(w *World, p *Params, x, z float32) bool { return tooSteep(w, p, x, z) }
