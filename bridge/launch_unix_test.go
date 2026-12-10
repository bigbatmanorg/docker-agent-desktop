//go:build linux

package main

import (
	"errors"
	"os"
	"strconv"
	"strings"
)

// sessionOf is the session id of a process (field 6 of /proc/<pid>/stat).
func sessionOf(pid int) (int, error) {
	b, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return 0, err
	}
	s := string(b)
	i := strings.LastIndexByte(s, ')')
	if i < 0 {
		return 0, errors.New("bad stat")
	}
	f := strings.Fields(s[i+1:])
	if len(f) < 4 {
		return 0, errors.New("bad stat")
	}
	return strconv.Atoi(f[3])
}
