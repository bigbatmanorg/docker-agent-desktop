package main

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// extractMembers writes the files called names (each at any depth) of the archive at archivePath
// (.tar.gz or .zip) next to the archive, with perm, then deletes the archive (agent-desktop ships a
// helper next to its program on Linux, milestone 18). Each name is a plain file name, never a path.
func extractMembers(archivePath string, names []string, perm os.FileMode) error {
	for _, name := range names {
		if name == "" || strings.ContainsAny(name, `/\`) || name == "." || name == ".." {
			return errors.New("--extract takes plain file names")
		}
		dest := filepath.Join(filepath.Dir(archivePath), name)
		var err error
		switch {
		case strings.HasSuffix(archivePath, ".tar.gz") || strings.HasSuffix(archivePath, ".tgz"):
			err = extractFromTarGz(archivePath, name, dest, perm)
		case strings.HasSuffix(archivePath, ".zip"):
			err = extractFromZip(archivePath, name, dest, perm)
		default:
			err = errors.New("the archive must end in .tar.gz or .zip")
		}
		if err != nil {
			return err
		}
	}
	_ = os.Remove(archivePath)
	return nil
}

func writeExtracted(r io.Reader, dest string, perm os.FileMode) error {
	if perm == 0 {
		perm = 0o644
	}
	tmp, err := os.CreateTemp(filepath.Dir(dest), filepath.Base(dest)+".part-*")
	if err != nil {
		return err
	}
	if _, err := io.Copy(tmp, io.LimitReader(r, 512<<20)); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	if !isWindows() {
		if err := os.Chmod(tmp.Name(), perm); err != nil {
			os.Remove(tmp.Name())
			return err
		}
	}
	if err := renameDownloaded(tmp.Name(), dest); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	return nil
}

func extractFromTarGz(archivePath, name, dest string, perm os.FileMode) error {
	f, err := os.Open(archivePath)
	if err != nil {
		return err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	tr := tar.NewReader(gz)
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return fmt.Errorf("%s is not in the archive", name)
		}
		if err != nil {
			return err
		}
		if h.Typeflag == tar.TypeReg && path.Base(h.Name) == name {
			return writeExtracted(tr, dest, perm)
		}
	}
}

func extractFromZip(archivePath, name, dest string, perm os.FileMode) error {
	z, err := zip.OpenReader(archivePath)
	if err != nil {
		return err
	}
	defer z.Close()
	for _, f := range z.File {
		if !f.FileInfo().IsDir() && path.Base(f.Name) == name {
			rc, err := f.Open()
			if err != nil {
				return err
			}
			defer rc.Close()
			return writeExtracted(rc, dest, perm)
		}
	}
	return fmt.Errorf("%s is not in the archive", name)
}
