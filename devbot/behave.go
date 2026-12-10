package devbot

import (
	"math"

	"ryoiki/sim"
)

// Behaviour measurements (bot-brain round): how much a front bot fidgets.
// Counted in Bot.Tick for a front bot on foot that is alive in Active; the
// numbers are what a watcher sees (the body's motion and facing from the
// snapshots, the target and walking goal the brain chose), not what the
// brain meant.
type BehaveStats struct {
	Ticks int // counted ticks (alive, Active, front role)
	Calm  int // of those, no visible enemy within calmM
	// MoveRev: the body's motion over one half second turned more than
	// 120° from the motion of the half second before (both at least
	// revMinM): back and forth. MoveRevCalm: those while calm.
	MoveRev, MoveRevCalm int
	// YawFlip: the facing turned more than flipDeg one way within flipTicks
	// and then more than flipDeg back within the next flipTicks (calm only:
	// aiming at a moving enemy turns back and forth by design).
	YawFlip int
	// TargetSw: the fight target changed from one enemy to another.
	TargetSw int
	// GoalSw: the walking goal jumped more than goalJumpM to a direction
	// more than 60° off the old one (seen from the bot).
	GoalSw int
	// Fidget: calm ticks the bot pressed walk buttons most of the last
	// fidgetWin ticks yet stayed within fidgetR of one spot.
	Fidget int
	// Stand: calm ticks the bot stood within fidgetR without walking (holding).
	Stand int
	// Unstick: stuck episodes that switched action (nav.go).
	Unstick int
	// RevBy: MoveRevCalm by what the army bot did then (fMode), and
	// RevStrafe those with only sideways walk buttons down
	RevBy     [fmCount]int
	RevStrafe int
	// SlotRev: calm reversals of the place the bot walks to (its band or
	// slot point) between half seconds, each move at least revMinM
	SlotRev int
	// SlotRevSt: SlotRev by the commander's state in the bot's order
	// (gather, advance, engage, fallback, regroup; 5: no order)
	SlotRevSt [6]int
	// TicksSt, CalmSt: counted ticks and calm ticks by the commander's
	// state in the bot's order (as SlotRevSt; bot-pace round)
	TicksSt, CalmSt [6]int
}

const (
	calmM      = 25.0
	revEvery   = 15 // ticks per motion sample
	revMinM    = 0.6
	flipTicks  = 6
	flipDeg    = 25.0
	goalJumpM  = 6.0
	fidgetWin  = 120 // ticks (8 samples)
	fidgetR    = 2.0
	fidgetMove = 0.5 // share of the window with walk buttons down
)

// behave is a bot's measurement state.
type behave struct {
	ring     [fidgetWin / revEvery][2]float64
	ringN    int
	lastDisp [2]float64
	haveDisp bool
	moveRun  int // walk-button ticks in the current window
	moveWin  [fidgetWin / revEvery]int
	yawAt    float32
	yawD     float64 // the facing turn of the last flipTicks window
	yawK     int
	lastTgt  uint32
	lastGoal [2]float64
	haveGoal bool
	slotAt   [2]float64
	slotD    [2]float64
	haveSlot bool
}

