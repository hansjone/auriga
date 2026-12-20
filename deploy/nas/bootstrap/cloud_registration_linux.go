package main

import (
	"fmt"
	"io"
	"os"

	"golang.org/x/sys/unix"
)

func cloudRegistrationFile(path string, uid uint32, mode os.FileMode, limit int64) ([]byte, error) {
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), path)
	defer func() { _ = f.Close() }()
	var before, after, pathStat unix.Stat_t
	valid := func(s unix.Stat_t) bool {
		return s.Uid == uid && s.Gid == uid && s.Nlink == 1 && s.Mode&unix.S_IFMT == unix.S_IFREG && s.Mode&07777 == uint32(mode) && s.Size > 0 && s.Size <= limit
	}
	if unix.Fstat(fd, &before) != nil || !valid(before) {
		return nil, fmt.Errorf("cloud registration leaf metadata refused")
	}
	raw, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return nil, err
	}
	if unix.Fstat(fd, &after) != nil || unix.Lstat(path, &pathStat) != nil || !valid(after) || !sameNASMetadata(before, after) || !sameNASMetadata(after, pathStat) || before.Size != after.Size || before.Mtim != after.Mtim || before.Ctim != after.Ctim || int64(len(raw)) > limit {
		clear(raw)
		return nil, fmt.Errorf("cloud registration leaf changed")
	}
	return raw, nil
}

func cloudRegistrationDir(path string, uid uint32, mode uint32) error {
	var s unix.Stat_t
	if unix.Lstat(path, &s) != nil || s.Mode&unix.S_IFMT != unix.S_IFDIR || s.Mode&07777 != mode || s.Uid != uid || s.Gid != uid {
		return fmt.Errorf("cloud registration directory metadata refused")
	}
	return nil
}

// The directory is opened with the installation owner's metadata checks.
// Only the public signing keys may be used to bind a cloud directory.
func cloudSigningKeys(base string) ([]byte, error) {
	const leaf = "identity-keys.json"
	current, err := openNASSourceRoot(base)
	if err != nil {
		return nil, err
	}
	defer current.Close()
	var before, opened, after unix.Stat_t
	valid := func(s unix.Stat_t) bool {
		return s.Mode&unix.S_IFMT == unix.S_IFREG && s.Mode&07777 == 0644 && s.Uid == 10001 && s.Gid == 10001 && s.Nlink == 1 && s.Size > 0 && s.Size <= 16<<10
	}
	if unix.Fstatat(int(current.Fd()), leaf, &before, unix.AT_SYMLINK_NOFOLLOW) != nil || !valid(before) {
		return nil, fmt.Errorf("cloud signing keys metadata refused")
	}
	fd, err := unix.Openat(int(current.Fd()), leaf, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC|unix.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	file := os.NewFile(uintptr(fd), leaf)
	defer file.Close()
	if unix.Fstat(fd, &opened) != nil || !sameNASMetadata(before, opened) {
		return nil, fmt.Errorf("cloud signing keys changed")
	}
	raw, err := io.ReadAll(io.LimitReader(file, 16<<10+1))
	if err != nil {
		return nil, err
	}
	if unix.Fstatat(int(current.Fd()), leaf, &after, unix.AT_SYMLINK_NOFOLLOW) != nil || !valid(after) || !sameNASMetadata(opened, after) || before.Size != after.Size || before.Mtim != after.Mtim || before.Ctim != after.Ctim || len(raw) > 16<<10 {
		return nil, fmt.Errorf("cloud signing keys changed while reading")
	}
	return raw, nil
}
