package main

import (
	"fmt"
	"os"
	"strings"
	"testing"
	"time"
)

// The test binary doubles as a fake docker-agent for sub-commands that run it once (title, doctor,
// debug toolsets/skills/oauth): with DOCKER_AGENT_DESKTOP_FAKE_ENGINE set it acts as described there and exits.
//
//	DOCKER_AGENT_DESKTOP_FAKE_ENGINE=echo-args  writes its arguments to FAKE_ARGS_FILE, prints "title from fake"
//	DOCKER_AGENT_DESKTOP_FAKE_ENGINE=fail       prints "boom $FAKE_SECRET" to stderr, exits 3
//	DOCKER_AGENT_DESKTOP_FAKE_ENGINE=leak       prints "key=$FAKE_SECRET" and "Leaky title" to stdout
//	DOCKER_AGENT_DESKTOP_FAKE_ENGINE=sleep      sleeps 30 s
//	DOCKER_AGENT_DESKTOP_FAKE_ENGINE=stdout:<t> prints <t> (\n for newlines) and exits 0
//	DOCKER_AGENT_DESKTOP_FAKE_ENGINE=exit:<n>:<t> prints <t> to stdout and exits n
//	DOCKER_AGENT_DESKTOP_FAKE_ENGINE=stderr:<n>:<t> prints <t> to stderr and exits n
func TestMain(m *testing.M) {
	mode := os.Getenv("DOCKER_AGENT_DESKTOP_FAKE_ENGINE")
	if mode == "" {
		os.Exit(m.Run())
	}
	secret := os.Getenv("FAKE_SECRET")
	switch {
	case mode == "echo-args":
		// Arguments and one variable go to FAKE_ARGS_FILE; stdout gets the title.
		rec := strings.Join(os.Args[1:], "\n") + "\nENV DOCKER_AGENT_DEFAULT_MODEL=" + os.Getenv("DOCKER_AGENT_DEFAULT_MODEL") + "\nCWD " + mustGetwd() + "\n"
		_ = os.WriteFile(os.Getenv("FAKE_ARGS_FILE"), []byte(rec), 0o600)
		fmt.Println("noise line")
		fmt.Println("title from fake")
	case mode == "fail":
		fmt.Fprintln(os.Stderr, "\x1b[31mboom\x1b[0m "+secret)
		os.Exit(3)
	case mode == "leak":
		fmt.Println("key=" + secret)
		fmt.Println("Leaky title")
	case mode == "sleep":
		time.Sleep(30 * time.Second)
	case strings.HasPrefix(mode, "stdout:"):
		fmt.Print(strings.ReplaceAll(strings.TrimPrefix(mode, "stdout:"), `\n`, "\n"))
	case strings.HasPrefix(mode, "stderr:"):
		parts := strings.SplitN(mode, ":", 3)
		var n int
		fmt.Sscanf(parts[1], "%d", &n)
		fmt.Fprint(os.Stderr, strings.ReplaceAll(parts[2], `\n`, "\n"))
		os.Exit(n)
	case strings.HasPrefix(mode, "exit:"):
		parts := strings.SplitN(mode, ":", 3)
		var n int
		fmt.Sscanf(parts[1], "%d", &n)
		fmt.Print(strings.ReplaceAll(parts[2], `\n`, "\n"))
		os.Exit(n)
	}
	os.Exit(0)
}

// fakeEngine makes the test binary the "runtime" of a request, in the given mode. It returns a
// request whose env file holds FAKE_SECRET-like key lines.
func fakeEngine(t *testing.T, mode string) engineRequest {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	env := dir + string(os.PathSeparator) + ".env"
	if err := os.WriteFile(env, []byte("ANTHROPIC_API_KEY=sk-test-secret-123456\nexport OTHER_KEY=\"quoted-secret-abcdef\"\nSHORT=abc\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DOCKER_AGENT_DESKTOP_FAKE_ENGINE", mode)
	t.Setenv("FAKE_SECRET", "sk-test-secret-123456")
	t.Setenv("FAKE_ARGS_FILE", dir+string(os.PathSeparator)+"args.txt")
	return engineRequest{Runtime: exe, ConfigDir: dir, DataDir: dir, CacheDir: dir, EnvFile: env, Env: map[string]string{"DOCKER_AGENT_DEFAULT_MODEL": "endpoint/m"}}
}

func mustGetwd() string {
	d, _ := os.Getwd()
	return d
}
