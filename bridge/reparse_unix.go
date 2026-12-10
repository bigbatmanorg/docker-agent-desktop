//go:build !windows

package main

import "io/fs"

// isReparsePoint: there are no reparse points outside Windows; symbolic links are refused by mode.
func isReparsePoint(fs.FileInfo) bool { return false }
