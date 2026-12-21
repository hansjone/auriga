package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"math/big"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestDSHLinkArgs(t *testing.T) {
	args := []string{"link", "--data", "/srv/cloud", "--identity-keys", "/srv/platform/config/materials/identity-keys.json"}
	if _, err := parseDSH(args); err != nil {
		t.Fatal(err)
	}
	for _, bad := range [][]string{args[:3], args[0:4], append(slices.Clone(args), "--id", dshTestID),
		append(slices.Clone(args), "--identity-keys=/other"), {"list", "--data", "/srv/cloud", "--identity-keys=/key"}} {
		if _, err := parseDSH(bad); err == nil {
			t.Errorf("接受了非法参数 %v", bad)
		}
	}
	for _, bad := range []string{"", "/", "./identity-keys.json", "/tmp/../keys", "/tmp//keys", "/tmp/keys/", "/tmp/\nkeys", "/tmp/\\key", "/tmp/\x00key"} {
		a := slices.Clone(args)
		a[len(a)-1] = bad
		if _, err := parseDSH(a); err == nil {
			t.Error("接受了不规范的公钥路径")
		}
	}
}

func TestDSHLinkSiteArgs(t *testing.T) {
	const site = "/srv/platform/auriga-data"
	args := []string{"link", "--data", "/srv/cloud", "--site", site}
	if _, err := parseDSH(args); err != nil {
		t.Fatal(err)
	}
	for _, bad := range [][]string{
		append(slices.Clone(args), "--identity-keys", "/some/keys"), append(slices.Clone(args), "--site", site),
		{"deploy", "--site", site}, {"link", "--data", site, "--site", site},
		{"link", "--data", site + "/child", "--site", site},
		{"link", "--data", "/srv/platform", "--site", site},
	} {
		if _, err := parseDSH(bad); err == nil {
			t.Errorf("接受互斥参数或重叠目录 %v", bad)
		}
	}
	for _, bad := range []string{"/", "/srv/auriga-data", "/srv/platform", "/srv/platform/other", "/srv/../auriga-data", "/srv//platform/auriga-data", "/srv/platform/auriga-$HOME"} {
		a := slices.Clone(args)
		a[len(a)-1] = bad
		if _, err := parseDSH(a); err == nil {
			t.Errorf("接受非法平台目录 %s", bad)
		}
	}
}

func dshTestJWK(t *testing.T, kid string) string {
	t.Helper()
	pub, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return fmt.Sprintf(`{"kty":"OKP","crv":"Ed25519","x":"%s","kid":"%s","alg":"EdDSA","use":"sig"}`,
		base64.RawURLEncoding.EncodeToString(pub), kid)
}

func dshTestJWKS(keys ...string) []byte {
	return []byte(`{"keys":[` + strings.Join(keys, ",") + `]}`)
}

func TestDSHLinkPublicKeys(t *testing.T) {
	a, b := dshTestJWK(t, "nas-id-1"), dshTestJWK(t, strings.Repeat("z", 128))
	canonical, err := normalizeDSHKeys(dshTestJWKS(b, a))
	if err != nil {
		t.Fatal(err)
	}
	other, err := normalizeDSHKeys(append([]byte("  "), dshTestJWKS(a, b)...))
	if err != nil || !bytes.Equal(canonical, other) {
		t.Fatal("同一组公钥改变顺序或空白后未规范化")
	}
	var result map[string][]map[string]string
	if err := json.Unmarshal(canonical, &result); err != nil || len(result) != 1 || len(result["keys"]) != 2 ||
		result["keys"][0]["kid"] != "nas-id-1" || len(result["keys"][0]) != 6 || len(result["keys"][1]) != 6 {
		t.Fatal("公钥输出形状错误")
	}
	var keys []string
	for i := range 17 {
		keys = append(keys, dshTestJWK(t, fmt.Sprintf("key_%d", i)))
	}
	if _, err := normalizeDSHKeys(dshTestJWKS(keys[:16]...)); err != nil {
		t.Fatal(err)
	}
	if _, err := normalizeDSHKeys(dshTestJWKS(keys...)); err == nil {
		t.Fatal("接受过多公钥")
	}
}

