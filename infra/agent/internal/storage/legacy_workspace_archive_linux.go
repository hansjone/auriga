package storage

import (
	"archive/tar"
	"context"
	"crypto/sha256"
	"fmt"
	"golang.org/x/sys/unix"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"syscall"
)

var legacyArchiveID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// Check cancellation between reads, including for a single large workspace file.
type archiveReader struct {
	ctx    context.Context
	source io.Reader
}

func (r archiveReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.source.Read(p)
}

const archiveFreeReserve = uint64(1 << 30)
const archiveWriteWindow = uint64(8 << 20)

// Budget the actual tar stream, including metadata and padding. This is a
// local reserve check, not a quota or a reservation against other writers.
type archiveBudgetWriter struct {
	target    io.Writer
	available func() (uint64, error)
	remaining uint64
}

func (w *archiveBudgetWriter) Write(p []byte) (int, error) {
	if uint64(len(p)) > w.remaining {
		free, err := w.available()
		if err != nil {
			return 0, err
		}
		if free <= archiveFreeReserve || free-archiveFreeReserve < uint64(len(p)) {
			return 0, fmt.Errorf("legacy archive destination free-space reserve reached")
		}
		w.remaining = min(free-archiveFreeReserve, max(archiveWriteWindow, uint64(len(p))))
	}
	n, err := w.target.Write(p)
	w.remaining -= uint64(n)
	return n, err
}

func archiveAvailable(f *os.File) (uint64, error) {
	var fs syscall.Statfs_t
	if err := syscall.Fstatfs(int(f.Fd()), &fs); err != nil {
		return 0, err
	}
	if fs.Bsize <= 0 {
		return 0, fmt.Errorf("invalid legacy archive filesystem block size")
	}
	block := uint64(fs.Bsize)
	if fs.Bavail > ^uint64(0)/block {
		return 0, fmt.Errorf("invalid legacy archive filesystem capacity")
	}
	return fs.Bavail * block, nil
}

