package main

import (
	"errors"
	"syscall"
)

// ERROR_SHARING_VIOLATION (32) and ERROR_ACCESS_DENIED: what a rename returns while a scanner has
// the file open.
func renameIsTransient(err error) bool {
	var errno syscall.Errno
	return errors.As(err, &errno) && (errno == 32 || errno == syscall.ERROR_ACCESS_DENIED)
}
