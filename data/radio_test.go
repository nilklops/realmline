package data

import "testing"

func TestRadioData(t *testing.T) {
	r, err := LoadRadio()
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"gather", "help", "attack", "retreat", "defend", "enemy", "heal", "barrage", "ok", "thanks", "nice", "sorry"} {
		if !r.HasLine(id) {
			t.Errorf("line %q missing", id)
		}
	}
	if len(r.Lines) != 12 || !r.HasVoice("m1") || !r.HasVoice("f1") || r.HasLine("") || r.HasVoice("x") {
		t.Errorf("radio data: %d lines, voices %v", len(r.Lines), r.Voices)
	}
	if _, err := parseRadio([]byte(`{"window_ms":1,"window_max":1,"voices":[{"id":"a"}],"lines":[{"id":"x","text":"t"},{"id":"x","text":"t"}]}`)); err == nil {
		t.Error("repeated line accepted")
	}
}
