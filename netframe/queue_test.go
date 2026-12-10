package netframe

import (
	"bytes"
	"testing"
)

func TestSlowClientKicked(t *testing.T) {
	n := 0
	q := NewQueue(8192, func() { n++ })
	for i := 0; i < 8192; i++ {
		if !q.Send(FrBinary, []byte{1}) {
			t.Fatalf("send %d failed early", i)
		}
	}
	if q.Send(FrBinary, []byte{1}) {
		t.Fatal("8193rd send should fail")
	}
	if q.Send(FrBinary, []byte{1}) {
		t.Fatal("send after overflow should fail")
	}
	if n != 1 {
		t.Fatalf("onOverflow called %d times, want 1", n)
	}
}

func TestQueueOrderAndDrain(t *testing.T) {
	q := NewQueue(16, func() { t.Fatal("overflow") })
	q.Send(FrJSON, []byte(`{"t":"a"}`))
	q.Send(FrBinary, []byte{9})
	var out bytes.Buffer
	if err := q.Drain(&out); err != nil {
		t.Fatal(err)
	}
	ty, p, err := ReadFrame(&out)
	if err != nil || ty != FrJSON || string(p) != `{"t":"a"}` {
		t.Fatalf("first frame %d %q %v", ty, p, err)
	}
	ty, p, err = ReadFrame(&out)
	if err != nil || ty != FrBinary || p[0] != 9 {
		t.Fatalf("second frame %d %v %v", ty, p, err)
	}
	if out.Len() != 0 {
		t.Fatal("extra bytes")
	}
}

func TestQueueRunStopsOnDone(t *testing.T) {
	q := NewQueue(4, nil)
	done := make(chan struct{})
	close(done)
	if err := q.Run(&bytes.Buffer{}, done); err != nil {
		t.Fatal(err)
	}
}
