package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// 模拟容器安装器所能看到的文件系统。独立根在宿主，不允许为了验证而挂进 helper。
func TestCloudAgentsProjection(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("需要 root 验证安装器与登记文件属主")
	}
	base := t.TempDir()
	site := filepath.Join(base, "auriga-site")
	config := filepath.Join(site, "config")
	materials := filepath.Join(config, "materials")
	source := filepath.Join(materials, "identity-keys.json")
	record := filepath.Join(config, "cloud-agents.json")
	marker := filepath.Join(site, ".auriga-initialized")
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.MkdirAll(materials, 0755))
	for _, d := range []string{site, config, materials} {
		must(os.Chmod(d, 0755))
	}
	must(os.Chown(materials, 10001, 10001))
	must(os.WriteFile(marker, []byte("initialized_at=fixture\ndata_root="+site+"\nnote=do-not-delete-secrets\n"), 0644))
	must(os.Chmod(marker, 0644))
	public := []byte("synthetic-public-fixture")
	must(os.WriteFile(source, public, 0644))
	must(os.Chown(source, 10001, 10001))
	must(os.Chmod(source, 0644))
	data := filepath.Join(base, "independent")
	t.Setenv("AURIGA_CLOUD_AGENTS", "1")
	t.Setenv("AURIGA_CLOUD_ACCESS", "/other")
	render := func(ok bool) {
		t.Helper()
		var out bytes.Buffer
		err := nasCloudAgents([]string{site}, &out)
		if ok && (err != nil || out.String() != data) {
			t.Fatal("未导出经核验的宿主根", err)
		}
		if !ok && (err == nil || out.Len() != 0) {
			t.Fatal("错误登记仍返回了路径")
		}
	}
	render(false)
	raw := []byte(fmt.Sprintf(`{"schemaVersion":1,"siteRoot":%q,"dshRoot":%q,"identityKeysSha256":"%x"}`+"\n", site, data, sha256.Sum256(public)))
	if !json.Valid(raw) {
		t.Fatal("无效测试数据")
	}
	write := func(b []byte) { t.Helper(); must(os.WriteFile(record, b, 0600)); must(os.Chmod(record, 0600)) }
	write(raw)
	render(true)
	for _, bad := range []string{"/", "/bad/../root", "relative", site, site + "/child", base, "/injected$ENV", "/path:ro", "/path\\nother", "/a//b"} {
		write(bytes.Replace(raw, []byte(data), []byte(bad), 1))
		render(false)
	}
	for _, mutation := range [][]byte{
		bytes.Replace(raw, []byte(site), []byte(site+"-other"), 1),
		bytes.Replace(raw, []byte("Version"), []byte("version"), 1),
		append([]byte(`{"schemaVersion":1,`), raw[1:]...),
		append([]byte(`{"unexpected":true,`), raw[1:]...),
		append(bytes.Clone(raw), []byte("{}")...),
	} {
		write(mutation)
		render(false)
	}
	write(raw)
	must(os.Chmod(record, 0644))
	render(false)
	must(os.Chmod(record, 0600))
	must(os.Chown(record, 10001, 10001))
	render(false)
	must(os.Chown(record, 0, 0))
	must(os.Link(record, record+".hard"))
	render(false)
	must(os.Remove(record + ".hard"))
	must(os.Rename(record, record+".old"))
	must(os.Symlink(record+".old", record))
	render(false)
	must(os.Remove(record))
	must(os.Rename(record+".old", record))
	must(os.WriteFile(source, []byte("changed"), 0644))
	render(false)
	must(os.WriteFile(source, public, 0644))
	render(true)
	// 公钥内容未变也须逐项验证原文件和材料目录的元数据。
	must(os.Link(source, source+".hard"))
	render(false)
	must(os.Remove(source + ".hard"))
	must(os.Chmod(source, 0664))
	render(false)
	must(os.Chmod(source, 0644))
	must(os.Chown(source, 0, 0))
	render(false)
	must(os.Chown(source, 10001, 10001))
	render(true)
	for _, path := range []string{source, materials} {
		must(os.Rename(path, path+".old"))
		must(os.Symlink(path+".old", path))
		render(false)
		must(os.Remove(path))
		must(os.Rename(path+".old", path))
		render(true)
	}
	must(os.Remove(marker))
	render(false)
}
