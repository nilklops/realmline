package devbot

import (
	"math"
	"testing"
)

// A full squad of the 7 styles: the guardian alone in the wall at the
// anchor, the vanguard beside it, the infiltrator behind the other flank,
// the casters casterDepthM back and the ranger rangerDepthM back.
func TestAssignSlotsMixedSquad(t *testing.T) {
	styles := []string{"vanguard", "pyromancer", "frostbinder", "stormcaller", "ranger", "infiltrator", "guardian"}
	got := assignSlots(styles)
	want := map[string]fslot{
		"guardian":    {lineFront, 0, 0},
		"vanguard":    {lineFlank, flankGapM, flankDepthM},
		"infiltrator": {lineSecond, 1, secondDepthM},
		"pyromancer":  {lineBack, -backGapM, casterDepthM},
		"frostbinder": {lineBack, 0, casterDepthM},
		"stormcaller": {lineBack, backGapM, casterDepthM},
		"ranger":      {lineBack, backGapM / 2, rangerDepthM},
	}
	for i, st := range styles {
		w, g := want[st], got[i]
		if g.line != w.line || math.Abs(g.lat-w.lat) > 1e-9 || math.Abs(g.depth-w.depth) > 1e-9 {
			t.Errorf("%s: got %+v, want %+v", st, g, w)
		}
	}
}

// Several guardians make a wall wallGapM apart, centred on the anchor; the
// vanguards flank it on alternate sides outside the wall; casters stand
// 8-15 m behind.
func TestAssignSlotsWall(t *testing.T) {
	styles := []string{"guardian", "guardian", "guardian", "vanguard", "vanguard", "infiltrator", "infiltrator", "pyromancer", "ranger"}
	s := assignSlots(styles)
	var wall []float64
	for i, st := range styles {
		switch st {
		case "guardian":
			if s[i].line != lineFront || s[i].depth != 0 {
				t.Fatalf("guardian %d: %+v", i, s[i])
			}
			wall = append(wall, s[i].lat)
		case "pyromancer", "ranger":
			if s[i].line != lineBack || s[i].depth < 8 || s[i].depth > 15 {
				t.Fatalf("%s: %+v", st, s[i])
			}
		}
	}
	if len(wall) != 3 || math.Abs(wall[0]+wall[2]) > 1e-9 || math.Abs(wall[1]-wall[0]-wallGapM) > 1e-9 || math.Abs(wall[1]) > 1e-9 {
		t.Fatalf("wall %v: want 3 guardians %.1f m apart, centred", wall, wallGapM)
	}
	v1, v2 := s[3], s[4]
	if v1.line != lineFlank || v2.line != lineFlank || v1.lat*v2.lat >= 0 || math.Abs(v1.lat) <= wall[2] || math.Abs(v2.lat) <= wall[2] {
		t.Fatalf("vanguards %+v %+v: want one on each flank outside the wall (half %.1f)", v1, v2, wall[2])
	}
	i1, i2 := s[5], s[6]
	if i1.line != lineSecond || i2.line != lineSecond || i1.lat*i2.lat >= 0 || i1.depth <= v1.depth {
		t.Fatalf("infiltrators %+v %+v: want a second line behind both flanks", i1, i2)
	}
}

// Without a guardian the vanguards form the front line.
func TestAssignSlotsNoGuardian(t *testing.T) {
	s := assignSlots([]string{"vanguard", "vanguard", "stormcaller"})
	if s[0].line != lineFront || s[1].line != lineFront || math.Abs(s[0].lat-s[1].lat) != wallGapM || s[0].depth != 0 {
		t.Fatalf("got %+v", s)
	}
}

