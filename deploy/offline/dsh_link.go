package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"math/big"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

const (
	dshKeysLimit   = 16 << 10
	dshCACertLimit = 64 << 10
	dshCACertName  = "site-ca.pem"
)

var dshKeyID = regexp.MustCompile(`^[A-Za-z0-9._-]{1,128}$`)

// 只接受安装器生成的公开字段。用 map 精确区分大小写，解析错误不回显输入。
// 以 kid 排序后再编码，字段顺序、数组顺序和空白不影响幂等重试。
func normalizeDSHKeys(raw []byte) ([]byte, error) {
	var doc map[string][]map[string]string
	if len(raw) > dshKeysLimit || json.Unmarshal(raw, &doc) != nil || len(doc) != 1 ||
		len(doc["keys"]) == 0 || len(doc["keys"]) > 16 || rejectDuplicateKeys(raw) != nil {
		return nil, errors.New("需要不超过 16 KiB、含 1 至 16 把公开身份密钥的 JWKS")
	}
	keys := doc["keys"]
	ids, points := map[string]bool{}, map[string]bool{}
	for _, k := range keys {
		id, x := k["kid"], k["x"]
		if len(k) != 6 || k["kty"] != "OKP" || k["crv"] != "Ed25519" || k["alg"] != "EdDSA" ||
			k["use"] != "sig" || !dshKeyID.MatchString(id) || ids[id] || points[x] || !validDSHPublicKey(x) {
			return nil, errors.New("身份公钥无效或重复，仅接受平台公开的 Ed25519 签名公钥")
		}
		ids[id], points[x] = true, true
	}
	slices.SortFunc(keys, func(a, b map[string]string) int { return strings.Compare(a["kid"], b["kid"]) })
	out, err := json.Marshal(doc)
	if err != nil {
		return nil, err
	}
	return append(out, '\n'), nil
}

// 仅检查公开数据。RFC 8032 第 5.1.3 节，编码为小端 y 和 x 的符号位。
// Go 的 ed25519.PublicKey 是字节切片，单验长度会接受非曲线点和小阶点。
func validDSHPublicKey(value string) bool {
	raw, err := base64.RawURLEncoding.Strict().DecodeString(value)
	if err != nil || len(raw) != ed25519.PublicKeySize || base64.RawURLEncoding.EncodeToString(raw) != value {
		return false
	}
	raw[31] &= 0x7f
	slices.Reverse(raw)
	y := new(big.Int).SetBytes(raw)
	p := new(big.Int).Lsh(big.NewInt(1), 255)
	p.Sub(p, big.NewInt(19))
	if y.Sign() == 0 || y.Cmp(p) >= 0 {
		return false
	}
	// x² = (y² - 1) / (1 + d·y²)，其中 d = -121665/121666。
	y2 := new(big.Int).Mul(y, y)
	n := new(big.Int).Sub(y2, big.NewInt(1))
	n.Mul(n, big.NewInt(121666))
	den := new(big.Int).Mul(y2, big.NewInt(121665))
	den.Sub(big.NewInt(121666), den)
	inv := den.ModInverse(den, p)
	if inv == nil {
		return false
	}
	x2 := new(big.Int).Mul(n, inv)
	// x=0 或 y=0 的阶不超过 4，x²+y²=0 的点倍乘后 y=0，阶为 8。
	sum := new(big.Int).Add(x2, y2)
	return big.Jacobi(x2, p) == 1 && sum.Mod(sum, p).Sign() != 0
}

