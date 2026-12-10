//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// A junction is a reparse point that is not a symbolic link (no privilege needed to create it).
func TestStageSkillFolderRefusesAJunction(t *testing.T) {
	b := testBuilder(t, "exit:0:")
	src := writeTree(t, map[string]string{"SKILL.md": skillMD})
	outside := writeTree(t, map[string]string{"secret.txt": "s"})
	if out, err := exec.Command("cmd", "/c", "mklink", "/J", filepath.Join(src, "refs"), outside).CombinedOutput(); err != nil {
		t.Fatalf("mklink /J: %v %s", err, out)
	}
	if _, err := stageFolder(t, b, src, "pdf-tools", "folder"); err == nil || !strings.Contains(err.Error(), "reparse point") {
		t.Fatalf("a junction was followed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(b.filesDir(), "skilldir-pdf-tools")); !os.IsNotExist(err) {
		t.Fatal("something was staged")
	}
}

// Windows paths: a folder with a drive letter and spaces; the copy keeps sub-folders.
func TestStageSkillFolderWindowsPaths(t *testing.T) {
	b := testBuilder(t, "exit:0:")
	src := writeTree(t, map[string]string{"SKILL.md": skillMD, "references/deep/a b.md": "x"})
	if !filepath.IsAbs(src) || filepath.VolumeName(src) == "" {
		t.Fatalf("not a drive path: %s", src)
	}
	if _, err := stageFolder(t, b, src, "pdf-tools", "user"); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(filepath.Join(b.filesDir(), "skilldir-pdf-tools", "references", "deep", "a b.md")); err != nil || string(got) != "x" {
		t.Fatalf("%v %q", err, got)
	}
	// Forward slashes in the path work too.
	b2 := testBuilder(t, "exit:0:")
	if _, err := stageFolder(t, b2, filepath.ToSlash(src), "pdf-tools", "folder"); err != nil {
		t.Fatal(err)
	}
}
