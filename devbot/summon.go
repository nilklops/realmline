package devbot

import (
	"math"

	"ryoiki/data"
	"ryoiki/sim"
)

// Summons (spec §5.6): who builds the summon buildings, who summons what
// and when, how a summoned bot fights, and how crystals reach the front
// bots. The amounts are the rules' own (Rules.Summon cost, Rules.Building
// cost); the rest are bot heuristics.
//
//   - Buildings: the team's first builder (builderSlot 1) adds a siege
//     foundry in the front part of the own territory once the side has two
//     completed territory towers, the second (slot 2) a spirit gate inside
//     the base radius (spec §5.6 sets no tower condition for the gate);
//     each only while none of that type stands or is being built (a cap
//     refusal gives the type up for the war).
//   - Summoning, only while the side has no summon (summon_total_cap is 1
//     in war_5): a front bot becomes a siege beast at a completed own
//     siege foundry, or else a war spirit at a completed own spirit gate;
//     a carrier becomes a cavalier in the base when it has seen an enemy
//     summon (its own snapshots) within sightMemory. A carrier that knows
//     an enemy is summoned (player messages) but has not seen it goes to
//     look from the own building nearest to the enemy base. The cost may come from the warehouse (the bot withdraws the
//     rest first).
//   - Summoned: the siege beast walks (FindPathClear) to within siegeStandM
//     of the nearest completed enemy building and fires the cannon at it,
//     stomping when two enemy players are close; the war spirit goes to the
//     front, channels dark_aura with two enemies within 6 m and otherwise
//     uses sickle and ice_chain; the cavalier hunts the visible enemy
//     summon with its lances. Under 30 % HP any summon unsummons.
//   - Crystals: carriers, and builders with nothing left to build, hand
//     crystals to a front ally near them (giveM) until it got the dearest
//     summon's cost since its last summon or death (the bot cannot see
//     another player's crystals; it counts what it handed over).
const (
	summonRetry      = 45    // ticks before another summon attempt after a refusal
	summonCapRetry   = 600   // after a cap refusal (the side's summon slot is taken)
	summonDefendM    = 8.0   // on the way to summon, fight only enemies this close
	siegeStandM      = 36.0  // a siege beast stops this far (horizontal) from its target, inside the cannon range
	stompNearM       = 3.5   // enemies this close count for the stomp
	auraNearM        = 6.0   // enemies this close count for dark_aura
	lowHPPercent     = 30    // unsummon under this share of the max HP
	cavalierIdleTick = 900   // a cavalier that saw no enemy summon this long unsummons
	giveM            = 40.0  // a giver walks to a front ally this close
	sightMemory      = 1800  // ticks a sighting of an enemy summon counts
	siegeArmyM       = 150.0 // a siege beast in an army shells buildings this close to the army's line
	siegeBackM       = 14.0  // and waits this far behind the line
)

// formChanged: the own body changed (summoned or back on foot).
func (br *brain) formChanged() {
	br.nav.reset()
	br.channel = false
	br.noTargetAt = br.ticks
}

// --- buildings ---------------------------------------------------------------

// nextBuild is the building type a builder works on now ("" = none): its
// summon building when due, else territory towers until the cap.
func (br *brain) nextBuild() string {
	if t := br.summonBuilding(); t != "" && !br.giveUp[t] && !br.teamHas(t, false) && (t == "spirit_gate" || br.towersDone() >= 2) {
		return t
	}
	if !br.capped && br.towerCost > 0 {
		return "territory_tower"
	}
	return ""
}

// summonBuilding is the summon building this builder is in charge of: the
// first builder of a team the siege foundry, the second the spirit gate.
func (br *brain) summonBuilding() string {
	switch builderSlot(br.b.cfg.Index, br.b.rules.Mode.PlayersPerTeam) {
	case 1:
		return "siege_foundry"
	case 2:
		return "spirit_gate"
	}
	return ""
}

// towersDone counts the own side's completed territory towers.
func (br *brain) towersDone() int {
	n := 0
	for _, x := range br.b.blds {
		if x.Team == br.b.team && x.Type == "territory_tower" && x.Done {
			n++
		}
	}
	return n
}

// teamHas reports an own building of type typ (completed only with done).
func (br *brain) teamHas(typ string, done bool) bool { return br.ownBuilding(typ, done) != nil }

func (br *brain) ownBuilding(typ string, done bool) *building {
	for i := range br.b.blds {
		x := &br.b.blds[i]
		if x.Team == br.b.team && x.Type == typ && (x.Done || !done) {
			return x
		}
	}
	return nil
}

