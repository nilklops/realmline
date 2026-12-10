package devbot

import (
	"context"
	"errors"
	"io"
	"time"

	"ryoiki/netframe"
)

// Session is one live connection as a client sees it: the control stream
// (frames both ways) and the datagram channel.
type Session struct {
	Stream  io.ReadWriter
	Send    func([]byte) error                    // C→S datagram
	Receive func(context.Context) ([]byte, error) // S→C datagram (blocks)
	TickHz  int                                   // 0 = 30
}

// maxServerFrame bounds what a bot accepts from the server (netframe's limit).
const maxServerFrame = netframe.MaxFrame

// Player is what Run drives: a war Bot. Run calls it from one
// goroutine only.
type Player interface {
	JoinFrame() []byte
	HandleFrame(t uint8, p []byte)
	HandleDatagram(d []byte)
	Tick() (dgram []byte, frames [][]byte)
}

// finisher is a Player that can be done with its session (Run returns nil
// after the tick that finished it).
type finisher interface{ Finished() bool }

// Run plays b over s until the stream ends or ctx is done: it sends the
// join frame, then on every tick (TickHz, the server's tick rate) feeds the
// frames and datagrams received since the last tick to the bot, runs Tick
// and sends its input datagram and command frames. A Player with a
// Finished method ends the run (nil) once it reports true. Everything that
// touches the bot runs on this goroutine.
func Run(ctx context.Context, b Player, s Session) error {
	if err := netframe.WriteFrame(s.Stream, netframe.FrJSON, b.JoinFrame()); err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	type frame struct {
		t uint8
		p []byte
	}
	frames := make(chan frame, 1024)
	readErr := make(chan error, 1)
	go func() {
		for {
			t, p, err := netframe.ReadFrameMax(s.Stream, maxServerFrame)
			if err != nil {
				readErr <- err
				return
			}
			select {
			case frames <- frame{t, p}:
			case <-ctx.Done():
				return
			}
		}
	}()
	dgrams := make(chan []byte, 64)
	go func() {
		for {
			d, err := s.Receive(ctx)
			if err != nil {
				return
			}
			select {
			case dgrams <- d:
			default: // unreliable: drop when the bot is behind
			}
		}
	}()
	hz := s.TickHz
	if hz <= 0 {
		hz = 30
	}
	tk := time.NewTicker(time.Second / time.Duration(hz))
	defer tk.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-readErr:
			// deliver what arrived before the end (an error frame)
			for len(frames) > 0 {
				f := <-frames
				b.HandleFrame(f.t, f.p)
			}
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		case <-tk.C:
		}
	drain:
		for {
			select {
			case f := <-frames:
				b.HandleFrame(f.t, f.p)
			case d := <-dgrams:
				b.HandleDatagram(d)
			default:
				break drain
			}
		}
		dg, cmds := b.Tick()
		if dg != nil {
			_ = s.Send(append([]byte(nil), dg...)) // unreliable; the next tick resends
		}
		for _, p := range cmds {
			if err := netframe.WriteFrame(s.Stream, netframe.FrJSON, p); err != nil {
				return err
			}
		}
		if f, ok := b.(finisher); ok && f.Finished() {
			return nil
		}
	}
}
