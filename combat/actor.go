package combat

import (
	"ryoiki/data"
	"ryoiki/sim"
)

// ActorKind selects the damage rules for a target: infantry get family
// affinity, hitstun and the infantry target multiplier; buildings use
// defence 100 and the building multiplier. Dummies behave like infantry
// without a style (attack/defence 100). Summons (a player in summon form)
// use attack/defence 100, the summon multiplier, no family affinity and no
// normal hitstun.
type ActorKind uint8

const (
	KindInfantry ActorKind = iota
	KindBuilding
	KindDummy
	KindSummon
)

// targetKey is the skill.target_multipliers key for the kind.
func (k ActorKind) targetKey() string {
	switch k {
	case KindBuilding:
		return "building"
	case KindSummon:
		return "summon"
	}
	return "infantry"
}

// StatusInst is one active status effect (see status.go for the rules).
// NextTickMs is the next DoT tick (burn/poison), 0 otherwise.
type StatusInst struct {
	ID         string
	Src        uint32
	UntilMs    int64
	Magnitude  float64
	NextTickMs int64

	gen    uint64 // current end item; a refresh pushes a new end item with a new gen
	dotGen uint64 // DoT tick chain
}

// Actor is one combatant. Fields up to StepMs are the brief's public shape;
// the rest are combat bookkeeping that the server glue may read.
//
// The server glue copies sim.Body.StepMs into StepMs and sim.Body.Crouch
// into Crouch every tick before Engine.Tick. StepMs grants i-frames only
// while State == Step (a stale StepMs, or a step interrupted into Hitstun,
// gives none).
type Actor struct {
	ID            uint32
	Team          uint8
	Kind          ActorKind
	Style         *data.Style
	HP, MaxHP, Pw int
	X, Y, Z, Yaw  float64
	State         State
	StateUntilMs  int64 // 0 = untimed (Idle, Jump, Dead)
	Statuses      map[string]*StatusInst
	LastHitMs     int64 // time of the last accepted direct hit (valid when hitSeen)
	Dead          bool
	InvulnUntilMs int64 // respawn invulnerability: direct hits with now < this are rejected
	StepMs        float32

	MaxPw        int
	Crouch       bool
	LastAttacker uint32 // last accepted enemy direct damage dealer (kill credit); 0 = none

	// Loadout lists the equipped skill IDs (validate with ValidateLoadout);
	// Cast refuses anything else with ErrNotEquipped.
	Loadout []string
	// HitRadius/HitHeight override tuning capsule_radius/capsule_height for
	// this actor's hit cylinder (0 = use the capsule).
	HitRadius, HitHeight float64
	// Boxes, when non-empty, replace the hit cylinder: the actor is hit as
	// these axis-aligned boxes (buildings; see building.go). Their IDs are
	// the IDs of the actor's collision boxes in World.Boxes (if any), so a
	// shot stopped by such a box strikes the actor and line-of-sight checks
	// towards the actor ignore its own boxes. Set before Engine.Add.
	Boxes []sim.Box
	// Summon is the summon ID of a KindSummon actor ("" = infantry).
	Summon string
	// SpeedMul scales movement speed on top of statuses (Engine.Mods);
	// 0 counts as 1.
	SpeedMul float64
	// NoHitstun: the actor never takes normal hitstun (PvE bosses).
	NoHitstun bool
	// DmgOut / DmgIn scale the direct skill damage the actor deals / takes
	// (PvE 変異 共鳴, dungeon M4c); 0 counts as 1.
	DmgOut, DmgIn float64
	// PushUntilMs: a knockback (data.Skill.PushM) moves the actor until
	// then; it is rooted (no walking, no step) meanwhile (Mods).
	PushUntilMs int64
	// Mounted / HorseHP (M14 horses): while Mounted with HorseHP > 0, the
	// horse takes the HP damage of direct hits and DoT ticks instead of the
	// rider (no hitstun either). The hit that takes HorseHP to 0 ends the
	// ride (Mounted false) and emits EvHorseDown; damage past 0 is lost.
	// The server glue keeps Mounted in step with sim.Body.Mounted.
	Mounted bool
	HorseHP int

	immune map[string]int64 // status ID -> immune until (ms, exclusive)

	hitSeen bool
	// stealthStrike: the cast that broke 影 (stealth) is under way; the
	// first damaging skill hit its owner deals marks the target (印).
	stealthStrike bool
	// primeUntil: a primer (data.Skill.Prime, 呼び水) waits for the next
	// spell with an element until then (0: none). primedSkill.
	primeUntil int64
	// heals: the heals received within mass_war.heal_window_ms (heal.go)
	heals []healRec
	// Generations come from one engine-wide counter, so items queued for an
	// earlier state/cast/regen chain (or a removed actor with the same ID)
	// can never match again.
	stateGen uint64 // new value on every state change; stale state-end items are ignored
	pushGen  uint64 // new value on a knockback, death or respawn; stale push slices are ignored
	castGen  uint64 // new value when a cast starts or is cancelled; stale cast hits are ignored
	regenGen uint64 // new value on Add; only the latest regen chain runs
	cast     *castInst
	channel  *channelInst // running channel (dark_aura), nil = none
}

