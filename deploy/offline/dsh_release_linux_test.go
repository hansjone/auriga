package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func (f *dshFixture) cloudCall(data, action, image string) error {
	o := f.options(action, image)
	o.data = data
	return withDSHData(o, func(_ *os.File) error { return runDSH(o, io.Discard, f.run) })
}

func (f *dshFixture) cloudMust(data, action, image string) {
	f.t.Helper()
	if err := f.cloudCall(data, action, image); err != nil {
		f.t.Fatalf("%s 失败: %v", action, err)
	}
}

func dshTestRelease(t *testing.T, data, expectedImage string) []byte {
	t.Helper()
	release := filepath.Join(data, "access", dshTestID, "release.json")
	s, err := loadDSHState(filepath.Join(data, ".auriga-dsh"), dshTestID)
	if err != nil || s.Current == nil || s.Current.ID != expectedImage {
		t.Fatal("私有登记不是预期的确认版本", err)
	}
	raw, err := readDSHFile(release, 0644)
	var fields map[string]any
	if err != nil || json.Unmarshal(raw, &fields) != nil || len(fields) != 3 || fields["schemaVersion"] != float64(1) ||
		fields["deploymentId"] != sha256Hex([]byte("auriga.cloud.v1:"+s.Owner)) || fields["imageId"] != expectedImage || bytes.Contains(raw, []byte(s.Owner)) {
		t.Fatal("公开版本文件不符合已确认镜像、部署身份、字段或权限约束", err)
	}
	return raw
}

func TestDSHReleaseReconciliation(t *testing.T) {
	data := filepath.Join(dshTestRoot(t), "cloud")
	release := filepath.Join(data, "access", dshTestID, "release.json")
	f := newDSHFixture(t, dshTestID)
	f.failImage = dshTestOld
	if err := f.cloudCall(data, "deploy", dshTestOld); err == nil {
		t.Fatal("首启失败却报告成功")
	}
	if _, err := os.Lstat(release); !os.IsNotExist(err) {
		t.Fatal("首启未确认就发布了版本")
	}
	f.failImage = ""
	dshTestWrite(t, release, []byte("{}"))
	if err := f.cloudCall(data, "deploy", dshTestOld); err == nil || len(f.upImages) != 1 {
		t.Fatal("首启重试接管了未确认的公开版本")
	}
	if err := os.Remove(release); err != nil {
		t.Fatal(err)
	}
	f.cloudMust(data, "deploy", dshTestOld)
	old := dshTestRelease(t, data, dshTestOld)
	// 首次确认已落盘，但进程在公开版本发布前退出。
	if err := os.Remove(release); err != nil {
		t.Fatal(err)
	}
	count := len(f.upImages)
	f.cloudMust(data, "deploy", dshTestOld)
	if !bytes.Equal(old, dshTestRelease(t, data, dshTestOld)) || len(f.upImages) != count {
		t.Fatal("首次确认中断后无法原地补发公开版本")
	}
	f.failImage = dshTestNew
	if err := f.cloudCall(data, "upgrade", dshTestNew); err == nil {
		t.Fatal("升级失败却报告成功")
	}
	if !bytes.Equal(old, dshTestRelease(t, data, dshTestOld)) {
		t.Fatal("错误发布了未确认镜像")
	}
	f.failImage = ""
	f.cloudMust(data, "upgrade", dshTestNew)
	updated := dshTestRelease(t, data, dshTestNew)
	// 版本已确认，旧文件仍在。重试须纠正磁盘文件，不重建健康容器。
	dshTestWrite(t, release, old)
	count = len(f.upImages)
	f.cloudMust(data, "upgrade", dshTestNew)
	if !bytes.Equal(updated, dshTestRelease(t, data, dshTestNew)) || len(f.upImages) != count {
		t.Fatal("换版确认中断后未恢复")
	}
	f.cloudMust(data, "rollback", "")
	if !bytes.Equal(old, dshTestRelease(t, data, dshTestOld)) {
		t.Fatal("回退后版本不符")
	}
	dshTestWrite(t, release, updated)
	f.cloudMust(data, "start", "")
	dshTestRelease(t, data, dshTestOld)
}

func TestDSHReleaseRejectsUnsafePaths(t *testing.T) {
	base := dshTestRoot(t)
	data := filepath.Join(base, "cloud")
	f := newDSHFixture(t, dshTestID)
	f.cloudMust(data, "deploy", dshTestOld)
	release := filepath.Join(data, "access", dshTestID, "release.json")
	other := filepath.Join(base, "outside")
	old := dshTestRelease(t, data, dshTestOld)
	if err := os.Rename(release, other); err != nil {
		t.Fatal(err)
	}
	for _, link := range []func(string, string) error{os.Symlink, os.Link} {
		if err := link(other, release); err != nil {
			t.Fatal(err)
		}
		if err := f.cloudCall(data, "upgrade", dshTestNew); err == nil || len(f.upImages) != 1 {
			t.Fatal("链接覆盖前未停止操作")
		}
		if err := os.Remove(release); err != nil {
			t.Fatal(err)
		}
	}
	dshTestWrite(t, release, []byte(`{"schemaVersion":1,"imageId":"foreign"}`))
	if err := f.cloudCall(data, "upgrade", dshTestNew); err == nil || len(f.upImages) != 1 {
		t.Fatal("接管了未知版本文件")
	}
	if raw, err := os.ReadFile(other); err != nil || !bytes.Equal(raw, old) {
		t.Fatal("外部文件被覆盖")
	}
}

func TestDSHLegacyUpgrade(t *testing.T) {
	data := filepath.Join(dshTestRoot(t), "cloud")
	release := filepath.Join(data, "access", dshTestID, "release.json")
	f := newDSHFixture(t, dshTestID)
	f.cloudMust(data, "deploy", dshTestOld)
	// 模拟旧 CLI 的登记、容器和目录布局，旧格式从未有过公钥挂载。
	f.environment, f.mounts = nil, nil
	if err := os.Remove(release); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(data, ".auriga-dsh", "edge")); err != nil {
		t.Fatal(err)
	}
	f.cloudMust(data, "stop", "")
	f.cloudMust(data, "start", "")
	f.cloudMust(data, "restart", "")
	f.cloudMust(data, "deploy", dshTestOld)
	if _, err := os.Lstat(release); !os.IsNotExist(err) || len(f.environment) != 2 || len(f.mounts) != 2 {
		t.Fatal("未显式升级就改动旧实例接入方式")
	}
	count := len(f.upImages)
	f.cloudMust(data, "upgrade", dshTestOld)
	if len(f.upImages) != count+1 || !f.forceRecreate || len(f.mounts) != 3 {
		t.Fatal("同镜像显式 upgrade 未重建旧实例以补齐挂载")
	}
	dshTestRelease(t, data, dshTestOld)
	f.cloudMust(data, "upgrade", dshTestOld)
	if len(f.upImages) != count+1 {
		t.Fatal("对已接入的相同健康镜像重复重建")
	}
}
