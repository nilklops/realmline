package main

import (
	"fmt"

	"ryoiki/build"
	"ryoiki/combat"
	"ryoiki/war"
)

// Changing style at the home base during a war (base-camp: 「職業を変える」).
// Before the start (Queue, Preparation) a loadout request is applied as
// ever (lobby.go applyLoadouts). While the war is Active the same request
// is a restyle, refused with error{code:"restyle"} unless the player
//
//   - is a player on foot (not in summon form) and alive,
//   - is not riding its horse,
//   - stands where its team's warehouse is in reach (econ.Ledger.AtWarehouse:
//     warehouse_range_m of the base point or of the warehouse building),
//   - has dealt or taken no enemy damage for restyle_peace_ms (entity.combatMs:
//     direct hits, DoT ticks and tower shots, on players and buildings),
//   - and has not changed style in the last restyle_cooldown_ms.
//
// The loadout is validated like a join (crafted weapons included). Accepted:
// any cast or channel is cancelled, every status removed (SetForm), mining
// stops, HP and Pw are full for the new style, and the player gets
// loadout{style,skills} and everyone the player message (team composition).
// The rules hold for every client (bots included): only the server decides.

// restyleRefusal is the reason e may not change style now ("" = it may).
func (g *Game) restyleRefusal(e *entity, now int64) string {
	t := &g.m.Tuning
	switch {
	case !e.isPlayer() || e.summon != nil || e.actor.Kind != combat.KindInfantry:
		return "召喚中は職業を変えられません"
	case e.actor.Dead:
		return "倒れている間は職業を変えられません"
	case e.body.Mounted:
		return "馬から降りてから変えてください"
	case g.ledger == nil || !g.ledger.AtWarehouse(int(e.actor.Team), float64(e.body.X), float64(e.body.Y), float64(e.body.Z)):
		return "職業は自軍の本拠地（倉庫のそば）でだけ変えられます"
	case e.combatMs > 0 && now-e.combatMs < t.RestylePeaceMs:
		return fmt.Sprintf("戦闘中は変えられません（あと %d 秒）", (t.RestylePeaceMs-(now-e.combatMs)+999)/1000)
	case now < e.restyleReadyMs:
		return fmt.Sprintf("続けては変えられません（あと %d 秒）", (e.restyleReadyMs-now+999)/1000)
	}
	return ""
}

// restyle applies an Active-war loadout request of e (see above).
func (g *Game) restyle(e *entity, r loadoutReq, now int64) {
	if why := g.restyleRefusal(e, now); why != "" {
		g.send(e, errorMsg{T: "error", Code: "restyle", Msg: why})
		return
	}
	st, lo, err := g.ResolveLoadout(r.style, r.skills, r.c.Weapons)
	if err != nil {
		g.send(e, errorMsg{T: "error", Code: "loadout", Msg: "スタイルかスキルの組み合わせが使えません: " + truncRunes(err.Error(), 120)})
		return
	}
	if e.econ != nil {
		g.ledger.Interrupt(e.econ)
	}
	a := e.actor
	style := g.m.Styles[st]
	hp, pw := g.m.Config.BaseHPInfantry, g.m.Config.BasePW
	if style != nil && style.HP > 0 {
		hp = style.HP
	}
	if style != nil && style.PW > 0 {
		pw = style.PW
	}
	g.eng.SetForm(now, a, combat.Form{Kind: combat.KindInfantry, Style: style, Loadout: lo,
		HP: hp, MaxHP: hp, Pw: pw, MaxPw: pw, HitRadius: a.HitRadius, HitHeight: a.HitHeight, SpeedMul: a.SpeedMul})
	e.style = st
	e.restyleReadyMs = now + g.m.Tuning.RestyleCooldownMs
	g.updateSeat(e)
	g.send(e, loadoutAckMsg{T: "loadout", Style: st, Skills: lo})
	g.broadcastPlayer(e)
}

// warActive: a war is under way (its loadout requests are restyles).
func (g *Game) warActive() bool {
	w := g.lobby.war
	return w != nil && w.Phase == war.Active
}

// noteCombat stamps entity.combatMs on both sides of enemy damage: src
// dealt amount > 0 to dst of another team (a player, a summon, a building).
func (g *Game) noteCombat(src, dst uint32, amount int, now int64) {
	if amount <= 0 || src == dst {
		return
	}
	sa, da := g.eng.Actor(src), g.eng.Actor(dst)
	if sa != nil && da != nil && sa.Team == da.Team {
		return
	}
	if e := g.ents[src]; e != nil {
		e.combatMs = now
	}
	if e := g.ents[dst]; e != nil {
		e.combatMs = now
	}
}

// noteTowerShot: a guard tower's hit on a player counts as combat for it.
func (g *Game) noteTowerShot(ev build.Event, now int64) {
	if !ev.Hit {
		return
	}
	if e := g.ents[ev.Dst]; e != nil && ev.Amount > 0 {
		e.combatMs = now
	}
}
