package main

import (
	"bytes"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func dshTestRoot(t *testing.T) string {
	t.Helper()
	if os.Geteuid() != 0 {
		t.Skip("需要 root 验证平台安装器属主、独立数据根和挂载权限")
	}
	t.Setenv("DOCKER_CONTEXT", "must-not-be-used")
	return t.TempDir()
}

func dshTestWrite(t *testing.T, file string, raw []byte) {
	t.Helper()
	if err := os.WriteFile(file, raw, 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(file, 0644); err != nil {
		t.Fatal(err)
	}
}

func dshTestLink(data, keys string) (string, error) {
	var out bytes.Buffer
	err := dshCommand([]string{"link", "--data", data, "--identity-keys", keys}, &out)
	return out.String(), err
}

func TestDSHLinkBeforeAndAfterDeployment(t *testing.T) {
	base := dshTestRoot(t)
	dir := filepath.Join(base, "site", "config", "materials")
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	source := filepath.Join(dir, "identity-keys.json")
	a, b := dshTestJWK(t, "nas-id-1"), dshTestJWK(t, "nas-id-2")
	dshTestWrite(t, source, dshTestJWKS(b, a))
	for _, path := range []string{dir, source} {
		if err := os.Chown(path, 10001, 10001); err != nil {
			t.Fatal(err)
		}
	}
	want, err := normalizeDSHKeys(dshTestJWKS(a, b))
	if err != nil {
		t.Fatal(err)
	}
	for _, order := range []string{"before", "after"} {
		t.Run(order, func(t *testing.T) {
			data := filepath.Join(base, order)
			edge := filepath.Join(data, ".auriga-dsh", "edge")
			target := filepath.Join(edge, "identity-keys.json")
			f := newDSHFixture(t, dshTestID)
			deploy := func() {
				o := f.optionsWithData(data)
				if err := withDSHData(o, func(_ *os.File) error { return runDSH(o, io.Discard, f.run) }); err != nil {
					t.Fatal(err)
				}
			}
			if order == "after" {
				deploy()
				if files, err := os.ReadDir(edge); err != nil || len(files) != 0 {
					t.Fatal("未关联时应挂载独立空目录", err)
				}
			}
			if out, err := dshTestLink(data, source); err != nil || strings.TrimSpace(out) != `{"linked":true}` {
				t.Fatal("绑定失败或输出多余内容", err)
			}
			dirInfo, err := os.Lstat(edge)
			if err != nil || dirInfo.Mode() != os.ModeDir|0755 || !dshOwner(dirInfo, 0) {
				t.Fatal("公钥目录属主或权限错误")
			}
			first, err := os.Lstat(target)
			if err != nil || first.Mode() != 0644 || !dshOwner(first, 0) {
				t.Fatal("公钥文件属主或权限错误")
			}
			if order == "before" {
				deploy()
			}
			dshTestWrite(t, source, append([]byte("\n"), dshTestJWKS(a, b)...))
			if _, err := dshTestLink(data, source); err != nil {
				t.Fatal(err)
			}
			last, err := os.Lstat(target)
			if err != nil || !os.SameFile(first, last) {
				t.Fatal("同钥重试更换了已发布文件")
			}
			if err := withDSHData(f.optionsWithData(data), func(_ *os.File) error {
				if _, err := dshTestLink(data, source); err == nil || !strings.Contains(err.Error(), "锁") {
					t.Fatal("绑定没有共用根目录操作锁", err)
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			dshTestWrite(t, source, dshTestJWKS(dshTestJWK(t, "nas-id-1")))
			if out, err := dshTestLink(data, source); err == nil || out != "" {
				t.Fatal("覆盖了已关联平台")
			}
			if got, err := os.ReadFile(target); err != nil || !bytes.Equal(got, want) || len(f.upImages) != 1 {
				t.Fatal("绑定改变了原有公钥或实例")
			}
			dshTestWrite(t, source, dshTestJWKS(b, a))
		})
	}
}

func TestDSHLinkRejectsUnsafePaths(t *testing.T) {
	base := dshTestRoot(t)
	raw := dshTestJWKS(dshTestJWK(t, "fixture"))
	source := filepath.Join(base, "key")
	dshTestWrite(t, source, raw)
	data := filepath.Join(base, "cloud")
	refuse := func(p string) {
		t.Helper()
		if out, err := dshTestLink(data, p); err == nil || out != "" || strings.Contains(err.Error(), "do-not-log") {
			t.Fatal("接受了不安全的绑定或回显材料")
		}
	}
	bad := filepath.Join(base, "bad")
	dshTestWrite(t, bad, []byte(`{"keys":[{"d":"do-not-log"}]}`))
	refuse(bad)
	dshTestWrite(t, bad, append(raw, bytes.Repeat([]byte{' '}, 16<<10)...))
	refuse(bad)
	dshTestWrite(t, bad, raw)
	if err := os.Chmod(bad, 0666); err != nil {
		t.Fatal(err)
	}
	refuse(bad)
	if err := os.Chmod(bad, 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chown(bad, 200000, 200000); err != nil {
		t.Fatal(err)
	}
	refuse(bad)
	fifo := filepath.Join(base, "fifo")
	if err := syscall.Mkfifo(fifo, 0600); err != nil {
		t.Fatal(err)
	}
	refuse(fifo)
	refuse(base)
	link := filepath.Join(base, "symlink")
	if err := os.Symlink(source, link); err != nil {
		t.Fatal(err)
	}
	refuse(link)
	parent := filepath.Join(base, "dir-link")
	if err := os.Symlink(base, parent); err != nil {
		t.Fatal(err)
	}
	refuse(filepath.Join(parent, "key"))
	hard := filepath.Join(base, "hard")
	if err := os.Link(source, hard); err != nil {
		t.Fatal(err)
	}
	refuse(hard)
	if err := os.Remove(hard); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(data); !os.IsNotExist(err) {
		t.Fatal("源校验失败时创建了独立目录")
	}
	if _, err := dshTestLink(data, source); err != nil {
		t.Fatal(err)
	}
	edge := filepath.Join(data, ".auriga-dsh", "edge")
	target := filepath.Join(edge, "identity-keys.json")
	if err := os.Link(target, hard); err != nil {
		t.Fatal(err)
	}
	refuse(source)
	if err := os.Remove(hard); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{target, edge} {
		if err := os.Rename(path, path+".old"); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(path+".old", path); err != nil {
			t.Fatal(err)
		}
		refuse(source)
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(path+".old", path); err != nil {
			t.Fatal(err)
		}
	}
	dshTestWrite(t, filepath.Join(edge, "foreign"), nil)
	refuse(source)
	f := newDSHFixture(t, dshTestID)
	o := f.optionsWithData(data)
	if err := withDSHData(o, func(_ *os.File) error { return runDSH(o, io.Discard, f.run) }); err == nil || len(f.upImages) != 0 {
		t.Fatal("将含未知文件的整个目录挂入了实例")
	}
}