// The army is dealt into squads of at most squadMax with the same style
// mix (a war_30 army of 19: 2 squads; war_50's 31: 4), and every member
// gets a slot; orders carry the squad's anchor and the slot.
func TestBuildSquads(t *testing.T) {
	mp := loadWarMap(t, "shoro_15")
	for _, tc := range []struct{ perTeam, squads int }{{30, 2}, {50, 4}} {
		c := testCommander(t, mp, 0, tc.perTeam)
		for _, m := range c.members {
			m.style = StyleOf(int(m.id) - 1)
		}
		c.formation = true
		c.update(1)
		if len(c.squads) != tc.squads {
			t.Fatalf("perTeam %d: %d squads, want %d", tc.perTeam, len(c.squads), tc.squads)
		}
		for k, sq := range c.squads {
			if len(sq.ids) < 6 || len(sq.ids) > squadMax {
				t.Fatalf("perTeam %d squad %d: %d members", tc.perTeam, k, len(sq.ids))
			}
			guards := 0
			for _, id := range sq.ids {
				if c.byID[id].style == "guardian" {
					guards++
				}
			}
			if guards == 0 {
				t.Fatalf("perTeam %d squad %d: no guardian", tc.perTeam, k)
			}
		}
		if len(c.slotOf) != c.armyN {
			t.Fatalf("perTeam %d: %d slots for an army of %d", tc.perTeam, len(c.slotOf), c.armyN)
		}
		// squads stand apart along the line
		if d := dist2D(c.squads[0].anchor, c.squads[1].anchor); d < squadGapMinM-1e-6 {
			t.Fatalf("perTeam %d: squads %.1f m apart", tc.perTeam, d)
		}
		for id := range c.rank {
			o := c.orderFor(c.byID[id])
			s := c.slotOf[id]
			sq := c.squads[c.sqOf[id]]
			if !o.form || o.front != sq.anchor || o.lateral != s.lat || o.depth != s.depth || o.line != s.line {
				t.Fatalf("perTeam %d member %d: order %+v, slot %+v", tc.perTeam, id, o, s)
			}
			if s.line == lineFront && o.leash != wallLeashM {
				t.Fatalf("wall leash %.1f", o.leash)
			}
		}
	}
}

// Engaged, a squad's anchor bends toward the enemies near it, squadStandM
// short of their centroid, within limits, and faces them.
func TestSquadBend(t *testing.T) {
	base, u := [2]float64{0, 0}, [2]float64{1, 0}
	a, f := squadBend(base, u, [2]float64{10, 4}, stanceHold)
	if math.Abs(a[0]-7) > 1e-9 || math.Abs(a[1]-2.4) > 1e-9 || f[0] <= 0 || f[1] <= 0 {
		t.Fatalf("anchor %v face %v", a, f)
	}
	a, _ = squadBend(base, u, [2]float64{50, -40}, stanceHold)
	if a[0] != squadPushM || a[1] != -squadBendM {
		t.Fatalf("clamped anchor %v", a)
	}
}

func ent(id uint32, style string, x, z, yaw float64) *entity {
	return &entity{id: id, style: style, x: x, z: z, yaw: yaw, hp: 100, maxHP: 100}
}

// yawAt is the yaw facing from (x, z) toward (tx, tz).
func yawAt(x, z, tx, tz float64) float64 { return float64(yawTo(tx-x, tz-z)) }

// A guardian braces against an enemy caster or ranger in reach that faces
// it, not against one looking away, one out of reach, or a melee enemy.
func TestBraceThreat(t *testing.T) {
	faceMe := yawAt(20, 0, 0, 0)
	away := yawAt(20, 0, 40, 0)
	cases := []struct {
		name string
		es   []*entity
		want uint32
	}{
		{"caster facing", []*entity{ent(1, "pyromancer", 20, 0, faceMe)}, 1},
		{"ranger facing", []*entity{ent(2, "ranger", 20, 0, faceMe)}, 2},
		{"caster looking away", []*entity{ent(3, "stormcaller", 20, 0, away)}, 0},
		{"out of reach", []*entity{ent(4, "pyromancer", braceM+5, 0, yawAt(braceM+5, 0, 0, 0))}, 0},
		{"melee facing", []*entity{ent(5, "vanguard", 20, 0, faceMe)}, 0},
		{"a summon", []*entity{{id: 6, style: "pyromancer", summon: "cavalier", x: 20, yaw: faceMe}}, 0},
		{"the facing one of two", []*entity{ent(7, "frostbinder", 10, 0, yawAt(10, 0, 10, 20)), ent(8, "ranger", 25, 3, yawAt(25, 3, 0, 0))}, 8},
	}
	for _, c := range cases {
		e := braceThreat(c.es, 0, 0, braceM, braceFaceDeg)
		got := uint32(0)
		if e != nil {
			got = e.id
		}
		if got != c.want {
			t.Errorf("%s: got %d, want %d", c.name, got, c.want)
		}
	}
}

