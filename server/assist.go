package main

import (
	"sort"

	"ryoiki/combat"
	"ryoiki/war"
)

// Assists (mass-war round 16). A player kill credits as an assist every
// other player of the killer's side (the victim's enemies) who, within the
// last assistWindowMs before the death,
//   - dealt the victim damage (a direct hit or a DoT tick, Amount > 0), or
//   - applied or renewed a control status on it (assistStatuses).
//
// The killer (the kill credit, combat.Actor.LastAttacker) is never also an
// assister. A kill with no credit (0) still credits its assisters. Allies,
// neutral actors (a cage pillar), towers and other non-player sources never
// assist. The victim's record is cleared at its death, so contributions on
// one life never count for the next.
//
// The kill message carries the assisters (killMsg.Ast); the per-player count
// (entity.assists, result stats "assists") moves only while the war is
// Active, like the kills.

// assistWindowMs is how far back a contribution counts for an assist.
const assistWindowMs = 10000

// assistStatuses are the control statuses whose application counts as an
// assist: the movement and action locks, the frostbinder's chill, and the
// mark that makes the victim take more damage.
var assistStatuses = map[string]bool{
	"snare": true, "chill": true, "stun": true, "knockdown": true,
	"slow": true, "mark": true, "disarm": true,
}

// noteAssist records an event that may later earn an assist: a damaging
// hit or a control status by a player on a player of the other side.
func (g *Game) noteAssist(ev *combat.Event, now int64) {
	switch ev.Kind {
	case combat.EvHit:
		if ev.Amount <= 0 {
			return
		}
	case combat.EvStatusOn:
		if !assistStatuses[ev.Status] {
			return
		}
	default:
		return
	}
	if ev.Src == ev.Dst {
		return
	}
	src, dst := g.ents[ev.Src], g.ents[ev.Dst]
	if src == nil || dst == nil || !src.isPlayer() || !dst.isPlayer() || src.actor.Team == dst.actor.Team {
		return
	}
	if dst.touch == nil {
		dst.touch = map[uint32]int64{}
	}
	dst.touch[ev.Src] = now
}

// takeAssists returns the assisters of victim's death at now (ascending
// id), killer excluded, and clears the victim's record.
func (g *Game) takeAssists(victim *entity, killer uint32, now int64) []uint32 {
	var out []uint32
	for id, at := range victim.touch {
		if id == killer || now-at > assistWindowMs {
			continue
		}
		e := g.ents[id]
		if e == nil || !e.isPlayer() || e.actor.Team == victim.actor.Team {
			continue
		}
		out = append(out, id)
	}
	clear(victim.touch)
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

// creditAssists adds one assist to each assister while the war is Active.
func (g *Game) creditAssists(ids []uint32) {
	if g.lobby.war == nil || g.lobby.war.Phase != war.Active {
		return
	}
	for _, id := range ids {
		if e := g.ents[id]; e != nil {
			e.assists++
		}
	}
}
