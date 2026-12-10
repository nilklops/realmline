package match

import (
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"
)

func testKey(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return pub, priv
}

func samplePayload(exp time.Time) TicketPayload {
	return TicketPayload{
		Acct: "a1", Name: "ゆうしゃ", Style: "guardian", Loadout: []string{"s1", "s2"},
		Horse: map[string]string{"saddle": "saddle_war"},
		Mode:  "war_5", Match: "8210-1.1", Team: 1, Exp: exp.Unix(),
	}
}

func TestTicketRoundTrip(t *testing.T) {
	pub, priv := testKey(t)
	now := time.Unix(1_800_000_000, 0)
	p := samplePayload(now.Add(60 * time.Second))
	tk := SignTicket(priv, p)
	if strings.Count(tk, ".") != 1 || strings.ContainsAny(tk, "+/=") {
		t.Fatalf("ticket is not base64url(payload).base64url(sig): %q", tk)
	}
	got, err := VerifyTicket(pub, tk, now)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, p) {
		t.Fatalf("payload changed:\n got %+v\nwant %+v", got, p)
	}
	// valid up to and including the exp second
	if _, err := VerifyTicket(pub, tk, now.Add(60*time.Second)); err != nil {
		t.Fatalf("at exp: %v", err)
	}
}

func TestTicketExpired(t *testing.T) {
	pub, priv := testKey(t)
	now := time.Unix(1_800_000_000, 0)
	tk := SignTicket(priv, samplePayload(now.Add(60*time.Second)))
	if _, err := VerifyTicket(pub, tk, now.Add(61*time.Second)); !errors.Is(err, ErrTicketExpired) {
		t.Fatalf("err = %v, want ErrTicketExpired", err)
	}
}

func TestTicketTampered(t *testing.T) {
	pub, priv := testKey(t)
	now := time.Unix(1_800_000_000, 0)
	tk := SignTicket(priv, samplePayload(now.Add(60*time.Second)))
	body, sig, _ := strings.Cut(tk, ".")

	other := samplePayload(now.Add(60 * time.Second))
	other.Team = 0 // a player trying to switch sides
	forged := strings.Split(SignTicket(priv, other), ".")[0] + "." + sig

	otherPub, _ := testKey(t)
	flip := []byte(body)
	flip[3] ^= 1
	for name, bad := range map[string]string{
		"swapped payload": forged,
		"flipped byte":    string(flip) + "." + sig,
		"no dot":          body + sig,
		"empty":           "",
		"bad base64":      body + ".!!!",
		"short sig":       body + "." + sig[:10],
	} {
		if _, err := VerifyTicket(pub, bad, now); !errors.Is(err, ErrTicketBad) {
			t.Errorf("%s: err = %v, want ErrTicketBad", name, err)
		}
	}
	if _, err := VerifyTicket(otherPub, tk, now); !errors.Is(err, ErrTicketBad) {
		t.Errorf("other key: err = %v, want ErrTicketBad", err)
	}
}

func TestTicketCarriesWeapons(t *testing.T) {
	pub, priv := testKey(t)
	now := time.Unix(1_800_000_000, 0)
	p := samplePayload(now.Add(60 * time.Second))
	p.Weapons = []string{"flame_axe"}
	got, err := VerifyTicket(pub, SignTicket(priv, p), now)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got.Weapons, []string{"flame_axe"}) {
		t.Fatalf("weapons = %v, want [flame_axe]", got.Weapons)
	}
	// a ticket of an older lobby (no weapons field) owns nothing
	got, err = VerifyTicket(pub, SignTicket(priv, samplePayload(now.Add(60*time.Second))), now)
	if err != nil {
		t.Fatal(err)
	}
	if got.Weapons != nil {
		t.Fatalf("weapons = %#v, want nil", got.Weapons)
	}
}
