package devbot

import (
	"math"

	"ryoiki/sim"
)

// The move guard (M12). A bot walks its path along string-pulled corners,
// which lie on the navmesh; everything else it presses moves the body
// without looking: strafing while it fights or holds its place, a side-step
// dodge (3.5 m), the stuck rule's strafe, a straight walk at a near enemy,
// a walk re-expressed for aiming (faceWalking). On a narrow ramp or a
// bridge any of these walked the body off the edge. On amatsu_50 the
// bodies that fell into the slot between the home island's switchback legs
// were most of the map's free-stuck episodes.
//
// moveGuard checks the move of this tick (but the path walk: see below)
// against the navmesh with a short ray (botnav.Query.Ahead) and, when it
// would leave the navmesh, presses
// the nearest of the 8 directions (relative to the same facing, so the aim
// is kept) that stays on it, at most 90° off; failing that the bot does not
// walk this tick. A side-step that would leave the navmesh goes to the other
// side instead, or is dropped when that would leave it too. The
// navmesh is eroded by the body radius, so a ray that meets its edge stops
// the body before the ground ends.

const (
	guardWalkM = 0.7 // a walk looks this far ahead (4 ticks at full speed)
	stepGuardM = 0.4 // a side-step looks its distance plus this far
)

// moveGuard keeps this tick's move on the navmesh (war maps with the
// navmesh path finder; PvE has edgeGuard).
func (br *brain) moveGuard(in *sim.InputRec) {
	b, n := br.b, &br.nav
	const walk = sim.BtnFwd | sim.BtnBack | sim.BtnLeft | sim.BtnRight
	const steps = sim.BtnStepL | sim.BtnStepR
	if in.Buttons&(walk|steps) == 0 || !b.onGround || b.mp == nil || br.gridPath() {
		return
	}
	// the path walk as walkTo set it (its corner is on the corridor), or as
	// faceWalking re-expressed it (on average the same way: it strays at
	// most one tick's sideways step): the walk is not checked. A ray past
	// the corner would leave the navmesh at every turn.
	pathWalk := n.walkTick == br.ticks &&
		(in.Buttons&walk == sim.BtnFwd && in.Yaw == n.walkYaw ||
			n.faceTick == br.ticks && in.Buttons&walk == n.faceBtn && in.Yaw == n.faceYaw)
	if pathWalk && in.Buttons&steps == 0 {
		return
	}
	if br.meshVersion() == nil {
		return
	}
	q := n.w.Query()
	yaw := float64(in.Yaw)
	if st := in.Buttons & steps; st == sim.BtnStepL || st == sim.BtnStepR {
		// a dodge off the edge goes the other way (it still dodges), or not
		// at all
		d := float64(b.mp.Params().StepDist) + stepGuardM
		clear := func(st uint16) bool {
			dx, dz := moveDir(yaw, st)
			free, _, _ := q.Ahead(b.pos, dx, dz, d)
			return free >= d
		}
		if !clear(st) {
			in.Buttons &^= steps
			if other := steps &^ st; clear(other) {
				in.Buttons |= other
				b.stats.Nav.GuardSteps++
			} else {
				b.stats.Nav.GuardStepStops++
			}
		}
	}
	if in.Buttons&walk == 0 || pathWalk {
		return
	}
	dx, dz := moveDir(yaw, in.Buttons&walk)
	if free, _, _ := q.Ahead(b.pos, dx, dz, guardWalkM); free >= guardWalkM {
		return
	}
	// the nearest clear direction, up to 90° off (the sector the walk is in
	// first, then one and two sectors either side)
	s, c := math.Sincos(yaw)
	f, r := -dx*s-dz*c, dx*c-dz*s
	k := int(math.Round(math.Atan2(r, f)/(math.Pi/4))+8) % 8
	for _, off := range [...]int{1, -1, 2, -2} {
		sec := (k + off + 8) % 8
		ex, ez := moveDir(yaw, sectorBtns[sec])
		if free, _, _ := q.Ahead(b.pos, ex, ez, guardWalkM); free >= guardWalkM {
			in.Buttons = in.Buttons&^walk | sectorBtns[sec]
			b.stats.Nav.GuardTurns++
			return
		}
	}
	in.Buttons &^= walk
	b.stats.Nav.GuardStops++
}