// ArchiveLegacyWorkspace preserves only the legacy workspace, never credentials
// or runtime state from elsewhere in home. archiveDir must already be a private,
// node-owned directory outside instance and pool mounts. Caller must fence the
// legacy generation for the whole call; stopped rechecks the actual process tree.
// This is evidence of a copy, not a discard, reset or migration receipt.
func ArchiveLegacyWorkspace(ctx context.Context, layout *Layout, archiveDir, instance, operation string, stopped func(context.Context) error, publish func(func() error) error) (string, error) {
	if layout == nil || !filepath.IsAbs(layout.InstancesDir) || !filepath.IsAbs(archiveDir) || !legacyArchiveID.MatchString(instance) || !legacyArchiveID.MatchString(operation) || stopped == nil || publish == nil {
		return "", fmt.Errorf("invalid legacy archive input")
	}
	if filepath.Clean(archiveDir) == "/" || AssertUnderRoot(layout.InstancesDir, archiveDir) == nil {
		return "", fmt.Errorf("legacy archive directory must be outside instance storage")
	}
	if err := CheckNoSymlink("/", archiveDir); err != nil {
		return "", err
	}
	info, err := os.Lstat(archiveDir)
	if err != nil || !info.IsDir() || info.Mode().Perm() != 0700 || info.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
		return "", fmt.Errorf("legacy archive directory is not private and node-owned")
	}
	paths, err := layout.For(instance)
	if err != nil {
		return "", err
	}
	source := filepath.Join(paths.Home, "workspace")
	if err := CheckNoSymlink(layout.InstancesDir, source); err != nil {
		return "", err
	}
	if err := stopped(ctx); err != nil {
		return "", err
	}
	anchor, err := os.Open(layout.InstancesDir)
	if err != nil {
		return "", err
	}
	defer func() { _ = anchor.Close() }()
	mount, err := MountID(int(anchor.Fd()))
	if err != nil {
		return "", err
	}
	root := anchor
	for _, part := range []string{instance, "home", "workspace"} {
		next, err := openArchiveEntry(root, part, mount)
		if err != nil {
			return "", err
		}
		defer func() { _ = next.Close() }()
		root = next
	}
	f, err := os.CreateTemp(archiveDir, ".legacy-workspace-")
	if err != nil {
		return "", err
	}
	defer func() { _ = os.Remove(f.Name()) }()
	defer func() { _ = f.Close() }()
	hash := sha256.New()
	stream := tar.NewWriter(&archiveBudgetWriter{
		target:    io.MultiWriter(f, hash),
		available: func() (uint64, error) { return archiveAvailable(f) },
	})
	var size int64
	var entries int64
	var archive func(string, *os.File) error
	archive = func(name string, file *os.File) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		before, err := file.Stat()
		if err != nil {
			return err
		}
		stat := before.Sys().(*syscall.Stat_t)
		if !before.IsDir() && (!before.Mode().IsRegular() || stat.Nlink != 1) {
			return fmt.Errorf("unsupported legacy workspace entry")
		}
		if name == "." && !before.IsDir() {
			return fmt.Errorf("legacy workspace root is not a directory")
		}
		entries++
		if before.Mode().IsRegular() {
			if before.Size() > MemberBytes-size {
				return fmt.Errorf("legacy workspace archive budget exceeded")
			}
			size += before.Size()
		}
		if entries > MemberInodes {
			return fmt.Errorf("legacy workspace archive budget exceeded")
		}
		header, err := tar.FileInfoHeader(before, "")
		if err != nil {
			return err
		}
		header.AccessTime = before.ModTime()
		header.ChangeTime = before.ModTime()
		header.Name = name
		if before.IsDir() {
			header.Name += "/"
		}
		if err := stream.WriteHeader(header); err != nil {
			return err
		}
		if before.IsDir() {
			names, err := file.Readdirnames(int(MemberInodes-entries) + 1)
			if int64(len(names)) > MemberInodes-entries {
				return fmt.Errorf("legacy workspace archive budget exceeded")
			}
			if err != nil && err != io.EOF {
				return err
			}
			sort.Strings(names)
			for _, child := range names {
				next, err := openArchiveEntry(file, child, mount)
				if err != nil {
					return err
				}
				err = archive(filepath.Join(name, child), next)
				closeErr := next.Close()
				if err != nil {
					return err
				}
				if closeErr != nil {
					return closeErr
				}
			}
		} else if _, err = io.CopyN(stream, archiveReader{ctx: ctx, source: file}, before.Size()); err != nil {
			return err
		}
		after, err := file.Stat()
		if err != nil || after.Size() != before.Size() || after.Sys().(*syscall.Stat_t).Ctim != stat.Ctim {
			return fmt.Errorf("legacy workspace changed during archive")
		}
		return nil
	}
	err = archive(".", root)
	if err != nil {
		return "", err
	}
	if err := stream.Close(); err != nil {
		return "", err
	}
	if err := f.Sync(); err != nil {
		return "", err
	}
	if err := f.Close(); err != nil {
		return "", err
	}
	if err := stopped(ctx); err != nil {
		return "", err
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	digest := fmt.Sprintf("%x", hash.Sum(nil))
	final := filepath.Join(archiveDir, instance+"-"+operation+".tar")
	// Keep the desired-generation lock around only the publication, not I/O.
	if err := publish(func() error {
		if err := ctx.Err(); err != nil {
			return err
		}
		err := os.Link(f.Name(), final)
		if os.IsExist(err) {
			return nil
		}
		return err
	}); err != nil {
		return "", err
	}
	// Verify the published artifact, including on retry; never replace it.
	publishedInfo, err := os.Lstat(final)
	if err != nil || !publishedInfo.Mode().IsRegular() || publishedInfo.Mode().Perm() != 0600 || publishedInfo.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
		return "", fmt.Errorf("invalid legacy workspace archive")
	}
	published, err := os.Open(final)
	if err != nil {
		return "", err
	}
	defer func() { _ = published.Close() }()
	opened, err := published.Stat()
	if err != nil || !os.SameFile(publishedInfo, opened) {
		return "", fmt.Errorf("legacy workspace archive changed")
	}
	verify := sha256.New()
	if _, err := io.Copy(verify, archiveReader{ctx: ctx, source: published}); err != nil {
		return "", err
	}
	if fmt.Sprintf("%x", verify.Sum(nil)) != digest {
		return "", fmt.Errorf("legacy workspace archive digest conflict")
	}
	if err := syncArchiveDirectory(archiveDir); err != nil {
		return "", err
	}
	return "sha256:" + digest, nil
}

// Pin the directory entry before checking its mount and type. Reopening the
// validated descriptor through procfs reads the same object even if renamed.
func openArchiveEntry(parent *os.File, name, mount string) (*os.File, error) {
	fd, err := unix.Openat(int(parent.Fd()), name, unix.O_PATH|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	defer func() { _ = unix.Close(fd) }()
	id, err := MountID(fd)
	if err != nil {
		return nil, err
	}
	if id != mount {
		return nil, fmt.Errorf("legacy archive crosses a mount boundary")
	}
	var st unix.Stat_t
	if err := unix.Fstat(fd, &st); err != nil {
		return nil, err
	}
	switch st.Mode & unix.S_IFMT {
	case unix.S_IFDIR, unix.S_IFREG:
		return os.Open("/proc/self/fd/" + strconv.Itoa(fd))
	default:
		return nil, fmt.Errorf("unsupported legacy workspace entry")
	}
}
