package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func dshTestPlatform(t *testing.T) (string, string, []byte) {
	t.Helper()
	base := dshTestRoot(t)
	site := filepath.Join(base, "auriga-site")
	materials := filepath.Join(site, "config", "materials")
	if err := os.MkdirAll(materials, 0755); err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{site, filepath.Dir(materials), materials} {
		if err := os.Chmod(dir, 0755); err != nil {
			t.Fatal(err)
		}
	}
	dshTestWrite(t, filepath.Join(site, ".auriga-initialized"), []byte("initialized_at=fixture\ndata_root="+site+"\nnote=do-not-delete-secrets\n"))
	keys := dshTestJWKS(dshTestJWK(t, "nas-id-1"))
	source := filepath.Join(materials, "identity-keys.json")
	dshTestWrite(t, source, keys)
	for _, p := range []string{materials, source} {
		if err := os.Chown(p, 10001, 10001); err != nil {
			t.Fatal(err)
		}
	}
	return site, filepath.Join(base, "cloud"), keys
}

func dshTestLinkSite(data, site string) error {
	return dshCommand([]string{"link", "--data", data, "--site", site}, io.Discard)
}

func TestDSHPortalTrustProjection(t *testing.T) {
	site, data, _ := dshTestPlatform(t)
	dir := filepath.Join(site, "resource-keys")
	source := filepath.Join(dir, "resource-roots.json")
	private := filepath.Join(data, ".auriga-dsh")
	target := filepath.Join(private, "edge", dshTrustName)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	// Existing deployments can add the optional market through another link.
	must(dshTestLinkSite(data, site))
	if _, err := os.Lstat(target); !os.IsNotExist(err) {
		t.Fatal("unexpected trust material")
	}
	must(resourceKeys(dir))
	must(dshTestLinkSite(data, site))
	must(dshTestLinkSite(data, site))
	must(dshEdge(private, nil))
	roots, err := os.ReadFile(source)
	must(err)
	raw, err := readDSHFile(target, 0644)
	must(err)
	if !validDSHTrust(raw) || bytes.Contains(raw, []byte("downgrade")) || bytes.Contains(raw, []byte("private")) || !bytes.Contains(raw, []byte("revocationKeys")) {
		t.Fatal("unsafe or incomplete public trust")
	}
	var doc map[string]map[string]string
	must(json.Unmarshal(roots, &doc))
	for _, role := range []string{"release", "revocation"} {
		if !bytes.Contains(raw, []byte(doc[role]["kid"])) {
			t.Fatal("missing public root")
		}
	}
	if bytes.Contains(raw, []byte(doc["downgrade"]["kid"])) {
		t.Fatal("irrelevant key copied")
	}
	refuse := func() {
		t.Helper()
		if dshTestLinkSite(data, site) == nil {
			t.Fatal("invalid or changed root accepted")
		}
		after, err := os.ReadFile(target)
		must(err)
		if !bytes.Equal(after, raw) {
			t.Fatal("existing trust modified")
		}
	}
	doc["release"]["privateKey"] = "fixture"
	bad, err := json.Marshal(doc)
	must(err)
	must(os.WriteFile(source, bad, 0644))
	refuse()
	must(os.WriteFile(source, roots, 0644))
	must(os.Chmod(source, 0666))
	refuse()
	must(os.Chmod(source, 0644))
	must(os.Rename(source, source+".original"))
	must(os.Symlink(source+".original", source))
	refuse()
	must(os.Remove(source))
	must(os.Rename(source+".original", source))
	must(os.Rename(dir, dir+".old"))
	must(resourceKeys(dir))
	refuse()
	must(os.WriteFile(target, append(raw, ' '), 0644))
	if dshEdge(private, nil) == nil {
		t.Fatal("malformed public directory accepted at startup")
	}
}

