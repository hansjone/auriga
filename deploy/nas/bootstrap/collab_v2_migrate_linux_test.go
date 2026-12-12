//go:build linux

package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNASCollabV2Migration(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("protected NAS source requires root")
	}
	parent := t.TempDir()
	source := filepath.Join(parent, "collab-source")
	stage := source + ".pending"
	runtime := filepath.Join(parent, "collab-runtime")
	base, origin := strings.Repeat("a", 64), "https://192.0.2.10:18443"
	v := &collabV2Input{RootPublicDER: []byte("prior-root"), InstallationRaw: []byte("v2")}
	v.Spec = collabV2InstallationSpec{TenantID: "tenant", Realm: "123", RootKid: "kid", RootFingerprint: "sha256:" + nasRotationHash(v.RootPublicDER), KekID: "kek"}
	key := func(b byte) string { return base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{b}, 32)) }
	app, owner, seed := key(1), key(2), key(3)
	props := fmt.Sprintf("auriga.collab.network.key-operations.tenant-id=tenant\nauriga.collab.network.key-operations.realm=123\nauriga.collab.network.key-operations.root-kid=kid\nauriga.collab.network.key-operations.root-fingerprint=%s\nspring.datasource.password=%s\nspring.flyway.password=%s\n", v.Spec.RootFingerprint, app, owner)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	write := func(name string, data []byte) {
		t.Helper()
		must(os.MkdirAll(filepath.Dir(name), 0700))
		must(os.WriteFile(name, data, 0600))
	}
	seal := func(dir string, files []string, version int, digest func(string) (string, error)) {
		for _, leaf := range files {
			data := []byte("fixture")
			switch leaf {
			case "collab-installation/collab.properties":
				data = []byte(props)
			case "network-platform/collab.secret":
				data = []byte(seed)
			case "collab-installation/root.der":
				data = v.RootPublicDER
			}
			write(filepath.Join(dir, leaf), data)
		}
		materials, err := digest(dir)
		must(err)
		receipt, err := json.Marshal(nasCollabReceipt{Version: version, Base: base, Input: v.Digest(), Origin: origin, Materials: materials})
		must(err)
		write(filepath.Join(dir, "activation.receipt"), receipt)
	}
	if result, err := v.preflight(source, base, origin); err != nil || !strings.HasPrefix(result, "fresh:") {
		t.Fatalf("fresh: %s %v", result, err)
	}
	seal(source, nasCollabFiles(), 1, nasCollabSourceDigest)
	write(filepath.Join(runtime, "state", "state.json"), []byte("prior-state"))
	must(os.Mkdir(filepath.Join(parent, "collab-operations"), 0700))
	prior, err := checkNASCollabSource(source, base)
	must(err)
	ops := filepath.Join(parent, "collab-operations")
	for _, tc := range []string{"missing-runtime", "runtime-mode", "ops-mode", "pending-rotation", "bad-lock", "archived-runtime"} {
		t.Run(tc, func(t *testing.T) {
			candidate := *v
			defer candidate.Clear()
			switch tc {
			case "missing-runtime":
				must(os.Rename(runtime, runtime+".missing"))
				defer func() { must(os.Rename(runtime+".missing", runtime)) }()
			case "runtime-mode", "ops-mode":
				dir := runtime
				if tc == "ops-mode" {
					dir = ops
				}
				must(os.Chmod(dir, 0755))
				defer func() { must(os.Chmod(dir, 0700)) }()
			default:
				leaf := filepath.Join(ops, ".pending")
				if tc == "bad-lock" {
					leaf = filepath.Join(ops, ".lock")
				}
				if tc == "archived-runtime" {
					leaf = runtime + ".v1"
				}
				must(os.Mkdir(leaf, 0700))
				defer func() { must(os.Remove(leaf)) }()
			}
			if _, err := candidate.preflight(source, base, origin); err == nil {
				t.Fatal("unpromotable source passed preflight")
			}
			if _, err := os.Lstat(stage); !os.IsNotExist(err) {
				t.Fatal("preflight created pending source")
			}
			if sealed, err := checkNASCollabSource(source, base); err != nil || *sealed != *prior {
				t.Fatal("preflight changed prior source")
			}
			if tc != "bad-lock" {
				if _, err := os.Lstat(filepath.Join(ops, ".lock")); !os.IsNotExist(err) {
					t.Fatal("preflight created lock")
				}
			}
		})
	}
	for _, mutate := range []func(*collabV2Input){
		func(w *collabV2Input) { w.Spec.Realm = "456" },
		func(w *collabV2Input) { w.Spec.RootFingerprint = "sha256:" + strings.Repeat("f", 64) },
		func(w *collabV2Input) { w.Spec.RootKid = "another" },
	} {
		w := *v
		mutate(&w)
		if _, err := w.preflight(source, base, origin); err == nil {
			t.Fatal("changed legacy binding accepted")
		}
	}
	result, err := v.preflight(source, base, origin)
	must(err)
	if !strings.HasPrefix(result, "migration:") || !strings.HasSuffix(result, ":"+v.migrationBinding()) || string(v.legacyApp) != app || string(v.legacyOwner) != owner || string(v.legacySeed) != seed {
		t.Fatal("legacy credentials or binding not carried forward")
	}
	seal(stage, nasCollabV2Files(false), 2, func(path string) (string, error) { return nasCollabV2SourceDigest(path, false) })
	if _, err := v.preflight(source, base, origin); err == nil {
		t.Fatal("pending activation accepted")
	}
	wrong := *prior
	wrong.Input = strings.Repeat("b", 64)
	if err := promoteMigratedV2(stage, source, base, &wrong); err == nil {
		t.Fatal("changed prior accepted")
	}
	write(filepath.Join(ops, ".pending"), []byte("interrupted rotation"))
	if err := promoteMigratedV2(stage, source, base, prior); err == nil {
		t.Fatal("pending rotation not rechecked inside lock")
	}
	must(os.Remove(filepath.Join(ops, ".pending")))
	must(promoteMigratedV2(stage, source, base, prior))
	_, err = checkNASCollabSource(source+".v1", base)
	must(err)
	state, err := os.ReadFile(filepath.Join(runtime+".v1", "state", "state.json"))
	must(err)
	if string(state) != "prior-state" {
		t.Fatal("legacy runtime lost")
	}
	if result, err := v.preflight(source, base, origin); err != nil || !strings.HasPrefix(result, "installed:") {
		t.Fatalf("replay: %s %v", result, err)
	}
	v.IdentityKeyDER = []byte("changed")
	if _, err := v.preflight(source, base, origin); err == nil {
		t.Fatal("changed projector accepted")
	}
	tokens := [][]byte{v.legacyApp, v.legacyOwner, v.legacySeed}
	v.Clear()
	for _, token := range tokens {
		if len(token) != 43 || !bytes.Equal(token, make([]byte, len(token))) {
			t.Fatal("legacy credentials not cleared")
		}
	}
}
