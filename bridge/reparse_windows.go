//go:build windows

package main

import (
	"io/fs"
	"syscall"
)

// isReparsePoint reports a Windows reparse point (symbolic link, junction, mount point, cloud
// placeholder): a skill folder must not contain one (1.1 M5).
func isReparsePoint(info fs.FileInfo) bool {
	d, ok := info.Sys().(*syscall.Win32FileAttributeData)
	return ok && d.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0
}
