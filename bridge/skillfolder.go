package main

// stage_skill_folder (1.1 M5): the builder copies a skill folder the user names in chat (a SKILL.md
// with frontmatter, and any references, scripts or assets next to it) into the pending area. The
// window shows its files on the Apply card and writes the tree on Apply; nothing is executed.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

const (
	skillFolderMaxFiles = 500
	skillFolderMaxBytes = 20 << 20
)

var (
	windowsReserved = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$`)
	windowsBadChars = regexp.MustCompile(`[<>:"|?*\\\x00-\x1f]`)
)

// skillFile is one regular file of a skill folder, by its path relative to the folder (with /).
type skillFile struct {
	Rel  string
	Abs  string
	Size int64
	Info fs.FileInfo // from the scan (Lstat): the copy must open this very file
}

// vcsDirs are version-control folders: never copied, because a repository's config can run code
// when git runs inside the skill folder later.
var vcsDirs = map[string]bool{".git": true, ".hg": true, ".svn": true}

// checkPathPart refuses a file or folder name that cannot be written on every supported system.
func checkPathPart(part string) error {
	switch {
	case part == "" || part == "." || part == "..":
		return fmt.Errorf("the name %q is not allowed", part)
	case windowsReserved.MatchString(part):
		return fmt.Errorf("%q is a reserved name on Windows", part)
	case windowsBadChars.MatchString(part):
		return fmt.Errorf("%q has a character that Windows does not allow in a file name", part)
	case strings.HasSuffix(part, ".") || strings.HasSuffix(part, " "):
		return fmt.Errorf("%q ends with a dot or a space, which Windows drops", part)
	}
	return nil
}

// scanSkillFolder lists the regular files of root, refusing what cannot be copied safely: links and
// reparse points, other special files, names Windows cannot hold, two names that differ only in
// case, and more than skillFolderMaxFiles files or skillFolderMaxBytes bytes.
func scanSkillFolder(root string) ([]skillFile, []string, error) {
	if !filepath.IsAbs(root) {
		return nil, nil, errors.New("path must be an absolute path to a folder")
	}
	root = filepath.Clean(root)
	info, err := os.Lstat(root)
	if err != nil {
		return nil, nil, fmt.Errorf("cannot read %s: %w", root, err)
	}
	if info.Mode()&fs.ModeSymlink != 0 || isReparsePoint(info) {
		return nil, nil, fmt.Errorf("%s is a link; name the folder itself", root)
	}
	if !info.IsDir() {
		return nil, nil, fmt.Errorf("%s is not a folder", root)
	}
	var files []skillFile
	var skipped []string
	var total int64
	seen := map[string]string{}
	err = filepath.WalkDir(root, func(p string, d fs.DirEntry, werr error) error {
		if werr != nil {
			return werr
		}
		if p == root {
			return nil
		}
		rel, err := filepath.Rel(root, p)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
			return fmt.Errorf("%s is outside the folder", p)
		}
		rel = filepath.ToSlash(rel)
		if vcsDirs[strings.ToLower(d.Name())] {
			skipped = append(skipped, rel)
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		for _, part := range strings.Split(rel, "/") {
			if err := checkPathPart(part); err != nil {
				return fmt.Errorf("%s: %w", rel, err)
			}
		}
		fi, err := os.Lstat(p)
		if err != nil {
			return err
		}
		if fi.Mode()&fs.ModeSymlink != 0 || isReparsePoint(fi) {
			return fmt.Errorf("%s is a link or a reparse point; links are not copied", rel)
		}
		if !fi.IsDir() && !fi.Mode().IsRegular() {
			return fmt.Errorf("%s is not a regular file", rel)
		}
		key := strings.ToLower(rel)
		if other, dup := seen[key]; dup {
			return fmt.Errorf("%s and %s differ only in case; Windows and macOS cannot hold both", other, rel)
		}
		seen[key] = rel
		if fi.IsDir() {
			return nil
		}
		total += fi.Size()
		files = append(files, skillFile{Rel: rel, Abs: p, Size: fi.Size(), Info: fi})
		if len(files) > skillFolderMaxFiles {
			return fmt.Errorf("the folder has more than %d files", skillFolderMaxFiles)
		}
		if total > skillFolderMaxBytes {
			return fmt.Errorf("the folder holds more than %d MB", skillFolderMaxBytes>>20)
		}
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Rel < files[j].Rel })
	return files, skipped, nil
}

// copySkillFiles copies files into dst (which must not exist), creating folders as needed. A file
// that changed size since the scan is refused, so the limits hold for what is copied.
func copySkillFiles(files []skillFile, dst string) error {
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return err
	}
	for _, f := range files {
		target := filepath.Join(dst, filepath.FromSlash(f.Rel))
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		if err := copyRegular(f, target); err != nil {
			return fmt.Errorf("%s: %w", f.Rel, err)
		}
	}
	return nil
}