// 只接受公开 X.509 CERTIFICATE PEM 块，拒绝私钥或夹带垃圾数据。
func normalizeDSHCACert(raw []byte) ([]byte, error) {
	if len(raw) == 0 || len(raw) > dshCACertLimit {
		return nil, errors.New("站点 CA 证书文件为空或超过 64 KiB")
	}
	var out bytes.Buffer
	rest := raw
	count := 0
	for {
		rest = bytes.TrimSpace(rest)
		if len(rest) == 0 {
			break
		}
		if !bytes.HasPrefix(rest, []byte("-----BEGIN CERTIFICATE-----")) {
			return nil, errors.New("站点 CA 证书须为纯净的 X.509 CERTIFICATE PEM 文件")
		}
		block, next := pem.Decode(rest)
		if block == nil || block.Type != "CERTIFICATE" || len(block.Headers) != 0 {
			return nil, errors.New("站点 CA 证书须为纯净的 X.509 CERTIFICATE PEM 文件")
		}
		if _, err := x509.ParseCertificate(block.Bytes); err != nil {
			return nil, errors.New("站点 CA 证书包含无效的 X.509 证书")
		}
		count++
		if count > 16 {
			return nil, errors.New("站点 CA 证书数量超过上限（最多 16 张）")
		}
		if err := pem.Encode(&out, &pem.Block{Type: "CERTIFICATE", Bytes: block.Bytes}); err != nil {
			return nil, err
		}
		rest = next
	}
	if count == 0 {
		return nil, errors.New("站点 CA 证书未包含有效的 CERTIFICATE PEM 块")
	}
	return out.Bytes(), nil
}

// 目录整体只读挂载，拒绝将其他文件带入实例。传 nil 时仅为启动准备并检查目录。
func dshEdge(private string, keys, caCert []byte) error {
	dir := filepath.Join(private, "edge")
	if err := dshDirectory(private, dir, 0, 0755, true); err != nil {
		return err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	const name = "identity-keys.json"
	target := filepath.Join(dir, name)
	caTarget := filepath.Join(dir, dshCACertName)
	var hasKeys, hasCA bool
	for _, entry := range entries {
		switch entry.Name() {
		case name:
			hasKeys = true
		case dshCACertName:
			hasCA = true
		default:
			return errors.New("拒绝将含有未知条目的公钥目录挂入 DSH")
		}
	}
	if !hasKeys {
		if keys != nil {
			if err := publishDSHFile(private, target, keys, 0644); err != nil {
				return err
			}
		}
	} else {
		raw, err := readDSHFile(target, 0644)
		if err != nil {
			return err
		}
		existing, err := normalizeDSHKeys(raw)
		if err != nil || !bytes.Equal(raw, existing) {
			return errors.New("已有身份公钥文件不规范，拒绝覆盖")
		}
		if keys != nil && !bytes.Equal(keys, existing) {
			return errors.New("此 DSH 数据根已绑定其他身份公钥，拒绝换站或换钥")
		}
	}
	if hasCA {
		raw, err := readDSHFileLimit(caTarget, 0644, dshCACertLimit)
		if err != nil {
			return err
		}
		existing, err := normalizeDSHCACert(raw)
		if err != nil || !bytes.Equal(raw, existing) {
			return errors.New("已有站点 CA 证书文件不规范，拒绝覆盖")
		}
		if caCert != nil && !bytes.Equal(caCert, existing) {
			return publishDSHFile(private, caTarget, caCert, 0644)
		}
		return nil
	}
	if caCert != nil {
		return publishDSHFile(private, caTarget, caCert, 0644)
	}
	return nil
}

// 目标目录只允许 root 写，调用者持有数据根锁且已检查目标。暂存文件留在私有
// 目录，中断不会在 Edge 或 DSH 挂载中暴露半成品，重试也不接管遗留临时文件。
func publishDSHFile(private, target string, raw []byte, mode os.FileMode) error {
	f, err := os.CreateTemp(private, ".publish-")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer func() { _ = os.Remove(tmp) }()
	if _, err = f.Write(raw); err == nil {
		err = f.Chown(0, 0)
	}
	if err == nil {
		err = f.Chmod(mode)
	}
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err := os.Rename(tmp, target); err != nil {
		return err
	}
	dir, err := os.Open(filepath.Dir(target))
	if err != nil {
		return err
	}
	defer func() { _ = dir.Close() }()
	return dir.Sync()
}
