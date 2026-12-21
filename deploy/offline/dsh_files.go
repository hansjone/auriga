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
	if o.action == "link" {
		if o.site != "" {
			if err := linkDSHSite(o); err != nil {
				return err
			}
			return json.NewEncoder(out).Encode(map[string]bool{"linked": true, "registered": true})
		}
		keys, err := readDSHKeySource(o.identityKeys)
		if err != nil {
			return err
		}
		var caCert []byte
		if o.caCert != "" {
			caCert, err = readDSHCACertSource(o.caCert)
			if err != nil {
				return err
			}
		}
		return withDSHData(o, func(_ *os.File) error {
			if err := dshEdge(filepath.Join(o.data, ".auriga-dsh"), keys, caCert); err != nil {
				return err
			}
			return json.NewEncoder(out).Encode(map[string]bool{"linked": true})
		})
	}
	return withDSHData(o, func(lock *os.File) error {
		ctx, cancel := depsSignalContext()
		defer cancel()
		d, err := newDSHDocker(ctx, o.data, lock)
		if err != nil {
			return err
		}
		return runDSH(o, out, d)
	})
}

// 先在运维私有目录内配置完整，成功才发布。即使 SIGKILL 使暂存目录残留，
// 后续重试也不会依赖该目录。只清理本次创建的空目录，不递归碰已有数据。
func publishDSHDirectory(private, target string, prepare func(string) error) error {
	tmp, err := os.MkdirTemp(private, ".mkdir-")
	if err != nil {
		return err
	}
	if err = prepare(tmp); err == nil {
		err = os.Rename(tmp, target)
	}
	if err != nil {
		_ = os.Remove(tmp)
	}
	return err
}

// 已有目录只核验，不跟链接、不调权限。根和私有目录由 root 直接以最终 0700 创建，
// 其他目录均在持有数据根的独占锁时从私有目录发布。
func dshDirectory(private, p string, uid int, mode os.FileMode, create bool) error {
	info, err := os.Lstat(p)
	if create && os.IsNotExist(err) {
		if private == "" {
			if err := os.Mkdir(p, 0700); err != nil && !os.IsExist(err) {
				return err
			}
		} else if err := publishDSHDirectory(private, p, func(tmp string) error {
			if err := os.Chown(tmp, uid, uid); err != nil {
				return err
			}
			if err := os.Chmod(tmp, mode); err != nil {
				return err
			}
			return dshDirectory("", tmp, uid, mode, false)
		}); err != nil {
			return err
		}
		info, err = os.Lstat(p)
	}
	if err != nil {
		return err
	}
	if info.Mode() != os.ModeDir|mode || !dshOwner(info, uid) {
		return fmt.Errorf("拒绝非目录、链接、权限或属主不符的 DSH 路径 %s（要求 %d:%d %04o）", p, uid, uid, mode)
	}
	return nil
}

// 平台冷恢复整体替换 P 和 P.oneclick。旧 NAS 在 adopt 之前只有站点内的
// .auriga-initialized 标记，升级恢复中还可能短暂缺少 P.oneclick。
func rejectDSHSitePath(p string) error {
	if strings.HasSuffix(filepath.Base(p), ".oneclick") {
		return fmt.Errorf("拒绝使用平台运维目录 %s", p)
	}
	for _, marker := range []string{p + ".oneclick", p + ".upgrade.json", p + ".restore.json", filepath.Join(p, ".auriga-initialized")} {
		if _, err := os.Lstat(marker); !os.IsNotExist(err) {
			return fmt.Errorf("拒绝使用平台站点目录 %s", p)
		}
	}
	return nil
}

func withDSHData(o dshOptions, work func(*os.File) error) error {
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
		if err := rejectDSHSitePath(p); err != nil {
			return err
		}
		if _, err := os.Lstat(filepath.Join(p, ".auriga-dsh")); !os.IsNotExist(err) {
			return fmt.Errorf("拒绝嵌套在已有部署目录内：%s", p)
		}
		if p == filepath.Dir(o.data) {
			break
		}
		part, _, _ := strings.Cut(strings.TrimPrefix(strings.TrimPrefix(o.data, p), "/"), "/")
		p = filepath.Join(p, part)
	}
	// 先确认末级不是链接，再探测其内部站点标记。
	if info, err := os.Lstat(o.data); err == nil && !info.IsDir() {
		return errors.New("DSH 数据根必须是物理目录")
	}
	if err := rejectDSHSitePath(o.data); err != nil {
		return err
	}
	create := o.action == "deploy" || o.action == "link"
	if err := dshDirectory("", o.data, 0, 0700, create); err != nil {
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
	if err := dshDirectory("", private, 0, 0700, create && len(entries) == 0); err != nil {
		return err
	}
	docker := filepath.Join(private, "docker")
	if err := dshDirectory(private, docker, 0, 0700, create); err != nil {
		return err
	}
	if files, err := os.ReadDir(docker); err != nil || len(files) != 0 {
		return errors.New("独立 DSH 的 Docker 配置目录必须为空")
	}
	for _, p := range []struct {
		name string
		mode os.FileMode
	}{{"homes", 0700}, {"access", 0755}} {
		if err := dshDirectory(private, filepath.Join(o.data, p.name), 0, p.mode, create); err != nil {
			return err
		}
	}
	return work(f)
}

func readDSHFile(p string, mode os.FileMode) ([]byte, error) {
	return readDSHFileLimit(p, mode, 16<<10)
}

func readDSHFileLimit(p string, mode os.FileMode, limit int64) ([]byte, error) {
	info, err := os.Lstat(p)
	if err != nil {
		return nil, err
	}
	if info.Mode() != mode || !dshOwner(info, 0) || info.Size() > limit {
		return nil, fmt.Errorf("不受信的 DSH 文件 %s", p)
	}
	return smallFile(p, limit)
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
	private := filepath.Join(data, ".auriga-dsh")
	access := filepath.Join(data, "access", a.InstanceID)
	if err := dshDirectory(private, access, 0, 0755, create); err != nil {
		return err
	}
	if err := dshDirectory(private, filepath.Join(data, "homes", a.InstanceID), 200000, 0700, create); err != nil {
		return err
	}
	if err := dshDirectory(private, filepath.Join(access, "socket"), 200000, 0711, create); err != nil {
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
	if o.action != "status" && o.action != "logs" && o.action != "stop" {
		if s.Current != nil {
			if err := dshMounts(o.data, s.dshAgent, false); err != nil {
				return err
			}
			exists, err := s.reconcileRelease(false)
			if err != nil {
				return err
			}
			s.releaseMissing = !exists
		}
		if err := dshEdge(private, nil, nil); err != nil {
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
			if err := dshMounts(o.data, next.dshAgent, true); err != nil {
				return err
			}
			_, err := next.reconcileRelease(false)
			return err
		}
		if next.Pending == nil {
			_, err := next.reconcileRelease(true)
			return err
		}
		return nil
	})
}