// --- deciding to summon --------------------------------------------------------

// sideSummoned: the own side has a summon (this bot, an ally in sight or
// known from the player messages while out of sight, or a summon request
// of this bot still unanswered).
func (br *brain) sideSummoned() bool {
	b := br.b
	if b.summon != "" || br.sumReq != "" {
		return true
	}
	for _, e := range b.ents {
		if e.team == b.team && (e.kind == KindSummon || e.summon != "") && e.state != StateDead {
			return true
		}
	}
	for _, p := range b.players {
		if p.team == b.team && p.summon != "" {
			return true
		}
	}
	return false
}

// sideFull: the side has as many summons as the bots allow it
// (summonLimit; one: sideSummoned, the rule before M9).
func (br *brain) sideFull() bool {
	if n := br.summonLimit(); n > 1 {
		return br.sideSummons() >= n
	}
	return br.sideSummoned()
}

// sideSummons counts the own side's summons as sideSummoned sees them (at
// most one per player: this bot and its pending request, the allies by the
// player messages, visible summoned allies without one). The allies' part
// is counted once per brain tick (players and ents change only between
// ticks; brain.sideN).
func (br *brain) sideSummons() int {
	b := br.b
	n := 0
	if b.summon != "" || br.sumReq != "" {
		n++
	}
	if br.sideNAt == br.ticks && br.inTick {
		return n + br.sideN
	}
	m := b.playerSummons()
	for _, e := range b.allies() {
		if e.kind != KindSummon && e.summon == "" {
			continue
		}
		if _, known := b.players[e.id]; !known {
			m++
		}
	}
	if br.inTick {
		br.sideN, br.sideNAt = m, br.ticks
	}
	return n + m
}

// summonLimit is how many summons the bots let their side have at once:
// one (the earlier rule; war_5's summon_total_cap) up to smallTeam players a
// team, one more per 15 players above it (an army's siege beasts and war
// spirits), never over the mode's summon_total_cap.
func (br *brain) summonLimit() int {
	r := br.b.rules
	n := 1
	if r.Mode.PlayersPerTeam > smallTeam {
		n = 1 + r.Mode.PlayersPerTeam/15
	}
	if r.Mode.SummonTotalCap > 0 {
		n = min(n, r.Mode.SummonTotalCap)
	}
	return n
}

// affords: the bot holds the summon's cost, or can make it up from the warehouse.
func (br *brain) affords(id string) bool {
	st, ok := br.b.rules.Summon(id)
	return ok && br.b.held+br.b.warehouse >= st.Cost
}

// frontSummon is the summon a front bot should become now ("" = none).
func (br *brain) frontSummon() string {
	if br.sumWait > 0 || br.sideFull() {
		return ""
	}
	if br.ord.ok && !br.ord.summon {
		return "" // in an army only the designated summoners leave for it (army.go)
	}
	switch {
	case br.teamHas("siege_foundry", true):
		if br.affords("siege_beast") {
			return "siege_beast"
		}
	case br.teamHas("spirit_gate", true):
		if br.affords("war_spirit") {
			return "war_spirit"
		}
	}
	return ""
}

// carrierSummon: a carrier should become a cavalier now (an enemy summon
// seen lately and still summoned).
func (br *brain) carrierSummon() bool {
	return br.sumWait == 0 && !br.sideFull() && br.ticks-br.enemySeenAt < sightMemory && br.enemyKnown() && br.affords("cavalier")
}

// enemyKnown: an enemy player is summoned (player messages, seen or not).
func (br *brain) enemyKnown() bool {
	for _, p := range br.b.players {
		if p.team != br.b.team && p.summon != "" {
			return true
		}
	}
	return false
}

// scoutEnemySummon walks a carrier that could afford a cavalier, while an
// enemy is summoned out of its sight, to the own building nearest to the
// enemy base (where a siege beast comes to shell), until it sees the summon.
func (br *brain) scoutEnemySummon(in *sim.InputRec) bool {
	b := br.b
	if br.sumWait > 0 || br.sideSummoned() || !br.enemyKnown() || br.ticks-br.enemySeenAt < sightMemory || !br.affords("cavalier") {
		return false
	}
	eb := b.bases[1-b.team]
	goal, best := b.bases[b.team], math.Inf(1)
	for _, x := range b.blds {
		if x.Team == b.team && x.Done {
			if d := math.Hypot(x.X-eb[0], x.Z-eb[1]); d < best {
				goal, best = [2]float64{x.X, x.Z}, d
			}
		}
	}
	br.walkTo(goal, 8, in)
	return true
}

