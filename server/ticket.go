package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"fmt"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"

	"ryoiki/match"
)

// Lobby tickets (-ticket-pub).
//
// The lobby signs a ticket (match.SignTicket) for every player it sends to
// this match. With ServerConfig.TicketPub set, a join must carry a valid
// one: signed by that key, not past its exp, for this mode, and for a war
// of this process (its match is "<MatchID>.<war>"). The ticket fixes the
// player's name, style, loadout, team, nation and horse gear; what the join itself
// says about them is ignored. A ticket is used once per (acct, match); a
// join refused for another reason (full team, bad loadout) does not use it
// up. The reconnect token flow (reconnect.go) needs no ticket. Without
// -allow-direct a join without a ticket is refused; dev bots (in-process
// sessions) never need one. Without TicketPub tickets are ignored.

// CloseTicket is the close code of a join refused for its ticket.
const CloseTicket = 7

// maxHorseSlots bounds a ticket's horse gear map (slots; the lobby signs
// it, this only keeps a broken lobby from bloating every player message).
const maxHorseSlots = 16

// ticketErr is a refused ticket: the error message the player sees.
type ticketErr struct{ msg string }

func (e ticketErr) Error() string { return e.msg }

var (
	errTicketMissing = ticketErr{"入場券がありません。街から出撃してください"}
	errTicketBad     = ticketErr{"入場券が正しくありません。街から出撃し直してください"}
	errTicketExpired = ticketErr{"入場券の期限が切れました。街に戻って並び直してください"}
	errTicketOther   = ticketErr{"この試合の入場券ではありません。街から出撃し直してください"}
	errTicketUsed    = ticketErr{"この入場券はもう使われています。街から出撃し直してください"}
	errTicketEnded   = ticketErr{"この入場券の戦いはもう終わりました。街に戻って並び直してください"}
	errTicketLeft    = ticketErr{"この戦いからは離脱しました。席はBOTが引き継いでいます"}
)

// parseTicketPub reads -ticket-pub: the lobby's Ed25519 public key in
// standard base64 (match.PublicKeyB64).
func parseTicketPub(s string) (ed25519.PublicKey, error) {
	b, err := base64.StdEncoding.DecodeString(s)
	if err != nil {
		return nil, fmt.Errorf("-ticket-pub: %w", err)
	}
	if len(b) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("-ticket-pub: %d bytes, want %d", len(b), ed25519.PublicKeySize)
	}
	return ed25519.PublicKey(b), nil
}

// matchIDOf is the match's own id: the last path element of -lobby-url.
func matchIDOf(lobbyURL string) (string, error) {
	u, err := url.Parse(lobbyURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("-lobby-url %q: want http://host:port/.../<match id>", lobbyURL)
	}
	id := path.Base(u.Path)
	if id == "" || id == "/" || id == "." || strings.HasSuffix(u.Path, "/") {
		return "", fmt.Errorf("-lobby-url %q: no match id at the end of the path", lobbyURL)
	}
	return id, nil
}

// warOf is the war number of a ticket's match ("<id>.<war>"), 0 if none.
func warOf(match string) int {
	i := strings.LastIndexByte(match, '.')
	if i < 0 {
		return 0
	}
	n, err := strconv.Atoi(match[i+1:])
	if err != nil || n < 0 {
		return 0
	}
	return n
}

// checkTicket verifies a join's ticket against the server's key, clock,
// mode and match id. nil, nil: no ticket and -allow-direct (a direct join).
// Single use is checked under the server's lock in Join.
func (s *Server) checkTicket(tk string, now time.Time) (*match.TicketPayload, error) {
	if tk == "" {
		if s.cfg.AllowDirect {
			return nil, nil
		}
		return nil, errTicketMissing
	}
	p, err := match.VerifyTicket(s.cfg.TicketPub, tk, now)
	switch {
	case errors.Is(err, match.ErrTicketExpired):
		return nil, errTicketExpired
	case err != nil:
		return nil, errTicketBad
	}
	if p.Acct == "" || (p.Team != 0 && p.Team != 1) || len(p.Horse) > maxHorseSlots {
		return nil, errTicketBad
	}
	if p.Mode != s.cfg.Mode || !strings.HasPrefix(p.Match, s.cfg.MatchID+".") || warOf(p.Match) <= 0 {
		return nil, errTicketOther
	}
	return &p, nil
}

// ticketKey is the single-use key of a ticket.
func ticketKey(p *match.TicketPayload) string { return p.Acct + "\x00" + p.Match }
