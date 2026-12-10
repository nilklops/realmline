package combat

// State is an actor's combat state (GDD §5.3). Walking/moving is Idle here:
// movement belongs to package sim; Crouch is a flag on Actor, not a state.
type State uint8

const (
	Idle     State = iota
	Startup        // wind-up: Pw already spent; hitstun/stun cancels without refund
	Active         // hit events are scheduled
	Recovery       // after the last Active window
	Step           // dodge; i-frames come from Actor.StepMs
	Jump           // no i-frames in PvP
	Hitstun        // normal flinch (config normal_hitstun_ms)
	Stun           // hard CC
	Down           // knocked down: invulnerable to direct attacks
	Dead
	Unsummon // summon's unsummon wind-up (config summon_cancel_ms): rooted, not ended by stun/knockdown
)

var stateNames = [...]string{"Idle", "Startup", "Active", "Recovery", "Step", "Jump", "Hitstun", "Stun", "Down", "Dead", "Unsummon"}

func (s State) String() string {
	if int(s) < len(stateNames) {
		return stateNames[s]
	}
	return "State(?)"
}

// Attacking reports Startup/Active/Recovery: Pw regen ticks are skipped then.
func (s State) Attacking() bool { return s == Startup || s == Active || s == Recovery }

// timed reports states that end on their own at StateUntilMs.
func (s State) timed() bool { return s != Idle && s != Jump && s != Dead }

// incapacitated reports forced states that cancel a cast's unfired hits.
func (s State) incapacitated() bool { return s == Hitstun || s == Stun || s == Down || s == Dead }