func copyRegular(f skillFile, target string) error {
	in, err := os.Open(f.Abs)
	if err != nil {
		return err
	}
	defer in.Close()
	// The opened file must be the one the scan saw: a file or folder swapped for a link since then
	// opens something else and is refused.
	if fi, err := in.Stat(); err != nil || !fi.Mode().IsRegular() || fi.Size() != f.Size || (f.Info != nil && !os.SameFile(fi, f.Info)) {
		return errors.New("the file changed while it was copied")
	}
	// Scripts keep their executable bit; nothing else is carried over.
	mode := os.FileMode(0o644)
	if f.Info != nil && f.Info.Mode().Perm()&0o111 != 0 {
		mode = 0o755
	}
	out, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return err
	}
	n, err := io.Copy(out, io.LimitReader(in, f.Size+1))
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err == nil && n != f.Size {
		err = errors.New("the file changed while it was copied")
	}
	return err
}

func (b *builder) stageSkillFolder(raw json.RawMessage) (string, error) {
	var a struct{ Path, Name, Location, Summary string }
	if err := decodeArgs(raw, &a); err != nil {
		return "", err
	}
	if !skillNameRe.MatchString(a.Name) {
		return "", errors.New("name: lower-case letters, digits and -, at most 64 characters")
	}
	target, err := b.skillPath(a.Location, a.Name)
	if err != nil {
		return "", err
	}
	if _, err := os.Lstat(filepath.Dir(target)); err == nil {
		return "", fmt.Errorf("a skill named %s already exists at %s; choose another name, or change its SKILL.md with stage_skill", a.Name, filepath.Dir(target))
	}
	files, skipped, err := scanSkillFolder(a.Path)
	if err != nil {
		return "", err
	}
	hasSkillMD := false
	for _, f := range files {
		hasSkillMD = hasSkillMD || f.Rel == "SKILL.md"
	}
	if !hasSkillMD {
		return "", errors.New("the folder has no SKILL.md at its top")
	}

	b.mu.Lock()
	defer b.mu.Unlock()
	dirName := "skilldir-" + a.Name
	final := filepath.Join(b.filesDir(), dirName)
	tmp, err := os.MkdirTemp(b.cfgFilesDirEnsured(), dirName+".new-")
	if err != nil {
		return "", err
	}
	if err := copySkillFiles(files, filepath.Join(tmp, "tree")); err != nil {
		_ = os.RemoveAll(tmp)
		return "", err
	}
	// SKILL.md is checked in the copy, so the text checked is the text that is applied.
	text, err := os.ReadFile(filepath.Join(tmp, "tree", "SKILL.md"))
	md := strings.ReplaceAll(string(text), "\r\n", "\n")
	if err != nil || !strings.HasPrefix(md, "---\n") || !regexp.MustCompile(`(?m)^description:\s*\S`).MatchString(md) {
		_ = os.RemoveAll(tmp)
		return "", errors.New("SKILL.md must start with --- frontmatter that has a description")
	}
	_ = os.RemoveAll(final)
	if err := os.Rename(filepath.Join(tmp, "tree"), final); err != nil {
		_ = os.RemoveAll(tmp)
		return "", err
	}
	_ = os.RemoveAll(tmp)
	if err := b.recordLocked(pendingChange{Kind: "skill-folder", Name: a.Name, Layer: a.Location, File: dirName, Summary: a.Summary}); err != nil {
		return "", err
	}
	var size int64
	for _, f := range files {
		size += f.Size
	}
	msg := fmt.Sprintf("Staged skill folder %s: %d files, %d bytes. Nothing is written until the user clicks Apply; new chats find it after that.", a.Name, len(files), size)
	if len(skipped) > 0 {
		msg += " Not copied (version control): " + strings.Join(skipped, ", ") + "."
	}
	return msg, nil
}

// cfgFilesDirEnsured returns files/, created.
func (b *builder) cfgFilesDirEnsured() string {
	_ = os.MkdirAll(b.filesDir(), 0o755)
	return b.filesDir()
}