// Flankers charge once an enemy is within chargeM of the squad's front;
// a charging infiltrator dives at the nearest caster or ranger behind the
// enemy line (past the front along the facing), never at melee, nor at a
// caster on its own side of the front.
func TestChargeAndDive(t *testing.T) {
	front, u := [2]float64{0, 0}, [2]float64{1, 0}
	if chargeNow([]*entity{ent(1, "vanguard", chargeM+2, 0, 0)}, front) {
		t.Fatal("charged at an enemy beyond chargeM")
	}
	if !chargeNow([]*entity{ent(1, "vanguard", chargeM-1, 0, 0)}, front) {
		t.Fatal("no charge with an enemy within chargeM")
	}
	es := []*entity{
		ent(1, "guardian", 3, 0, 0),     // the enemy wall
		ent(2, "pyromancer", -6, 2, 0),  // a caster that slipped behind our front: not a dive
		ent(3, "stormcaller", 14, 6, 0), // behind their line
		ent(4, "ranger", 16, -1, 0),     // behind their line, nearer the bot below
		ent(5, "vanguard", 12, 0, 0),    // melee: never
	}
	if e := diveTarget(es, front, u, 4, -3, diveM); e == nil || e.id != 4 {
		t.Fatalf("dive target %v, want the ranger (4)", e)
	}
	if e := diveTarget(es, front, u, 4, -3, 5); e != nil {
		t.Fatalf("dive target %d beyond the dive reach", e.id)
	}
	if e := diveTarget(es[:2], front, u, 0, 0, diveM); e != nil {
		t.Fatalf("dive target %d: no caster behind the enemy line", e.id)
	}
}

// alongPath walks the corner path from its start.
func TestAlongPath(t *testing.T) {
	pts := [][2]float64{{3, 4}, {3, 14}}
	if p := alongPath([2]float64{0, 0}, pts, 2.5); math.Abs(p[0]-1.5) > 1e-9 || math.Abs(p[1]-2) > 1e-9 {
		t.Fatalf("got %v", p)
	}
	if p := alongPath([2]float64{0, 0}, pts, 8); p != [2]float64{3, 7} {
		t.Fatalf("got %v", p)
	}
	if p := alongPath([2]float64{0, 0}, pts, 50); p != [2]float64{3, 14} {
		t.Fatalf("got %v", p)
	}
}

// On a bridge the squads fold into a column on the deck (squadBase): none
// is placed beside it in the gorge, and they keep apart along the deck; on
// open ground the line stays a line.
func TestSquadBaseFoldsOnBridge(t *testing.T) {
	mp := loadWarMap(t, "sakaino_100")
	c := testCommander(t, mp, 0, 100)
	for _, m := range c.members {
		m.style = StyleOf(int(m.id) - 1)
	}
	c.formation = true
	c.update(1)
	w := c.wings[0]
	if len(w.sqs) < 3 {
		t.Fatalf("%d squads in the wing", len(w.sqs))
	}
	// the north bridge's deck: x 310-390, z 553-567, y ~22
	w.anchor, w.u = [2]float64{350, 560}, [2]float64{1, 0}
	var xs [][2]float64
	for _, k := range w.sqs {
		p := w.squadBase(k)
		if p[1] < 553 || p[1] > 567 || c.groundY(p) < 20 {
			t.Fatalf("squad %d at (%.1f,%.1f) y %.1f: off the deck", k, p[0], p[1], c.groundY(p))
		}
		for _, q := range xs {
			if math.Hypot(q[0]-p[0], q[1]-p[1]) < squadGapMinM/2 {
				t.Fatalf("squad %d at (%.1f,%.1f) on another's place (%.1f,%.1f)", k, p[0], p[1], q[0], q[1])
			}
		}
		xs = append(xs, p)
	}
	// open ground in the base's half: the plain line
	w.anchor = [2]float64{300, 350} // the open field
	for _, k := range w.sqs {
		if d := w.squadBase(k)[0] - w.anchor[0]; d != 0 {
			t.Fatalf("open ground: squad %d folded back %.1f m", k, d)
		}
	}
}
