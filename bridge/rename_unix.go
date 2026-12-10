//go:build !windows

package main

// A rename on Unix does not fail because another process has the file open.
func renameIsTransient(error) bool { return false }
