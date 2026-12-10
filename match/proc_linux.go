package match

import (
	"os/exec"
	"syscall"
)

// setProcAttr makes a match process die with the lobby (SIGKILL when the
// lobby exits, is killed or crashes, so no orphan keeps its ports) and puts
// it in its own process group (a ^C in the lobby's terminal reaches the
// lobby only; the lobby kills its matches itself).
func setProcAttr(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL, Setpgid: true}
}