func TestDSHLinkSiteRegistration(t *testing.T) {
	site, data, keys := dshTestPlatform(t)
	source := filepath.Join(site, "config", "materials", "identity-keys.json")
	record := filepath.Join(site, "config", "cloud-agents.json")
	if _, err := dshTestLink(data, source); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(record); !os.IsNotExist(err) {
		t.Fatal("单向 link 启用了平台")
	}
	if err := dshTestLinkSite(data, site); err != nil {
		t.Fatal(err)
	}
	raw, err := readDSHFile(record, 0600)
	var got map[string]any
	if err != nil || json.Unmarshal(raw, &got) != nil || len(got) != 4 || got["schemaVersion"] != float64(1) || got["siteRoot"] != site || got["dshRoot"] != data || got["identityKeysSha256"] != sha256Hex(keys) {
		t.Fatal("站点登记字段、同站摘要或权限不符", err)
	}
	before, err := os.Lstat(record)
	if err != nil {
		t.Fatal(err)
	}
	if err := dshTestLinkSite(data, site); err != nil {
		t.Fatal(err)
	}
	after, err := os.Lstat(record)
	if err != nil || !os.SameFile(before, after) {
		t.Fatal("重试替换了已生效登记")
	}
	if err := dshTestLinkSite(data+"-other", site); err == nil {
		t.Fatal("同站点覆盖了已登记的独立根")
	}
	if _, err := os.Stat(data + "-other"); !os.IsNotExist(err) {
		t.Fatal("登记冲突时创建了新数据根")
	}
	dshTestWrite(t, source, dshTestJWKS(dshTestJWK(t, "other")))
	if err := dshTestLinkSite(data, site); err == nil {
		t.Fatal("站点换钥后静默替换了登记")
	}
	if fresh, err := os.ReadFile(record); err != nil || !bytes.Equal(raw, fresh) {
		t.Fatal("登记被覆盖")
	}
}

func TestDSHLinkSiteGuards(t *testing.T) {
	for _, name := range []string{"marker", "config", "site", "key", "key-owner", "record", "hardlink", "record-mode", "foreign-key", "foreign-access", "site-busy", "data-busy"} {
		t.Run(name, func(t *testing.T) {
			site, data, _ := dshTestPlatform(t)
			config := filepath.Join(site, "config")
			record := filepath.Join(config, "cloud-agents.json")
			key := filepath.Join(config, "materials", "identity-keys.json")
			outside := filepath.Join(filepath.Dir(site), "unrelated")
			dshTestWrite(t, outside, []byte("must stay unchanged"))
			must := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			switch name {
			case "marker":
				must(os.Remove(filepath.Join(site, ".auriga-initialized")))
			case "config", "site", "key":
				p := map[string]string{"config": config, "site": site, "key": key}[name]
				must(os.Rename(p, p+".old"))
				must(os.Symlink(p+".old", p))
			case "key-owner":
				must(os.Chown(key, 200000, 200000))
			case "record":
				must(os.Symlink(outside, record))
			case "hardlink":
				must(os.Chmod(outside, 0600))
				must(os.Link(outside, record))
			case "record-mode":
				dshTestWrite(t, record, []byte("{}"))
			case "foreign-key":
				other := filepath.Join(filepath.Dir(site), "other")
				dshTestWrite(t, other, dshTestJWKS(dshTestJWK(t, "nas-id-1")))
				_, err := dshTestLink(data, other)
				must(err)
			case "foreign-access":
				_, err := dshTestLink(data, key)
				must(err)
				dshTestWrite(t, filepath.Join(data, "access", "other"), nil)
			case "site-busy":
				must(os.Mkdir(site+".oneclick", 0700))
				unlock, err := acquireSiteLock(site+".oneclick-lock", "deploy")
				must(err)
				defer unlock()
			case "data-busy":
				_, err := dshTestLink(data, key)
				must(err)
				file, err := os.Open(data)
				must(err)
				defer func() { _ = file.Close() }()
				must(lockDSHDirectory(file))
			}
			if err := dshTestLinkSite(data, site); err == nil {
				t.Fatal("接受不安全的站点或独立根")
			}
			if raw, err := os.ReadFile(outside); err != nil || string(raw) != "must stay unchanged" {
				t.Fatal("改动无关叶文件")
			}
			if name != "record" && name != "hardlink" && name != "record-mode" {
				if _, err := os.Lstat(record); !os.IsNotExist(err) {
					t.Fatal("条件不满足却发布了登记")
				}
			}
		})
	}
}

func TestDSHLinkSiteOrchestration(t *testing.T) {
	site, data, _ := dshTestPlatform(t)
	nas := t.TempDir()
	dshTestWrite(t, filepath.Join(site, "stack.env"), nil)
	before, err := orchestrationDigest(nas, site, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := dshTestLinkSite(data, site); err != nil {
		t.Fatal(err)
	}
	after, err := orchestrationDigest(nas, site, "")
	if err != nil || after == before {
		t.Fatal("新增登记未引起编排更新", err)
	}
	if err := os.Remove(filepath.Join(site, "config", "cloud-agents.json")); err != nil {
		t.Fatal(err)
	}
	again, err := orchestrationDigest(nas, site, "")
	if err != nil || again != before {
		t.Fatal("未登记的站点摘要漂移")
	}
}
