// Package match moves the players of a battle room into match processes:
// the pool of match server processes the lobby starts and watches
// (pool.go), the signed tickets players carry to a match and the reports a
// match sends back (this file), and the glue that starts a room's war,
// hands out its tickets and follows it to its end (sortie.go).
//
// This file is the contract with the match server, which imports it.
package match

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

var (
	ErrTicketExpired = errors.New("match: ticket expired")
	ErrTicketBad     = errors.New("match: bad ticket")
)

// TicketPayload is what a ticket says about its holder.
//
// Match is "<process id>.<war number>": the process id is the last path
// element of the match server's -lobby-url, and the war number grows each
// time the lobby starts a war in that process, so (Acct, Match) is used
// once. Team is 0 or 1. Exp is the last valid second (Unix time). Weapons
// are the crafted weapons the player owns (sorted ids; absent = none): the
// match checks crafted skills of the loadout against them.
type TicketPayload struct {
	Acct    string   `json:"acct"`
	Name    string   `json:"name"`
	Style   string   `json:"style"`
	Loadout []string `json:"loadout"`
	Mode    string   `json:"mode"`
	Match   string   `json:"match"`
	Team    int      `json:"team"`
	Exp     int64    `json:"exp"`
	Weapons []string `json:"weapons,omitempty"`
	// Horse: the horse gear the player rides with (slot → crafting.json
	// horse_gear id). The match server falls back to the starter of a slot
	// for an unknown id; absent = the starters.
	Horse map[string]string `json:"horse,omitempty"`
	// Nation: the side's banner the player fights under (index into
	// nations.json; -1 none — in a war, nation i fights as team i).
	Nation int `json:"nation"`
}

var b64 = base64.RawURLEncoding

// SignTicket returns base64url(payload JSON) + "." + base64url(signature);
// the signature is over the first part as it is written.
func SignTicket(priv ed25519.PrivateKey, p TicketPayload) string {
	js, err := json.Marshal(p)
	if err != nil {
		panic(err) // strings, ints, string slices and maps always marshal
	}
	body := b64.EncodeToString(js)
	return body + "." + b64.EncodeToString(ed25519.Sign(priv, []byte(body)))
}

// VerifyTicket checks t's signature with pub and its expiry at now.
// Anything malformed or not signed by pub is ErrTicketBad; a ticket past
// its Exp second is ErrTicketExpired.
func VerifyTicket(pub ed25519.PublicKey, t string, now time.Time) (TicketPayload, error) {
	var p TicketPayload
	body, sigTxt, ok := strings.Cut(t, ".")
	if !ok || body == "" {
		return p, ErrTicketBad
	}
	sig, err := b64.DecodeString(sigTxt)
	if err != nil || len(sig) != ed25519.SignatureSize || len(pub) != ed25519.PublicKeySize {
		return p, ErrTicketBad
	}
	if !ed25519.Verify(pub, []byte(body), sig) {
		return p, ErrTicketBad
	}
	js, err := b64.DecodeString(body)
	if err != nil {
		return p, ErrTicketBad
	}
	if err := json.Unmarshal(js, &p); err != nil {
		return TicketPayload{}, fmt.Errorf("%w: %v", ErrTicketBad, err)
	}
	if now.Unix() > p.Exp {
		return p, ErrTicketExpired
	}
	return p, nil
}

// Report is what a match process POSTs (JSON) to its -lobby-url, at least
// every few seconds: a match with no report for 10 s is taken for dead.
// The lobby answers 204 with no body. Bots are not part of the reply: the
// lobby asks for them with POST /internal/fill {"team","n"} on the match.
//
//	Phase   war phase: "queue", "preparation", "active" or "resolution"
//	Free    free seats per team (neither a human nor a bot in it)
//	Seated  accounts that joined with a ticket of the current war and still
//	        hold their seat (connected or within the reconnect window);
//	        a ticket whose account is not here by its exp gets a fill bot
//	        in its seat, and an account that was here and is gone has
//	        left the war (it gets no result)
//	Result  set once the war is decided (repeating it is harmless)
//	Stats   the match process's operation counters at the time of the
//	        report (the lobby sums them); omitted by an older match
type Report struct {
	Phase  string      `json:"phase"`
	Free   [2]int      `json:"free"`
	Bots   [2]int      `json:"bots,omitempty"` // the lobby's fill bots on each team (counted in free)
	Seated []string    `json:"seated,omitempty"`
	Result *Result     `json:"result,omitempty"`
	Stats  *MatchStats `json:"stats,omitempty"`
}

// MatchStats are a match process's operation counters (Report.Stats).
// Sessions and SessionsWS are the sessions open now (in-process bots
// included); BytesIn, BytesOut and Refusals count since
// the process started; TickP95Ms is the p95 of its latest game ticks.
type MatchStats struct {
	Sessions   int               `json:"sessions"`
	SessionsWS int               `json:"sessions_ws"`
	BytesIn    uint64            `json:"bytes_in"`
	BytesOut   uint64            `json:"bytes_out"`
	TickP95Ms  float64           `json:"tick_p95_ms"`
	Refusals   map[string]uint64 `json:"refusals,omitempty"`
}

// Result of a war. Winner: -1 draw, 0 team A, 1 team B (war.Result).
type Result struct {
	Winner  int            `json:"winner"`
	Players []PlayerResult `json:"players"`
}

// PlayerResult is one player's line in a Result.
type PlayerResult struct {
	Acct   string `json:"acct"`
	Team   int    `json:"team"`
	Kills  int    `json:"kills"`
	Deaths int    `json:"deaths"`
	Bot    bool   `json:"bot"`
	// contribution: constructions started, crystals mined and
	// direct damage dealt to the other team's actors while Active
	Builds int `json:"builds"`
	Mined  int `json:"mined"`
	Damage int `json:"damage"`
}
