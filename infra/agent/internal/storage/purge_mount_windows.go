package storage

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/windows"
)

func checkInstancePurgeMounts(root string) error {
	return filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			if path == root && os.IsNotExist(err) {
				return nil // Retry after the tree was already removed.
			}
			return err
		}
		// WalkDir does not follow symlinks. Inspect raw Windows attributes as
		// mount points and junctions may not report Go's ModeSymlink.
		info, err := entry.Info()
		if err != nil {
			return err
		}
		attrs, ok := info.Sys().(*syscall.Win32FileAttributeData)
		if !ok {
			return fmt.Errorf("cannot inspect instance mount boundary %q", path)
		}
		if attrs.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
			return fmt.Errorf("cannot purge instance with reparse point %q", path)
		}
		return nil
	})
}
