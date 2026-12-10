package main

import (
	"net/http"
	"strings"
	"time"

	"ryoiki/match"
	"ryoiki/wtserve"
)

// The WebTransport gate of a match reached directly over UDP (wtserve/gate.go,
// docs/deploy/rooms-tunnel.md §6). With -ticket-pub the UDP
// port only upgrades a CONNECT whose k= is
//   - a battle ticket of this match the lobby signed, not expired (the
//     first join: the same ticket then goes in the join; its single use is
//     checked there, not here), or
//   - a pass this process handed out in a welcome (welcomeMsg.Pass, valid
//     passTTL: the automatic reconnects later in the war, long after the
//     ticket expired).
// The WebSocket (through Cloudflare and the lobby's proxy) is not gated:
// its join still needs a ticket or a reconnect token.

// passTTL is how long a welcome's pass opens WebTransport sessions (longer than a war).
const passTTL = 3 * time.Hour

// maxGateKey bounds the key before it is parsed (a signed ticket is a few hundred bytes).
const maxGateKey = 4096

// gateWT is the match's gate (wtserve.ListenGated): true for a good key.
func (s *Server) gateWT(r *http.Request) bool {
	if s.cfg.RefuseWT || s.down() {
		return false
	}
	if s.cfg.WTPass == nil {
		return true // no gate (no tickets, or -allow-direct): only the dev refusals above
	}
	k := r.URL.Query().Get(wtserve.GateQueryKey)
	if k == "" || len(k) > maxGateKey {
		return false
	}
	now := s.cfg.Clock()
	if s.cfg.WTPass.Check(k, now) {
		return true
	}
	if s.cfg.TicketPub == nil || !strings.Contains(k, ".") {
		return false
	}
	p, err := match.VerifyTicket(s.cfg.TicketPub, k, now)
	return err == nil && p.Mode == s.cfg.Mode && strings.HasPrefix(p.Match, s.cfg.MatchID+".")
}

// passFor is the pass a welcome carries ("" without a gate).
func (s *Server) passFor() string {
	if s.cfg.WTPass == nil {
		return ""
	}
	return s.cfg.WTPass.Issue(s.cfg.Clock(), passTTL)
}
