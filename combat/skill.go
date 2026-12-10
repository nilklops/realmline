package combat

import (
	"errors"
	"math"
	"slices"
	"strings"

	"ryoiki/data"
	"ryoiki/sim"
)

// Aim is the client's aim for one cast. Yaw/Pitch (radians, sim
// conventions: yaw 0 = -Z, pitch > 0 = up) set the facing of cone, line and
// dash skills and the launch direction of projectiles. GX/GZ is the target
// point of ground and arc skills. Target is reserved (no P0 geometry locks
// on); the server never trusts it for hits.
type Aim struct {
	Yaw, Pitch float64
	GX, GZ     float64
	Target     uint32
	// Pts: a PvE mechanic's points (towers: their centres; sequence: the
	// marks' aim points, in detonation order). Server-made only.
	Pts [][2]float64
}

// Cast rejections. A rejected cast spends no Pw and changes nothing.
var (
	ErrNoPw        = errors.New("combat: not enough Pw")
	ErrRange       = errors.New("combat: target point out of range")
	ErrNeedEffect  = errors.New("combat: required effect missing")
	ErrState       = errors.New("combat: cannot act now")
	ErrNotEquipped = errors.New("combat: skill not equipped")
	ErrBadAim      = errors.New("combat: invalid aim")
	ErrLOS         = errors.New("combat: no line of sight")
	// ErrChannelEnd is not a failure: pressing a channel skill while its
	// channel runs ends the channel (EvChannelOff) and spends no Pw.
	ErrChannelEnd = errors.New("combat: channel stopped")
)

// Cast validates and starts skillID for actor a at nowMs (GDD §5.3/§5.4).
// Checks, in order: aim values finite and |pitch| <= 90° (ErrBadAim);
// skill equipped (ErrNotEquipped); the skill's own channel running (it
// ends; ErrChannelEnd, in any state and at any Pw); alive, Idle and not
// disarmed, unless the skill is a basic attack (ErrState);
// Pw (ErrNoPw); required_effect active (ErrNeedEffect); for ground and arc
// skills the point must lie inside the map (ErrBadAim) and within range_m
// horizontally, never clamped (ErrRange); ground skills also need a clear
// line from the caster's eye to the point (ErrLOS). On success Pw is spent
// (never refunded), the facing is set to aim.Yaw and stealth ends. A
// waiting primer (呼び水) changes a spell with an element, its Pw cost
// included, and is spent on it (primedSkill).
func (e *Engine) Cast(nowMs int64, a *Actor, skillID string, aim Aim) error {
	if !finite(aim.Yaw) || !finite(aim.Pitch) || !finite(aim.GX) || !finite(aim.GZ) || math.Abs(aim.Pitch) > math.Pi/2 {
		return ErrBadAim
	}
	sk := e.SkillDef(skillID)
	if sk == nil || !sk.Enabled || !equipped(a, skillID) {
		return ErrNotEquipped
	}
	if a.channel != nil && a.channel.skill == sk {
		e.stopChannel(nowMs, a)
		return ErrChannelEnd
	}
	if a.Dead || a.State != Idle || (a.status("disarm", nowMs) != nil && !basicAttack(sk)) {
		return ErrState
	}
	if a.Pw < e.primedSkill(nowMs, a, sk).PwCost {
		return ErrNoPw
	}
	if sk.RequiredEffect != "" && a.status(sk.RequiredEffect, nowMs) == nil {
		return ErrNeedEffect
	}
	var ground vec3
	if sk.Geometry == "ground" || sk.Geometry == "arc" {
		if e.World != nil && (aim.GX < 0 || aim.GZ < 0 || aim.GX > float64(e.World.Size) || aim.GZ > float64(e.World.Size)) {
			return ErrBadAim
		}
		if math.Hypot(aim.GX-a.X, aim.GZ-a.Z) > sk.RangeM+geomEps {
			return ErrRange
		}
		ground = vec3{aim.GX, surfaceY(e.World, aim.GX, aim.GZ), aim.GZ}
		if sk.Geometry == "ground" && !e.los(e.eye(a), ground.add(vec3{0, e.m.Tuning.CastOriginH, 0})) {
			return ErrLOS
		}
	}
	if !e.castSkill(nowMs, a, sk) {
		return ErrState
	}
	a.Yaw = aim.Yaw
	a.cast.aim = aim
	a.cast.ground = ground
	return nil
}

