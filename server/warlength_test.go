package main

import (
	"errors"
	"testing"
)

// -war-sec (a battle room's 試合時間) is taken in 0..maxWarSec.
func TestWarSecOption(t *testing.T) {
	o, err := parseOptions([]string{"-war-sec", "900", "-static", ""})
	if err != nil || o.warSec != 900 {
		t.Fatalf("-war-sec 900: %v %+v", err, o)
	}
	if o, err := parseOptions([]string{"-static", ""}); err != nil || o.warSec != 0 {
		t.Fatalf("default: %v", err)
	}
	for _, v := range []string{"-1", "3601"} {
		if _, err := parseOptions([]string{"-war-sec", v}); !errors.Is(err, errOption) {
			t.Fatalf("-war-sec %s: %v", v, err)
		}
	}
}
