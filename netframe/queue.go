package netframe

import (
	"io"
	"sync"
)

type frame struct {
	t uint8
	p []byte
}

// Queue is a bounded per-client send queue. Send is called from the game-loop
// goroutine, Run from the client's writer goroutine. Frames are never dropped
// silently: on overflow onOverflow fires once and Send reports false.
type Queue struct {
	ch         chan frame
	onOverflow func()
	once       sync.Once
	mu         sync.Mutex
	overflowed bool
}

// NewQueue makes a queue holding up to capacity frames (the server uses 8192).
func NewQueue(capacity int, onOverflow func()) *Queue {
	return &Queue{ch: make(chan frame, capacity), onOverflow: onOverflow}
}

// Send enqueues a frame without blocking. The payload is not copied: the caller
// must not mutate it afterwards. Returns false if the queue is full
// (onOverflow is called exactly once) or already overflowed.
func (q *Queue) Send(t uint8, payload []byte) bool {
	q.mu.Lock()
	if q.overflowed {
		q.mu.Unlock()
		return false
	}
	select {
	case q.ch <- frame{t, payload}:
		q.mu.Unlock()
		return true
	default:
		q.overflowed = true
		q.mu.Unlock()
		q.once.Do(func() {
			if q.onOverflow != nil {
				q.onOverflow()
			}
		})
		return false
	}
}

// Run writes queued frames to w until done is closed (returns nil) or a write fails.
func (q *Queue) Run(w io.Writer, done <-chan struct{}) error {
	for {
		select {
		case <-done:
			return nil
		case f := <-q.ch:
			if err := WriteFrame(w, f.t, f.p); err != nil {
				return err
			}
		}
	}
}

// Drain writes the frames queued right now to w without blocking for more.
// Use it only when no Run goroutine is active (tests, shutdown).
func (q *Queue) Drain(w io.Writer) error {
	for {
		select {
		case f := <-q.ch:
			if err := WriteFrame(w, f.t, f.p); err != nil {
				return err
			}
		default:
			return nil
		}
	}
}

// Len is how many frames wait in the queue (perf probe: send backlog).
func (q *Queue) Len() int { return len(q.ch) }
