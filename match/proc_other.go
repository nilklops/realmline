//go:build !linux

package match

import "os/exec"

// setProcAttr: no parent-death signal outside Linux; the lobby kills its
// matches on a normal shutdown (Pool.Close).
func setProcAttr(*exec.Cmd) {}
