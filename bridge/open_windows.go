//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var assocQueryString = windows.NewLazySystemDLL("shlwapi.dll").NewProc("AssocQueryStringW")

// hasOpenCommand reports whether the file type of p has a program registered to open it.
// Without ASSOCF_INIT_IGNOREUNKNOWN an unknown type maps to "Unknown", whose open verb is the
// "How do you want to open this file?" chooser.
func hasOpenCommand(p string) bool {
	const assocfInitIgnoreUnknown = 0x00000400
	const assocstrCommand = 1
	ext, err := windows.UTF16PtrFromString(filepath.Ext(p))
	if err != nil {
		return false
	}
	verb, _ := windows.UTF16PtrFromString("open")
	var n uint32
	hr, _, _ := assocQueryString.Call(assocfInitIgnoreUnknown, assocstrCommand, uintptr(unsafe.Pointer(ext)), uintptr(unsafe.Pointer(verb)), 0, uintptr(unsafe.Pointer(&n)))
	return (hr == 0 || hr == 1) && n > 1 // S_OK or S_FALSE (length only)
}

// systemOpen opens a folder in Explorer and a file with its registered program (ShellExecute
// "open"; no cmd.exe, so characters such as & in the path are not interpreted). A file type
// without a registered program (.yaml on a fresh Windows) opens in Notepad instead of the chooser.
func systemOpen(p string) error {
	isURL := strings.HasPrefix(p, "http://") || strings.HasPrefix(p, "https://")
	var st os.FileInfo
	if !isURL {
		var err error
		if st, err = os.Stat(p); err != nil {
			return err
		}
	}
	if isURL || st.IsDir() || hasOpenCommand(p) {
		verb, _ := windows.UTF16PtrFromString("open")
		file, err := windows.UTF16PtrFromString(p)
		if err != nil {
			return err
		}
		return windows.ShellExecute(0, verb, file, nil, nil, windows.SW_SHOWNORMAL)
	}
	notepad := "notepad.exe"
	if root := os.Getenv("SystemRoot"); root != "" {
		notepad = filepath.Join(root, "notepad.exe")
	}
	cmd := exec.Command(notepad, p)
	// Outside the helper's kill-on-close Job Object: the editor must outlive the helper.
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_BREAKAWAY_FROM_JOB}
	if err := cmd.Start(); err != nil {
		cmd = exec.Command(notepad, p)
		if err := cmd.Start(); err != nil {
			return err
		}
	}
	go func() { _ = cmd.Wait() }()
	return nil
}