func TestDSHLinkRejectsUnsafeInputs(t *testing.T) {
	key := dshTestJWK(t, "nas-id-1")
	var fields map[string]string
	if err := json.Unmarshal([]byte(key), &fields); err != nil {
		t.Fatal(err)
	}
	x := fields["x"]
	bad := func(name string, data []byte) {
		t.Helper()
		if _, err := normalizeDSHKeys(data); err == nil || strings.Contains(err.Error(), x) || strings.Contains(err.Error(), "do-not-log") {
			t.Errorf("%s 未拒绝或泄露材料", name)
		}
	}
	good := dshTestJWKS(key)
	bad("尾部", append(slices.Clone(good), []byte("{}")...))
	bad("超长", append(slices.Clone(good), bytes.Repeat([]byte{' '}, 16<<10)...))
	bad("空集", dshTestJWKS())
	bad("重复 kid", dshTestJWKS(key, dshTestJWK(t, "nas-id-1")))
	bad("重复公钥", dshTestJWKS(key, strings.Replace(key, "nas-id-1", "two", 1)))
	bad("重复顶层", []byte(`{"keys":[],`+string(good[1:])))
	bad("未知顶层", []byte(`{"private":"do-not-log",`+string(good[1:])))
	bad("顶层大小写", bytes.Replace(good, []byte("keys"), []byte("Keys"), 1))
	for _, field := range []string{`"d":"do-not-log"`, `"d":null`, `"state":"CURRENT"`, `"kid":"do-not-log"`, `"KID":"do-not-log"`, `"\u006bid":"do-not-log"`} {
		bad("附加字段", dshTestJWKS("{"+field+","+key[1:]))
	}
	for from, to := range map[string]string{`"OKP"`: `"EC"`, `"Ed25519"`: `"Ed448"`, `"EdDSA"`: `"ES256"`, `"sig"`: `"enc"`, `,"use":"sig"`: "", `"kty"`: `"KTY"`} {
		bad(from, dshTestJWKS(strings.Replace(key, from, to, 1)))
	}
	for _, kid := range []string{"", "bad kid", "../bad", "换行", strings.Repeat("k", 129)} {
		bad("kid", dshTestJWKS(strings.Replace(key, "nas-id-1", kid, 1)))
	}
	for _, v := range []string{x + "=", x[:42], x[:40] + "+", x[:42] + "B", x + `\n`,
		strings.Repeat("A", 43), base64.RawURLEncoding.EncodeToString(append([]byte{1}, make([]byte, 31)...)),
		base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{255}, 32)),
		base64.RawURLEncoding.EncodeToString(append([]byte{2}, make([]byte, 31)...))} {
		bad("x", dshTestJWKS(strings.Replace(key, x, v, 1)))
	}
}

func dshTestCACertPEM(t *testing.T, cn string) []byte {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tpl := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: cn},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(time.Hour),
		IsCA:                  true,
		BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, pub, priv)
	if err != nil {
		t.Fatal(err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
}

func TestDSHLinkCACertArgsAndNormalize(t *testing.T) {
	args := []string{"link", "--data", "/srv/cloud", "--site", "/srv/platform/auriga-data", "--ca-cert", "/srv/platform/config/tls/ca.pem"}
	o, err := parseDSH(args)
	if err != nil || o.caCert != "/srv/platform/config/tls/ca.pem" {
		t.Fatalf("应接受 --ca-cert：%v %+v", err, o)
	}
	for _, bad := range []string{"", "/", "./ca.pem", "/tmp/../ca.pem", "/tmp//ca.pem", "/tmp/ca.pem/", "/tmp/\nca.pem"} {
		a := slices.Clone(args)
		a[len(a)-1] = bad
		if _, err := parseDSH(a); err == nil {
			t.Errorf("接受了非法 --ca-cert 路径 %q", bad)
		}
	}
	c1 := dshTestCACertPEM(t, "site-root-1")
	c2 := dshTestCACertPEM(t, "site-root-2")
	got, err := normalizeDSHCACert(append(append([]byte("\n  "), c1...), c2...))
	if err != nil || !bytes.Equal(got, append(slices.Clone(c1), c2...)) {
		t.Fatalf("合法 CA 证书链规范化失败：%v", err)
	}
	for name, bad := range map[string][]byte{
		"empty":       nil,
		"leading":     append([]byte("garbage\n"), c1...),
		"between":     append(append(slices.Clone(c1), []byte("garbage\n")...), c2...),
		"trailing":    append(slices.Clone(c1), []byte("garbage")...),
		"private-key": pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: []byte{1, 2, 3}}),
		"bad-der":     pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: []byte{1, 2, 3}}),
		"too-large":   bytes.Repeat([]byte(" "), dshCACertLimit+1),
	} {
		if _, err := normalizeDSHCACert(bad); err == nil {
			t.Errorf("未拒绝非法 CA 证书输入 %s", name)
		}
	}
	// 验证超过 16 KiB 但不超过 64 KiB 的多证书 CA 链（最多 16 张）可被规范化
	var bundle bytes.Buffer
	for i := range 16 {
		bundle.Write(dshTestCACertPEM(t, fmt.Sprintf("site-root-%d-%s", i, strings.Repeat("x", 900))))
	}
	if bundle.Len() <= 16<<10 || bundle.Len() > dshCACertLimit {
		t.Fatalf("测试 CA 链大小应在 (16KiB, 64KiB] 内，实际=%d", bundle.Len())
	}
	if gotBundle, err := normalizeDSHCACert(bundle.Bytes()); err != nil || !bytes.Equal(gotBundle, bundle.Bytes()) {
		t.Fatalf("大于 16KiB 的合法 CA 链规范化失败：%v", err)
	}
}
