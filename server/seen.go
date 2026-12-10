package main

import (
	"ryoiki/build"
	"ryoiki/combat"
)

// Per-team memory of enemy buildings (P2c, spec §5.4). Each team
// remembers the last state it observed of every enemy building: id, type,
// position, HP, under construction or done, and when (SeenAtMs). A
// building is observed while it is within tuning enemy_visible_m of one of
// the team's radar sources or inside the team's radar (radar.go observed).
//
// The building list a player gets (warglue.go buildingsMsg) is built from
// the live site and the player's team memory:
//   - own buildings and neutral cage pillars (team combat.TeamNeutral): live,
//     never remembered;
//   - enemy completed buildings: every live one (boxes and territory reveal
//     them anyway), with the remembered HP and SeenAtMs, or MaxHP and no
//     SeenAtMs when the team has never observed it completed;
//   - enemy buildings under construction: only the remembered ones.
//
// Memory updates (observeBuildings, every tick before the list is sent):
//   - observed: overwritten with the live state, SeenAtMs = now;
//   - not observed and completed since it was remembered under
//     construction: dropped (completion shows through boxes; HP falls back
//     to MaxHP without SeenAtMs);
//   - gone from the site: a completed entry is dropped at once (existence
//     of completed buildings follows the truth); one under construction
//     only once the team observes its spot (until then it is a ghost).

// seenBuilding is a team's last observed state of an enemy building, with
// SeenAtMs set.
type seenBuilding struct{ B buildingJSON }

// buildingJSONOf is b's live state on the wire.
func buildingJSONOf(b *build.Building) buildingJSON {
	return buildingJSON{
		ID: b.ID, Type: b.Type, Team: b.Team, HP: b.Actor.HP, MaxHP: b.MaxHP,
		X: b.X, Y: b.Y, Z: b.Z, Rot: b.Rot, Done: b.Done, DoneAtMs: b.DoneAtMs, Owner: b.Owner,
	}
}

// observeBuildings updates both teams' memories from the live site (see
// the top of this file). No-op without a building site.
func (g *Game) observeBuildings() {
	if g.site == nil {
		return
	}
	blds := g.site.BuildingsView()
	for team := uint8(0); team < 2; team++ {
		if g.seen[team] == nil {
			g.seen[team] = map[uint32]*seenBuilding{}
		}
		mem := g.seen[team]
		sight := g.sightOf(team, &g.obsSight)
		for _, b := range blds {
			if b.Team == int(team) || b.Team == int(combat.TeamNeutral) {
				continue // own, or a neutral cage pillar (listed live to everyone)
			}
			if sight.observed(b.X, b.Z) {
				s := mem[b.ID]
				if s == nil {
					s = &seenBuilding{}
					mem[b.ID] = s
				}
				s.B = buildingJSONOf(b)
				s.B.SeenAtMs = g.nowMs
			} else if s := mem[b.ID]; s != nil && !s.B.Done && b.Done {
				delete(mem, b.ID)
			}
		}
		for id, s := range mem {
			if b := g.site.Building(id); b != nil && b.Team != int(team) && b.Team != int(combat.TeamNeutral) {
				continue // live
			}
			if s.B.Done || sight.observed(s.B.X, s.B.Z) {
				delete(mem, id)
			}
		}
	}
}

// resetSeen forgets both teams' memories (a new war).
func (g *Game) resetSeen() {
	g.seen = [2]map[uint32]*seenBuilding{{}, {}}
}
