package match

import (
	"errors"
	"log"
	"slices"
)

// Battle rooms (cmd/rooms): a player who reloads or reopens the page goes
// back to its seat in the room's running war with a fresh ticket
// (RejoinWar); the match server started with -hold-seats keeps the seat of
// a ticket holder for the whole war and lets a fresh ticket of that account
// claim it. A room about to start drops whatever its players still hold
// elsewhere (ReleaseHolds): a room only starts players who are in no
// running battle of the rooms, so such a hold is stale.

// ErrWarGone: RejoinWar for a war that is no longer running.
var ErrWarGone = errors.New("match: that war is over")

// roomWarLocked is the busy match whose current war is key (nil: none).
func (s *Sortie) roomWarLocked(key string) *Match {
	for _, m := range s.cfg.Pool.matches {
		if m.busy && !m.result && WarKey(m) == key {
			return m
		}
	}
	return nil
}

// RejoinWar sends e.Acct (who the room sent into war key, on team e.Team) a
// fresh ticket for that war (Notify, t "sortie"), valid for TicketTTL. A
// seat the lobby no longer holds for it (its first ticket expired unused,
// or it was away when the tickets went out) is held again: the match
// admits the ticket's holder on its team even when bots filled the side.
// While the war's tickets have not gone out yet, the batch's ticket comes
// on its own. ErrWarGone when the war is over or its match is gone.
func (s *Sortie) RejoinWar(key string, e Entry) error {
	s.mu.Lock()
	defer s.unlockAndFlush()
	m := s.roomWarLocked(key)
	if m == nil || (e.Team != 0 && e.Team != 1) || e.Acct == "" {
		return ErrWarGone
	}
	if i := slices.IndexFunc(m.batch, func(b Entry) bool { return b.Acct == e.Acct }); i >= 0 || !m.ready() {
		if i < 0 {
			m.batch = append(m.batch, e)
		}
		return nil // issueLocked sends it once the match is ready
	}
	exp := s.cfg.Clock().Add(s.cfg.TicketTTL)
	st := m.seats[e.Acct]
	if st == nil {
		st = &seat{e: e}
		m.seats[e.Acct] = st
		log.Printf("match: %s war %d: %s comes back to team %d", m.ID, m.war, e.Acct, st.e.Team)
	}
	st.exp = exp
	t := s.signLocked(m, st.e, exp)
	s.send(e.Acct, sortieMsg{T: "sortie", URL: s.cfg.Pool.URL(m), Info: *m.info, Ticket: t, Mode: m.Mode, Map: m.MapID()})
	return nil
}

// ReleaseHolds forgets every ticket and seat acct holds in any match: a battle room starting acct calls it first, so a
// hold left from a battle acct gave up (it left that room) never blocks the
// start (ErrInSortie). The match keeps the character of a war that is
// still running until that war ends; it is no longer counted as acct's.
func (s *Sortie) ReleaseHolds(acct string) {
	s.mu.Lock()
	defer s.unlockAndFlush()
	for _, id := range sortedKeys(s.cfg.Pool.matches) {
		m := s.cfg.Pool.matches[id]
		if st := m.seats[acct]; st != nil {
			delete(m.seats, acct)
			log.Printf("match: %s war %d: %s's stale hold released", m.ID, m.war, acct)
		}
		m.batch = slices.DeleteFunc(m.batch, func(e Entry) bool { return e.Acct == acct })
	}
}

// ReleaseSeat: acct left room war key for good (its room's 「戦場を離れる」,
// or it went to another room). Its seat is no longer its own: a ticket not
// handed out yet is dropped and a seat never taken goes to a fill bot; a
// seat in play is the match's to give to a stand-in bot (POST
// /internal/release on the next tick, which also refuses acct's tickets of
// that war). Nothing when the war is over.
func (s *Sortie) ReleaseSeat(key, acct string) {
	s.mu.Lock()
	defer s.unlockAndFlush()
	m := s.roomWarLocked(key)
	if m == nil || acct == "" {
		return
	}
	if i := slices.IndexFunc(m.batch, func(b Entry) bool { return b.Acct == acct }); i >= 0 {
		team := m.batch[i].Team
		m.batch = slices.Delete(m.batch, i, i+1)
		s.botForLocked(m, team)
		log.Printf("match: %s war %d: %s left before its ticket; a bot takes the seat", m.ID, m.war, acct)
		return
	}
	st := m.seats[acct]
	if st == nil {
		return
	}
	delete(m.seats, acct)
	if !st.seated {
		s.botForLocked(m, st.e.Team) // its body never came: a fill bot takes the seat
	}
	if !slices.Contains(m.releases, acct) {
		m.releases = append(m.releases, acct)
	}
	log.Printf("match: %s war %d: %s left the war (seated %v); a bot takes the seat", m.ID, m.war, acct, st.seated)
}

// botForLocked asks m for one more fill bot on team (any phase of a war
// still running).
func (s *Sortie) botForLocked(m *Match, team int) {
	if !m.busy || m.result || (team != 0 && team != 1) {
		return
	}
	m.bots[team]++
	m.fill[team] = 1
}

// releaseJob is one POST /internal/release the lobby owes a match.
type releaseJob struct {
	m      *Match
	war    int
	acct   string
	port   int
	secret string
}

func (s *Sortie) pendingReleasesLocked() []releaseJob {
	var out []releaseJob
	for _, id := range sortedKeys(s.cfg.Pool.matches) {
		m := s.cfg.Pool.matches[id]
		if !m.busy || !m.ready() {
			continue
		}
		for _, acct := range m.releases {
			out = append(out, releaseJob{m: m, war: m.war, acct: acct, port: m.HTTPPort, secret: m.secret})
		}
	}
	return out
}

// sendReleases tells the matches (outside the lock); a failed call is
// tried again on the next tick.
func (s *Sortie) sendReleases(jobs []releaseJob) {
	if len(jobs) == 0 {
		return
	}
	errs := make([]error, len(jobs))
	for i, j := range jobs {
		if errs[i] = s.cfg.Pool.cfg.Release(j.port, j.secret, j.acct); errs[i] != nil {
			log.Printf("match: match %s release %s: %v", j.m.ID, j.acct, errs[i])
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, j := range jobs {
		if errs[i] == nil && s.cfg.Pool.matches[j.m.ID] == j.m && j.m.war == j.war {
			j.m.releases = slices.DeleteFunc(j.m.releases, func(a string) bool { return a == j.acct })
		}
	}
}