// enemySummon is the nearest visible living enemy summon, or nil: the
// first summon of enemies() (nearest first, ties by id), found without
// sorting every enemy.
func (br *brain) enemySummon() *entity {
	for _, e := range br.b.enemies() { // nearest first, ties by id
		if e.kind == KindSummon || e.summon != "" {
			return e
		}
	}
	return nil
}

// goSummon works toward summoning id: the missing crystals from the
// warehouse, then to the facility (base: inside base_radius_m; building:
// within summon_facility_range_m of its box) and the summon request. false
// if it cannot (no completed facility, not enough crystals).
func (br *brain) goSummon(id string, in *sim.InputRec) bool {
	b := br.b
	st, ok := b.rules.Summon(id)
	if !ok {
		return false
	}
	if b.held < st.Cost {
		need := st.Cost - b.held
		if b.warehouse < need {
			return false
		}
		if br.atWarehouse(in) && br.whReq == "" {
			br.whReq = b.nextReq("wh")
			br.reqWait = reqTimeout
			b.send(map[string]any{"t": "warehouse", "req": br.whReq, "n": min(need, b.m.Config.WarehouseTransferMax), "deposit": false})
		}
		return true
	}
	var goal [2]float64
	var arrive float64
	if st.Building == "base" {
		goal, arrive = b.bases[b.team], b.rules.Mode.BaseRadiusM-4
	} else {
		f := br.ownBuilding(st.Building, true)
		if f == nil {
			return false
		}
		fp := b.m.Tuning.Footprints[f.Type]
		// the box is at least min(fp)/2 from its centre on every side
		goal, arrive = [2]float64{f.X, f.Z}, math.Min(fp[0], fp[1])/2+b.m.Tuning.SummonFacilityRangeM-1
	}
	if !br.walkTo(goal, arrive, in) {
		return true
	}
	if br.sumReq == "" && b.onGround && b.state == StateIdle {
		br.sumReq = b.nextReq("summon")
		br.reqWait = reqTimeout
		b.send(map[string]any{"t": "summon", "req": br.sumReq, "id": id})
	}
	return true
}

// --- summoned --------------------------------------------------------------

// summoned is the tick of a summoned bot.
func (br *brain) summoned(in *sim.InputRec) bool {
	b := br.b
	idle := false
	if b.summon == "cavalier" {
		if br.enemySummon() != nil {
			br.noTargetAt = br.ticks
		}
		idle = br.ticks-br.noTargetAt > cavalierIdleTick
	}
	if b.hp*100 < b.maxHP*lowHPPercent || idle {
		if br.sumReq == "" && br.sumWait == 0 && (b.state == StateIdle || b.state == StateJump) {
			br.sumReq = b.nextReq("unsummon")
			br.reqWait = reqTimeout
			b.send(map[string]any{"t": "unsummon", "req": br.sumReq})
		}
		return false
	}
	switch b.summon {
	case "siege_beast":
		return br.siege(in)
	case "war_spirit":
		return br.spirit(in)
	default:
		return br.cavalier(in)
	}
}

// nearCount counts visible living enemy players within r metres
// (horizontal); with infantry only those on foot.
func (br *brain) nearCount(r float64, infantry bool) int {
	n := 0
	for _, e := range br.b.enemies() {
		if br.b.dist(e.x, e.z) > r {
			break
		}
		if !infantry || (e.kind == KindInfantry && e.summon == "") {
			n++
		}
	}
	return n
}

func geometry(g string) func(*data.Skill) bool {
	return func(sk *data.Skill) bool { return sk.Geometry == g }
}

