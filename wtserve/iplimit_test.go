package wtserve

import "testing"

// TestIPLimit: at most max open sessions per IP; a release frees a slot
// (once, even when called twice); other IPs and "" (in-process) are not
// limited.
func TestIPLimit(t *testing.T) {
	if MaxSessionsPerIP != 20 {
		t.Fatalf("MaxSessionsPerIP %d, want 20", MaxSessionsPerIP)
	}
	l := NewIPLimit(3)
	var rel []func()
	for i := 0; i < 3; i++ {
		r, ok := l.Acquire("192.0.2.1")
		if !ok {
			t.Fatalf("session %d refused", i)
		}
		rel = append(rel, r)
	}
	if _, ok := l.Acquire("192.0.2.1"); ok {
		t.Fatal("4th session of one IP accepted")
	}
	if _, ok := l.Acquire("192.0.2.2"); !ok {
		t.Fatal("another IP refused")
	}
	for i := 0; i < 10; i++ {
		if _, ok := l.Acquire(""); !ok {
			t.Fatal("in-process session refused")
		}
	}
	rel[0]()
	rel[0]() // twice: frees one slot only
	if _, ok := l.Acquire("192.0.2.1"); !ok {
		t.Fatal("refused after a release")
	}
	if _, ok := l.Acquire("192.0.2.1"); ok {
		t.Fatal("a double release freed two slots")
	}
	if n := l.Count("192.0.2.1"); n != 3 {
		t.Fatalf("count %d, want 3", n)
	}
	rel[1]()
	rel[2]()
	if n := l.Count("192.0.2.1"); n != 1 {
		t.Fatalf("count %d after releases, want 1", n)
	}
}
