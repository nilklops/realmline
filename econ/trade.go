package econ

import (
	"sort"
	"strconv"
)

type offerKey struct {
	from uint32
	req  string
}

type offer struct {
	to uint32
	n  int
}

// Trade is step 1 of a direct transfer (GDD §4.2): `from` offers n crystals
// to `to` under from's request_id. Nothing moves yet; nil means the offer is
// pending and the server should ask `to` to accept. The offer is checked now
// and again at acceptance: n > 0, same team, both alive, distinct players,
// within trade_range_m (3D), from holds n, and to.Held+n <= personal cap.
// A newer offer from the same sender to the same receiver replaces the older
// one. Replaying reqID returns the first result and changes nothing.
func (l *Ledger) Trade(reqID string, from, to *Player, n int) error {
	return l.Once(from.ID, reqID, func() error {
		if err := l.tradeCheck(from, to, n); err != nil {
			return err
		}
		pk := [2]uint32{from.ID, to.ID}
		if old, ok := l.pairs[pk]; ok {
			l.dropOffer(offerKey{from.ID, old})
		}
		l.offers[offerKey{from.ID, reqID}] = offer{to: to.ID, n: n}
		l.pairs[pk] = reqID
		return nil
	})
}

// Accept is step 2: `to` accepts from's offer reqID (the sender's
// request_id, which the server shows the receiver). All Trade checks run
// again with the current state; on success both Held values change in this
// one call. The offer is consumed whether or not acceptance succeeds (a
// failed acceptance needs a new offer). The result is remembered under the
// receiver as "accept:<from>:<reqID>", so a repeated Accept returns the same
// result and changes nothing.
func (l *Ledger) Accept(reqID string, from, to *Player) error {
	if reqID == "" {
		return ErrRequestID
	}
	return l.Once(to.ID, AcceptKey(from.ID, reqID), func() error {
		k := offerKey{from.ID, reqID}
		o, ok := l.offers[k]
		if !ok || o.to != to.ID {
			return ErrNoOffer
		}
		l.dropOffer(k)
		if err := l.tradeCheck(from, to, o.n); err != nil {
			return err
		}
		from.Held -= o.n
		to.Held += o.n
		return nil
	})
}

// AcceptKey is the request key under which the receiver's Accept of
// from's offer reqID is remembered (Once / Seen on the receiver's ID).
func AcceptKey(from uint32, reqID string) string {
	return "accept:" + strconv.FormatUint(uint64(from), 10) + ":" + reqID
}

// Decline drops a pending offer (receiver refused, or the server cancels
// it). It reports whether a matching offer (from -> to, reqID) existed.
func (l *Ledger) Decline(reqID string, from, to *Player) bool {
	k := offerKey{from.ID, reqID}
	if o, ok := l.offers[k]; ok && o.to == to.ID {
		l.dropOffer(k)
		return true
	}
	return false
}

// Offer is a pending trade offer.
type Offer struct {
	From uint32
	Req  string
	N    int
}

// OffersTo lists the pending offers to player `to`, by sender ID then
// request ID (deterministic).
func (l *Ledger) OffersTo(to uint32) []Offer {
	var out []Offer
	for k, o := range l.offers {
		if o.to == to {
			out = append(out, Offer{k.from, k.req, o.n})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].From != out[j].From {
			return out[i].From < out[j].From
		}
		return out[i].Req < out[j].Req
	})
	return out
}

func (l *Ledger) dropOffer(k offerKey) {
	o, ok := l.offers[k]
	if !ok {
		return
	}
	delete(l.offers, k)
	pk := [2]uint32{k.from, o.to}
	if l.pairs[pk] == k.req {
		delete(l.pairs, pk)
	}
}

func (l *Ledger) tradeCheck(from, to *Player, n int) error {
	switch {
	case n <= 0:
		return ErrAmount
	case from == to || from.ID == to.ID:
		return ErrTarget
	case !from.Alive || !to.Alive:
		return ErrDead
	case from.Team != to.Team:
		return ErrTeam
	case dist(from.X, from.Y, from.Z, to.X, to.Y, to.Z) > float64(l.cfg.TradeRangeM):
		return ErrRange
	case from.Held < n:
		return ErrNotEnough
	case to.Held+n > l.cfg.PersonalCrystalCap:
		return ErrCap
	}
	return nil
}
