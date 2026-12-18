package main

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

func dshCommand(args []string, out io.Writer) error {
	o, err := parseDSH(args)
	if err != nil {
		return err
	}
	return withDSHData(o, func() error {
		ctx, cancel := depsSignalContext()
		defer cancel()
		d, err := newDSHDocker(ctx, o.data)
		if err != nil {
			return err
		}
		return runDSH(o, out, d)
	})
}

// 只逐级创建受信父目录的直接子目录；已存在的只核验，不跟链接也不调整权限。
func dshDirectory(p string, uid int, mode os.FileMode, create bool) error {
	if create {
		if err := os.Mkdir(p, 0700); err == nil {
			if err := os.Chown(p, uid, uid); err != nil {
				return err
			}
			if err := os.Chmod(p, mode); err != nil {
				return err
			}
		} else if !os.IsExist(err) {
			return err
		}
	}
	info, err := os.Lstat(p)
	if err != nil {
		return err
	}
	if info.Mode() != os.ModeDir|mode || !dshOwner(info, uid) {
		return fmt.Errorf("拒绝非目录、链接、权限或属主不符的 DSH 路径 %s（要求 %d:%d %04o）", p, uid, uid, mode)
	}
	return nil
}

func withDSHData(o dshOptions, work func() error) error {
	// 按根到叶检查。允许 /tmp 这样的 root sticky 祖先，已有目标仍须 root 私有。
	for p := "/"; ; {
		info, err := os.Lstat(p)
		if err != nil {
			return err
		}
		uid, err := fileOwnerUID(info)
		if err != nil || !info.IsDir() || uid != 0 || info.Mode().Perm()&0022 != 0 && info.Mode()&os.ModeSticky == 0 {
			return fmt.Errorf("DSH 祖先目录不受 root 保护或为符号链接：%s", p)
		}
		for _, marker := range []string{filepath.Join(p, ".auriga-dsh"), p + ".oneclick"} {
			if _, err := os.Lstat(marker); !os.IsNotExist(err) {
				return fmt.Errorf("拒绝嵌套在已有部署目录内：%s", p)
			}
		}
		if p == filepath.Dir(o.data) {
			break
		}
		part, _, _ := strings.Cut(strings.TrimPrefix(strings.TrimPrefix(o.data, p), "/"), "/")
		p = filepath.Join(p, part)
	}
	if _, err := os.Lstat(o.data + ".oneclick"); !os.IsNotExist(err) {
		return errors.New("拒绝复用平台数据目录")
	}
	create := o.action == "deploy"
	if err := dshDirectory(o.data, 0, 0700, create); err != nil {
		return err
	}
	f, err := openSiteFile(o.data)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	if err := lockDSHDirectory(f); err != nil {
		return err
	}
	entries, err := f.ReadDir(-1)
	if err != nil {
		return err
	}
	for _, e := range entries {
		switch e.Name() {
		case ".auriga-dsh", "homes", "access":
		default:
			return fmt.Errorf("独立数据根含未知条目 %q，拒绝接管", e.Name())
		}
	}
	private := filepath.Join(o.data, ".auriga-dsh")
	if err := dshDirectory(private, 0, 0700, create && len(entries) == 0); err != nil {
		return err
	}
	docker := filepath.Join(private, "docker")
	if err := dshDirectory(docker, 0, 0700, create); err != nil {
		return err
	}
	if files, err := os.ReadDir(docker); err != nil || len(files) != 0 {
		return errors.New("独立 DSH 的 Docker 配置目录必须为空")
	}
	for _, p := range []struct {
		name string
		mode os.FileMode
	}{{"homes", 0700}, {"access", 0755}} {
		if err := dshDirectory(filepath.Join(o.data, p.name), 0, p.mode, create); err != nil {
			return err
		}
	}
	return work()
}

func readDSHFile(p string, mode os.FileMode) ([]byte, error) {
	info, err := os.Lstat(p)
	if err != nil {
		return nil, err
	}
	if info.Mode() != mode || !dshOwner(info, 0) || info.Size() > 16<<10 {
		return nil, fmt.Errorf("不受信的 DSH 文件 %s", p)
	}
	return smallFile(p, 16<<10)
}