// basicAttack: the style's basic attack (basic_melee, basic_magic,
// basic_bow), the one skill 封 (disarm) leaves.
func basicAttack(sk *data.Skill) bool { return strings.HasPrefix(sk.ID, "basic_") }

// melee: a body blow (cone, circle, dash and the PvE donut and quake), the
// hits that break 縛り (snare); bolts, lines and ground or arc spells do not.
func melee(sk *data.Skill) bool {
	switch sk.Geometry {
	case "cone", "circle", "dash", "donut", "quake":
		return true
	}
	return false
}

// grants reports whether sk applies status id.
func grants(sk *data.Skill, id string) bool {
	for _, ef := range sk.Effects {
		if ef.StatusID == id {
			return true
		}
	}
	return false
}

func equipped(a *Actor, id string) bool {
	for _, s := range a.Loadout {
		if s == id {
			return true
		}
	}
	return false
}

// castHit resolves one Active hit of a's current cast by geometry. The
// caster's position is read now; the aim was fixed at Cast.
func (e *Engine) castHit(now int64, seq uint64, a *Actor, sk *data.Skill, idx int) {
	if a.cast == nil {
		return
	}
	aim := a.cast.aim
	if sk.Ally { // the healer's skills: allies only, no damage (heal.go)
		e.allyCast(now, a, sk)
		return
	}
	switch sk.Geometry {
	case "cone":
		e.hitAll(now, seq, a, e.coneHits(a, sk, aim.Yaw), sk)
	case "circle":
		if sk.Cover {
			// everyone the caster's eye sees, at any height (天墜): only boxes shelter
			for _, t := range e.coverTargets(a, sk.RadiusOrHalfWidthM) {
				e.applyHit(now, seq, a, t, sk)
			}
			return
		}
		e.circleHit(now, seq, a, sk)
	case "donut":
		e.hitAll(now, seq, a, e.ringTargets(a, sk.InnerM, sk.RadiusOrHalfWidthM), sk)
	case "quake":
		w := sk.RadiusOrHalfWidthM / float64(max(1, sk.HitCount))
		e.hitAll(now, seq, a, e.ringTargets(a, float64(idx)*w, float64(idx+1)*w), sk)
	case "line":
		e.hitAll(now, seq, a, e.lineHits(a, sk, aim.Yaw, aim.Pitch), sk)
	case "ground":
		if sk.Spawn != "" {
			// a spawn skill (the cage) deals no direct hit: the server
			// raises what it spawns at the point
			e.emit(Event{Seq: seq, AtMs: now, Kind: EvSpawn, Src: a.ID, Skill: sk.ID, Pos: [3]float64(a.cast.ground)})
			return
		}
		if sk.LandMs > 0 {
			if idx == 0 { // the cast fires: every landing is set now
				e.barrage(now, a, sk, a.cast.ground)
			}
			return
		}
		e.impact(now, seq, a, sk, a.cast.ground)
		if e.OnGround != nil {
			e.OnGround(now, a, sk, [3]float64(a.cast.ground))
		}
	case "projectile":
		e.spawnProjectile(now, a, sk, aimDir(aim.Yaw, aim.Pitch))
		e.backstep(now, seq, a, sk, aim.Yaw)
	case "arc":
		e.spawnArc(now, a, sk, a.cast.ground)
		e.backstep(now, seq, a, sk, aim.Yaw)
	case "dash":
		e.dash(now, seq, a, sk, aim.Yaw)
	case "towers":
		e.towers(now, seq, a, sk, aim.Pts)
	case "sequence":
		if idx < len(aim.Pts) {
			p := aim.Pts[idx]
			yaw := math.Atan2(-(p[0] - a.X), -(p[1] - a.Z))
			for _, t := range e.coneHits(a, sk, yaw) {
				e.applyHit(now, seq, a, t, sk)
			}
		}
		if e.OnMech != nil {
			e.OnMech(now, a, sk, idx, nil)
		}
	case "tether":
		if e.OnMech != nil {
			e.OnMech(now, a, sk, idx, nil)
		}
	}
}

