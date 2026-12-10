//go:build windows

package main

import (
	"errors"
	"os"

	"golang.org/x/sys/windows"
)

const memoryLockRange = ^uint32(0)

// tryLockFile takes an exclusive LockFileEx without blocking (the range docker-agent locks);
// busy is true when another process holds it.
func tryLockFile(f *os.File) (busy bool, err error) {
	var ol windows.Overlapped
	err = windows.LockFileEx(windows.Handle(f.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, memoryLockRange, memoryLockRange, &ol)
	return err != nil && (errors.Is(err, windows.ERROR_LOCK_VIOLATION) || errors.Is(err, windows.ERROR_SHARING_VIOLATION)), err
}

func unlockLockFile(f *os.File) error {
	var ol windows.Overlapped
	return windows.UnlockFileEx(windows.Handle(f.Fd()), 0, memoryLockRange, memoryLockRange, &ol)
}

// tryLockFileShared takes a shared LockFileEx without blocking; busy is true when an exclusive
// holder exists.
func tryLockFileShared(f *os.File) (busy bool, err error) {
	var ol windows.Overlapped
	err = windows.LockFileEx(windows.Handle(f.Fd()), windows.LOCKFILE_FAIL_IMMEDIATELY, 0, memoryLockRange, memoryLockRange, &ol)
	return err != nil && (errors.Is(err, windows.ERROR_LOCK_VIOLATION) || errors.Is(err, windows.ERROR_SHARING_VIOLATION)), err
}
