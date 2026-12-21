package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// 共享路径安装器允许非 root 的宿主管理目录。逐级打开并锁住真正的 root 站点，
// 后续读写固定在这个描述符下，不跟随父目录改名或换链。只在一键站点上使用其站点锁。
func linkDSHSite(o dshOptions) error {
	site, err := os.Open("/")
	if err != nil {
		return err
	}
	defer func() { _ = site.Close() }()
	for part := range strings.SplitSeq(strings.TrimPrefix(o.site, "/"), "/") {
		fd, err := syscall.Openat(int(site.Fd()), part, syscall.O_DIRECTORY|syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
		if err != nil {
			return errors.New("平台数据根必须是已存在的物理目录")
		}
		_ = site.Close()
		site = os.NewFile(uintptr(fd), part)
	}
	st, err := site.Stat()
	if err != nil || st.Mode() != os.ModeDir|0755 || !dshOwner(st, 0) {
		return errors.New("平台数据根须由 root 管理，权限 0755")
	}
	if err := lockDSHDirectory(site); err != nil {
		return err
	}
	register := func() error {
		if now, err := os.Lstat(o.site); err != nil || !os.SameFile(st, now) {
			return errors.New("平台目录发生变更，拒绝登记")
		}
		for _, suffix := range []string{".upgrade.json", ".restore.json"} {
			if _, err := os.Lstat(o.site + suffix); !os.IsNotExist(err) {
				return errors.New("平台正在升级或恢复，拒绝登记")
			}
		}
		return registerDSHEdge(o, fmt.Sprintf("/proc/self/fd/%d", site.Fd()))
	}
	if _, err := os.Lstat(o.site + ".oneclick"); os.IsNotExist(err) {
		return register()
	} else if err != nil {
		return err
	}
	if st, err := os.Lstat(o.site + ".oneclick-lock"); !os.IsNotExist(err) && (err != nil || st.Mode() != 0600 || !dshOwner(st, 0)) {
		return errors.New("站点锁元数据无效")
	}
	return withLock(o.site, "dsh link", register)
}

func registerDSHEdge(o dshOptions, pinned string) error {
	marker, err := readDSHFile(filepath.Join(pinned, ".auriga-initialized"), 0644)
	if err != nil || !bytes.Contains(marker, []byte("\ndata_root="+o.site+"\n")) {
		return errors.New("需要已在该路径完成初始化的平台站点")
	}
	config := filepath.Join(pinned, "config")
	materials := filepath.Join(config, "materials")
	if err := dshDirectory("", config, 0, 0755, false); err != nil {
		return err
	}
	if err := dshDirectory("", materials, 10001, 0755, false); err != nil {
		return err
	}
	f, err := os.OpenFile(filepath.Join(materials, "identity-keys.json"), os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK|syscall.O_NOCTTY, 0)
	if err != nil {
		return errors.New("未找到平台公开身份公钥")
	}
	defer func() { _ = f.Close() }()
	raw, err := readDSHKeyFile(f, true)
	if err != nil {
		return err
	}
	keys, err := normalizeDSHKeys(raw)
	if err != nil {
		return err
	}
	var caCert []byte
	if o.caCert != "" {
		caCert, err = readDSHCACertSource(o.caCert)
		if err != nil {
			return err
		}
	} else {
		for _, dir := range []string{filepath.Join(config, "tls"), materials} {
			df, err := os.OpenFile(dir, os.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
			if err != nil {
				if os.IsNotExist(err) {
					continue
				}
				return errors.New("站点 CA 证书目录无效或为符号链接")
			}
			dinfo, statErr := df.Stat()
			if statErr != nil || !dinfo.IsDir() ||
				(!dshOwner(dinfo, 0) && !dshOwner(dinfo, 10001)) ||
				dinfo.Mode().Perm()&0022 != 0 {
				_ = df.Close()
				return errors.New("站点 CA 证书目录属主或权限不受保护")
			}
			fd, err := syscall.Openat(int(df.Fd()), "ca.pem", syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK|syscall.O_NOCTTY|syscall.O_CLOEXEC, 0)
			_ = df.Close()
			if err != nil {
				if os.IsNotExist(err) {
					continue
				}
				return errors.New("无法读取站点 CA 证书文件")
			}
			cf := os.NewFile(uintptr(fd), "ca.pem")
			caCert, err = readDSHCACertFile(cf)
			_ = cf.Close()
			if err != nil {
				return err
			}
			break
		}
	}
	// 容器安装器只读已受信的本地记录，不能拿待验证的宿主路径作为 helper 挂载。
	record, err := json.Marshal(struct {
		SchemaVersion int    `json:"schemaVersion"`
		SiteRoot      string `json:"siteRoot"`
		DSHRoot       string `json:"dshRoot"`
		KeysSHA       string `json:"identityKeysSha256"`
	}{1, o.site, o.data, sha256Hex(raw)})
	if err != nil {
		return err
	}
	record = append(record, '\n')
	target := filepath.Join(config, "cloud-agents.json")
	old, err := readDSHFile(target, 0600)
	fresh := os.IsNotExist(err)
	if !fresh && (err != nil || !bytes.Equal(old, record)) {
		return errors.New("平台已有不同或不受保护的云端 DSH 登记，拒绝替换")
	}
	return withDSHData(o, func(_ *os.File) error {
		private := filepath.Join(o.data, ".auriga-dsh")
		access := filepath.Join(o.data, "access")
		entries, err := os.ReadDir(access)
		if err != nil {
			return err
		}
		for _, entry := range entries {
			id := entry.Name()
			if !desktopTenant.MatchString(id) {
				return errors.New("公开访问目录包含未登记条目")
			}
			if _, err := loadDSHState(private, id); err != nil {
				return err
			}
			if err := dshDirectory("", filepath.Join(access, id), 0, 0755, false); err != nil {
				return err
			}
		}
		if err := dshEdge(private, keys, caCert); err != nil {
			return err
		}
		if fresh {
			if err := publishDSHFile(config, target, record, 0600); err != nil {
				return fmt.Errorf("公钥已绑定但平台登记未完成，请重试原命令：%w", err)
			}
		}
		return nil
	})
}
