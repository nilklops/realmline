package crowd_test

import (
	"slices"
	"testing"

	"ryoiki/nav/crowd"
	"ryoiki/nav/detour"
)

func TestPathQueue(t *testing.T) {
	e := newNavEnv(t)
	pq, err := crowd.NewPathQueue(256, 2048, e.nav)
	if err != nil {
		t.Fatal(err)
	}
	sref, spos := e.nearest(t, [3]float32{4, 0.25, 12})
	eref, epos := e.nearest(t, [3]float32{12, 0.25, 12})
	want, st := e.q.FindPath(sref, eref, spos, epos, e.filter, 256)
	if st.Failed() || len(want) < 3 {
		t.Fatalf("findPath: %v %v", want, st)
	}

	ref := pq.Request(sref, eref, spos, epos, e.filter)
	if ref == crowd.PathQInvalid {
		t.Fatal("request failed")
	}
	if st := pq.RequestStatus(ref); st != 0 {
		t.Errorf("status before update: %v", st)
	}
	// One iteration per update: the search takes several updates.
	updates := 0
	for pq.RequestStatus(ref).InProgress() || pq.RequestStatus(ref) == 0 {
		pq.Update(1)
		updates++
		if updates > 1000 {
			t.Fatal("request never finished")
		}
	}
	if updates < 2 {
		t.Errorf("finished after %d updates", updates)
	}
	if st := pq.RequestStatus(ref); !st.Succeeded() {
		t.Fatalf("status %v", st)
	}
	path := make([]detour.PolyRef, 256)
	n, st := pq.PathResult(ref, path)
	if !st.Succeeded() || !slices.Equal(path[:n], want) {
		t.Errorf("path %v (%v), want %v", path[:n], st, want)
	}
	// The result can be read once.
	if _, st := pq.PathResult(ref, path); !st.Failed() {
		t.Errorf("second read: %v", st)
	}
	if st := pq.RequestStatus(ref); !st.Failed() {
		t.Errorf("status of freed request: %v", st)
	}
	// Short buffers get the start of the path.
	ref = pq.Request(sref, eref, spos, epos, e.filter)
	pq.Update(10000)
	n, _ = pq.PathResult(ref, path[:2])
	if n != 2 || !slices.Equal(path[:2], want[:2]) {
		t.Errorf("short result %v", path[:n])
	}
	if pq.NavQuery() == nil {
		t.Error("no nav query")
	}
}

func TestPathQueueFullAndExpiry(t *testing.T) {
	e := newNavEnv(t)
	pq, err := crowd.NewPathQueue(256, 2048, e.nav)
	if err != nil {
		t.Fatal(err)
	}
	sref, spos := e.nearest(t, [3]float32{4, 0.25, 12})
	eref, epos := e.nearest(t, [3]float32{12, 0.25, 12})
	var refs []crowd.PathQueueRef
	for i := 0; i < 8; i++ {
		ref := pq.Request(sref, eref, spos, epos, e.filter)
		if ref == crowd.PathQInvalid {
			t.Fatalf("request %d failed", i)
		}
		refs = append(refs, ref)
	}
	if ref := pq.Request(sref, eref, spos, epos, e.filter); ref != crowd.PathQInvalid {
		t.Errorf("9th request got %d, want invalid", ref)
	}
	for i := 0; i < 20; i++ {
		pq.Update(10000)
	}
	// Results not read within a few updates are dropped.
	for _, ref := range refs {
		if st := pq.RequestStatus(ref); !st.Failed() {
			t.Errorf("request %d still alive: %v", ref, st)
		}
	}
	if ref := pq.Request(sref, eref, spos, epos, e.filter); ref == crowd.PathQInvalid {
		t.Error("no free slot after expiry")
	}
}

func TestPathQueueInvalidRequest(t *testing.T) {
	e := newNavEnv(t)
	pq, _ := crowd.NewPathQueue(64, 512, e.nav)
	ref := pq.Request(0, 12345, [3]float32{}, [3]float32{}, e.filter)
	pq.Update(100)
	if st := pq.RequestStatus(ref); !st.Failed() {
		t.Errorf("status %v, want failure", st)
	}
}
