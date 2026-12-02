//go:build linux

package runtime

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

func verifyEmptyPoolHistory(ctx context.Context, mount, members string) error {
	return inspectEmptyPoolHistory(ctx, mount, members, trustedXFSHistoryMount, historyMountID)
}

func historyMountID(fd int) (string, error) {
	b, err := os.ReadFile("/proc/self/fdinfo/" + strconv.Itoa(fd))
	if err != nil {
		return "", err
	}
	for _, line := range strings.Split(string(b), "\n") {
		if id, ok := strings.CutPrefix(line, "mnt_id:"); ok {
			id = strings.TrimSpace(id)
			if n, err := strconv.ParseUint(id, 10, 64); err == nil && n > 0 {
				return id, nil
			}
			break
		}
	}
	return "", fmt.Errorf("filesystem mount identity unavailable")
}

func trustedXFSHistoryMount(mount, id string, fd int) error {
	var stat unix.Statfs_t
	if err := unix.Fstatfs(fd, &stat); err != nil || stat.Type != unix.XFS_SUPER_MAGIC {
		return fmt.Errorf("configured history mount is not XFS")
	}
	f, err := os.Open("/proc/self/mountinfo")
	if err != nil {
		return err
	}
	defer f.Close()
	return confirmHistoryMount(f, mount, id)
}

func confirmHistoryMount(r io.Reader, mount, id string) error {
	// Mountinfo encodes blanks, tab, LF and backslash in mountpoint names.
	escaped := strings.NewReplacer("\\", `\134`, " ", `\040`, "\t", `\011`, "\n", `\012`).Replace(mount)
	scanner := bufio.NewScanner(r)
	for scanner.Scan() {
		line := scanner.Text()
		left, right, ok := strings.Cut(line, " - ")
		fields, fs := strings.Fields(left), strings.Fields(right)
		if ok && len(fields) >= 6 && fields[0] == id && fields[4] == escaped && len(fs) >= 3 && fs[0] == "xfs" {
			return nil
		}
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	return fmt.Errorf("configured XFS history mount does not match opened directory")
}

// Open each part beneath mount by descriptor with NOFOLLOW. Compare the mount
// ID at each step, not just st_dev (a bind mount can use the same device).
// Unlike openat2, these facilities also work on the supported EL7 kernel.
func inspectEmptyPoolHistory(ctx context.Context, mount, members string, verifyMount func(string, string, int) error, mountID func(int) (string, error)) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	rel, err := filepath.Rel(mount, members)
	if err != nil || !filepath.IsAbs(mount) || !filepath.IsAbs(members) || filepath.Clean(mount) != mount ||
		filepath.Clean(members) != members || rel == "." || rel == ".." || strings.HasPrefix(rel, "../") {
		return fmt.Errorf("invalid empty history mount boundary")
	}
	const flags = unix.O_RDONLY | unix.O_CLOEXEC | unix.O_DIRECTORY | unix.O_NOFOLLOW
	fd, err := unix.Open("/", flags, 0)
	if err != nil {
		return err
	}
	defer func() { _ = unix.Close(fd) }()
	openPart := func(part string) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		next, err := unix.Openat(fd, part, flags, 0)
		if err != nil {
			return err
		}
		_ = unix.Close(fd)
		fd = next
		return nil
	}
	if mount != "/" {
		for _, part := range strings.Split(strings.TrimPrefix(mount, "/"), "/") {
			if err := openPart(part); err != nil {
				return fmt.Errorf("open configured history mount: %w", err)
			}
		}
	}
	id, err := mountID(fd)
	if err != nil {
		return err
	}
	if err := verifyMount(mount, id, fd); err != nil {
		return err
	}
	openSameMount := func(part string) error {
		if err := openPart(part); err != nil {
			return err
		}
		currentMount, err := mountID(fd)
		if err != nil {
			// ENOENT from /proc is not proof the history path is absent.
			return fmt.Errorf("opened directory mount identity unavailable: %v", err)
		}
		if currentMount != id {
			return fmt.Errorf("pool history path crosses the configured XFS mount")
		}
		return nil
	}
	for _, part := range strings.Split(rel, "/") {
		if err := openSameMount(part); err != nil {
			return fmt.Errorf("open shared member root: %w", err)
		}
	}
	for _, part := range []string{".host", ".dsh", "sessions"} {
		if err := openSameMount(part); errors.Is(err, unix.ENOENT) {
			return ctx.Err()
		} else if err != nil {
			return fmt.Errorf("open shared history path: %w", err)
		}
	}
	f := os.NewFile(uintptr(fd), "shared session history")
	fd = -1 // os.File owns this descriptor now.
	defer f.Close()
	entries, err := f.Readdirnames(1)
	if len(entries) != 0 {
		return fmt.Errorf("nonempty shared session history is outside empty recovery scope")
	}
	if errors.Is(err, io.EOF) {
		return ctx.Err()
	}
	if err != nil {
		return err
	}
	return fmt.Errorf("shared session history emptiness unconfirmed")
}
