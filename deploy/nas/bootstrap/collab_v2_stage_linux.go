//go:build linux

package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
)

var (
	stageTenantRe      = regexp.MustCompile(`^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)
	stageRealmRe       = regexp.MustCompile(`^[1-9][0-9]{0,19}$`)
	stageIDRe          = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,128}$`)
	stageFingerprintRe = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)
)

type stageLeafSpec struct {
	key   string
	name  string
	limit int64
}

func stageCollabV2Installation(src, configDir string) error {
	return stageCollabV2InstallationAs(src, configDir, 0)
}

func stageCollabV2InstallationAs(src, configDir string, requiredUID uint32) error {
	if !filepath.IsAbs(src) || strings.Contains(src, "\\") {
		return fmt.Errorf("finalize directory must be canonical")
	}
	resolvedSrc, err := filepath.EvalSymlinks(src)
	if err != nil || resolvedSrc != src {
		return fmt.Errorf("finalize directory must be canonical")
	}
	if !filepath.IsAbs(configDir) || filepath.Clean(configDir) != configDir || strings.Contains(configDir, "\\") {
		return fmt.Errorf("config directory must be canonical")
	}

	raw, err := readStageFile(filepath.Join(src, "installation.json"), 65536, false, requiredUID)
	if err != nil {
		return err
	}
	checksum, err := readStageFile(filepath.Join(src, "installation.sha256"), 256, false, requiredUID)
	if err != nil {
		return err
	}
	parts := strings.Fields(string(checksum))
	if len(parts) != 2 || parts[0] != stageSHA256Hex(raw) || parts[1] != "installation.json" {
		return fmt.Errorf("installation manifest checksum")
	}

	if _, err := decodeV2Manifest(raw); err != nil {
		return err
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var spec map[string]any
	if err := dec.Decode(&spec); err != nil {
		return fmt.Errorf("installation manifest json: %w", err)
	}
	verNum, ok := spec["version"].(json.Number)
	if !ok || verNum.String() != "1" {
		return fmt.Errorf("installation version")
	}

	bindingChecks := []struct {
		field string
		re    *regexp.Regexp
	}{
		{"tenantId", stageTenantRe},
		{"realm", stageRealmRe},
		{"rootKid", stageIDRe},
		{"rootFingerprint", stageFingerprintRe},
		{"kekId", stageIDRe},
		{"projectorIdentityId", stageIDRe},
	}
	bindings := make(map[string]string, len(bindingChecks))
	for _, check := range bindingChecks {
		val, ok := spec[check.field].(string)
		if !ok || !check.re.MatchString(val) {
			return fmt.Errorf("invalid installation binding: %s", check.field)
		}
		bindings[check.field] = val
	}

	if err := checkStageSealedBinding(configDir, bindings, requiredUID); err != nil {
		return err
	}

	leaves := []stageLeafSpec{
		{key: "authority", name: "authority.json", limit: 1048576},
		{key: "control", name: "control.json", limit: 1048576},
		{key: "runtimePrivate", name: "runtime-private.der", limit: 8192},
		{key: "kek", name: "kek.bin", limit: 8192},
		{key: "identities", name: "identities.json", limit: 1048576},
	}
	if _, hasNodePins := spec["nodeControlPins"]; hasNodePins {
		leaves = append(leaves, stageLeafSpec{key: "nodeControlPins", name: "node-control-pins.json", limit: 1048576})
	}

	files := map[string][]byte{
		"installation.json":   raw,
		"installation.sha256": checksum,
	}
	for _, leaf := range leaves {
		refObj, ok := spec[leaf.key].(map[string]any)
		if !ok || len(refObj) != 2 {
			return fmt.Errorf("installation leaf: %s", leaf.key)
		}
		leafPath, okPath := refObj["path"].(string)
		leafHash, okHash := refObj["sha256"].(string)
		if !okPath || !okHash || leafPath != leaf.name {
			return fmt.Errorf("installation leaf: %s", leaf.key)
		}
		data, err := readStageFile(filepath.Join(src, leaf.name), leaf.limit, leaf.key == "runtimePrivate" || leaf.key == "kek", requiredUID)
		defer clear(data)
		if err != nil {
			return err
		}
		if stageSHA256Hex(data) != leafHash {
			return fmt.Errorf("installation leaf checksum: %s", leaf.name)
		}
		files[leaf.name] = data
	}

	dest := filepath.Join(configDir, "message-network", "installation")
	parent := filepath.Dir(dest)
	if _, err := os.Lstat(parent); os.IsNotExist(err) {
		if err := os.Mkdir(parent, 0o750); err != nil {
			return err
		}
		if err := os.Chmod(parent, 0o750); err != nil {
			return err
		}
	}
	parentInfo, err := os.Lstat(parent)
	if err != nil {
		return err
	}
	parentStat, ok := parentInfo.Sys().(*syscall.Stat_t)
	if !ok || !parentInfo.IsDir() || parentStat.Uid != requiredUID || parentInfo.Mode().Perm()&0o022 != 0 {
		return fmt.Errorf("installation parent permissions")
	}

	if destInfo, err := os.Lstat(dest); err == nil {
		destStat, ok := destInfo.Sys().(*syscall.Stat_t)
		if !ok || !destInfo.IsDir() || destStat.Uid != requiredUID || destInfo.Mode().Perm() != 0o700 {
			return fmt.Errorf("staged installation permissions")
		}
		entries, err := os.ReadDir(dest)
		if err != nil {
			return err
		}
		if len(entries) != len(files) {
			return fmt.Errorf("staged installation differs")
		}
		for _, entry := range entries {
			expected, exists := files[entry.Name()]
			if !exists {
				return fmt.Errorf("staged installation differs")
			}
			actual, err := readStageFile(filepath.Join(dest, entry.Name()), int64(len(expected)), true, requiredUID)
			if err != nil || !bytes.Equal(actual, expected) {
				return fmt.Errorf("staged installation differs")
			}
		}
		return nil
	} else if !os.IsNotExist(err) {
		return err
	}

	tmpDir, err := os.MkdirTemp(parent, ".installation-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmpDir)
	pending := filepath.Join(tmpDir, "data")
	if err := os.Mkdir(pending, 0o700); err != nil {
		return err
	}
	if err := os.Chmod(pending, 0o700); err != nil {
		return err
	}
	for name, data := range files {
		if err := writeStageFileExclusive(filepath.Join(pending, name), data); err != nil {
			return err
		}
	}
	return os.Rename(pending, dest)
}

func checkStageSealedBinding(configDir string, bindings map[string]string, requiredUID uint32) error {
	source := filepath.Join(configDir, "collab-source")
	if _, err := os.Lstat(source); os.IsNotExist(err) {
		return nil
	} else if err != nil {
		return err
	}
	sealed := filepath.Join(source, "collab-installation")
	for _, dir := range []string{source, sealed} {
		info, err := os.Lstat(dir)
		if err != nil {
			return err
		}
		st, ok := info.Sys().(*syscall.Stat_t)
		if !ok || !info.IsDir() || st.Uid != requiredUID || info.Mode().Perm() != 0o700 {
			return fmt.Errorf("invalid sealed installation directory")
		}
	}
	propsRaw, err := readStageFile(filepath.Join(sealed, "collab.properties"), 65536, true, requiredUID)
	if err != nil {
		return err
	}
	const prefix = "auriga.collab.network.key-operations."
	settings := map[string]string{}
	for _, line := range strings.Split(string(propsRaw), "\n") {
		line = strings.TrimSuffix(line, "\r")
		if strings.HasPrefix(line, prefix) {
			if k, v, ok := strings.Cut(line, "="); ok {
				settings[k] = v
			}
		}
	}
	pairs := [][2]string{
		{"tenantId", "tenant-id"},
		{"realm", "realm"},
		{"rootKid", "root-kid"},
		{"rootFingerprint", "root-fingerprint"},
	}
	for _, pair := range pairs {
		if bindings[pair[0]] != settings[prefix+pair[1]] {
			return fmt.Errorf("sealed installation mismatch")
		}
	}
	rootLeaf := "root.der"
	if _, err := os.Lstat(filepath.Join(source, "msgnet-v2.marker")); err == nil {
		rootLeaf = "root-public.der"
	}
	rootRaw, err := readStageFile(filepath.Join(sealed, rootLeaf), 1024, true, requiredUID)
	if err != nil {
		return err
	}
	if bindings["rootFingerprint"] != "sha256:"+stageSHA256Hex(rootRaw) {
		return fmt.Errorf("sealed public key mismatch")
	}
	return nil
}

func readStageFile(path string, limit int64, protected bool, requiredUID uint32) ([]byte, error) {
	fd, err := syscall.Open(path, syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	file := os.NewFile(uintptr(fd), path)
	defer file.Close()

	var st syscall.Stat_t
	if err := syscall.Fstat(fd, &st); err != nil {
		return nil, err
	}
	if st.Mode&syscall.S_IFMT != syscall.S_IFREG {
		return nil, fmt.Errorf("not a regular file")
	}
	if protected && (st.Uid != requiredUID || st.Nlink != 1 || st.Mode&0o7777 != 0o600) {
		return nil, fmt.Errorf("invalid protected file")
	}
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, fmt.Errorf("installation file exceeds limit")
	}
	return data, nil
}

func writeStageFileExclusive(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Chmod(0o600); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

func stageSHA256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}
