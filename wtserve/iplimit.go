package wtserve

import "sync"

// MaxSessionsPerIP is how many WebTransport + WebSocket sessions one remote
// IP may hold open at once on a lobby or match server: generous, for
// players sharing an IP (carrier NAT, family Wi-Fi).
const MaxSessionsPerIP = 20

// IPLimit counts the open sessions per remote IP.
type IPLimit struct {
	max int
	mu  sync.Mutex
	n   map[string]int
}

// NewIPLimit allows max sessions per IP.
func NewIPLimit(max int) *IPLimit { return &IPLimit{max: max, n: map[string]int{}} }

// Acquire takes a session slot of ip; ok is false when ip already holds
// max. release gives the slot back (once; later calls do nothing). ip ""
// (in-process bots) is never limited.
func (l *IPLimit) Acquire(ip string) (release func(), ok bool) {
	if ip == "" {
		return func() {}, true
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.n[ip] >= l.max {
		return nil, false
	}
	l.n[ip]++
	var once sync.Once
	return func() {
		once.Do(func() {
			l.mu.Lock()
			defer l.mu.Unlock()
			if l.n[ip]--; l.n[ip] <= 0 {
				delete(l.n, ip)
			}
		})
	}, true
}

// Count is ip's open sessions.
func (l *IPLimit) Count(ip string) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.n[ip]
}
