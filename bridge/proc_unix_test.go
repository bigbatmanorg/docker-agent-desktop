//go:build linux

package main

import (
	"bufio"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// B8: a pid collected before the grace period is killed only if it is still the same process
// (same start time), so a reused pid is never hit.
func TestKillOnlyTheSameProcess(t *testing.T) {
	cmd := exec.Command("sleep", "30")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	pid := cmd.Process.Pid
	info, ok := readProc(pid)
	if !ok || info.start == 0 {
		t.Fatalf("no start time for %d: %+v", pid, info)
	}
	if killSame(pid, info.start+1, syscall.SIGKILL) {
		t.Fatal("killed a process whose start time differs")
	}
	time.Sleep(50 * time.Millisecond)
	if gone(pid) {
		t.Fatal("the process with another start time was killed")
	}
	if !killSame(pid, info.start, syscall.SIGKILL) {
		t.Fatal("did not kill the same process")
	}
	_ = cmd.Wait()
}

// Found in the GUI check of 2026-12-10: after a SIGKILL of serve-managed, a shell command its
// docker-agent had started (`sleep 120 && echo … > crash.txt`) kept running and would still
// have written its file. The next service stops such leftovers, and only those: same session,
// this database's marker, the old service really gone.
func TestSweepServiceLeftovers(t *testing.T) {
	db := "/tmp/test-sweep/" + strconv.Itoa(os.Getpid()) + "/sessions.db"
	leader := exec.Command("sh", "-c", "sleep 300 & echo $!; env -u "+serviceMarkerVar+" sleep 300 & echo $!; wait")
	leader.Env = append(os.Environ(), serviceMarkerVar+"="+db)
	leader.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	out, err := leader.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := leader.Start(); err != nil {
		t.Fatal(err)
	}
	r := bufio.NewReader(out)
	pid := func() int {
		line, err := r.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		p, _ := strconv.Atoi(strings.TrimSpace(line))
		return p
	}
	marked, unmarked := pid(), pid()
	defer func() { _ = syscall.Kill(marked, syscall.SIGKILL); _ = syscall.Kill(unmarked, syscall.SIGKILL) }()

	if n := sweepServiceLeftovers(leader.Process.Pid, db); n != 0 {
		t.Fatalf("swept %d processes while the old service still runs", n)
	}
	_ = leader.Process.Kill()
	_ = leader.Wait()
	if n := sweepServiceLeftovers(leader.Process.Pid, "/other/sessions.db"); n != 0 {
		t.Fatalf("swept %d processes of another database", n)
	}
	if n := sweepServiceLeftovers(leader.Process.Pid, db); n != 1 {
		t.Fatalf("swept %d processes, want 1 (the marked one)", n)
	}
	deadline := time.Now().Add(5 * time.Second)
	for !gone(marked) && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if !gone(marked) {
		t.Fatal("the marked leftover still runs")
	}
	if gone(unmarked) {
		t.Fatal("a process without the marker was stopped")
	}
}
