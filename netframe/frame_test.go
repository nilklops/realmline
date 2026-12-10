package netframe

import (
	"bytes"
	"testing"
)

func TestFrameRoundTrip(t *testing.T) {
	var buf bytes.Buffer
	for _, p := range [][]byte{nil, {1, 2, 3}, bytes.Repeat([]byte{7}, 100000)} {
		if err := WriteFrame(&buf, FrBinary, p); err != nil {
			t.Fatal(err)
		}
		ty, got, err := ReadFrame(&buf)
		if err != nil || ty != FrBinary || !bytes.Equal(got, p) {
			t.Fatalf("roundtrip: t=%d err=%v len=%d want %d", ty, err, len(got), len(p))
		}
	}
}

func TestFrameTooLarge(t *testing.T) {
	if err := WriteFrame(&bytes.Buffer{}, FrJSON, make([]byte, MaxFrame+1)); err == nil {
		t.Fatal("write over limit should fail")
	}
	hdr := []byte{FrJSON, 0x01, 0x00, 0x40, 0x00} // len = MaxFrame+1, no payload follows
	if _, _, err := ReadFrame(bytes.NewReader(hdr)); err == nil {
		t.Fatal("read over limit should fail")
	}
}

func TestReadFrameMax(t *testing.T) {
	var buf bytes.Buffer
	if err := WriteFrame(&buf, FrBinary, make([]byte, 64)); err != nil {
		t.Fatal(err)
	}
	ty, p, err := ReadFrameMax(&buf, 64)
	if err != nil || ty != FrBinary || len(p) != 64 {
		t.Fatalf("at limit: t=%d len=%d err=%v", ty, len(p), err)
	}
	// One byte over the limit: rejected from the header alone (no payload follows).
	hdr := []byte{FrBinary, 65, 0, 0, 0}
	if _, _, err := ReadFrameMax(bytes.NewReader(hdr), 64); err == nil {
		t.Fatal("over limit should fail")
	}
	// A huge declared length must fail before allocating or reading the body.
	hdr = []byte{FrJSON, 0xff, 0xff, 0xff, 0xff}
	if _, _, err := ReadFrameMax(bytes.NewReader(hdr), 64<<10); err == nil {
		t.Fatal("huge length should fail")
	}
	// max above MaxFrame is capped at MaxFrame.
	hdr = []byte{FrJSON, 0x01, 0x00, 0x40, 0x00}
	if _, _, err := ReadFrameMax(bytes.NewReader(hdr), MaxFrame*2); err == nil {
		t.Fatal("max should be capped at MaxFrame")
	}
	// Truncated payload is an error.
	if _, _, err := ReadFrameMax(bytes.NewReader([]byte{FrJSON, 4, 0, 0, 0, 1, 2}), 64); err == nil {
		t.Fatal("short payload should fail")
	}
}
