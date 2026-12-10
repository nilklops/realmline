package main

import (
	"math"

	"ryoiki/combat"
)

// Team radar (P2c). A team's radar is a set of circles (horizontal
// distance): master infantry_radar_radius_m around each living, online
// player of the team (summoned too), radar_radius_blocks × block length
// around each of its completed buildings that has one, and tuning
// base_radar_radius_blocks × block length around its base. Block length is
// map size / 8. Enemy players (not dummies, not buildings) that are alive,
// not stealthed and inside a circle are sent to the team in `radar`
// messages; inside an infantry circle they are "near", inside building/base
// circles only they are "far".
//
// Cadence: on near_radar_hz ticks a partial list (near entries only); every
// round(hz / radar_far_hz) ticks a full list (near and far) instead.
// Empty lists are sent too: they clear the dots.

type radarCircle struct {
	X, Z, R  float64
	Infantry bool
}

type radarEntryJSON struct {
	ID uint32  `json:"id"`
	X  float64 `json:"x"`
	Z  float64 `json:"z"`
	S  bool    `json:"s,omitempty"` // summoned
	F  bool    `json:"f,omitempty"` // far: only in building/base radar
}

type radarMsg struct {
	T    string           `json:"t"` // "radar"
	Full bool             `json:"full"`
	List []radarEntryJSON `json:"list"`
}

// radarSource reports a living, online player of team: the centre of an
// infantry radar circle.
func radarSource(e *entity, team uint8) bool {
	return e.isPlayer() && e.actor.Team == team && e.online() && !e.actor.Dead
}

// radarCircles is team's radar: infantry circles of its radar sources,
// then its completed buildings with a radar radius and its base (both only
// with a building site, i.e. not in practice).
func (g *Game) radarCircles(team uint8) []radarCircle { return g.radarCirclesInto(team, nil) }

// radarCirclesInto is radarCircles appended to cs[:0].
func (g *Game) radarCirclesInto(team uint8, cs []radarCircle) []radarCircle {
	cs = cs[:0]
	ri := float64(g.m.Config.InfantryRadarRadiusM)
	for _, e := range g.order {
		if radarSource(e, team) {
			cs = append(cs, radarCircle{X: e.actor.X, Z: e.actor.Z, R: ri, Infantry: true})
		}
	}
	if g.site == nil {
		return cs
	}
	block := g.mp.Size / 8
	for _, b := range g.site.BuildingsView() {
		if !b.Done || b.Team != int(team) {
			continue
		}
		def := g.m.Buildings[b.Type]
		if def == nil || def.RadarRadiusBlk <= 0 {
			continue
		}
		cs = append(cs, radarCircle{X: b.X, Z: b.Z, R: def.RadarRadiusBlk * block})
	}
	if r := g.m.Tuning.BaseRadarRadiusBlocks * block; r > 0 && int(team) < len(g.mp.Bases) {
		base := g.mp.Bases[team]
		cs = append(cs, radarCircle{X: base.X, Z: base.Z, R: r})
	}
	return cs
}

// inRadar reports whether (x, z) is inside one of cs (horizontal distance
// ≤ R) and whether it is inside an infantry circle (near).
func inRadar(cs []radarCircle, x, z float64) (in, near bool) {
	for _, c := range cs {
		dx, dz := x-c.X, z-c.Z
		if dx*dx+dz*dz <= c.R*c.R {
			in = true
			if c.Infantry {
				return true, true
			}
		}
	}
	return in, false
}

// observed reports whether team sees (x, z): within tuning enemy_visible_m
// of one of its radar sources, or inside its radar cs.
func (g *Game) observed(team uint8, cs []radarCircle, x, z float64) bool {
	vis2 := g.m.Tuning.EnemyVisibleM * g.m.Tuning.EnemyVisibleM
	for _, e := range g.order {
		if !radarSource(e, team) {
			continue
		}
		if dx, dz := x-e.actor.X, z-e.actor.Z; dx*dx+dz*dz <= vis2 {
			return true
		}
	}
	in, _ := inRadar(cs, x, z)
	return in
}

// teamSight is a team's radar and radar sources at one moment, for many
// observed queries (observed without a pass over every entity per query).
type teamSight struct {
	cs   []radarCircle
	src  [][2]float64 // the radar sources' positions
	vis2 float64
}

// sightOf fills s (its slices reused) with team's sight now and returns it.
func (g *Game) sightOf(team uint8, s *teamSight) *teamSight {
	s.cs = g.radarCirclesInto(team, s.cs)
	s.src = s.src[:0]
	for _, e := range g.order {
		if radarSource(e, team) {
			s.src = append(s.src, [2]float64{e.actor.X, e.actor.Z})
		}
	}
	s.vis2 = g.m.Tuning.EnemyVisibleM * g.m.Tuning.EnemyVisibleM
	return s
}

// observed is Game.observed on the sight.
func (s *teamSight) observed(x, z float64) bool {
	for _, p := range s.src {
		if dx, dz := x-p[0], z-p[1]; dx*dx+dz*dz <= s.vis2 {
			return true
		}
	}
	in, _ := inRadar(s.cs, x, z)
	return in
}

// radarFarEvery is the full-list period in ticks: round(hz / radar_far_hz).
func radarFarEvery(g *Game) int64 {
	if f := g.m.Config.RadarFarHz; f > 0 {
		return max(int64(math.Round(float64(g.hz)/f)), 1)
	}
	return math.MaxInt64
}

func round1(v float64) float64 { return math.Round(v*10) / 10 }

// sendRadar sends each team's radar list to its online members on radar
// ticks (see the top of this file). The list is built once per team and
// encoded at most once per team and format (JSON, binary: wirebin.go).
func (g *Game) sendRadar() {
	full := g.tick%radarFarEvery(g) == 0
	if !full && !due(g.tick, int64(g.m.Config.NearRadarHz), g.hz) {
		return
	}
	for team := uint8(0); team < 2; team++ {
		has := false
		for _, e := range g.order {
			if e.isPlayer() && e.actor.Team == team && e.online() {
				has = true
				break
			}
		}
		if !has {
			continue
		}
		g.radarCS = g.radarCirclesInto(team, g.radarCS)
		cs := g.radarCS
		m := radarMsg{T: "radar", Full: full, List: g.radarList[:0]}
		for _, o := range g.order {
			a := o.actor
			if !o.isPlayer() || a.Team == team || a.Dead || a.Status("stealth", g.nowMs) != nil {
				continue
			}
			in, near := inRadar(cs, a.X, a.Z)
			if !in || (!near && !full) {
				continue
			}
			m.List = append(m.List, radarEntryJSON{
				ID: o.id, X: round1(a.X), Z: round1(a.Z),
				S: a.Kind == combat.KindSummon, F: !near,
			})
		}
		if m.List == nil {
			m.List = []radarEntryJSON{}
		}
		g.radarList = m.List
		var js, bin []byte // marshalled once per team and format
		jsOf := func() []byte {
			if js == nil {
				js = mustJSON(m)
			}
			return js
		}
		binOf := func() []byte {
			if bin == nil {
				bin = encodeRadarBin(m.Full, m.List)
			}
			return bin
		}
		for _, e := range g.order {
			if e.isPlayer() && e.actor.Team == team && e.online() {
				g.sendPayload(e, radarPayload(e.c, jsOf, binOf))
			}
		}
	}
}
