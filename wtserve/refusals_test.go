package wtserve

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

// TestRefusalLogRateLimited: every refusal is counted, but a reason logs
// at most one line per RefusalLogEvery; the next line says how many were
// not logged. Reasons are independent; the pinned reasons count from 0.
func TestRefusalLogRateLimited(t *testing.T) {
	now := time.Unix(1000, 0)
	var lines []string
	r := NewRefusals("per_ip", "invite")
	r.clock = func() time.Time { return now }
	r.logf = func(f string, a ...any) { lines = append(lines, fmt.Sprintf(f, a...)) }

	if c := r.Counts(); len(c) != 2 || c["per_ip"] != 0 || c["invite"] != 0 {
		t.Fatalf("fresh counts %v", c)
	}
	for i := range 5 {
		r.Note("per_ip", "refused %d", i)
		now = now.Add(time.Second)
	}
	r.Note("invite", "bad key")
	if len(lines) != 2 || lines[0] != "refused 0" || lines[1] != "bad key" {
		t.Fatalf("lines %q", lines)
	}
	now = now.Add(RefusalLogEvery)
	r.Note("per_ip", "refused again")
	if len(lines) != 3 || !strings.HasPrefix(lines[2], "refused again") || !strings.Contains(lines[2], "4 more") {
		t.Fatalf("lines %q", lines)
	}
	r.Note("other", "x") // an unpinned reason is counted too
	if c := r.Counts(); c["per_ip"] != 6 || c["invite"] != 1 || c["other"] != 1 {
		t.Fatalf("counts %v", c)
	}
}
