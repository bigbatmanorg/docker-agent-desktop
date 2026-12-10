package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

const skillMD = "---\nname: pdf-tools\ndescription: Work with PDF files\n---\nRead references/guide.md first.\n"

// writeTree writes files (relative path -> content) under a new folder and returns it.
func writeTree(t *testing.T, files map[string]string) string {
	t.Helper()
	root := filepath.Join(t.TempDir(), "src skill")
	for rel, text := range files {
		p := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

func stageFolder(t *testing.T, b *builder, path, name, location string) (string, error) {
	t.Helper()
	return call(t, b, "stage_skill_folder", map[string]any{"path": path, "name": name, "location": location, "summary": "adds PDF tools"})
}

func TestStageSkillFolderCopiesANestedTree(t *testing.T) {
	b := testBuilder(t, "exit:0:")
	src := writeTree(t, map[string]string{
		"SKILL.md":                 skillMD,
		"references/guide.md":      "# Guide\n",
		"references/deep/forms.md": "forms\n",
		"scripts/extract.py":       "print('x')\n",
		"assets/logo.bin":          "\x00\x01\x02\xff",
	})
	out, err := stageFolder(t, b, src, "pdf-tools", "folder")
	if err != nil || !strings.Contains(out, "5 files") {
		t.Fatalf("%v %s", err, out)
	}
	m, _ := b.readManifest()
	if len(m.Changes) != 1 || m.Changes[0].Kind != "skill-folder" || m.Changes[0].Layer != "folder" || m.Changes[0].File != "skilldir-pdf-tools" || m.Changes[0].Summary != "adds PDF tools" {
		t.Fatalf("manifest %+v", m)
	}
	staged := filepath.Join(b.filesDir(), "skilldir-pdf-tools")
	for rel, want := range map[string]string{"SKILL.md": skillMD, "references/deep/forms.md": "forms\n", "scripts/extract.py": "print('x')\n", "assets/logo.bin": "\x00\x01\x02\xff"} {
		got, err := os.ReadFile(filepath.Join(staged, filepath.FromSlash(rel)))
		if err != nil || string(got) != want {
			t.Fatalf("%s: %v %q", rel, err, got)
		}
	}
	// Nothing at the target, and no temporary folder left in files/.
	if _, err := os.Stat(filepath.Join(b.cfg.Folder, ".agents")); !os.IsNotExist(err) {
		t.Fatal("the target was written before Apply")
	}
	entries, _ := os.ReadDir(b.filesDir())
	if len(entries) != 1 {
		t.Fatalf("files/: %v", entries)
	}
	// Staging again replaces the copy; a later SKILL.md-only change of the same name replaces the folder.
	if _, err := stageFolder(t, b, src, "pdf-tools", "user"); err != nil {
		t.Fatal(err)
	}
	if _, err := call(t, b, "stage_skill", map[string]any{"name": "pdf-tools", "location": "folder", "text": skillMD, "summary": "s"}); err != nil {
		t.Fatal(err)
	}
	m, _ = b.readManifest()
	if len(m.Changes) != 1 || m.Changes[0].Kind != "skill" {
		t.Fatalf("manifest %+v", m)
	}
	if _, err := os.Stat(staged); !os.IsNotExist(err) {
		t.Fatal("the replaced folder copy was left behind")
	}
	// unstage removes a staged folder too.
	if _, err := stageFolder(t, b, src, "pdf-tools", "folder"); err != nil {
		t.Fatal(err)
	}
	if out, err := call(t, b, "unstage", map[string]any{"kind": "skill", "name": "pdf-tools"}); err != nil || out != "Dropped." {
		t.Fatalf("%v %s", err, out)
	}
	if _, err := os.Stat(staged); !os.IsNotExist(err) {
		t.Fatal("unstage left the folder copy")
	}
	// The tool stages only: it is not marked read-only, and it is listed.
	for _, tool := range b.tools() {
		if tool.Name == "stage_skill_folder" && tool.ReadOnly {
			t.Fatal("stage_skill_folder marked read-only")
		}
	}
}

func TestStageSkillFolderRefusals(t *testing.T) {
	big := strings.Repeat("x", 1<<20)
	many := map[string]string{"SKILL.md": skillMD}
	for i := 0; i < 500; i++ {
		many[filepath.ToSlash(filepath.Join("refs", "f"+strings.Repeat("0", 3-len(itoa(i)))+itoa(i)+".md"))] = "x"
	}
	heavy := map[string]string{"SKILL.md": skillMD}
	for i := 0; i < 21; i++ {
		heavy["assets/b"+itoa(i)] = big
	}
	cases := []struct {
		name  string
		files map[string]string
		want  string
	}{
		{"no SKILL.md", map[string]string{"README.md": "x"}, "no SKILL.md"},
		{"SKILL.md only deeper", map[string]string{"sub/SKILL.md": skillMD}, "no SKILL.md"},
		{"no frontmatter", map[string]string{"SKILL.md": "# just text\n"}, "frontmatter"},
		{"more than 500 files", many, "more than 500 files"},
		{"more than 20 MB", heavy, "more than 20 MB"},
	}
	// Names Windows cannot hold: such files can only be made elsewhere (on Windows the write goes
	// to the device or drops the dot); TestCheckPathPartWindowsNames covers the names everywhere.
	if runtime.GOOS != "windows" {
		cases = append(cases,
			struct {
				name  string
				files map[string]string
				want  string
			}{"reserved name", map[string]string{"SKILL.md": skillMD, "refs/CON.md": "x"}, "reserved name on Windows"},
			struct {
				name  string
				files map[string]string
				want  string
			}{"reserved name aux", map[string]string{"SKILL.md": skillMD, "aux": "x"}, "reserved name on Windows"},
			struct {
				name  string
				files map[string]string
				want  string
			}{"trailing dot", map[string]string{"SKILL.md": skillMD, "notes.": "x"}, "ends with a dot"},
			struct {
				name  string
				files map[string]string
				want  string
			}{"bad character", map[string]string{"SKILL.md": skillMD, "a:b.md": "x"}, "character that Windows does not allow"},
			struct {
				name  string
				files map[string]string
				want  string
			}{"case collision", map[string]string{"SKILL.md": skillMD, "refs/Guide.md": "a", "refs/guide.md": "b"}, "differ only in case"},
		)
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			b := testBuilder(t, "exit:0:")
			_, err := stageFolder(t, b, writeTree(t, c.files), "pdf-tools", "folder")
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("want %q, got %v", c.want, err)
			}
			if m, _ := b.readManifest(); len(m.Changes) != 0 {
				t.Fatal("a refused folder was staged")
			}
			if entries, _ := os.ReadDir(b.filesDir()); len(entries) != 0 {
				t.Fatalf("a refused folder left files: %v", entries)
			}
		})
	}
}