// towersMissR: an unsoaked tower hits every enemy within the towers'
// ring + this of the caster (the whole arena).
const towersMissR = 20.0

// towers resolves 踏み台の円: a tower with an enemy inside (radius, any
// height within the vertical reach, seen from the centre lifted) is
// soaked — each enemy inside takes the skill's power once; every unsoaked
// tower adds miss_power to every enemy within range_m + towersMissR of the
// caster. One hit per enemy (the overlap window would drop a second).
func (e *Engine) towers(now int64, seq uint64, a *Actor, sk *data.Skill, pts [][2]float64) {
	soaked := make([]bool, len(pts))
	in := map[uint32]bool{}
	enemies := e.enemiesOf(a, a.Team)
	for i, p := range pts {
		c := vec3{p[0], surfaceY(e.World, p[0], p[1]), p[1]}
		for _, t := range e.areaTargets(enemies, c, sk.RadiusOrHalfWidthM, c.add(vec3{0, e.m.Tuning.CastOriginH, 0})) {
			soaked[i] = true
			in[t.ID] = true
		}
	}
	missed := 0
	for _, s := range soaked {
		if !s {
			missed++
		}
	}
	for _, t := range enemies {
		if len(t.Boxes) > 0 {
			continue
		}
		pw := 0
		if in[t.ID] {
			pw += sk.Power
		}
		if missed > 0 && math.Hypot(t.X-a.X, t.Z-a.Z) <= sk.RangeM+towersMissR {
			pw += missed * sk.MissPower
		}
		if pw <= 0 {
			continue
		}
		h := *sk
		h.Power = pw
		e.applyHit(now, seq, a, t, &h)
	}
	if e.OnMech != nil {
		e.OnMech(now, a, sk, 0, soaked)
	}
}

// pushSlices / pushStepMs: a knockback moves its target in this many
// slices this far apart (one per server tick or so), so it reads as a
// shove, not a jump.
const (
	pushSlices = 8
	pushStepMs = 34
)

// knockback queues dst's push (data.Skill.PushM) radially away from src:
// pushSlices slices of moveAlong (sim movement rules: walls stop it, it
// goes over edges), each emitted as EvMove of dst. dst is rooted until
// the last slice.
func (e *Engine) knockback(now int64, src, dst *Actor, sk *data.Skill) {
	dx, dz := dst.X-src.X, dst.Z-src.Z
	yaw := float64(dst.Yaw) + math.Pi
	if math.Hypot(dx, dz) > 1e-6 {
		yaw = math.Atan2(-dx, -dz)
	}
	dst.pushGen = e.nextGen()
	dst.PushUntilMs = now + int64(pushSlices)*pushStepMs
	for i := 0; i < pushSlices; i++ {
		e.push(&item{at: now + int64(i+1)*pushStepMs, kind: itPush, actor: dst.ID, gen: dst.pushGen, f: yaw, g: sk.PushM / pushSlices, skill: sk})
	}
}

// pushItem moves the pushed actor one slice (dead, respawned or pushed
// again since: nothing).
func (e *Engine) pushItem(it *item) {
	a := e.actors[it.actor]
	if a == nil || a.Dead || a.pushGen != it.gen {
		return
	}
	mods := e.Mods(a, it.at)
	mods.Rooted, mods.NoStep = false, true
	end := e.moveWith(a, it.f, it.g, mods)
	a.X, a.Y, a.Z = end[0], end[1], end[2]
	e.emit(Event{Seq: it.seq, AtMs: it.at, Kind: EvMove, Src: a.ID, Skill: it.skill.ID, Pos: [3]float64(end)})
}

