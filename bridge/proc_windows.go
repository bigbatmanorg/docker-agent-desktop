//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// job holds every process this helper starts. KILL_ON_JOB_CLOSE: when the helper exits for any
// reason, including TerminateProcess, Windows closes the handle and kills the whole tree.
var job windows.Handle

// prepareProcessTree puts the helper itself into a new kill-on-close Job Object, so every child
// and grandchild starts inside it (no window between start and assignment).
func prepareProcessTree() error {
	h, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return fmt.Errorf("CreateJobObject: %w", err)
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(h, windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info))); err != nil {
		windows.CloseHandle(h)
		return fmt.Errorf("SetInformationJobObject: %w", err)
	}
	if err := windows.AssignProcessToJobObject(h, windows.CurrentProcess()); err != nil {
		windows.CloseHandle(h)
		return fmt.Errorf("AssignProcessToJobObject: %w", err)
	}
	job = h
	return nil
}

func startChild(cmd *exec.Cmd, started chan<- error, after func()) {
	// No console window for docker-agent, whatever console the helper has.
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	if err := cmd.Start(); err != nil {
		started <- err
		return
	}
	started <- nil
	after()
}

// stopTree ends docker-agent. Its own children die with the job when the helper exits.
func stopTree(p *runtimeProc) {
	_ = p.cmd.Process.Kill()
	select {
	case <-p.exited:
	case <-time.After(5 * time.Second):
	}
}

func processAlive(pid int) bool {
	h, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return err == windows.ERROR_ACCESS_DENIED
	}
	defer windows.CloseHandle(h)
	ev, err := windows.WaitForSingleObject(h, 0)
	return err == nil && ev == uint32(windows.WAIT_TIMEOUT)
}

func stopSignals() []os.Signal { return []os.Signal{os.Interrupt, syscall.SIGTERM} }

// ignoreBrokenPipe: Windows has no SIGPIPE; a write to a closed pipe returns an error.
func ignoreBrokenPipe() {}

// reapOrphans: nothing to do on Windows (no zombies; the Job Object holds the tree).
func reapOrphans(keep int) {}

// hideWindow keeps a console program from opening a console window.
func hideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
}

// sweepServiceLeftovers: nothing to do on Windows. The helper's kill-on-close Job Object ends
// docker-agent and everything it started when the helper dies, also when it is killed.
func sweepServiceLeftovers(oldPID int, sessionDB string) int { return 0 }
