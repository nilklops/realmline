// Package netframe implements the reliable-stream framing and the bounded
// per-client send queue.
package netframe

import (
	"encoding/binary"
	"fmt"
	"io"
)

// Frame types.
const (
	FrJSON   uint8 = 1 // UTF-8 JSON object with a "t" field
	FrBinary uint8 = 2 // binary payload (layout defined by later tasks)
)

// MaxFrame is the largest payload (4 MB) accepted or written.
const MaxFrame = 4 << 20

var le = binary.LittleEndian

// WriteFrame writes u8 type | u32 len LE | payload as a single Write.
func WriteFrame(w io.Writer, t uint8, payload []byte) error {
	if len(payload) > MaxFrame {
		return fmt.Errorf("netframe: payload %d exceeds %d", len(payload), MaxFrame)
	}
	buf := make([]byte, 5+len(payload))
	buf[0] = t
	le.PutUint32(buf[1:], uint32(len(payload)))
	copy(buf[5:], payload)
	_, err := w.Write(buf)
	return err
}

// ReadFrame reads one frame of at most MaxFrame bytes. The length is checked
// before any allocation. Use it for frames from a trusted peer (the server).
func ReadFrame(r io.Reader) (t uint8, payload []byte, err error) {
	return ReadFrameMax(r, MaxFrame)
}

// ReadFrameMax reads one frame whose payload is at most max bytes (and never
// more than MaxFrame). The length is checked before any allocation, so an
// untrusted peer cannot make the reader allocate more than max bytes.
func ReadFrameMax(r io.Reader, max int) (t uint8, payload []byte, err error) {
	if max > MaxFrame {
		max = MaxFrame
	}
	var hdr [5]byte
	if _, err = io.ReadFull(r, hdr[:]); err != nil {
		return 0, nil, err
	}
	n := le.Uint32(hdr[1:])
	if max < 0 || uint64(n) > uint64(max) {
		return 0, nil, fmt.Errorf("netframe: frame length %d exceeds %d", n, max)
	}
	payload = make([]byte, n)
	if _, err = io.ReadFull(r, payload); err != nil {
		return 0, nil, err
	}
	return hdr[0], payload, nil
}