// circleHit hits every enemy within radius_or_half_width_m of the caster's
// feet that is visible from its eye (circle casts and channel ticks).
func (e *Engine) circleHit(now int64, seq uint64, a *Actor, sk *data.Skill) {
	c := vec3{a.X, a.Y, a.Z}
	e.hitAll(now, seq, a, e.areaTargets(e.enemiesOf(a, a.Team), c, sk.RadiusOrHalfWidthM, e.eye(a)), sk)
}

// hitAll applies one hit of sk to every target, its power shared when the
// targets hold more infantry than AreaShareCap (shareFor).
func (e *Engine) hitAll(now int64, seq uint64, a *Actor, ts []*Actor, sk *data.Skill) {
	sk = e.shareFor(sk, ts)
	for _, t := range ts {
		e.applyHit(now, seq, a, t, sk)
	}
}

// shareFor is sk with its power shared over a crowd (mass war, war_pace
// area_share_cap): with n infantry among the targets and n > AreaShareCap,
// each takes power × cap / n (rounded up), so piling up spreads a hit
// thinner per head while the total still grows. sk itself otherwise (and
// for a 頭割り skill, which shares by its own rule).
func (e *Engine) shareFor(sk *data.Skill, ts []*Actor) *data.Skill {
	if e.AreaShareCap <= 0 || sk.Share || sk.Power <= 0 {
		return sk
	}
	n := 0
	for _, t := range ts {
		if t.Kind == KindInfantry {
			n++
		}
	}
	if n <= e.AreaShareCap {
		return sk
	}
	sh := *sk
	sh.Power = (sk.Power*e.AreaShareCap + n - 1) / n
	return &sh
}

// Channels (spec §5.2, dark_aura). The first Active hit of a skill with
// channel_tick_ms > 0 is an ordinary circle hit and starts the channel
// (EvChannelOn). Every channel_tick_ms after that, a caster with less than
// channel_drain_pw Pw ends it; otherwise Pw drops by channel_drain_pw and the
// same circle hit repeats. Pw regen is skipped while a channel runs. It ends
// (EvChannelOff) on a re-press of the skill, low Pw, death, SetForm and
// StartUnsummon; other casts, movement and stun leave it running.

func (e *Engine) startChannel(now int64, a *Actor, sk *data.Skill) {
	e.stopChannel(now, a)
	ch := &channelInst{skill: sk, gen: e.nextGen()}
	a.channel = ch
	e.push(&item{at: now + int64(sk.ChannelTickMs), kind: itChannel, actor: a.ID, gen: ch.gen})
	e.emit(Event{Seq: e.nextSeq(), AtMs: now, Kind: EvChannelOn, Src: a.ID, Skill: sk.ID})
}

// stopChannel ends a's channel, if any; its queued tick becomes a no-op.
func (e *Engine) stopChannel(now int64, a *Actor) {
	ch := a.channel
	if ch == nil {
		return
	}
	a.channel = nil
	e.emit(Event{Seq: e.nextSeq(), AtMs: now, Kind: EvChannelOff, Src: a.ID, Skill: ch.skill.ID})
}

func (e *Engine) channelItem(it *item) {
	a := e.actors[it.actor]
	if a == nil || a.Dead || a.channel == nil || a.channel.gen != it.gen {
		return
	}
	sk := a.channel.skill
	if a.Pw < sk.ChannelDrainPw {
		e.stopChannel(it.at, a)
		return
	}
	a.Pw -= sk.ChannelDrainPw
	e.push(&item{at: it.at + int64(sk.ChannelTickMs), kind: itChannel, actor: a.ID, gen: it.gen})
	e.circleHit(it.at, it.seq, a, sk)
}

