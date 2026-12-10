// A stand-in for docker-agent in the helper's lifecycle tests. It ignores its arguments.
//
//	FAKE_MODE=ready              print "Listening on", answer /health
//	FAKE_MODE=slow               like ready, after 3 s
//	FAKE_MODE=silent             print nothing, sleep
//	FAKE_MODE=exit-after-ready   like ready; start a grandchild that keeps stdout and stderr, exit 3 after 1 s
//	FAKE_MODE=hold               sleep (the grandchild)
//
// FAKE_PIDFILE: append this process id as one line.
package main

import (
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"time"
)

func main() {
	if pf := os.Getenv("FAKE_PIDFILE"); pf != "" {
		f, err := os.OpenFile(pf, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
		if err == nil {
			fmt.Fprintln(f, os.Getpid())
			f.Close()
		}
	}
	switch os.Getenv("FAKE_MODE") {
	case "silent", "hold":
		time.Sleep(10 * time.Minute)
	case "slow":
		time.Sleep(3 * time.Second)
		serve()
	case "exit-after-ready":
		self, _ := os.Executable()
		gc := exec.Command(self)
		gc.Env = append(os.Environ(), "FAKE_MODE=hold")
		gc.Stdout = os.Stdout
		gc.Stderr = os.Stderr
		if err := gc.Start(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		go serve()
		time.Sleep(time.Second)
		os.Exit(3)
	default:
		serve()
	}
}

func serve() {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		os.Exit(1)
	}
	fmt.Printf("Listening on %s\n", ln.Addr())
	http.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) })
	_ = http.Serve(ln, nil)
}
