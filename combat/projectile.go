package combat

import (
	"math"

	"ryoiki/data"
)

// projectile is a shot in flight. It lives on its own once fired (GDD §5.3:
// the caster's later hitstun/stun/death does not cancel it).
//
//   - Straight (geometry projectile): starts at the caster's eye, moves at
//     projectile_speed_mps along the aim (plus tuning projectile_gravity,
//     m/s², applied to Y), for range_m of travel. Every Tick it sweeps the
//     segment covered since the previous Tick: a sphere of radius
//     radius_or_half_width_m against each enemy's cylinder, and the segment
//     against terrain and boxes. Whatever comes first ends it: the first
//     enemy touched takes the hit (lowest ID on a tie); a wall or the ground
//     just stops it. Invulnerable enemies (step i-frames, knockdown,
//     respawn) are passed through. The first enemy touched consumes the
//     projectile even when its 180 ms overlap window refuses the damage
//     (the shot physically struck; it does not fly on to a second target).
//   - Arc: a parabola from the caster's eye to the target point. Its apex
//     is arc_apex_m above the higher end; the horizontal speed is
//     projectile_speed_mps. It ignores actors in flight and lands at the
//     point (or wherever terrain/boxes stop it first); the landing hits
//     every enemy within radius_or_half_width_m (see Engine.impact).
//
// The hit time is the Tick in which the sweep found the contact (±1 tick
// of the exact contact time).
type projectile struct {
	id      uint32
	src     uint32
	team    uint8
	skill   *data.Skill
	spawnMs int64
	lastMs  int64
	lifeS   float64 // flight time in seconds
	origin  vec3
	vel     vec3    // initial velocity (m/s)
	gravity float64 // m/s² on Y
	arc     bool
	to      vec3 // arc landing point
}

// pos is the position tau seconds after launch.
func (p *projectile) pos(tau float64) vec3 {
	q := p.origin.add(p.vel.mul(tau))
	q[1] += 0.5 * p.gravity * tau * tau
	return q
}

func (e *Engine) newProjectile(now int64, a *Actor, sk *data.Skill) *projectile {
	e.projID++
	return &projectile{id: e.projID, src: a.ID, team: a.Team, skill: sk, spawnMs: now, lastMs: now, origin: e.eye(a)}
}

// spawnProjectile fires a straight projectile along dir.
func (e *Engine) spawnProjectile(now int64, a *Actor, sk *data.Skill, dir vec3) {
	speed := sk.ProjectileSpeedMps
	if !(speed > 0) { // bad data: nothing is fired and no id is used
		return
	}
	p := e.newProjectile(now, a, sk)
	p.vel = dir.mul(speed)
	p.gravity = e.m.Tuning.ProjectileGravity
	p.lifeS = sk.RangeM / speed
	e.projs = append(e.projs, p)
	e.emit(Event{Seq: e.nextSeq(), AtMs: now, Kind: EvProjSpawn, Src: a.ID, Skill: sk.ID, Proj: p.id, Pos: p.origin, Vel: p.vel})
}

// spawnArc lobs an arc projectile at point to (feet level of the surface).
func (e *Engine) spawnArc(now int64, a *Actor, sk *data.Skill, to vec3) {
	speed := sk.ProjectileSpeedMps
	origin := e.eye(a)
	if !(speed > 0) || math.Hypot(to[0]-origin[0], to[2]-origin[2]) < geomEps {
		e.impact(now, e.nextSeq(), a, sk, to) // lands at once; no projectile id
		return
	}
	p := e.newProjectile(now, a, sk)
	p.arc, p.to = true, to
	dist := math.Hypot(to[0]-p.origin[0], to[2]-p.origin[2])
	T := dist / speed
	apex := math.Max(p.origin[1], to[1]) + e.m.Tuning.ArcApexM
	h0, h1 := apex-p.origin[1], apex-to[1]
	ta := T * math.Sqrt(h0) / (math.Sqrt(h0) + math.Sqrt(h1))
	p.gravity = -2 * h0 / (ta * ta)
	p.vel = vec3{(to[0] - p.origin[0]) / T, 2 * h0 / ta, (to[2] - p.origin[2]) / T}
	p.lifeS = T
	e.projs = append(e.projs, p)
	e.emit(Event{Seq: e.nextSeq(), AtMs: now, Kind: EvProjSpawn, Src: a.ID, Skill: sk.ID, Proj: p.id,
		Pos: p.origin, Vel: p.vel, To: to, Amount: int(math.Round(T * 1000))})
}

// advanceProjectiles moves every projectile to nowMs in spawn order.
func (e *Engine) advanceProjectiles(now int64) {
	if len(e.projs) == 0 {
		return
	}
	live := e.projs[:0]
	for _, p := range e.projs {
		if e.stepProjectile(p, now) {
			live = append(live, p)
		}
	}
	for i := len(live); i < len(e.projs); i++ {
		e.projs[i] = nil
	}
	e.projs = live
}

// stepProjectile sweeps p from its last position to its position at now;
// false when it ended.
func (e *Engine) stepProjectile(p *projectile, now int64) bool {
	src := e.actors[p.src]
	if src == nil { // caster removed (left the war): its shots vanish
		e.emit(Event{Seq: e.nextSeq(), AtMs: now, Kind: EvProjEnd, Src: p.src, Skill: p.skill.ID, Proj: p.id, Pos: p.pos(float64(p.lastMs-p.spawnMs) / 1000)})
		return false
	}
	if now <= p.lastMs {
		return true
	}
	t0 := float64(p.lastMs-p.spawnMs) / 1000
	t1 := math.Min(float64(now-p.spawnMs)/1000, p.lifeS)
	a, b := p.pos(t0), p.pos(t1)
	p.lastMs = now
	wall, blocked := firstBlock(e.World, a, b)
	end := func(dst uint32, at vec3) {
		e.emit(Event{Seq: e.nextSeq(), AtMs: now, Kind: EvProjEnd, Src: p.src, Dst: dst, Skill: p.skill.ID, Proj: p.id, Pos: at})
	}
	if p.arc {
		if blocked || t1 >= p.lifeS {
			at := p.to
			if blocked {
				at = a.lerp(b, wall)
			}
			end(0, at)
			e.impact(now, e.nextSeq(), src, p.skill, at)
			return false
		}
		return true
	}
	maxS := 1.0
	if blocked {
		maxS = wall
	}
	for _, s := range e.sweepTargets(e.enemiesOf(src, p.team), a, b, p.skill.RadiusOrHalfWidthM, maxS) {
		if e.invulnerable(s.a, now) {
			continue
		}
		end(s.a.ID, a.lerp(b, s.s))
		e.applyHit(now, e.nextSeq(), src, s.a, p.skill)
		return false
	}
	if blocked {
		end(0, a.lerp(b, wall))
		return false
	}
	if t1 >= p.lifeS {
		end(0, b)
		return false
	}
	return true
}