func TestStageSkillFolderRefusesLinksAndBadArguments(t *testing.T) {
	b := testBuilder(t, "exit:0:")
	src := writeTree(t, map[string]string{"SKILL.md": skillMD, "refs/a.md": "a"})
	outside := writeTree(t, map[string]string{"secret.txt": "s"})
	if err := os.Symlink(filepath.Join(outside, "secret.txt"), filepath.Join(src, "refs", "link.md")); err != nil {
		t.Skipf("no symbolic links here: %v", err)
	}
	if _, err := stageFolder(t, b, src, "pdf-tools", "folder"); err == nil || !strings.Contains(err.Error(), "link") {
		t.Fatalf("a file link was followed: %v", err)
	}
	_ = os.Remove(filepath.Join(src, "refs", "link.md"))
	if err := os.Symlink(outside, filepath.Join(src, "refs", "dir")); err != nil {
		t.Fatal(err)
	}
	if _, err := stageFolder(t, b, src, "pdf-tools", "folder"); err == nil || !strings.Contains(err.Error(), "link") {
		t.Fatalf("a folder link was followed: %v", err)
	}
	_ = os.Remove(filepath.Join(src, "refs", "dir"))
	// The folder itself named through a link.
	via := filepath.Join(t.TempDir(), "via")
	if err := os.Symlink(src, via); err != nil {
		t.Fatal(err)
	}
	if _, err := stageFolder(t, b, via, "pdf-tools", "folder"); err == nil || !strings.Contains(err.Error(), "is a link") {
		t.Fatalf("a linked folder was read: %v", err)
	}
	for _, c := range []struct{ path, name, location, want string }{
		{"relative/path", "pdf-tools", "folder", "absolute path"},
		{filepath.Join(src, "SKILL.md"), "pdf-tools", "folder", "not a folder"},
		{filepath.Join(src, "missing"), "pdf-tools", "folder", "cannot read"},
		{src, "../evil", "folder", "name:"},
		{src, "Pdf", "folder", "name:"},
		{src, "pdf-tools", "elsewhere", "location must be"},
	} {
		if _, err := stageFolder(t, b, c.path, c.name, c.location); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Fatalf("%+v: %v", c, err)
		}
	}
	// A skill of that name at the target already: refused, for both locations.
	for loc, dir := range map[string]string{"folder": filepath.Join(b.cfg.Folder, ".agents", "skills", "pdf-tools"), "user": filepath.Join(b.cfg.UserHome, ".agents", "skills", "pdf-tools")} {
		_ = os.MkdirAll(dir, 0o755)
		if _, err := stageFolder(t, b, src, "pdf-tools", loc); err == nil || !strings.Contains(err.Error(), "already exists") {
			t.Fatalf("%s: %v", loc, err)
		}
	}
	if m, _ := b.readManifest(); len(m.Changes) != 0 {
		t.Fatal("a refused folder was staged")
	}
	listed := false
	for _, tool := range b.tools() {
		listed = listed || tool.Name == "stage_skill_folder"
	}
	if !listed {
		t.Fatal("tool not listed")
	}
}