// coneHits: horizontal angle from the facing <= angle_deg/2 and horizontal
// distance <= range_m, both measured to the target's centre (not its
// capsule surface, so basic_melee's 3.0 m / 37.5° edges are exact), plus
// |dy| <= hit_vertical_reach_m and line of sight eye to eye. Box actors
// (buildings) are hit when the cone's sector reaches any of their boxes
// (boxesInCone) and one of their aim points is visible (losTo).
func (e *Engine) coneHits(a *Actor, sk *data.Skill, yaw float64) []*Actor {
	fx, fz := forwardXZ(yaw)
	half := sk.AngleDeg / 2 * math.Pi / 180
	var out []*Actor
	for _, t := range e.enemiesOf(a, a.Team) {
		if len(t.Boxes) > 0 {
			if boxesInCone(t.Boxes, a, fx, fz, half, sk.RangeM, e.m.Tuning.HitVerticalReachM) && e.losTo(e.eye(a), t) {
				out = append(out, t)
			}
			continue
		}
		dx, dz := t.X-a.X, t.Z-a.Z
		d := math.Hypot(dx, dz)
		if d > sk.RangeM+geomEps || math.Abs(t.Y-a.Y) > e.m.Tuning.HitVerticalReachM+geomEps {
			continue
		}
		if d > geomEps {
			c := math.Max(-1, math.Min(1, (dx*fx+dz*fz)/d))
			if math.Acos(c) > half+geomEps {
				continue
			}
		}
		if !e.los(e.eye(a), e.eye(t)) {
			continue
		}
		out = append(out, t)
	}
	return out
}

// lineHits: a segment of range_m from the caster's eye along the aim yaw
// and the aim pitch clamped to ± tuning line_pitch_max_deg, half width r,
// piercing every enemy it touches up to the first terrain/box block.
func (e *Engine) lineHits(a *Actor, sk *data.Skill, yaw, pitch float64) []*Actor {
	lim := e.m.Tuning.LinePitchMaxDeg * math.Pi / 180
	pitch = math.Max(-lim, math.Min(lim, pitch))
	o := e.eye(a)
	end := o.add(aimDir(yaw, pitch).mul(sk.RangeM))
	maxS, _ := firstBlock(e.World, o, end)
	var out []*Actor
	for _, s := range e.sweepTargets(e.enemiesOf(a, a.Team), o, end, sk.RadiusOrHalfWidthM, maxS) {
		out = append(out, s.a)
	}
	return out
}

// impact hits every enemy within radius_or_half_width_m of point c (ground
// skills and arc landings): the target must be visible from c lifted by
// cast_origin_h.
func (e *Engine) impact(now int64, seq uint64, src *Actor, sk *data.Skill, c vec3) {
	from := c.add(vec3{0, e.m.Tuning.CastOriginH, 0})
	ts := e.areaTargets(e.enemiesOf(src, src.Team), c, sk.RadiusOrHalfWidthM, from)
	if sk.Share && len(ts) > 1 {
		// 頭割り: the power is divided among the targets inside (rounded up)
		sh := *sk
		sh.Power = (sk.Power + len(ts) - 1) / len(ts)
		sk = &sh
	}
	e.hitAll(now, seq, src, ts, sk)
}

// ringTargets: the enemies around a's feet whose centre lies at least
// inner and whose cylinder reaches at most outer horizontally, within the
// vertical reach, visible from a's eye (donut, quake rings).
func (e *Engine) ringTargets(a *Actor, inner, outer float64) []*Actor {
	var out []*Actor
	for _, t := range e.areaTargets(e.enemiesOf(a, a.Team), vec3{a.X, a.Y, a.Z}, outer, e.eye(a)) {
		if math.Hypot(t.X-a.X, t.Z-a.Z) >= inner-geomEps {
			out = append(out, t)
		}
	}
	return out
}

// coverTargets: the enemies within r of a (horizontally, any height)
// whose eye a's eye sees (a box between them shelters).
func (e *Engine) coverTargets(a *Actor, r float64) []*Actor {
	var out []*Actor
	for _, t := range e.enemiesOf(a, a.Team) {
		if len(t.Boxes) > 0 {
			continue
		}
		tr, _ := e.body(t)
		if math.Hypot(t.X-a.X, t.Z-a.Z)-tr > r+geomEps || !e.losTo(e.eye(a), t) {
			continue
		}
		out = append(out, t)
	}
	return out
}