// siege: stomp when crowded, else close in on the nearest completed enemy
// building and fire the cannon (the arc skill) at it from siegeStandM.
func (br *brain) siege(in *sim.InputRec) bool {
	b := br.b
	if br.nearCount(stompNearM, true) >= 2 {
		if e := br.threat(stompNearM); e != nil {
			if _, sk := br.pickSkill(b.dist(e.x, e.z), geometry("circle")); sk != nil {
				return br.fightWith(e, in, geometry("circle"))
			}
		}
	}
	var tgt *building
	best := math.Inf(1)
	for i := range b.blds {
		x := &b.blds[i]
		if x.Team == b.team || x.Team > 1 || !x.Done {
			continue
		}
		if br.ord.ok && math.Hypot(x.X-br.ord.front[0], x.Z-br.ord.front[1]) > siegeArmyM {
			continue // with an army: only what is near the army's line
		}
		if d := b.dist(x.X, x.Z); d < best {
			tgt, best = x, d
		}
	}
	if tgt == nil || br.ord.ok && br.ord.retreat {
		if br.ord.ok {
			br.armyHold(siegeBackM, in)
			return false
		}
		br.advance(in)
		return false
	}
	if best > siegeStandM && !br.walkTo([2]float64{tgt.X, tgt.Z}, siegeStandM, in) {
		return false
	}
	in.Yaw = yawTo(tgt.X-b.pos[0], tgt.Z-b.pos[2])
	in.GX, in.GZ = float32(tgt.X), float32(tgt.Z)
	slot, sk := br.pickSkill(best, geometry("arc"))
	if sk == nil || !br.canPress() {
		return false
	}
	in.Slot = uint8(slot)
	return true
}

// spirit: to the front; dark_aura (the channel skill) with two enemies
// close and no channel running, the other skills otherwise.
func (br *brain) spirit(in *sim.InputRec) bool {
	b := br.b
	if br.nearCount(auraNearM, false) >= 2 && !br.channel && br.canPress() {
		for i, id := range b.loadoutNow() {
			if sk := b.skillDef(id); sk != nil && sk.ChannelTickMs > 0 && sk.PwCost <= b.pw {
				in.Slot = uint8(i)
				return true
			}
		}
	}
	if e := br.threat(engageM); e != nil && !(br.ord.ok && br.ord.retreat) {
		return br.fightWith(e, in, func(sk *data.Skill) bool { return sk.ChannelTickMs == 0 })
	}
	if br.ord.ok {
		br.armyHold(4, in)
		return false
	}
	br.advance(in)
	return false
}

// cavalier: hunt the nearest visible enemy summon, or go where one was
// last seen; without one, fight what is near or go to the front.
func (br *brain) cavalier(in *sim.InputRec) bool {
	if e := br.enemySummon(); e != nil {
		return br.fight(e, in)
	}
	if br.ticks-br.enemySeenAt < sightMemory && br.enemyKnown() && br.b.dist(br.enemySeenPos[0], br.enemySeenPos[1]) > 6 {
		br.walkTo(br.enemySeenPos, 6, in) // where it was last seen
		return false
	}
	if e := br.threat(engageM); e != nil {
		return br.fight(e, in)
	}
	if br.ord.ok {
		br.armyHold(8, in)
		return false
	}
	br.advance(in)
	return false
}

// --- crystals for the front --------------------------------------------------

// giveTarget is what a front bot should hold for the dearest summon it may
// become.
func (br *brain) giveTarget() int {
	n := 0
	for _, id := range []string{"siege_beast", "war_spirit"} {
		if st, ok := br.b.rules.Summon(id); ok {
			n = max(n, st.Cost)
		}
	}
	return n
}

// giveFront walks to a front ally within giveM that was handed less than
// giveTarget and offers it crystals; false if there is none (or nothing
// to give).
func (br *brain) giveFront(in *sim.InputRec) bool {
	b := br.b
	if b.held < tradeN || br.tradeWait > 0 {
		return false
	}
	target := br.giveTarget()
	var f *entity
	best := giveM
	for _, e := range b.ents {
		if e.team != b.team || e.kind != KindInfantry || e.summon != "" || e.state == StateDead || br.given[e.id] >= target {
			continue
		}
		if i, ok := IndexOfName(e.name); !ok || RoleIn(i, b.rules.Mode.PlayersPerTeam) != RoleFront {
			continue
		}
		if d := b.dist(e.x, e.z); d < best {
			f, best = e, d
		}
	}
	if f == nil {
		return false
	}
	dy := f.y - b.pos[1]
	if math.Sqrt(best*best+dy*dy) <= float64(b.m.Config.TradeRangeM)-0.5 {
		n := min(b.held, target-br.given[f.id])
		br.given[f.id] += n
		br.tradeWait = tradeGap
		br.giveReq, br.giveTo, br.giveN = b.nextReq("trade"), f.id, n
		b.send(map[string]any{"t": "trade", "req": br.giveReq, "to": f.id, "n": n})
		in.Yaw = yawTo(f.x-b.pos[0], f.z-b.pos[2])
		return true
	}
	br.walkTo([2]float64{f.x, f.z}, float64(b.m.Config.TradeRangeM)-1.5, in)
	return true
}
