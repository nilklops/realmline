package main

import (
	"math"

	"ryoiki/combat"
	"ryoiki/data"
	"ryoiki/sim"
)

// Held attack (押しっぱなしで連続攻撃): while BtnCast stays down after a press
// that reached the cast path, the selected slot's skill is cast again as
// soon as the actor could act (Idle, alive), i.e. at the skill's own rhythm
// (startup+active+recovery, then Pw). Only the press reports failures
// (castFail); a repeat that fails is silent and the next attempt waits
// holdRetryMs. The slot, pitch and ground point are read from each record,
// so switching slot or moving the aim while holding takes effect on the
// next repeat. The client turns the hold into a one-tick pulse when the
// player's setting (rw.holdRepeat) is off.
//
// Never repeated (holdRepeats): channels (a press ends the running channel,
// so a held button must not) and self skills (buffs, 呼び水, 影: their
// effect lasts; recasting only burns Pw). The press that gets the player
// off the horse arms no hold (the next press casts, as castFail "mounted"
// says); a hold never casts while mounted, during the mount cast, the
// dismount lock or the item lock.

// holdRetryMs: a failed repeat (no Pw, out of range, no line of sight)
// waits this long before the next attempt.
const holdRetryMs = 100

// holdRepeats reports whether a held button repeats sk.
func holdRepeats(sk *data.Skill) bool {
	return sk != nil && sk.ChannelTickMs <= 0 && sk.Geometry != "self"
}

// holdCast is the repeat of a held BtnCast for record r (BtnCast down in
// r and in the previous record).
func (g *Game) holdCast(e *entity, r *sim.InputRec, now int64) {
	a := e.actor
	if !e.castHold || now < e.holdNextMs || a.Dead || a.State != combat.Idle {
		return
	}
	if e.body.Mounted || e.horse.casting() || g.horseCastLocked(e, now) || g.itemLocked(e, now) {
		return
	}
	slot := int(r.Slot)
	if slot >= len(a.Loadout) || !holdRepeats(g.eng.SkillDef(a.Loadout[slot])) {
		return
	}
	// the client turns toward the aimed point on a press only; a repeat
	// takes the same yaw from the record's ground point (scene.ts updateAim)
	yaw := float64(r.Yaw)
	if dx, dz := float64(r.GX)-a.X, float64(r.GZ)-a.Z; math.Hypot(dx, dz) > 0.5 {
		yaw = math.Atan2(-dx, -dz)
	}
	aim := combat.Aim{Yaw: yaw, Pitch: clampPitch(r.Pitch), GX: float64(r.GX), GZ: float64(r.GZ)}
	if !g.castQuiet(e, a.Loadout[slot], aim, now, slot) {
		e.holdNextMs = now + holdRetryMs
	}
}
