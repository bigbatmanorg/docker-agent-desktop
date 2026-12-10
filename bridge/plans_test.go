package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 1.2 M4: the read-only plans command.
func TestPlansArgs(t *testing.T) {
	req := fakeEngine(t, "echo-args")
	code, ev, _ := lastEvent(func(e *emitter) int {
		return runPlans(strings.NewReader(engineLine(req, map[string]any{"action": "list"})), e)
	})
	if code != 0 || ev["event"] != "done" {
		t.Fatalf("list: code %d %v", code, ev)
	}
	rec, _ := os.ReadFile(filepath.Join(req.ConfigDir, "args.txt"))
	want := "plans\nlist\n--json\n--config-dir\n" + req.ConfigDir + "\n--data-dir\n" + req.DataDir + "\n--cache-dir\n" + req.CacheDir + "\nENV "
	if !strings.HasPrefix(string(rec), want) {
		t.Fatalf("list args:\n%s", rec)
	}
	code, _, _ = lastEvent(func(e *emitter) int {
		return runPlans(strings.NewReader(engineLine(req, map[string]any{"action": "get", "name": "release-1_x"})), e)
	})
	rec, _ = os.ReadFile(filepath.Join(req.ConfigDir, "args.txt"))
	if code != 0 || !strings.HasPrefix(string(rec), "plans\nget\n--json\n") || !strings.Contains(string(rec), "\n--cache-dir\n"+req.CacheDir+"\n--\nrelease-1_x\nENV ") {
		t.Fatalf("get args (code %d):\n%s", code, rec)
	}
}

func TestPlansRefusesOtherActionsAndBadNames(t *testing.T) {
	req := fakeEngine(t, "echo-args")
	for _, r := range []map[string]any{
		{"action": "delete", "name": "x"},
		{"action": "create", "name": "x"},
		{"action": ""},
		{"action": "list", "name": "x"},
		{"action": "get", "name": ""},
		{"action": "get", "name": "--help"},
		{"action": "get", "name": "Upper"},
		{"action": "get", "name": "a b"},
		{"action": "get", "name": "../x"},
		{"action": "get", "name": strings.Repeat("a", 129)},
	} {
		code, ev, _ := lastEvent(func(e *emitter) int { return runPlans(strings.NewReader(engineLine(req, r)), e) })
		if code != 1 || ev["event"] != "error" {
			t.Fatalf("%v accepted: %v", r, ev)
		}
	}
	if _, err := os.Stat(filepath.Join(req.ConfigDir, "args.txt")); err == nil {
		t.Fatal("docker-agent ran for a refused request")
	}
}

func TestPlansErrorCodeTimeoutAndSecrets(t *testing.T) {
	notFound := fakeEngine(t, `stderr:1:{"schema_version":"1","error":{"code":"not_found","message":"shared plan \"nope\" not found","scope":"shared","name":"nope"}}\n`)
	code, ev, _ := lastEvent(func(e *emitter) int {
		return runPlans(strings.NewReader(engineLine(notFound, map[string]any{"action": "get", "name": "nope"})), e)
	})
	if code != 1 || ev["reason"] != "not_found" || ev["message"] != `shared plan "nope" not found` {
		t.Fatalf("not found: code %d %v", code, ev)
	}
	failing := fakeEngine(t, "fail")
	code, ev, all := lastEvent(func(e *emitter) int {
		return runPlans(strings.NewReader(engineLine(failing, map[string]any{"action": "list"})), e)
	})
	if code != 1 || !strings.Contains(ev["message"].(string), "boom") || strings.Contains(all, "sk-test-secret-123456") {
		t.Fatalf("fail: code %d %s", code, all)
	}
	old := plansLimit
	plansLimit = 500 * time.Millisecond
	defer func() { plansLimit = old }()
	code, ev, _ = lastEvent(func(e *emitter) int {
		return runPlans(strings.NewReader(engineLine(fakeEngine(t, "sleep"), map[string]any{"action": "list"})), e)
	})
	if code != 1 || ev["reason"] != "timeout" {
		t.Fatalf("timeout: code %d %v", code, ev)
	}
}
