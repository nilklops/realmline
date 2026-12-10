package devbot

import (
	"strconv"
	"strings"
)

// Role is a bot's job in the war.
type Role int

const (
	RoleFront   Role = iota // 前衛: closes in on enemies and casts
	RoleBuilder             // 建築係: mines, builds territory towers at the edge of own territory
	RoleCarrier             // 輸送係: mines, hands crystals to allies and the warehouse
)

func (r Role) String() string {
	switch r {
	case RoleFront:
		return "front"
	case RoleBuilder:
		return "builder"
	case RoleCarrier:
		return "carrier"
	}
	return "?"
}

// styleCycle is the order bots take the 7 offered styles in.
var styleCycle = [7]string{"vanguard", "pyromancer", "frostbinder", "stormcaller", "ranger", "infiltrator", "guardian"}

// MenderStyle is the healer (祈り手).
const MenderStyle = "mender"

// menderEvery / menderAt: the k-th bot of a team (k = i/2: joiners
// alternate between the teams) is a healer when k mod menderEvery is
// menderAt, so one bot in six on each side heals (k = 4, 10, 16, …: in a
// big war mostly front roles, bigRoleCycle).
const (
	menderEvery = 6
	menderAt    = 4
)

// isMenderSlot: bot index i is a healer.
func isMenderSlot(i int) bool { return (i/2)%menderEvery == menderAt }

// StyleOf is the style bot index i joins with (deterministic, one of tuning
// offered_styles): one bot in six per team is a healer (isMenderSlot); the
// others take the 7 fighting styles in styleCycle order over their own
// count, whatever the role, so any 10 consecutive bots cover all 8 styles.
func StyleOf(i int) string {
	if isMenderSlot(i) {
		return MenderStyle
	}
	n := i
	for j := 0; j < i; j++ {
		if isMenderSlot(j) {
			n--
		}
	}
	return styleCycle[n%len(styleCycle)]
}

// ClassicStyleOf is StyleOf before the healer (the 7 styles, i mod 7): the
// balance measurements' baseline.
func ClassicStyleOf(i int) string { return styleCycle[i%len(styleCycle)] }

// roleCycle is the role of the k-th bot of a team in a small war (k =
// Index/2: the server puts joiners on the smaller team, so bots alternate
// between the teams and each team of five gets 2 front, 2 builders, 1
// carrier).
var roleCycle = [5]Role{RoleFront, RoleBuilder, RoleFront, RoleBuilder, RoleCarrier}

// bigRoleCycle is the same for modes with more than smallTeam players per
// team: 7 front, 2 builders, 1 carrier in every ten, so a 50-player team
// fields 35 fighters and 15 miners (enough crystals for towers and summons).
var bigRoleCycle = [10]Role{RoleFront, RoleBuilder, RoleFront, RoleFront, RoleFront, RoleCarrier, RoleFront, RoleFront, RoleBuilder, RoleFront}

// smallTeam: modes up to this many players per team use roleCycle.
const smallTeam = 5

func cycleFor(perTeam int) []Role {
	if perTeam > smallTeam {
		return bigRoleCycle[:]
	}
	return roleCycle[:]
}

// RoleOf is the role of bot index i in a small war (war_5; deterministic).
func RoleOf(i int) Role { return RoleIn(i, smallTeam) }

// RoleIn is the role of bot index i in a mode with perTeam players per team
// (deterministic).
func RoleIn(i, perTeam int) Role {
	c := cycleFor(perTeam)
	return c[(i/2)%len(c)]
}

// builderSlot is 1 for the first builder slot of a team's role cycle, 2 for
// the second, 0 for other roles (the first builds the siege foundry, the
// second the spirit gate: summon.go).
func builderSlot(i, perTeam int) int {
	c := cycleFor(perTeam)
	k, n := (i/2)%len(c), 0
	for j := 0; j <= k; j++ {
		if c[j] == RoleBuilder {
			n++
		}
	}
	if c[k] != RoleBuilder {
		return 0
	}
	return n
}

// IndexOfName is the bot index whose generated name is name (a bot tells
// which allies are front bots from the names in player messages); ok is
// false for humans and custom names.
func IndexOfName(name string) (int, bool) {
	const mark = "・試"
	k := strings.LastIndex(name, mark)
	if k < 0 {
		return 0, false
	}
	n, err := strconv.Atoi(name[k+len(mark):])
	if err != nil || n < 1 || Name(n-1) != name {
		return 0, false
	}
	return n - 1, true
}

// Placeholder name syllables: neutral, made-up katakana names.
var syllables = []string{"ア", "カ", "サ", "タ", "ナ", "ハ", "マ", "ヤ", "ラ", "ワ", "キ", "シ", "チ", "ミ", "リ", "ク", "ス", "ツ", "ム", "ル", "ケ", "セ", "テ", "ネ", "レ", "コ", "ソ", "ト", "ノ", "ロ"}

// Name is a generated placeholder name for bot index i (deterministic,
// at most 16 runes): two or three syllables plus the bot number.
func Name(i int) string {
	h := uint64(i)*0x9E3779B97F4A7C15 + 0x1234567
	n := len(syllables)
	s := ""
	k := 2 + int(h>>60)%2
	for j := 0; j < k; j++ {
		h ^= h >> 29
		h *= 0xBF58476D1CE4E5B9
		s += syllables[int(h>>33)%n]
	}
	return s + "・試" + itoa(i+1)
}

func itoa(v int) string {
	if v == 0 {
		return "0"
	}
	var b []byte
	for v > 0 {
		b = append([]byte{byte('0' + v%10)}, b...)
		v /= 10
	}
	return string(b)
}
