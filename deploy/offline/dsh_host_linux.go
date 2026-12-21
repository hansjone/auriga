package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"syscall"
)

// 锁根目录本身，避免预存的锁文件、硬链接和首次部署时创建/删除锁文件的竞态。
func lockDSHDirectory(f *os.File) error {
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return fmt.Errorf("无法获取 DSH 目录锁，若有其他操作请稍后重试：%w", err)
	}
	return nil
}

func dshOwner(info os.FileInfo, uid int) bool {
	st, ok := info.Sys().(*syscall.Stat_t)
	return ok && int(st.Uid) == uid && int(st.Gid) == uid && (info.IsDir() || st.Nlink == 1)
}

// 平台安装器以 10001:10001 发布公开公钥，也允许 root 提供受保护的副本。
// 逐级相对已打开的目录取文件，禁止跟随链接，避免 FIFO 阻塞读操作。
func readDSHKeySource(path string) ([]byte, error) {
	invalid := errors.New("拒绝不受保护的身份公钥路径，请检查常规文件、属主、权限和大小")
	f, err := os.Open("/")
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	parts := strings.Split(strings.TrimPrefix(path, "/"), "/")
	for i, part := range parts {
		dir, err := f.Stat()
		if err != nil {
			return nil, err
		}
		uid, err := fileOwnerUID(dir)
		if err != nil || !dir.IsDir() || uid != 0 && uid != 10001 ||
			dir.Mode().Perm()&0022 != 0 && (uid != 0 || dir.Mode()&os.ModeSticky == 0) {
			return nil, invalid
		}
		flags := syscall.O_RDONLY | syscall.O_CLOEXEC | syscall.O_NOFOLLOW | syscall.O_NONBLOCK | syscall.O_NOCTTY
		if i < len(parts)-1 {
			flags |= syscall.O_DIRECTORY
		}
		fd, err := syscall.Openat(int(f.Fd()), part, flags, 0)
		if err != nil {
			return nil, invalid
		}
		_ = f.Close()
		f = os.NewFile(uintptr(fd), part)
	}
	raw, err := readDSHKeyFile(f, false)
	if err != nil {
		return nil, err
	}
	return normalizeDSHKeys(raw)
}

func readDSHKeyFile(f *os.File, installed bool) ([]byte, error) {
	invalid := errors.New("身份公钥必须是权限受保护的常规公开文件")
	info, err := f.Stat()
	if err != nil || info.Mode()&^0644 != 0 || info.Mode()&0400 == 0 ||
		installed && (info.Mode() != 0644 || !dshOwner(info, 10001)) ||
		!dshOwner(info, 0) && !dshOwner(info, 10001) || info.Size() <= 0 || info.Size() > dshKeysLimit {
		return nil, invalid
	}
	raw, err := io.ReadAll(io.LimitReader(f, dshKeysLimit+1))
	if err != nil {
		return nil, invalid
	}
	after, err := f.Stat()
	if err != nil || int64(len(raw)) != info.Size() || info.Sys().(*syscall.Stat_t).Ctim != after.Sys().(*syscall.Stat_t).Ctim {
		return nil, invalid
	}
	return raw, nil
}

func readDSHCACertSource(path string) ([]byte, error) {
	invalid := errors.New("站点 CA 证书必须是权限受保护的常规公开文件")
	f, err := os.Open("/")
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	parts := strings.Split(strings.TrimPrefix(path, "/"), "/")
	for i, part := range parts {
		flags := syscall.O_RDONLY | syscall.O_CLOEXEC | syscall.O_NOFOLLOW | syscall.O_NONBLOCK | syscall.O_NOCTTY
		if i < len(parts)-1 {
			flags |= syscall.O_DIRECTORY
		}
		fd, err := syscall.Openat(int(f.Fd()), part, flags, 0)
		if err != nil {
			return nil, invalid
		}
		_ = f.Close()
		f = os.NewFile(uintptr(fd), part)
	}
	info, err := f.Stat()
	if err != nil || info.Mode()&^0644 != 0 || info.Mode()&0400 == 0 ||
		!dshOwner(info, 0) && !dshOwner(info, 10001) || info.Size() <= 0 || info.Size() > dshCACertLimit {
		return nil, invalid
	}
	raw, err := io.ReadAll(io.LimitReader(f, dshCACertLimit+1))
	if err != nil {
		return nil, invalid
	}
	after, err := f.Stat()
	if err != nil || int64(len(raw)) != info.Size() || info.Sys().(*syscall.Stat_t).Ctim != after.Sys().(*syscall.Stat_t).Ctim {
		return nil, invalid
	}
	return normalizeDSHCACert(raw)
}
