package network

import (
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"
)

func lockV2SigningState(path string) (*os.File, error) {
	dir, err := os.Lstat(filepath.Dir(path))
	if err != nil || !dir.IsDir() || dir.Mode().Perm()&0022 != 0 {
		return nil, errV2Signer
	}
	name := path + ".lock"
	fd, err := unix.Open(name, unix.O_RDWR|unix.O_NOFOLLOW|unix.O_CLOEXEC|unix.O_NONBLOCK|unix.O_CREAT, 0600)
	if err != nil {
		return nil, errV2Signer
	}
	file := os.NewFile(uintptr(fd), name)
	var stat unix.Stat_t
	if unix.Fstat(fd, &stat) != nil || stat.Mode != unix.S_IFREG|0600 || stat.Nlink != 1 || stat.Uid != uint32(os.Geteuid()) ||
		unix.Flock(fd, unix.LOCK_EX|unix.LOCK_NB) != nil {
		_ = file.Close()
		return nil, errV2Signer
	}
	return file, nil
}