// Form is the swappable body of a player actor: what changes when it turns
// into a summon and back (Engine.SetForm). Loadout is the actor's own slice
// only after SetForm copies it in; Actor.Form returns a copy.
type Form struct {
	Kind                 ActorKind
	Summon               string
	Style                *data.Style
	Loadout              []string
	HP, MaxHP, Pw, MaxPw int
	HitRadius, HitHeight float64
	SpeedMul             float64
}

// Form returns the actor's current form (Loadout copied).
func (a *Actor) Form() Form {
	return Form{
		Kind: a.Kind, Summon: a.Summon, Style: a.Style,
		Loadout: append([]string(nil), a.Loadout...),
		HP:      a.HP, MaxHP: a.MaxHP, Pw: a.Pw, MaxPw: a.MaxPw,
		HitRadius: a.HitRadius, HitHeight: a.HitHeight, SpeedMul: a.SpeedMul,
	}
}

// channelInst is a running channel skill: every ChannelTickMs it drains
// ChannelDrainPw and repeats the skill's hit (gen = its itChannel chain).
type channelInst struct {
	skill *data.Skill
	gen   uint64
}

type castInst struct {
	skill  *data.Skill
	aim    Aim
	ground vec3 // ground/arc: target point on the surface, fixed at Cast
}

// atkDef returns the effective attack and defence (GDD §5.5): style values
// (100 without a style or for non-infantry). Statuses scale damage in
// massMul instead (mark, rally).
func (a *Actor) atkDef(nowMs int64) (atk, def float64) {
	atk, def = 100, 100
	if a.Kind == KindInfantry && a.Style != nil {
		atk, def = float64(a.Style.Attack), float64(a.Style.Defense)
	}
	return atk, def
}

// Status returns the named status if it is active at nowMs, else nil.
func (a *Actor) Status(id string, nowMs int64) *StatusInst { return a.status(id, nowMs) }

// status returns the named status if active at nowMs.
func (a *Actor) status(id string, nowMs int64) *StatusInst {
	st := a.Statuses[id]
	if st == nil || st.UntilMs <= nowMs {
		return nil
	}
	return st
}

func (a *Actor) familyID() string {
	if a.Style == nil {
		return ""
	}
	return a.Style.FamilyID
}

// riding reports whether a's horse takes its damage (M14).
func (a *Actor) riding() bool { return a.Mounted && a.HorseHP > 0 }

// takeDamage takes amount (> 0) from the horse while riding, else from HP.
// horse: the horse took it; down: it fell (HorseHP 0, Mounted cleared).
func (a *Actor) takeDamage(amount int) (horse, down bool) {
	if amount <= 0 {
		return a.riding(), false
	}
	if !a.riding() {
		a.HP -= amount
		return false, false
	}
	a.HorseHP -= amount
	if a.HorseHP <= 0 {
		a.HorseHP, a.Mounted = 0, false
		return true, true
	}
	return true, false
}