func loadDSHState(private, id string) (dshState, error) {
	var s dshState
	raw, err := readDSHFile(filepath.Join(private, id+".json"), 0600)
	if err != nil {
		return s, err
	}
	if rejectDuplicateKeys(raw) != nil || decodeStrictJSON(raw, &s) != nil || s.SchemaVersion != 1 || s.Data != filepath.Dir(private) ||
		!desktopTenant.MatchString(id) || s.InstanceID != id || !desktopTenant.MatchString(s.TenantID) ||
		!validDSHName(s.Name) || !hex64.MatchString(s.Owner) || s.Current == nil && (s.Pending == nil || s.Previous != nil) {
		return s, fmt.Errorf("实例 %s 的私有状态无效", id)
	}
	for _, image := range []*dshImage{s.Current, s.Pending, s.Previous} {
		if image != nil && !image.valid() {
			return s, errors.New("实例登记的镜像身份无效")
		}
	}
	return s, nil
}

// home 与 socket 由容器控制，止步于目录本身。agent.json 的父目录和状态目录均只允许 root 写。
func dshMounts(data string, a dshAgent, create bool) error {
	access := filepath.Join(data, "access", a.InstanceID)
	if err := dshDirectory(access, 0, 0755, create); err != nil {
		return err
	}
	if err := dshDirectory(filepath.Join(data, "homes", a.InstanceID), 200000, 0700, create); err != nil {
		return err
	}
	if err := dshDirectory(filepath.Join(access, "socket"), 200000, 0711, create); err != nil {
		return err
	}
	meta := filepath.Join(access, "agent.json")
	want, err := json.Marshal(a)
	if err != nil {
		return err
	}
	want = append(want, '\n')
	old, err := readDSHFile(meta, 0644)
	if create && os.IsNotExist(err) {
		return writeFileAtomic(meta, want, 0644)
	}
	if err != nil {
		return err
	}
	if !bytes.Equal(old, want) {
		return errors.New("实例 agent.json 与私有登记不符，拒绝覆盖")
	}
	return nil
}

func runDSH(o dshOptions, out io.Writer, d dshDocker) error {
	private := filepath.Join(o.data, ".auriga-dsh")
	if o.action == "list" {
		entries, err := os.ReadDir(private)
		if err != nil {
			return err
		}
		views := []dshStatus{}
		for _, entry := range entries {
			id, ok := strings.CutSuffix(entry.Name(), ".json")
			if !ok {
				continue
			}
			s, err := loadDSHState(private, id)
			if err != nil {
				return err
			}
			view, err := d.status(s)
			if err != nil {
				return err
			}
			views = append(views, view)
		}
		return json.NewEncoder(out).Encode(views)
	}
	s, err := loadDSHState(private, o.id)
	if os.IsNotExist(err) && o.action == "deploy" {
		for _, base := range []string{"homes", "access"} {
			if _, err := os.Lstat(filepath.Join(o.data, base, o.id)); !os.IsNotExist(err) {
				return errors.New("有未登记的同名实例目录，拒绝接管")
			}
		}
		var owner [32]byte
		if _, err := rand.Read(owner[:]); err != nil {
			return err
		}
		s = dshState{dshAgent: dshAgent{SchemaVersion: 1, InstanceID: o.id, TenantID: o.tenant, Name: o.name}, Data: o.data, Owner: hex.EncodeToString(owner[:])}
	} else if err != nil {
		return fmt.Errorf("读取 DSH 实例登记失败：%w", err)
	}
	if s.Current != nil && o.action != "status" && o.action != "logs" && o.action != "stop" {
		if err := dshMounts(o.data, s.dshAgent, false); err != nil {
			return err
		}
	}
	return d.operate(o, s, out, func(next dshState) error {
		raw, err := json.Marshal(next)
		if err != nil {
			return err
		}
		if err := writeFileAtomic(filepath.Join(private, o.id+".json"), append(raw, '\n'), 0600); err != nil {
			return err
		}
		// 首启先登记身份，再创建目录。中断或创建失败后可按同一身份补完。
		if next.Current == nil {
			return dshMounts(o.data, next.dshAgent, true)
		}
		return nil
	})
}
