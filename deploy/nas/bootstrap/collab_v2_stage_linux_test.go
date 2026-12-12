//go:build linux

package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func makeStageFixture(t *testing.T, rootDer []byte, withNodePins bool) (string, map[string]any) {
	t.Helper()
	src := t.TempDir()
	leaves := map[string]struct {
		key  string
		data []byte
	}{
		"authority.json":      {key: "authority", data: []byte(`{"authority":true}`)},
		"control.json":        {key: "control", data: []byte(`{"control":true}`)},
		"runtime-private.der": {key: "runtimePrivate", data: []byte("runtime-private-bytes")},
		"kek.bin":             {key: "kek", data: []byte("kek-bytes")},
		"identities.json":     {key: "identities", data: []byte(`{"identities":[]}`)},
	}
	if withNodePins {
		leaves["node-control-pins.json"] = struct {
			key  string
			data []byte
		}{key: "nodeControlPins", data: []byte(`{"pins":[]}`)}
	}
	spec := map[string]any{
		"version":             1,
		"tenantId":            "11111111-2222-3333-4444-555555555555",
		"realm":               "42",
		"rootKid":             "root-1",
		"rootFingerprint":     "sha256:" + stageSHA256Hex(rootDer),
		"kekId":               "kek-1",
		"projectorIdentityId": "proj-1",
	}
	for name, leaf := range leaves {
		if err := os.WriteFile(filepath.Join(src, name), leaf.data, 0o600); err != nil {
			t.Fatal(err)
		}
		spec[leaf.key] = map[string]string{
			"path":   name,
			"sha256": stageSHA256Hex(leaf.data),
		}
	}
	raw, err := json.Marshal(spec)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "installation.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	sum := stageSHA256Hex(raw) + "  installation.json\n"
	if err := os.WriteFile(filepath.Join(src, "installation.sha256"), []byte(sum), 0o600); err != nil {
		t.Fatal(err)
	}
	resolved, err := filepath.EvalSymlinks(src)
	if err != nil {
		t.Fatal(err)
	}
	return resolved, spec
}

func TestStageCollabV2Installation(t *testing.T) {
	uid := uint32(os.Geteuid())
	rootDer := []byte("01234567890123456789012345678901234567890123")
	src, _ := makeStageFixture(t, rootDer, true)
	cfgDir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}

	if err := stageCollabV2InstallationAs(src, cfgDir, uid); err != nil {
		t.Fatalf("first stage failed: %v", err)
	}
	// Idempotent re-stage with identical contents succeeds.
	if err := stageCollabV2InstallationAs(src, cfgDir, uid); err != nil {
		t.Fatalf("idempotent stage failed: %v", err)
	}

	// Re-staging different contents must be rejected.
	src2, _ := makeStageFixture(t, []byte("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"), false)
	if err := stageCollabV2InstallationAs(src2, cfgDir, uid); err == nil {
		t.Fatal("expected mismatching re-stage to fail")
	}

	// Tampered leaf checksum must be rejected.
	cfgDir2, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src2, "kek.bin"), []byte("tampered"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := stageCollabV2InstallationAs(src2, cfgDir2, uid); err == nil {
		t.Fatal("expected tampered leaf to fail")
	}
}

func TestStageCollabV2InstallationChecksSealedV2Binding(t *testing.T) {
	uid := uint32(os.Geteuid())
	rootDer := []byte("01234567890123456789012345678901234567890123")
	src, _ := makeStageFixture(t, rootDer, false)
	cfgDir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}

	source := filepath.Join(cfgDir, "collab-source")
	sealed := filepath.Join(source, "collab-installation")
	if err := os.MkdirAll(sealed, 0o700); err != nil {
		t.Fatal(err)
	}
	_ = os.Chmod(source, 0o700)
	_ = os.Chmod(sealed, 0o700)
	if err := os.WriteFile(filepath.Join(source, "msgnet-v2.marker"), []byte("2\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sealed, "root-public.der"), rootDer, 0o600); err != nil {
		t.Fatal(err)
	}
	props := "auriga.collab.network.key-operations.tenant-id=11111111-2222-3333-4444-555555555555\n" +
		"auriga.collab.network.key-operations.realm=42\n" +
		"auriga.collab.network.key-operations.root-kid=root-1\n" +
		"auriga.collab.network.key-operations.root-fingerprint=sha256:" + stageSHA256Hex(rootDer) + "\n"
	if err := os.WriteFile(filepath.Join(sealed, "collab.properties"), []byte(props), 0o600); err != nil {
		t.Fatal(err)
	}

	if err := stageCollabV2InstallationAs(src, cfgDir, uid); err != nil {
		t.Fatalf("sealed v2 binding check failed: %v", err)
	}

	// Mismatched root-public.der must fail.
	if err := os.WriteFile(filepath.Join(sealed, "root-public.der"), []byte("wrong-root-public-der"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(filepath.Join(cfgDir, "message-network")); err != nil {
		t.Fatal(err)
	}
	if err := stageCollabV2InstallationAs(src, cfgDir, uid); err == nil {
		t.Fatal("expected sealed public key mismatch to fail")
	}
}

func TestStageCollabV2PrivateSourcePermissions(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("protected NAS stage requires root")
	}
	for _, mode := range []string{"host", "container"} {
		for _, leaf := range []string{"runtime-private.der", "kek.bin"} {
			for _, tc := range []string{"valid", "readable", "hardlinked", "wrong-owner"} {
				t.Run(mode+"/"+leaf+"/"+tc, func(t *testing.T) {
					src, _ := makeStageFixture(t, []byte("root"), false)
					path := filepath.Join(src, leaf)
					data := t.TempDir()
					cfg := filepath.Join(data, "config")
					if err := os.Mkdir(cfg, 0700); err != nil {
						t.Fatal(err)
					}
					var err error
					switch tc {
					case "readable":
						err = os.Chmod(path, 0644)
					case "hardlinked":
						err = os.Link(path, filepath.Join(src, "linked"))
					case "wrong-owner":
						err = os.Chown(path, 12345, 12345)
					}
					if err != nil {
						t.Fatal(err)
					}
					if mode == "container" {
						err = stageCollabV2Installation(src, cfg)
					} else {
						cmd := exec.Command("sh", "../scripts/stage-msgnet-installation.sh", src)
						cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "AURIGA_INSTALL_MODE=host", "AURIGA_DATA_ROOT=" + data}
						err = cmd.Run()
					}
					if (tc == "valid") != (err == nil) {
						t.Fatalf("unexpected stage result %v", err)
					}
					_, err = os.Lstat(filepath.Join(cfg, "message-network", "installation"))
					if tc == "valid" && err != nil || tc != "valid" && !os.IsNotExist(err) {
						t.Fatalf("unexpected destination state %v", err)
					}
				})
			}
		}
	}
}
