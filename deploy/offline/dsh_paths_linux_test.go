package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func TestDSHPaths(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("临时目录需要 root 验证 200000:200000 挂载权限")
	}
	base := t.TempDir()
	data := filepath.Join(base, "cloud")
	f := newDSHFixture(t, dshTestID)
	call := func(id, action string) (string, error) {
		o := f.options(action, dshTestOld)
		o.id, o.data = id, data
		var out bytes.Buffer
		err := withDSHData(o, func(_ *os.File) error { return runDSH(o, &out, f.run) })
		return out.String(), err
	}
	if _, err := call(dshTestID, "status"); err == nil {
		t.Fatal("未部署时创建目录")
	}
	if _, err := os.Stat(data); !os.IsNotExist(err) {
		t.Fatal(err)
	}
	if _, err := call(dshTestID, "deploy"); err != nil {
		t.Fatal(err)
	}
	home := filepath.Join(data, "homes", dshTestID)
	access := filepath.Join(data, "access", dshTestID)
	socket := filepath.Join(access, "socket")
	metadata := filepath.Join(access, "agent.json")
	state := filepath.Join(data, ".auriga-dsh", dshTestID+".json")
	for _, p := range []struct {
		path string
		uid  uint32
		mode os.FileMode
	}{
		{data, 0, 0700}, {filepath.Dir(state), 0, 0700}, {state, 0, 0600}, {home, 200000, 0700}, {filepath.Dir(access), 0, 0755},
		{access, 0, 0755}, {metadata, 0, 0644}, {socket, 200000, 0711},
	} {
		info, err := os.Lstat(p.path)
		if err != nil {
			t.Fatal(err)
		}
		st := info.Sys().(*syscall.Stat_t)
		if info.Mode().Perm() != p.mode || st.Uid != p.uid || st.Gid != p.uid {
			t.Fatalf("权限或属主不符 %s: %v", p.path, info)
		}
	}
	raw, err := os.ReadFile(metadata)
	var fields map[string]any
	if err != nil || json.Unmarshal(raw, &fields) != nil || len(fields) != 4 || fields["instanceId"] != dshTestID || fields["tenantId"] != dshTestTenant || fields["name"] != f.state.Name || fields["schemaVersion"] != float64(1) {
		t.Fatal(string(raw), err)
	}
	if out, err := call("", "list"); err != nil || !strings.Contains(out, dshTestID) {
		t.Fatal(err, out)
	}
	if err := withDSHData(f.optionsWithData(data), func(_ *os.File) error {
		if _, err := call(dshTestID, "stop"); err == nil || !strings.Contains(err.Error(), "锁") {
			t.Fatalf("没有并发保护 %v", err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	// home 内的内容由容器控制，运维不进入、不递归 chown/chmod。
	external := filepath.Join(base, "outside")
	if err := os.WriteFile(external, []byte("untouched"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(external, filepath.Join(home, "agent.json")); err != nil {
		t.Fatal(err)
	}
	if _, err := call(dshTestID, "restart"); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{metadata, state, home, socket, access, filepath.Dir(state), data} {
		if err := os.Rename(p, p+".bak"); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(p+".bak", p); err != nil {
			t.Fatal(err)
		}
		if _, err := call(dshTestID, "deploy"); err == nil {
			t.Fatalf("接受了符号链接 %s", p)
		}
		if err := os.Remove(p); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(p+".bak", p); err != nil {
			t.Fatal(err)
		}
	}
	// 复制/改名了登记目录也不能沿用原项目操作不同的挂载源。
	original := data
	data = original + "-other"
	if err := os.Rename(original, data); err != nil {
		t.Fatal(err)
	}
	if _, err := call(dshTestID, "stop"); err == nil {
		t.Fatal("另一个数据根可接管同名实例")
	}
	if err := os.Rename(data, original); err != nil {
		t.Fatal(err)
	}
	data = original
	if err := os.Link(state, filepath.Join(base, "copy.json")); err != nil {
		t.Fatal(err)
	}
	if _, err := call(dshTestID, "status"); err == nil {
		t.Fatal("未拒绝登记文件硬链接")
	}
	if err := os.Remove(filepath.Join(base, "copy.json")); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(socket, 0777); err != nil {
		t.Fatal(err)
	}
	if _, err := call(dshTestID, "deploy"); err == nil {
		t.Fatal("未拒绝已变更权限的挂载")
	}
	if info, err := os.Stat(socket); err != nil || info.Mode().Perm() != 0777 {
		t.Fatalf("擅自改动已有目录 %v %v", info, err)
	}
	if raw, err := os.ReadFile(external); err != nil || string(raw) != "untouched" {
		t.Fatal(err, string(raw))
	}
}

func (f *dshFixture) optionsWithData(data string) dshOptions {
	o := f.options("deploy", dshTestOld)
	o.data = data
	return o
}

func TestDSHPathRejectsForeignRoot(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("需要 root 验证受管路径")
	}
	for _, name := range []string{"stack.env", ".env", "compose.yaml", "other"} {
		data := t.TempDir()
		if err := os.WriteFile(filepath.Join(data, name), nil, 0600); err != nil {
			t.Fatal(err)
		}
		if err := withDSHData(dshOptions{action: "deploy", data: data}, func(_ *os.File) error { t.Fatal("接管已有数据"); return nil }); err == nil {
			t.Fatal(name)
		}
		entries, err := os.ReadDir(data)
		if err != nil || len(entries) != 1 {
			t.Fatal("改动了无关目录")
		}
	}
}

func TestDSHRejectsPlatformControlAndDataTrees(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("需要 root 验证物理目录链")
	}
	base := t.TempDir()
	site := filepath.Join(base, "platform")
	old := filepath.Join(base, "legacy")
	for _, p := range []string{site, site + ".oneclick", old, filepath.Join(old, "child")} {
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range []string{filepath.Join(old, ".auriga-initialized"), filepath.Join(old, "stack.env")} {
		if err := os.WriteFile(p, nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range []string{site, site + "/cloud", site + ".oneclick", site + ".oneclick/cloud", site + "-unused.oneclick", old + "/cloud", old + "/child/cloud"} {
		if err := withDSHData(dshOptions{action: "deploy", data: p}, func(_ *os.File) error { t.Fatalf("进入了平台目录 %s", p); return nil }); err == nil {
			t.Errorf("未拒绝 %s", p)
		}
	}
	for _, dir := range []string{site, site + ".oneclick", filepath.Join(old, "child")} {
		if entries, err := os.ReadDir(dir); err != nil || len(entries) != 0 {
			t.Fatalf("误写站点目录 %q %v", dir, entries)
		}
	}
	if err := withDSHData(dshOptions{action: "deploy", data: site + "-cloud"}, func(_ *os.File) error { return nil }); err != nil {
		t.Fatal("误拒绝同级独立目录", err)
	}
}

func TestDSHInterruptedMountSetup(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("需要 root 验证属主与挂载目录")
	}
	data := filepath.Join(t.TempDir(), "cloud")
	private := filepath.Join(data, ".auriga-dsh")
	if err := os.MkdirAll(private, 0700); err != nil {
		t.Fatal(err)
	}
	// 模拟刚创建暂存目录即被 SIGKILL，以及 chown 完成但 chmod 尚未执行。
	for _, uid := range []int{0, 200000} {
		stale, err := os.MkdirTemp(private, ".mkdir-")
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chown(stale, uid, uid); err != nil {
			t.Fatal(err)
		}
	}
	f := newDSHFixture(t, dshTestID)
	o := f.optionsWithData(data)
	if err := withDSHData(o, func(_ *os.File) error { return runDSH(o, io.Discard, f.run) }); err != nil {
		t.Fatal(err)
	}
	// 既有 0700 root 目录即使形似旧半成品也不能接管。
	for _, p := range []string{filepath.Join(data, "access"), filepath.Join(data, "homes", o.id), filepath.Join(data, "access", o.id, "socket")} {
		if err := os.Rename(p, p+".owned"); err != nil {
			t.Fatal(err)
		}
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
		if err := withDSHData(o, func(_ *os.File) error { return runDSH(o, io.Discard, f.run) }); err == nil {
			t.Fatalf("接管已有目录 %s", p)
		}
		if st, err := os.Lstat(p); err != nil || !dshOwner(st, 0) || st.Mode().Perm() != 0700 {
			t.Fatalf("既有目录被调整 %s", p)
		}
		if err := os.Remove(p); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(p+".owned", p); err != nil {
			t.Fatal(err)
		}
	}
}