// noteBehave counts one tick (Bot.Tick, after the brain).
func (b *Bot) noteBehave(in sim.InputRec) {
	br := &b.br
	if !b.haveSelf || b.dead() || b.phase != "active" || b.stats.Role != RoleFront || b.summon != "" {
		br.bh = behave{}
		return
	}
	s, h := &b.stats.Behave, &br.bh
	s.Ticks++
	calm := true
	if es := b.enemies(); len(es) > 0 && b.dist(es[0].x, es[0].z) <= calmM {
		calm = false
	}
	stK := 5
	if br.ord.ok {
		stK = int(br.ord.st)
	}
	s.TicksSt[stK]++
	if calm {
		s.Calm++
		s.CalmSt[stK]++
	}
	const move = sim.BtnFwd | sim.BtnBack | sim.BtnLeft | sim.BtnRight
	if in.Buttons&move != 0 {
		h.moveRun++
	}
	// targets and goals
	if br.target != 0 && h.lastTgt != 0 && br.target != h.lastTgt {
		s.TargetSw++
	}
	if br.target != 0 {
		h.lastTgt = br.target
	}
	if br.haveGoal {
		if h.haveGoal && math.Hypot(br.goal[0]-h.lastGoal[0], br.goal[1]-h.lastGoal[1]) > goalJumpM {
			a := math.Atan2(h.lastGoal[1]-b.pos[2], h.lastGoal[0]-b.pos[0])
			c := math.Atan2(br.goal[1]-b.pos[2], br.goal[0]-b.pos[0])
			if math.Abs(angDiff(a, c)) > math.Pi/3 {
				s.GoalSw++
			}
		}
		h.lastGoal, h.haveGoal = br.goal, true
	}
	// facing flips (calm)
	h.yawD += angDiff32(h.yawAt, in.Yaw)
	h.yawAt = in.Yaw
	if h.yawK++; h.yawK >= flipTicks {
		h.yawK = 0
		if calm && math.Abs(h.yawD) > flipDeg*math.Pi/180 && math.Abs(br.bhPrevYawD) > flipDeg*math.Pi/180 && (h.yawD > 0) != (br.bhPrevYawD > 0) {
			s.YawFlip++
		}
		br.bhPrevYawD, h.yawD = h.yawD, 0
	}
	// motion samples
	if s.Ticks%revEvery != 0 {
		return
	}
	if br.haveFront {
		sp := br.bandPoint(br.depth)
		if h.haveSlot {
			d := [2]float64{sp[0] - h.slotAt[0], sp[1] - h.slotAt[1]}
			if l := math.Hypot(d[0], d[1]); l >= revMinM {
				if calm && h.slotD != ([2]float64{}) && h.slotD[0]*d[0]+h.slotD[1]*d[1] < -0.5*l*math.Hypot(h.slotD[0], h.slotD[1]) {
					s.SlotRev++
					if br.ord.ok {
						s.SlotRevSt[br.ord.st]++
					} else {
						s.SlotRevSt[5]++
					}
				}
				h.slotD = d
			}
		}
		h.slotAt, h.haveSlot = sp, true
	}
	k := len(h.ring)
	p := [2]float64{b.pos[0], b.pos[2]}
	if h.ringN > 0 {
		prev := h.ring[(h.ringN-1)%k]
		d := [2]float64{p[0] - prev[0], p[1] - prev[1]}
		if l := math.Hypot(d[0], d[1]); l >= revMinM {
			if h.haveDisp {
				dp := h.lastDisp[0]*d[0] + h.lastDisp[1]*d[1]
				if dp < math.Cos(2*math.Pi/3)*l*math.Hypot(h.lastDisp[0], h.lastDisp[1]) {
					s.MoveRev++
					if calm {
						s.MoveRevCalm++
						s.RevBy[br.fmode]++
						if in.Buttons&(sim.BtnFwd|sim.BtnBack) == 0 && in.Buttons&(sim.BtnLeft|sim.BtnRight) != 0 {
							s.RevStrafe++
						}
					}
				}
			}
			h.lastDisp, h.haveDisp = d, true
		}
	}
	h.ring[h.ringN%k] = p
	h.moveWin[h.ringN%k] = h.moveRun
	h.moveRun = 0
	h.ringN++
	if h.ringN < k || !calm {
		return
	}
	var cx, cz float64
	mv := 0
	for i := range h.ring {
		cx, cz = cx+h.ring[i][0], cz+h.ring[i][1]
		mv += h.moveWin[i]
	}
	cx, cz = cx/float64(k), cz/float64(k)
	r := 0.0
	for i := range h.ring {
		r = math.Max(r, math.Hypot(h.ring[i][0]-cx, h.ring[i][1]-cz))
	}
	if r < fidgetR {
		if float64(mv) >= fidgetMove*fidgetWin {
			s.Fidget += revEvery
		} else {
			s.Stand += revEvery
		}
	}
}

// angDiff32 is the signed turn from a to c.
// angDiff is a-b wrapped to [-π, π).
func angDiff(a, b float64) float64 {
	return math.Mod(a-b+3*math.Pi, 2*math.Pi) - math.Pi
}

func angDiff32(a, c float32) float64 {
	d := math.Mod(float64(c-a), 2*math.Pi)
	if d > math.Pi {
		d -= 2 * math.Pi
	} else if d < -math.Pi {
		d += 2 * math.Pi
	}
	return d
}
