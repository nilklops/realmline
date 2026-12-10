package wtserve

import (
	"fmt"
	"log"
	"maps"
	"sync"
	"time"
)

// RefusalLogEvery: a refusal reason logs at most one line this often (a
// flood of refused connections must not flood the journal).
const RefusalLogEvery = 10 * time.Second

// Refusals counts refused sessions and commands by reason (the admin
// stats) and logs them, at most one line per reason per RefusalLogEvery;
// the next line of a reason says how many were not logged.
type Refusals struct {
	clock func() time.Time
	logf  func(format string, args ...any)

	mu      sync.Mutex
	n       map[string]uint64
	last    map[string]time.Time
	skipped map[string]int
}

// NewRefusals makes a counter whose pinned reasons are listed (at 0)
// before any refusal.
func NewRefusals(reasons ...string) *Refusals {
	r := &Refusals{clock: time.Now, logf: log.Printf, n: map[string]uint64{},
		last: map[string]time.Time{}, skipped: map[string]int{}}
	for _, k := range reasons {
		r.n[k] = 0
	}
	return r
}

// Note counts one refusal of reason and logs format/args unless reason
// logged within RefusalLogEvery.
func (r *Refusals) Note(reason, format string, args ...any) {
	now := r.clock()
	r.mu.Lock()
	r.n[reason]++
	if t, ok := r.last[reason]; ok && now.Sub(t) < RefusalLogEvery {
		r.skipped[reason]++
		r.mu.Unlock()
		return
	}
	r.last[reason] = now
	skipped := r.skipped[reason]
	delete(r.skipped, reason)
	r.mu.Unlock()
	msg := fmt.Sprintf(format, args...)
	if skipped > 0 {
		msg += fmt.Sprintf(" (%d more %s refusals not logged)", skipped, reason)
	}
	r.logf("%s", msg)
}

// Counts is a copy of the counts by reason.
func (r *Refusals) Counts() map[string]uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	return maps.Clone(r.n)
}
