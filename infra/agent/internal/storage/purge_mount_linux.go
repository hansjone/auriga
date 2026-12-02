package storage

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

var mountInfoEscapes = strings.NewReplacer(`\040`, " ", `\011`, "\t", `\012`, "\n", `\134`, `\`)

func checkInstancePurgeMounts(root string) error {
	// The operator may place InstancesDir on another filesystem or use a
	// symlink for it. Compare mountpoints against the actual instance path.
	resolved, err := filepath.EvalSymlinks(root)
	if os.IsNotExist(err) {
		return nil // Retry after the tree was already removed.
	}
	if err != nil {
		return err
	}
	resolved, err = filepath.Abs(resolved)
	if err != nil {
		return err
	}
	mounts, err := os.Open("/proc/self/mountinfo")
	if err != nil {
		return fmt.Errorf("inspect instance mount boundaries: %w", err)
	}
	defer func() { _ = mounts.Close() }()
	return rejectInstanceMounts(mounts, resolved)
}

// Linux mountinfo lists bind mounts as well as mounts on a different device.
// Using st_dev alone would miss a bind mount of a sibling on the same volume.
func rejectInstanceMounts(mounts io.Reader, root string) error {
	s := bufio.NewScanner(mounts)
	seen := false
	prefix := strings.TrimSuffix(root, string(filepath.Separator)) + string(filepath.Separator)
	for s.Scan() {
		seen = true
		before, after, found := strings.Cut(s.Text(), " - ")
		fields := strings.Fields(before)
		if !found || len(fields) < 6 || len(strings.Fields(after)) != 3 {
			return fmt.Errorf("invalid instance mount table")
		}
		point := mountInfoEscapes.Replace(fields[4])
		if !filepath.IsAbs(point) {
			return fmt.Errorf("invalid instance mountpoint")
		}
		if point == root || strings.HasPrefix(point, prefix) {
			return fmt.Errorf("cannot purge instance with mountpoint %q", point)
		}
	}
	if err := s.Err(); err != nil {
		return fmt.Errorf("read instance mount boundaries: %w", err)
	}
	if !seen {
		return fmt.Errorf("empty instance mount table")
	}
	return nil
}