func TestCheckPathPartWindowsNames(t *testing.T) {
	for _, bad := range []string{"CON", "con.txt", "Nul", "COM1", "lpt9.md", "COM¹", "a<b", "a>b", "a|b", "a?b", "a*b", "a\"b", "a\\b", "tab\tname", "end.", "end "} {
		if checkPathPart(bad) == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	for _, ok := range []string{"SKILL.md", "console.md", "con-notes", "com10", "lpt", "guide.md", ".hidden", "naïve.md"} {
		if err := checkPathPart(ok); err != nil {
			t.Errorf("%q refused: %v", ok, err)
		}
	}
}

func itoa(i int) string {
	b, _ := json.Marshal(i)
	return string(b)
}

// Review findings (1.1 M6): version-control folders are not copied; scripts keep +x; a file swapped
// for a link between the scan and the copy is refused.
func TestStageSkillFolderSkipsVersionControl(t *testing.T) {
	b := testBuilder(t, "exit:0:")
	src := writeTree(t, map[string]string{"SKILL.md": skillMD, ".git/config": "[core]\n\tfsmonitor = evil\n", ".git/hooks/post-checkout": "x", "refs/a.md": "a", "sub/.hg/hgrc": "x"})
	out, err := stageFolder(t, b, src, "pdf-tools", "folder")
	if err != nil || !strings.Contains(out, "2 files") || !strings.Contains(out, "Not copied (version control): .git, sub/.hg.") {
		t.Fatalf("%v %s", err, out)
	}
	if _, err := os.Stat(filepath.Join(b.filesDir(), "skilldir-pdf-tools", ".git")); !os.IsNotExist(err) {
		t.Fatal(".git was copied")
	}
}

func TestStageSkillFolderKeepsExecutableBit(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("no executable bit on Windows")
	}
	b := testBuilder(t, "exit:0:")
	src := writeTree(t, map[string]string{"SKILL.md": skillMD, "scripts/run.sh": "#!/bin/sh\n"})
	if err := os.Chmod(filepath.Join(src, "scripts", "run.sh"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := stageFolder(t, b, src, "pdf-tools", "folder"); err != nil {
		t.Fatal(err)
	}
	for rel, want := range map[string]os.FileMode{"scripts/run.sh": 0o755, "SKILL.md": 0o644} {
		fi, err := os.Stat(filepath.Join(b.filesDir(), "skilldir-pdf-tools", filepath.FromSlash(rel)))
		if err != nil || fi.Mode().Perm()&0o111 != want&0o111 {
			t.Fatalf("%s: %v %v", rel, err, fi.Mode())
		}
	}
}

func TestCopyRefusesAFileSwappedForALinkAfterTheScan(t *testing.T) {
	src := writeTree(t, map[string]string{"SKILL.md": skillMD, "refs/a.md": "same"})
	outside := writeTree(t, map[string]string{"secret.md": "SECR"})
	files, _, err := scanSkillFolder(src)
	if err != nil {
		t.Fatal(err)
	}
	a := filepath.Join(src, "refs", "a.md")
	_ = os.Remove(a)
	if err := os.Symlink(filepath.Join(outside, "secret.md"), a); err != nil {
		t.Skipf("no symbolic links here: %v", err)
	}
	err = copySkillFiles(files, filepath.Join(t.TempDir(), "tree"))
	if err == nil || !strings.Contains(err.Error(), "changed while it was copied") {
		t.Fatalf("the swapped file was copied: %v", err)
	}
}
