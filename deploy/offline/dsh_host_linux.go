package main

import (
	"fmt"
	"os"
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