// MoveCastGround moves the ground point of a's ground cast still winding
// up (Startup) to (x, z) — a chasing marker (data.Skill.ChaseLockMs). No
// range or sight check: the server moves it along the marked player.
func (e *Engine) MoveCastGround(a *Actor, x, z float64) bool {
	if a == nil || a.cast == nil || a.State != Startup || a.cast.skill.Geometry != "ground" {
		return false
	}
	a.cast.ground = vec3{x, surfaceY(e.World, x, z), z}
	a.cast.aim.GX, a.cast.aim.GZ = x, z
	return true
}

// CastSkill is the skill a is casting (Startup or Active), or nil.
func (e *Engine) CastSkill(a *Actor) *data.Skill {
	if a == nil || a.cast == nil || (a.State != Startup && a.State != Active) {
		return nil
	}
	return a.cast.skill
}

// backstep moves the caster tuning backstep_m[skill] backwards (opposite the
// facing) right after the shot left; the new feet position is applied and
// emitted as EvMove like a dash.
func (e *Engine) backstep(now int64, seq uint64, a *Actor, sk *data.Skill, yaw float64) {
	d := e.m.Tuning.BackstepM[sk.ID]
	if !(d > 0) {
		return
	}
	end := e.moveAlong(now, a, yaw+math.Pi, d)
	a.X, a.Y, a.Z = end[0], end[1], end[2]
	e.emit(Event{Seq: seq, AtMs: now, Kind: EvMove, Src: a.ID, Skill: sk.ID, Pos: [3]float64(end)})
}

// moveAlong returns the feet position of a after moving dist along yaw with
// the movement rules of package sim (boxes stop it flush, terrain steeper
// than max_walk_slope_deg cannot be climbed, small ledges are stepped up). A
// rooted actor does not move. It does not change a.
func (e *Engine) moveAlong(now int64, a *Actor, yaw, dist float64) vec3 {
	return e.moveWith(a, yaw, dist, e.Mods(a, now))
}

// moveWith is moveAlong with the given movement mods.
func (e *Engine) moveWith(a *Actor, yaw, dist float64, mods sim.Mods) vec3 {
	start := vec3{a.X, a.Y, a.Z}
	switch {
	case mods.Rooted:
		return start
	case e.World != nil:
		p := e.params
		// sim.moveHoriz takes at most 32 substeps of Radius/2 per Step, so
		// split the move into Steps of at most 16*Radius.
		per := float64(p.Radius) * 16
		n := max(1, int(math.Ceil(dist/per)))
		mods.SpeedMul = float32(dist / float64(n) / float64(p.Speed*p.Dt))
		mods.NoHop = true // a dash or push stops flush at a ledge: no auto hop
		b := sim.Body{X: float32(a.X), Y: float32(a.Y), Z: float32(a.Z), Yaw: float32(yaw), OnGround: true}
		in := sim.Input{Buttons: sim.BtnFwd, Yaw: float32(yaw)}
		for i := 0; i < n; i++ {
			sim.Step(&b, in, e.World, mods, p)
		}
		return vec3{float64(b.X), float64(b.Y), float64(b.Z)}
	}
	fx, fz := forwardXZ(yaw)
	return start.add(vec3{fx * dist, 0, fz * dist})
}

