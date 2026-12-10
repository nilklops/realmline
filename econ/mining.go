package econ

// MineResult is what one MineTick did for one player.
type MineResult struct {
	Mined    bool  // a crystal moved from the node to the player this tick
	HealHP   int   // natural regen due this tick (server adds it to combat HP, capped at max)
	Reason   error // nil while mining progresses; otherwise why no progress (ErrSelfCap still heals)
	MineMs   int   // progress after this tick
	NeedMs   int   // Rules.MiningMs(Held) before this tick (-1 = cannot mine)
	Held     int   // player's crystals after this tick
	NodeLeft int   // node reserve after this tick
}

// MineTick advances one player's mining session at node for the tick at
// nowMs. The server calls it once per tick for every crouching player near a
// node, in its deterministic player order; the first player processed takes
// the last crystal of a node.
//
// A session progresses only while the player is alive, crouching, not
// moving, within mining_range_m (3D, feet to the node's ground point) of a
// non-empty node, and MineTick was called on the previous tick for the same
// node (a skipped tick counts as standing up). Anything else, and Interrupt
// (an accepted hit), ends the session: progress goes back to 0. A session
// that starts this tick has 0 progress; later ticks add the elapsed ms.
//
// Progress reaching Rules.MiningMs(Held) moves one crystal (the surplus
// carries over). At or over self_mine_cap the player cannot mine
// (Reason = ErrSelfCap) but the session still runs for natural regen:
// heal_tick_hp every heal_tick_ms of session time (GDD §4.1: regen does not
// use crystals and stops with mining once the node is depleted).
func (l *Ledger) MineTick(nowMs int64, p *Player, node string) MineResult {
	n := l.nodes[node]
	var reason error
	switch {
	case !p.Alive:
		reason = ErrDead
	case !p.Crouch:
		reason = ErrStanding
	case p.Moving:
		reason = ErrMoving
	case n == nil:
		reason = ErrNoNode
	case dist(p.X, p.Y, p.Z, n.X, n.Y, n.Z) > float64(l.cfg.MiningRangeM):
		reason = ErrRange
	case n.Reserve <= 0:
		reason = ErrDepleted
	}
	res := MineResult{Held: p.Held, NodeLeft: l.NodeLeft(node), NeedMs: l.r.MiningMs(p.Held)}
	if reason != nil {
		l.Interrupt(p)
		res.Reason = reason
		return res
	}
	step := nowMs - p.MineLastMs
	if !p.Mining || p.MineNode != node || step < 0 || step > l.maxStep {
		p.MineMs, p.HealMs, step = 0, 0, 0
	}
	p.Mining, p.MineNode, p.MineLastMs = true, node, nowMs

	p.HealMs += int(step)
	if p.HealMs >= l.cfg.HealTickMS {
		p.HealMs -= l.cfg.HealTickMS
		res.HealHP = l.cfg.HealTickHP
	}

	need := res.NeedMs
	if need < 0 || p.Held >= l.cfg.PersonalCrystalCap {
		p.MineMs = 0
		res.Reason = ErrSelfCap
	} else {
		p.MineMs += int(step)
		if p.MineMs >= need {
			p.MineMs -= need
			n.Reserve--
			p.Held++
			res.Mined = true
		}
	}
	res.MineMs, res.Held, res.NodeLeft = p.MineMs, p.Held, n.Reserve
	return res
}

// Interrupt ends p's mining session (hit, move, stand up, death): mining and
// regen progress return to 0.
func (l *Ledger) Interrupt(p *Player) {
	p.Mining, p.MineNode, p.MineMs, p.HealMs = false, "", 0, 0
}
