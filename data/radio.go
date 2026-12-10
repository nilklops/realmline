package data

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"sync"
)

// radio.json is embedded (as nations.json): the match server validates and
// rate-limits team radio with it, and the client imports the same file for
// the line texts, the wheel order and the voice file names.
//
//go:embed radio.json
var radioJSON []byte

// RadioLine is one quick-comms line ("gather": 「こっちに来て！」).
type RadioLine struct {
	ID    string `json:"id"`
	Text  string `json:"text"`
	Short string `json:"short"`
	// Follow: the marker follows the sender (help, heal) instead of
	// staying where it was sent (client only).
	Follow bool `json:"follow"`
}

// RadioVoice is a voice set (client/public/audio/voice/<id>/<line>.ogg).
type RadioVoice struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

// Radio is data/radio.json.
type Radio struct {
	// a player's lines: at least MinGapMs apart and at most WindowMax in
	// any WindowMs (more are dropped without an answer)
	MinGapMs  int64 `json:"min_gap_ms"`
	WindowMs  int64 `json:"window_ms"`
	WindowMax int   `json:"window_max"`
	// fill bots call 「助けて！」 below BotHelpHP of their max HP, at most
	// once per BotHelpGapMs each and once per BotTeamGapMs per team, and
	// only when it can matter: a human or a mender ally within
	// BotHelpReachM could come, and within BotFightM the enemies outnumber
	// the allies (never in a fight the team already wins)
	BotHelpHP     float64 `json:"bot_help_hp"`
	BotHelpGapMs  int64   `json:"bot_help_gap_ms"`
	BotTeamGapMs  int64   `json:"bot_team_gap_ms"`
	BotHelpReachM float64 `json:"bot_help_reach_m"`
	BotFightM     float64 `json:"bot_fight_m"`
	// a team's lines together: a token bucket of TeamBurst refilled at
	// TeamPerSec (a 50-player team relays at most ~1 line a second); a
	// human's line needs one token, a bot's 1 + TeamBotReserve (bots are
	// dropped first, the reserve keeps room for the humans)
	TeamPerSec     float64      `json:"team_per_s"`
	TeamBurst      float64      `json:"team_burst"`
	TeamBotReserve float64      `json:"team_bot_reserve"`
	Voices         []RadioVoice `json:"voices"`
	Lines          []RadioLine  `json:"lines"`

	lines  map[string]bool
	voices map[string]bool
}

// HasLine reports a known line id.
func (r *Radio) HasLine(id string) bool { return r.lines[id] }

// HasVoice reports a known voice id.
func (r *Radio) HasVoice(id string) bool { return r.voices[id] }

var (
	radioOnce sync.Once
	radioData *Radio
	radioErr  error
)

// LoadRadio parses the embedded radio.json once.
func LoadRadio() (*Radio, error) {
	radioOnce.Do(func() { radioData, radioErr = parseRadio(radioJSON) })
	return radioData, radioErr
}

func parseRadio(b []byte) (*Radio, error) {
	var r Radio
	if err := json.Unmarshal(b, &r); err != nil {
		return nil, fmt.Errorf("radio.json: %w", err)
	}
	if r.MinGapMs < 0 || r.WindowMs <= 0 || r.WindowMax < 1 || len(r.Lines) == 0 || len(r.Voices) == 0 ||
		r.TeamPerSec < 0 || r.TeamBotReserve < 0 || r.TeamPerSec > 0 && r.TeamBurst < 1+r.TeamBotReserve {
		return nil, fmt.Errorf("radio.json: bad limits or no lines/voices")
	}
	r.lines, r.voices = map[string]bool{}, map[string]bool{}
	for _, l := range r.Lines {
		if l.ID == "" || l.Text == "" || r.lines[l.ID] {
			return nil, fmt.Errorf("radio.json: bad or repeated line %q", l.ID)
		}
		r.lines[l.ID] = true
	}
	for _, v := range r.Voices {
		if v.ID == "" || r.voices[v.ID] {
			return nil, fmt.Errorf("radio.json: bad or repeated voice %q", v.ID)
		}
		r.voices[v.ID] = true
	}
	return &r, nil
}