// dash moves the caster range_m along the facing with the movement rules of
// package sim (boxes stop it flush, terrain steeper than max_walk_slope_deg
// cannot be climbed, small ledges are stepped up), then hits every enemy
// whose cylinder the swept path (radius r, at eye height) touches, in path
// order, if the target's eye is visible from the path point of first
// contact. Bodies do not stop it: everyone on the path is hit, its power
// shared over a crowd like any area hit (hitAll, shareFor). A rooted caster
// does not move. The new feet position is applied to the Actor and emitted
// as EvMove for the glue to copy into sim.Body.
func (e *Engine) dash(now int64, seq uint64, a *Actor, sk *data.Skill, yaw float64) {
	start := vec3{a.X, a.Y, a.Z}
	end := e.moveAlong(now, a, yaw, sk.RangeM)
	a.X, a.Y, a.Z = end[0], end[1], end[2]
	e.emit(Event{Seq: seq, AtMs: now, Kind: EvMove, Src: a.ID, Skill: sk.ID, Pos: [3]float64(end)})
	lift := e.eye(a)[1] - a.Y
	from, to := start.add(vec3{0, lift, 0}), end.add(vec3{0, lift, 0})
	var ts []*Actor
	for _, s := range e.sweepTargets(e.enemiesOf(a, a.Team), from, to, sk.RadiusOrHalfWidthM, 1) {
		if e.losTo(from.lerp(to, s.s), s.a) { // no hits through walls beside the path
			ts = append(ts, s.a)
		}
	}
	e.hitAll(now, seq, a, ts, sk)
}

// applyEffects applies the skill's status effects to dst after an accepted
// hit (or to the caster for geometry self). Buildings take no statuses.
func (e *Engine) applyEffects(now int64, src, dst *Actor, sk *data.Skill) {
	for _, ef := range sk.Effects {
		e.applyStatus(now, src.ID, dst, ef.StatusID, ef.Magnitude)
	}
}

// Barrages (砲, the mass-war reach band). A ground skill with land_ms > 0
// fires at its first Active hit, which schedules all its hit_count landings
// at fire + land_ms + i*hit_interval_ms on the point fixed at Cast (the
// caster's later Active hits do nothing; the Active window, and so the
// caster's pose, is the multi-hit one as before). Each
// landing is an ordinary ground impact (the area share, friendly fire off,
// sight from the point lifted), except that 盾構え (brace) does not stop
// or soften it (it falls from above). A landing falls even when its caster
// is stunned or dies after the cast fired; only Remove drops it.
func (e *Engine) barrage(now int64, a *Actor, sk *data.Skill, c vec3) {
	n := max(1, sk.HitCount)
	for i := 0; i < n; i++ {
		e.push(&item{at: now + int64(sk.LandMs) + int64(i*sk.HitIntervalMs), kind: itLand, actor: a.ID, idx: i, skill: sk, pos: c})
	}
}

// landItem: one barrage landing falls.
func (e *Engine) landItem(it *item) {
	src := e.actors[it.actor]
	if src == nil {
		return
	}
	e.impact(it.at, it.seq, src, it.skill, it.pos)
	if e.OnGround != nil {
		e.OnGround(it.at, src, it.skill, [3]float64(it.pos))
	}
}

// primedSkill is sk as cast by a at now: a's waiting primer (呼び水,
// data.Skill.Prime; tuning mass_war.prime_ms) changes the next spell with
// an element by that element — fire: Pw cost halved (rounded up); ice: one
// more 冷え (chill) stack on every target; lightning: 痺れ (static) on
// every target. castSkill spends the primer on the spell it changes. sk
// itself when no primer waits or sk has no element (the basic attack).
func (e *Engine) primedSkill(now int64, a *Actor, sk *data.Skill) *data.Skill {
	if sk.Element == "" || a.primeUntil <= now {
		return sk
	}
	p := *sk
	switch sk.Element {
	case data.ElemFire:
		p.PwCost = (sk.PwCost + 1) / 2
	case data.ElemIce:
		p.Effects = append(slices.Clone(sk.Effects), data.Effect{StatusID: "chill", Magnitude: 1})
	case data.ElemLightning:
		p.Effects = append(slices.Clone(sk.Effects), data.Effect{StatusID: "static"})
	}
	return &p
}

// Primed reports whether a primer (呼び水) waits on a at now.
func (a *Actor) Primed(now int64) bool { return a.primeUntil > now }
