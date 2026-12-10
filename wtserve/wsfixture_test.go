package wtserve

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"testing"

	"ryoiki/sim"

	"github.com/coder/websocket"
)

// wsFixture is client/src/fixtures/wsframes.json: the WebSocket framing
// pinned for both sides (client/src/transport.test.ts reads it too).
type wsFixture struct {
	Valid []struct {
		Name    string `json:"name"`
		Kind    byte   `json:"kind"`
		Payload string `json:"payload"`
		Message string `json:"message"`
	} `json:"valid"`
	Invalid []struct {
		Name    string `json:"name"`
		Message string `json:"message"`
	} `json:"invalid"`
	Bundles []struct {
		Name  string `json:"name"`
		Parts []struct {
			Kind    byte   `json:"kind"`
			Payload string `json:"payload"`
		} `json:"parts"`
		Message string `json:"message"`
	} `json:"bundles"`
}

// TestWSFixtureBundles: a bundle is exactly the fixture's message, and
// splits back into its parts.
func TestWSFixtureBundles(t *testing.T) {
	f := loadWSFixture(t)
	if len(f.Bundles) == 0 {
		t.Fatal("no bundles")
	}
	for _, c := range f.Bundles {
		b := []byte{WSKindBundle}
		for _, p := range c.Parts {
			b = AppendBundlePart(b, p.Kind, unhex(t, p.Payload))
		}
		if !bytes.Equal(b, unhex(t, c.Message)) {
			t.Fatalf("%s: %x", c.Name, b)
		}
		i := 0
		if err := SplitBundle(b[1:], func(k byte, p []byte) {
			if k != c.Parts[i].Kind || !bytes.Equal(p, unhex(t, c.Parts[i].Payload)) {
				t.Fatalf("%s part %d", c.Name, i)
			}
			i++
		}); err != nil || i != len(c.Parts) {
			t.Fatalf("%s: %v, %d parts", c.Name, err, i)
		}
	}
}

func loadWSFixture(t *testing.T) wsFixture {
	t.Helper()
	b, err := os.ReadFile("../client/src/fixtures/wsframes.json")
	if err != nil {
		t.Fatal(err)
	}
	var f wsFixture
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	if len(f.Valid) == 0 || len(f.Invalid) == 0 {
		t.Fatal("empty fixture")
	}
	return f
}

func unhex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// TestWSFixture: the browser's bytes (the shared fixture) arrive as the
// payload on the server's stream / datagram queue, the server's writes go
// out as exactly the fixture's message, and the fixture's invalid
// messages end the session. The datagram payload is a real input
// datagram (sim.DecodeInputs).
func TestWSFixture(t *testing.T) {
	f := loadWSFixture(t)
	for _, c := range f.Valid {
		t.Run(c.Name, func(t *testing.T) {
			payload, msg := unhex(t, c.Payload), unhex(t, c.Message)
			srv, cli := wsPair(t)
			ctx := tctx(t)
			// client → server
			if err := cli.Write(ctx, websocket.MessageBinary, msg); err != nil {
				t.Fatal(err)
			}
			switch c.Kind {
			case WSKindStream:
				if len(payload) > 0 {
					got := make([]byte, len(payload))
					if _, err := io.ReadFull(srv.Stream(), got); err != nil || !bytes.Equal(got, payload) {
						t.Fatalf("stream read %x %v, want %x", got, err, payload)
					}
				}
			case WSKindDatagram:
				got, err := srv.ReceiveDatagram(ctx)
				if err != nil || !bytes.Equal(got, payload) {
					t.Fatalf("datagram %x %v, want %x", got, err, payload)
				}
				if len(payload) > 0 {
					recs, err := sim.DecodeInputs(payload, nil)
					if err != nil || len(recs) != 1 || recs[0].Seq != 42 || recs[0].Buttons != sim.BtnFwd || recs[0].Yaw != 1.5 || recs[0].Slot != 2 {
						t.Fatalf("input datagram decodes to %+v %v", recs, err)
					}
				}
			default:
				t.Fatalf("kind %d", c.Kind)
			}
			// server → client
			var err error
			if c.Kind == WSKindStream {
				_, err = srv.Stream().Write(payload)
			} else {
				err = srv.SendDatagram(payload)
			}
			if err != nil {
				t.Fatal(err)
			}
			typ, got, err := cli.Read(ctx)
			if err != nil || typ != websocket.MessageBinary || !bytes.Equal(got, msg) {
				t.Fatalf("server wrote %v %x %v, want binary %x", typ, got, err, msg)
			}
		})
	}
	for _, c := range f.Invalid {
		t.Run("invalid "+c.Name, func(t *testing.T) {
			srv, cli := wsPair(t)
			if err := cli.Write(tctx(t), websocket.MessageBinary, unhex(t, c.Message)); err != nil {
				t.Fatal(err)
			}
			if code := waitClosed(t, srv, cli); code != websocket.StatusUnsupportedData {
				t.Fatalf("close status %v, want %v", code, websocket.StatusUnsupportedData)
			}
		})
	}
}
