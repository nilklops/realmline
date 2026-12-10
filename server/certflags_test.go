package main

import "testing"

// TestCertFileFlags: the lobby passes its certificate files to the match.
func TestCertFileFlags(t *testing.T) {
	o, err := parseOptions([]string{"-cert-file", "/c/play.crt", "-key-file", "/c/play.key"})
	if err != nil || o.certFile != "/c/play.crt" || o.keyFile != "/c/play.key" {
		t.Fatalf("%+v %v", o, err)
	}
	if _, err := parseOptions([]string{"-cert-file", "/c/play.crt"}); err == nil {
		t.Fatal("-cert-file without -key-file must be refused")
	}
}
