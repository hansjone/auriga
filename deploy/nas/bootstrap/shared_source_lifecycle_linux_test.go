package main

import (
	"archive/tar"
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hansjone/auriga/infra/agent/runtimebundle"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// Fixture-only entry for running a cross-compiled ELF with a separately built
// exact-HEAD bootstrap. Ordinary CI covers the same helper through the existing
// root TestNASFixedInstallerAndReceipt/shared-source child, without a new root
// test being selected by the ordinary non-root package invocation.
func TestSharedSourceExplicitPrebuiltFixture(t *testing.T) {
	binary := os.Getenv("AURIGA_TEST_SHARED_SOURCE_BINARY")
	if binary == "" {
		return
	}
	if os.Geteuid() != 0 || !filepath.IsAbs(binary) {
		t.Fatal("explicit prebuilt fixture requires Linux root and an absolute public bootstrap executable")
	}
	parent, err := os.MkdirTemp("", "auriga-shared-source-fixture-")
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := os.RemoveAll(parent); err != nil {
			t.Error(err)
		}
	}()
	if err := os.Chmod(parent, 0755); err != nil {
		t.Fatal(err)
	}
	testNASSharedSourceLifecycle(t, parent, binary, "../access-ip.example.json")
}

func testNASSharedSourceLifecycle(t *testing.T, parent, binary, input string) {
	for _, teamOnly := range []bool{false, true} {
		name := "preserve-company-adapter"
		if teamOnly {
			name = "team-only-no-adapter"
		}
		t.Run(name, func(t *testing.T) { testNASSharedSourceVariant(t, parent, binary, input, teamOnly, false) })
	}
	t.Run("team-only-with-approved-dedicated-profile", func(t *testing.T) { testNASSharedSourceVariant(t, parent, binary, input, true, true) })
}

func testNASSharedSourceVariant(t *testing.T, parent, binary, input string, teamOnly, dedicated bool) {
	t.Helper()
	if os.Geteuid() != 0 {
		t.Fatal("existing NAS root fixture must invoke shared source lifecycle")
	}
	r, _ := runtimeTestFixture(t, parent) // original production signer and real verification inputs
	name := "shared-data-company"
	if teamOnly {
		name = "auriga-shared-data-team"
	}
	if dedicated {
		name += "-dedicated"
	}
	data := filepath.Join(parent, name)
	for _, path := range []string{data, filepath.Join(data, "config")} {
		if err := os.Mkdir(path, 0755); err != nil {
			t.Fatal(err)
		}
	}
	base := filepath.Join(data, "config/materials")
	args := []string{"-out", base, "-access-file", input, "-edge-peer-ip", "192.0.2.138", "-internal-subnet", "192.0.2.128/26", "-lan-ip", "192.0.2.10", "-lan-subnet", "192.0.2.0/26", "-runtime-bundle", r.bundle, "-runtime-root", r.root, "-runtime-image", r.image}
	if output, err := exec.Command(binary, args...).CombinedOutput(); err != nil {
		t.Fatalf("real sealed-base installation: %v %s", err, output)
	}
	if !teamOnly {
		path := filepath.Join(base, "uac/adapter.json")
		if err := os.WriteFile(path, []byte(sharedApprovedAdapterFixture), 0640); err != nil {
			t.Fatal(err)
		}
		if err := os.Chown(path, 10001, 10001); err != nil {
			t.Fatal(err)
		}
	}
	baseBefore := nasSnapshot(t, base)
	baseReceipt, err := os.ReadFile(filepath.Join(base, "iam-installation/bootstrap.receipt"))
	if err != nil {
		t.Fatal(err)
	}
	baseSHA := sharedSHA(baseReceipt)
	caPEM, err := os.ReadFile(filepath.Join(base, "pki/ca.crt"))
	if err != nil {
		t.Fatal(err)
	}
	caKeyPEM, err := os.ReadFile(filepath.Join(base, "pki/ca.key"))
	if err != nil {
		t.Fatal(err)
	}
	defer clear(caKeyPEM)
	caBlock, _ := pem.Decode(caPEM)
	keyBlock, _ := pem.Decode(caKeyPEM)
	if caBlock == nil || keyBlock == nil {
		t.Fatal("synthetic installed CA missing")
	}
	ca, err := x509.ParseCertificate(caBlock.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	private, err := x509.ParsePKCS8PrivateKey(keyBlock.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	key, ok := private.(*ecdsa.PrivateKey)
	if !ok {
		t.Fatal("unexpected synthetic installed CA type")
	}
	for _, path := range []string{filepath.Join(data, "data"), filepath.Join(data, "data/agent"), filepath.Join(data, "data/agent/agent")} {
		if err := os.Mkdir(path, 0700); err != nil {
			t.Fatal(err)
		}
	}
	nodePath := filepath.Join(data, "data/agent/agent/node.crt")
	nodeID := "11111111-2222-4333-8444-555555555555"
	writeNode := func(id string, serial int64) {
		t.Helper()
		public, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		uri, _ := url.Parse("auriga://node/" + id)
		cert := &x509.Certificate{SerialNumber: big.NewInt(serial), NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(time.Hour), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}, URIs: []*url.URL{uri}}
		der, err := x509.CreateCertificate(rand.Reader, cert, ca, &public.PublicKey, key)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(nodePath, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeNode(nodeID, 101)
	adapter := filepath.Join(base, "uac/adapter.json")
	profileRaw, err := os.ReadFile("../shared-runtime-profile.example.yml")
	if err != nil {
		t.Fatal(err)
	}
	profile := filepath.Join(parent, "approved-profile.yml")
	if err := os.WriteFile(profile, profileRaw, 0644); err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(data, "config/shared-source")
	stageArgs := []string{"-adapter-file", adapter, "-adapter-sha256", sharedSHA([]byte(sharedApprovedAdapterFixture)), "-profile-file", profile, "-profile-sha256", sharedSHA(profileRaw), "-model", "gpt-6.1-sol"}
	if !teamOnly {
		stageArgs = append(stageArgs[:len(stageArgs)-2], "-backend", "xfs", "-quota-mount", filepath.Join(data, "data/agent/pools"), "-project-first", "17000", "-project-last", "19000", "-model", "gpt-6.1-sol")
	} else {
		stageArgs = []string{"-team-only", "-profile-file", profile, "-profile-sha256", sharedSHA(profileRaw), "-model", "gpt-6.1-sol"}
	}
	var dedicatedRaw []byte
	dedicatedPath := filepath.Join(parent, "approved-dedicated-profile.yml")
	if dedicated {
		dedicatedRaw, err = os.ReadFile("../dedicated-runtime-profile.example.yml")
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(dedicatedPath, dedicatedRaw, 0644); err != nil {
			t.Fatal(err)
		}
		stageArgs = append(stageArgs, "-dedicated-profile-file", dedicatedPath, "-dedicated-profile-sha256", sharedSHA(dedicatedRaw))
	}
	run := func(action string, success bool, extra ...string) string {
		t.Helper()
		arguments := []string{"shared-runtime", "-action", action, "-base", base, "-out", out}
		if action == "stage" || action == "set-model" || action == "set-profile" || action == "set-adapter" || action == "commit" || action == "rollback" {
			arguments = append(arguments, "-expected-base-sha256", baseSHA)
		}
		arguments = append(arguments, extra...)
		command := exec.Command("/bin/sh", append([]string{"-c", `umask 077; exec "$@"`, "sh", binary}, arguments...)...)
		output, err := command.CombinedOutput()
		if (err == nil) != success {
			t.Fatalf("actual shared CLI %s expected success=%v: %v %s", action, success, err, output)
		}
		if nasSnapshot(t, base) != baseBefore {
			t.Fatal("shared installation changed original sealed material/receipt/runtime proofs")
		}
		return strings.TrimSpace(string(output))
	}
	runtimeAction := testNASSharedSignedUpgrade(t, data, base, binary, r)
	runtimeAction("stage", true)
	run("stage", false, stageArgs...) // initial shared source must never accept a pending candidate
	runtimeAction("rollback", true)
	if dedicated {
		withoutDedicated := stageArgs[:len(stageArgs)-4]
		run("stage", false, append(append([]string{}, withoutDedicated...), "-dedicated-profile-file", dedicatedPath)...)
		run("stage", false, append(append([]string{}, withoutDedicated...), "-dedicated-profile-sha256", sharedSHA(dedicatedRaw))...)
		run("stage", false, append(append([]string{}, withoutDedicated...), "-dedicated-profile-file", dedicatedPath, "-dedicated-profile-sha256", strings.Repeat("0", 64))...)
		if err := os.Chmod(dedicatedPath, 0664); err != nil {
			t.Fatal(err)
		}
		run("stage", false, stageArgs...)
		if err := os.Chmod(dedicatedPath, 0644); err != nil {
			t.Fatal(err)
		}
		if err := os.Chown(dedicatedPath, 10001, 10001); err != nil {
			t.Fatal(err)
		}
		run("stage", false, stageArgs...)
		if err := os.Chown(dedicatedPath, 0, 0); err != nil {
			t.Fatal(err)
		}
		link := filepath.Join(parent, "dedicated-symlink.yml")
		if err := os.Symlink(dedicatedPath, link); err != nil {
			t.Fatal(err)
		}
		run("stage", false, append(append([]string{}, withoutDedicated...), "-dedicated-profile-file", link, "-dedicated-profile-sha256", sharedSHA(dedicatedRaw))...)
		for i, invalid := range [][]byte{[]byte("[]"), profileRaw, bytes.Repeat([]byte(" "), (1<<20)+1)} {
			path := filepath.Join(parent, fmt.Sprintf("invalid-dedicated-%d.yml", i))
			if err := os.WriteFile(path, invalid, 0644); err != nil {
				t.Fatal(err)
			}
			run("stage", false, append(append([]string{}, withoutDedicated...), "-dedicated-profile-file", path, "-dedicated-profile-sha256", sharedSHA(invalid))...)
		}
	}
	run("stage", true, stageArgs...)
	generation := filepath.Join(out, sharedInstallationGeneration)
	stat, err := os.Stat(filepath.Join(generation, "public/host.json"))
	if err != nil || stat.Mode().Perm() != 0444 {
		t.Fatal("actual private-umask stage did not produce exact public mode", err)
	}
	if _, err := os.Stat(filepath.Join(out, ".pending")); !os.IsNotExist(err) {
		t.Fatal("successful full stage left interrupted evidence")
	}
	if dedicated {
		got, err := runtimeReadLeaf(filepath.Join(generation, "public/dedicated-profile.yml"), 0600, 2<<20)
		if err != nil || !bytes.Equal(got, dedicatedRaw) {
			t.Fatal("approved dedicated bytes were not staged with exact source metadata", err)
		}
		raw, err := runtimeReadLeaf(filepath.Join(generation, "installation.receipt"), 0600, 65536)
		if err != nil {
			t.Fatal(err)
		}
		var receipt sharedInstallationReceipt
		if json.Unmarshal(raw, &receipt) != nil || receipt.Version != 1 || receipt.Profile != sharedSHA(profileRaw) || receipt.DedicatedProfile != sharedSHA(dedicatedRaw) {
			t.Fatal("independent shared and dedicated approvals were not recorded together")
		}
	}
	if teamOnly {
		raw, err := os.ReadFile(filepath.Join(generation, "public/host.json"))
		if err != nil {
			t.Fatal(err)
		}
		var host struct {
			Enterprise struct {
				AllowRawAgentToken bool     `json:"allowRawAgentToken"`
				Hosts              []string `json:"outboundAllowedHosts"`
				Employee           string   `json:"empNoHeader"`
				Token              string   `json:"authValueHeader"`
			}
		}
		if json.Unmarshal(raw, &host) != nil || !host.Enterprise.AllowRawAgentToken || host.Enterprise.Hosts == nil || len(host.Enterprise.Hosts) != 0 || host.Enterprise.Employee != "" || host.Enterprise.Token != "" {
			t.Fatal("actual no-adapter install invented enterprise access or disabled member credentials")
		}
	}
	staged := nasSnapshot(t, generation)
	if !strings.Contains(run("status", true), "state=staged") {
		t.Fatal("stage not recorded")
	}
	run("check", false)
	run("stage", true, stageArgs...)
	if nasSnapshot(t, generation) != staged {
		t.Fatal("idempotent staging rotated source credentials or public material")
	}
	run("rollback", true)
	if !strings.Contains(run("status", true), "state=rolled-back") {
		t.Fatal("rollback event absent")
	}
	run("stage", true, stageArgs...)
	run("commit", true)
	run("check", true)
	if dedicated {
		leaf := filepath.Join(generation, "public/dedicated-profile.yml")
		if err := os.WriteFile(leaf, append(bytes.Clone(dedicatedRaw), []byte("\n# tampered stored profile\n")...), 0600); err != nil {
			t.Fatal(err)
		}
		run("check", false)
		if err := os.WriteFile(leaf, dedicatedRaw, 0600); err != nil {
			t.Fatal(err)
		}
		run("check", true) // a fresh CLI process re-reads the approved receipt/bytes
		if err := os.Rename(dedicatedPath, dedicatedPath+".offline"); err != nil {
			t.Fatal(err)
		}
		run("check", true) // recovery uses the immutable source, not a transient approval path
		if err := os.Rename(dedicatedPath+".offline", dedicatedPath); err != nil {
			t.Fatal(err)
		}
		run("stage", false, stageArgs[:len(stageArgs)-4]...) // cannot downgrade a committed approval
	}
	if run("path", true) != generation {
		t.Fatal("committed source path differs")
	}
	run("rollback", false)
	if !teamOnly {
		run("stage", false, "-team-only", "-profile-file", profile, "-profile-sha256", sharedSHA(profileRaw), "-model", "gpt-6.1-sol")
	}
	if nasSnapshot(t, generation) != staged {
		t.Fatal("resume/commit changed the fixed material generation")
	}
	writeNode(nodeID, 102)
	run("check", true) // normal same-account certificate renewal
	writeNode("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", 103)
	run("check", false)
	writeNode(nodeID, 104)
	run("check", true)
	host := filepath.Join(generation, "public/host.json")
	if err := os.Chmod(host, 0400); err != nil {
		t.Fatal(err)
	}
	run("check", false)
	if err := os.Chmod(host, 0444); err != nil {
		t.Fatal(err)
	}
	run("check", true)
	template := filepath.Join(base, "templates/real-dsh.pb")
	original, err := os.ReadFile(template)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(template, append(bytes.Clone(original), 0), 0644); err != nil {
		t.Fatal(err)
	}
	output, err := exec.Command(binary, "shared-runtime", "-action", "check", "-base", base, "-out", out).CombinedOutput()
	if err == nil {
		t.Fatalf("tampered sealed runtime accepted: %s", output)
	}
	if err := os.WriteFile(template, original, 0644); err != nil {
		t.Fatal(err)
	}
	run("check", true)
	if !dedicated {
		testNASSharedExplicitRotations(t, parent, base, out, generation, baseBefore, staged, stageArgs, profile, profileRaw, run)
	}
	t.Log("actual sealed bootstrap + signed runtime + enrolled public Node + umask077 stage/resume/commit/check completed without services")
	testNASSharedRoleAndReplayPreparation(t, data, base, binary, teamOnly, run, runtimeAction)
	if teamOnly && !dedicated {
		t.Run("collab-edge-degradation", func(t *testing.T) {
			testNASSharedCollabEdgeSelection(t, data, base, binary, run)
		})
	}
}

func testNASSharedCollabEdgeSelection(t *testing.T, data, base, binary string, run func(string, bool, ...string) string) {
	t.Helper()
	const origin = "https://messages.example.com"
	const otherOrigin = "https://other-messages.example.com"
	const collabHop = `{"certFile":"/etc/auriga/collab-edge/edge-collab.crt"}`
	config := filepath.Join(data, "config")
	source := filepath.Join(config, "collab-source")
	var edge map[string]json.RawMessage
	fixture := func(path string, body []byte, owner int) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, body, 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chown(path, owner, owner); err != nil {
			t.Fatal(err)
		}
	}
	encode := func(value any) []byte {
		t.Helper()
		raw, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	if err := json.Unmarshal(mustRead(t, filepath.Join(base, "edge.config.json")), &edge); err != nil {
		t.Fatal(err)
	}
	edge["collabHop"] = json.RawMessage(collabHop)
	for _, leaf := range nasCollabV2Files(false) {
		if leaf == "edge.config.json" {
			fixture(filepath.Join(source, leaf), encode(edge), 0)
		} else {
			fixture(filepath.Join(source, leaf), []byte("fixture\n"), 0)
		}
	}
	digest, err := nasCollabV2SourceDigest(source, false)
	if err != nil {
		t.Fatal(err)
	}
	baseHash := sharedSHA(mustRead(t, filepath.Join(base, "iam-installation/bootstrap.receipt")))
	fixture(filepath.Join(source, "activation.receipt"), encode(nasCollabReceipt{
		Version: 2, Base: baseHash, Input: strings.Repeat("a", 64), Materials: digest, Origin: origin,
	}), 0)
	core := run("project", true)
	collab := run("project", true, "-collab-edge")
	if core == collab || bytes.Contains(mustRead(t, filepath.Join(core, "edge/edge.config.json")), []byte("/etc/auriga/collab-edge/")) ||
		!bytes.Contains(mustRead(t, filepath.Join(collab, "edge/edge.config.json")), []byte("/etc/auriga/collab-edge/")) {
		t.Fatal("core and Collab Edge generations must have distinct certificate dependencies")
	}
	for name, owner := range map[string]int{"platform.env": 10001, "edge.env": 65532, "agent.env": 0, "audit-db.env": 0, "bifrost-audit.env": 0} {
		fixture(filepath.Join(config, name), nil, owner)
	}
	fixture(filepath.Join(data, "stack.env"), []byte("AURIGA_ACCESS_FILE="+filepath.Join(base, "access.json")+"\n"), 0)
	recipe, err := filepath.Abs("..")
	if err != nil {
		t.Fatal(err)
	}
	capture := filepath.Join(t.TempDir(), "capture-compose")
	fixture(capture, []byte(`#!/bin/sh
for file do
  printf '%s\n' "$file"
  case "$file" in */shared.yml) grep '/edge/edge.config.json:' "$file";; esac
done
`), 0)
	if err := os.Chmod(capture, 0700); err != nil {
		t.Fatal(err)
	}
	for _, scenario := range []struct {
		name, presentation, degraded, generation, enabled string
	}{
		{"healthy", origin, "0", collab, "1"},
		{"render-failed", origin, "1", core, "0"},
		{"origin-changed", otherOrigin, "0", core, "0"},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			env := append(os.Environ(), "NAS_ROOT="+recipe, "AURIGA_DATA_ROOT="+data, "AURIGA_NAS_BOOTSTRAP_BINARY="+binary,
				"NAS_COLLAB_CONFIG_DEGRADED="+scenario.degraded, "AURIGA_COLLAB_PUBLIC_ORIGIN="+scenario.presentation,
				"AURIGA_LINKS_ALLOWED_ORIGINS="+origin+","+otherOrigin)
			if scenario.name != "origin-changed" {
				// The capture replaces only the Docker Compose invocation.
				host := exec.Command("sh", "-c", `. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; compose_cmd() { printf '%s\n' "$AURIGA_TEST_COMPOSE_CAPTURE"; }; run_compose config`, "sh")
				host.Env = append(env, "AURIGA_INSTALL_MODE=host", "NAS_INSTALLER_ACTIVE=0", "AURIGA_TEST_COMPOSE_CAPTURE="+capture)
				output, err := host.CombinedOutput()
				if err != nil || !bytes.Contains(output, []byte(scenario.generation+"/edge/edge.config.json:")) ||
					bytes.Contains(output, []byte("/collab-v2-compose.yml")) != (scenario.enabled == "1") {
					t.Fatalf("host Compose selected inconsistent Edge/Collab overlays: %v\n%s", err, output)
				}
			}
			privileged := exec.Command("sh", filepath.Join(recipe, "scripts/installer-entry.sh"), "export-env")
			privileged.Env = append(env, "AURIGA_INSTALL_MODE=container", "NAS_INSTALLER_ACTIVE=1")
			var stderr bytes.Buffer
			privileged.Stderr = &stderr
			output, err := privileged.Output()
			if err != nil {
				t.Fatalf("privileged Compose export: %v\n%s", err, &stderr)
			}
			archive := tar.NewReader(bytes.NewReader(output))
			decisions := map[string]string{}
			for {
				entry, err := archive.Next()
				if err == io.EOF {
					break
				}
				if err != nil {
					t.Fatal(err)
				}
				if entry.Name == "shared.path" || entry.Name == "collab.enabled" {
					value, err := io.ReadAll(archive)
					if err != nil {
						t.Fatal(err)
					}
					decisions[entry.Name] = strings.TrimSpace(string(value))
				}
			}
			if decisions["shared.path"] != scenario.generation || decisions["collab.enabled"] != scenario.enabled {
				t.Fatalf("privileged Compose selected inconsistent Edge/Collab overlays: %v", decisions)
			}
		})
	}
}

func testNASSharedExplicitRotations(t *testing.T, parent, base, out, generation, baseBefore, committedSnapshot string, stageArgs []string, profilePath string, profileRaw []byte, run func(string, bool, ...string) string) {
	t.Helper()
	secretBefore, err := runtimeReadLeaf(filepath.Join(generation, "platform/agent-secret/installation.secret"), 0600, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	adapterBefore, err := runtimeReadLeaf(filepath.Join(generation, "platform/uac-adapter.json"), 0600, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	profileBefore, err := runtimeReadLeaf(filepath.Join(generation, "public/profile.yml"), 0600, 2<<20)
	if err != nil {
		t.Fatal(err)
	}
	hostBefore, err := runtimeReadLeaf(filepath.Join(generation, "public/host.json"), 0444, 256<<10)
	if err != nil {
		t.Fatal(err)
	}
	receiptBefore, err := runtimeReadLeaf(filepath.Join(generation, "installation.receipt"), 0600, 65536)
	if err != nil {
		t.Fatal(err)
	}
	var oldReceipt sharedInstallationReceipt
	if json.Unmarshal(receiptBefore, &oldReceipt) != nil || oldReceipt.Model != "gpt-6.1-sol" {
		t.Fatal("committed receipt model changed before explicit rotation")
	}
	// A different but policy-valid profile: the approved alternate default display name.
	newProfileRaw := bytes.Replace(profileRaw, []byte("name: 共享助手"), []byte("name: Auriga 共享"), 1)
	if bytes.Equal(newProfileRaw, profileRaw) {
		t.Fatal("profile fixture did not change")
	}
	newProfile := filepath.Join(parent, "approved-profile-auto.yml")
	if err := os.WriteFile(newProfile, newProfileRaw, 0644); err != nil {
		t.Fatal(err)
	}
	newProfileSHA := sharedSHA(newProfileRaw)
	invalidProfile := filepath.Join(parent, "approved-profile-invalid.yml")
	if err := os.WriteFile(invalidProfile, bytes.Replace(profileRaw, []byte("model: auriga"), []byte("model: not-approved"), 1), 0644); err != nil {
		t.Fatal(err)
	}

	run("stage", false, append(append([]string{}, stageArgs[:len(stageArgs)-2]...), "-model", "auriga")...) // implicit stage still refused
	run("set-model", false, "-model", " auto")
	run("set-model", false, "-model", "auto\n")
	run("set-model", false, "-model", "")
	run("set-model", true, "-model", "auriga")
	if !strings.Contains(run("status", true), "state=staged") {
		t.Fatal("set-model did not leave a staged generation")
	}
	run("check", false)
	run("set-model", true, "-model", "auriga") // same-parameter reentry
	run("set-model", false, "-model", "other-model")
	run("set-profile", false, "-profile-file", newProfile, "-profile-sha256", newProfileSHA) // overlap refused
	if kind, err := readSharedRotationKind(out); err != nil || kind != sharedRotationKindModel {
		t.Fatal("staged set-model must record model rotation kind", err, kind)
	}
	hostRaw, err := os.ReadFile(filepath.Join(generation, "public/host.json"))
	if err != nil {
		t.Fatal(err)
	}
	var host struct {
		Model string `json:"model"`
	}
	if json.Unmarshal(hostRaw, &host) != nil || host.Model != "auriga" {
		t.Fatal("set-model did not re-render host.json model")
	}
	receiptRaw, err := runtimeReadLeaf(filepath.Join(generation, "installation.receipt"), 0600, 65536)
	if err != nil {
		t.Fatal(err)
	}
	var rotated sharedInstallationReceipt
	if json.Unmarshal(receiptRaw, &rotated) != nil || rotated.Model != "auriga" || rotated.Adapter != oldReceipt.Adapter || rotated.Profile != oldReceipt.Profile || rotated.Node != oldReceipt.Node || rotated.CA != oldReceipt.CA || rotated.Tenant != oldReceipt.Tenant || rotated.InitialRuntime != oldReceipt.InitialRuntime || rotated.TeamOnly != oldReceipt.TeamOnly || rotated.DedicatedProfile != oldReceipt.DedicatedProfile || rotated.Files == oldReceipt.Files {
		t.Fatal("set-model changed non-model receipt fields or left files digest unchanged", rotated)
	}
	secretAfter, err := runtimeReadLeaf(filepath.Join(generation, "platform/agent-secret/installation.secret"), 0600, 1<<20)
	if err != nil || !bytes.Equal(secretAfter, secretBefore) {
		t.Fatal("set-model rotated installation secret")
	}
	adapterAfter, err := runtimeReadLeaf(filepath.Join(generation, "platform/uac-adapter.json"), 0600, 1<<20)
	if err != nil || !bytes.Equal(adapterAfter, adapterBefore) {
		t.Fatal("set-model changed adapter bytes")
	}
	profileAfter, err := runtimeReadLeaf(filepath.Join(generation, "public/profile.yml"), 0600, 2<<20)
	if err != nil || !bytes.Equal(profileAfter, profileBefore) {
		t.Fatal("set-model changed profile bytes")
	}
	run("rollback", true)
	if nasSnapshot(t, generation) != committedSnapshot {
		t.Fatal("model rotation rollback did not restore the previous committed generation")
	}
	if _, err := os.Stat(filepath.Join(out, sharedRotationDir)); !os.IsNotExist(err) {
		t.Fatal("rollback left rotation evidence")
	}
	if !strings.Contains(run("status", true), "state=committed") {
		t.Fatal("rollback did not restore committed state")
	}
	run("check", true)
	run("set-model", true, "-model", "auriga")
	run("commit", true)
	run("check", true)
	if _, err := os.Stat(filepath.Join(out, sharedRotationDir)); !os.IsNotExist(err) {
		t.Fatal("commit left rotation evidence")
	}
	run("set-model", true, "-model", "auriga") // committed same-model idempotent
	run("rollback", false)                     // committed rollback still refused
	run("stage", false, append(append([]string{}, stageArgs[:len(stageArgs)-2]...), "-model", "gpt-6.1-sol")...)

	modelCommitted := nasSnapshot(t, generation)
	run("set-profile", false, "-profile-file", newProfile, "-profile-sha256", strings.Repeat("0", 64))
	run("set-profile", false, "-profile-file", invalidProfile, "-profile-sha256", sharedSHA(mustRead(t, invalidProfile)))
	run("set-profile", false, "-profile-file", profilePath, "-profile-sha256", newProfileSHA) // bytes/sha mismatch
	run("set-profile", true, "-profile-file", newProfile, "-profile-sha256", newProfileSHA)
	if !strings.Contains(run("status", true), "state=staged") {
		t.Fatal("set-profile did not leave a staged generation")
	}
	run("set-profile", true, "-profile-file", newProfile, "-profile-sha256", newProfileSHA)
	run("set-profile", false, "-profile-file", profilePath, "-profile-sha256", sharedSHA(profileRaw))
	run("set-model", false, "-model", "other-model") // overlap refused while profile staged
	if kind, err := readSharedRotationKind(out); err != nil || kind != sharedRotationKindProfile {
		t.Fatal("staged set-profile must record profile rotation kind", err, kind)
	}
	gotProfile, err := runtimeReadLeaf(filepath.Join(generation, "public/profile.yml"), 0600, 2<<20)
	if err != nil || !bytes.Equal(gotProfile, newProfileRaw) {
		t.Fatal("set-profile did not install approved profile bytes")
	}
	gotHost, err := runtimeReadLeaf(filepath.Join(generation, "public/host.json"), 0444, 256<<10)
	if err != nil {
		t.Fatal(err)
	}
	if json.Unmarshal(gotHost, &host) != nil || host.Model != "auriga" {
		t.Fatal("set-profile must preserve the committed host model")
	}
	if bytes.Equal(gotHost, hostBefore) {
		t.Fatal("expected prior set-model commit to have changed host.json before set-profile")
	}
	receiptRaw, err = runtimeReadLeaf(filepath.Join(generation, "installation.receipt"), 0600, 65536)
	if err != nil {
		t.Fatal(err)
	}
	var profileRotated sharedInstallationReceipt
	if json.Unmarshal(receiptRaw, &profileRotated) != nil || profileRotated.Profile != newProfileSHA || profileRotated.Model != "auriga" || profileRotated.Adapter != oldReceipt.Adapter || profileRotated.Node != oldReceipt.Node || profileRotated.CA != oldReceipt.CA || profileRotated.Tenant != oldReceipt.Tenant || profileRotated.InitialRuntime != oldReceipt.InitialRuntime || profileRotated.TeamOnly != oldReceipt.TeamOnly || profileRotated.DedicatedProfile != oldReceipt.DedicatedProfile || profileRotated.Files == rotated.Files {
		t.Fatal("set-profile changed non-profile receipt fields or left files digest unchanged", profileRotated)
	}
	secretAfter, err = runtimeReadLeaf(filepath.Join(generation, "platform/agent-secret/installation.secret"), 0600, 1<<20)
	if err != nil || !bytes.Equal(secretAfter, secretBefore) {
		t.Fatal("set-profile rotated installation secret")
	}
	run("rollback", true)
	if nasSnapshot(t, generation) != modelCommitted {
		t.Fatal("profile rotation rollback did not restore the previous committed generation")
	}
	run("check", true)
	run("set-profile", true, "-profile-file", newProfile, "-profile-sha256", newProfileSHA)
	run("commit", true)
	run("check", true)
	run("set-profile", true, "-profile-file", newProfile, "-profile-sha256", newProfileSHA) // committed same-profile idempotent
	run("set-model", true, "-model", "auriga")                                              // alternate after profile commit
	if nasSnapshot(t, base) != baseBefore {
		t.Fatal("explicit rotations changed sealed base")
	}
}

func mustRead(t *testing.T, path string) []byte {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func testNASSharedRoleAndReplayPreparation(t *testing.T, data, base, binary string, teamOnly bool, run func(string, bool, ...string) string, runtimeAction func(string, bool)) {
	t.Helper()
	natsDir := filepath.Join(data, "config/nats")
	if err := os.Mkdir(natsDir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(natsDir, "nats.conf"), sharedRenderedNATSFixture(t), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chown(filepath.Join(natsDir, "nats.conf"), 65532, 65532); err != nil {
		t.Fatal(err)
	}
	projected := run("project", true)
	if !strings.HasPrefix(projected, filepath.Join(data, "config/shared-runtime/g-")) {
		t.Fatal("unexpected immutable role projection")
	}
	checkDedicated := func(path string) {
		t.Helper()
		configRaw, err := sharedRoleReadLeaf(filepath.Join(path, "agent/agent.json"), 0, 0600, 4<<20)
		if err != nil {
			t.Fatal(err)
		}
		var config struct {
			Runtime struct {
				Dedicated string `json:"dedicatedProfileFile"`
			} `json:"sharedDshRuntime"`
		}
		if err := json.Unmarshal(configRaw, &config); err != nil {
			t.Fatal(err)
		}
		source, err := os.ReadFile(filepath.Join(data, "config/shared-source", sharedInstallationGeneration, "public/dedicated-profile.yml"))
		if os.IsNotExist(err) {
			if config.Runtime.Dedicated != "" {
				t.Fatal("shared-only receipt silently enabled dedicated")
			}
			if _, err := os.Lstat(filepath.Join(path, "agent/dedicated-profile.yml")); !os.IsNotExist(err) {
				t.Fatal("shared-only projection invented a dedicated file")
			}
			return
		}
		if err != nil {
			t.Fatal(err)
		}
		got, err := sharedRoleReadLeaf(filepath.Join(path, "agent/dedicated-profile.yml"), 0, 0444, 2<<20)
		if err != nil || !bytes.Equal(got, source) || config.Runtime.Dedicated != "/etc/auriga/shared-runtime/dedicated-profile.yml" {
			t.Fatal("actual Agent role lost its approved dedicated bytes/UID/mode/config field", err)
		}
	}
	checkDedicated(projected)
	for name, uid := range map[string]uint32{"platform/platform.properties": 10001, "edge/edge.config.json": 65532, "gateway/bifrost-runtime.json": 10001, "gateway/ai-relay.env": 10001, "agent/agent.json": 0, "nats/nats.conf": 65532} {
		if _, err := sharedRoleReadLeaf(filepath.Join(projected, name), uid, 0600, 4<<20); err != nil {
			t.Fatal(name, err)
		}
	}
	if run("project", true) != projected {
		t.Fatal("same installation changed immutable role generation")
	}
	if _, err := os.Lstat(filepath.Join(projected, "agent/dedicated-profile.yml")); err == nil {
		leaf := filepath.Join(projected, "agent/dedicated-profile.yml")
		original, err := os.ReadFile(leaf)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(leaf, 0644); err != nil {
			t.Fatal(err)
		}
		run("project", false)
		if err := os.Chmod(leaf, 0444); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(leaf, append(bytes.Clone(original), []byte("\n# changed role projection\n")...), 0444); err != nil {
			t.Fatal(err)
		}
		run("project", false)
		if err := os.WriteFile(leaf, original, 0444); err != nil {
			t.Fatal(err)
		}
		if run("project", true) != projected {
			t.Fatal("restored immutable dedicated projection changed generation")
		}
	}
	replay := func(action string, success bool) string {
		t.Helper()
		command := exec.Command("/bin/sh", "-c", `umask 077; exec "$@"`, "sh", binary, "shared-replay-prepare", "-base", base, "-action", action)
		output, err := command.CombinedOutput()
		if (err == nil) != success {
			t.Fatalf("replay %s success=%v: %v %s", action, success, err, output)
		}
		return strings.TrimSpace(string(output))
	}
	prepare := replay("stage", true)
	if replay("prepare-path", true) != prepare {
		t.Fatal("prepare path drift")
	}
	root := filepath.Join(data, "config/shared-replay-source")
	installer, err := os.ReadFile(filepath.Join(root, "source/installer.nkey"))
	if err != nil {
		t.Fatal(err)
	}
	final, err := os.ReadFile(filepath.Join(projected, "nats/nats.conf"))
	if err != nil {
		t.Fatal(err)
	}
	prepared, err := os.ReadFile(filepath.Join(prepare, "nats.conf"))
	if err != nil || bytes.Contains(final, installer) || !bytes.Contains(prepared, installer) || bytes.Contains(final, []byte("$JS.API.STREAM.CREATE.KV_auriga-shared-entry")) {
		t.Fatal("temporary installer leaked into final config")
	}
	replay("check", false) // file-only stage is never proof of network provisioning/revocation
	before := nasSnapshot(t, filepath.Join(root, "source"))
	if replay("stage", true) != prepare || nasSnapshot(t, filepath.Join(root, "source")) != before {
		t.Fatal("prepare retry replaced installer identity")
	}
	replay("close", true)
	replay("check", false)
	seed := filepath.Join(root, "source/installer.seed")
	if err := os.Chmod(seed, 0640); err != nil {
		t.Fatal(err)
	}
	replay("stage", false)
	if err := os.Chmod(seed, 0600); err != nil {
		t.Fatal(err)
	}
	bad := []byte("changed immutable private role projection")
	leaf := filepath.Join(projected, "edge/replay.seed")
	original, err := os.ReadFile(leaf)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(leaf, bad, 0600); err != nil {
		t.Fatal(err)
	}
	run("project", false)
	if err := os.WriteFile(leaf, original, 0600); err != nil {
		t.Fatal(err)
	}
	run("project", true)
	runtimeAction("stage", true)
	if run("project", true) != projected {
		t.Fatal("pending runtime candidate replaced committed shared predecessor")
	}
	runtimeAction("rollback", true)
	if run("project", true) != projected {
		t.Fatal("original rollback changed shared predecessor")
	}
	runtimeAction("stage", true)
	runtimeAction("commit", true)
	newProjection := run("project", true)
	if newProjection == projected {
		t.Fatal("committed runtime did not switch actual shared Host projection")
	}
	if run("project", true) != newProjection {
		t.Fatal("committed shared projection not stable")
	}
	checkDedicated(newProjection)    // signed runtime upgrade keeps the same approved profile
	runtimeAction("rollback", false) // original contract: no implicit rollback after commit
	t.Log("actual role projection and temporary replay source/config stage passed with umask077; readiness remained closed without real NATS provisioning/revocation")
	testNASSharedAdapterRotation(t, data, teamOnly, run, replay)
}

func testNASSharedAdapterRotation(t *testing.T, data string, teamOnly bool, run func(string, bool, ...string) string, replay func(string, bool) string) {
	t.Helper()
	out := filepath.Join(data, "config/shared-source")
	generation := filepath.Join(out, sharedInstallationGeneration)
	root := filepath.Join(data, "config/shared-replay-source")
	file := filepath.Join(filepath.Dir(data), "approved-next-adapter.json")
	old := mustRead(t, filepath.Join(generation, "platform/uac-adapter.json"))
	next := []byte(strings.Replace(sharedApprovedAdapterFixture, "{", `{"proofSubjectPolicy":"either",`, 1))
	save := func(path string, raw []byte) {
		t.Helper()
		if err := os.WriteFile(path, raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
	save(file, next)
	approvals := []string{"-expected-adapter-sha256", sharedSHA(old), "-adapter-sha256", sharedSHA(next)}
	args := append([]string{"-adapter-file", file}, approvals...)
	before := nasSnapshot(t, out)
	if teamOnly {
		run("set-adapter", false, args...)
		if nasSnapshot(t, out) != before {
			t.Fatal("team-only source changed")
		}
		return
	}
	run("set-adapter", false, args[:2]...)
	run("set-adapter", false, "-adapter-file", file, "-expected-adapter-sha256", strings.Repeat("f", 64), "-adapter-sha256", sharedSHA(next))
	run("set-adapter", false, "-adapter-file", file, "-expected-adapter-sha256", sharedSHA(old), "-adapter-sha256", strings.Repeat("f", 64))
	for _, invalid := range []string{`{}`, `{"proofSubjectPolicy":null}`, `{"proofSubjectPolicy":"either","proofSubjectPolicy":"echo"}`} {
		save(file, []byte(invalid))
		run("set-adapter", false, "-adapter-file", file, "-expected-adapter-sha256", sharedSHA(old), "-adapter-sha256", sharedSHA([]byte(invalid)))
	}
	save(file, next)
	if err := os.Chmod(file, 0644); err != nil {
		t.Fatal(err)
	}
	run("set-adapter", false, args...)
	if err := os.Chmod(file, 0600); err != nil {
		t.Fatal(err)
	}
	if nasSnapshot(t, out) != before {
		t.Fatal("rejected approval changed the original source")
	}
	run("set-adapter", true, args...)
	run("set-adapter", true, args...)
	run("set-profile", false, "-profile-file", file, "-profile-sha256", sharedSHA(next))
	run("project", false)
	run("rollback", true)
	if nasSnapshot(t, out) != before {
		t.Fatal("staged rollback did not restore source and history")
	}

	sourcePath := filepath.Join(root, "source/source.receipt")
	activationPath := filepath.Join(root, "activation.receipt")
	var source sharedReplaySourceReceipt
	var activation sharedReplayActivation
	if json.Unmarshal(mustRead(t, sourcePath), &source) != nil || json.Unmarshal(mustRead(t, activationPath), &activation) != nil {
		t.Fatal("could not read synthetic replay receipts")
	}
	seed := mustRead(t, filepath.Join(root, "source/installer.seed"))
	created := time.Date(2026, 11, 21, 1, 2, 3, 0, time.UTC)
	bucket := sharedReplayBucketReceipt{Version: 1, Source: source.Source, Created: created}
	activation.Open = true // File-only fixture, network provisioning is tested separately.
	write := func(path string, value any) {
		t.Helper()
		raw, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		save(path, raw)
	}
	write(activationPath, activation)
	write(filepath.Join(root, "bucket.receipt"), bucket)
	replay("check", true)

	run("set-adapter", true, args...)
	run("commit", false, "-expected-adapter-sha256", sharedSHA(next), "-adapter-sha256", sharedSHA(old))
	archivedEvents, err := readSharedRotationEvents(filepath.Join(out, sharedRotationDir))
	if err != nil || len(archivedEvents) == 0 {
		t.Fatal("missing archived approval events", err)
	}
	archivedEvent := filepath.Join(out, sharedRotationDir, archivedEvents[len(archivedEvents)-1])
	priorEvent := mustRead(t, archivedEvent)
	save(archivedEvent, append(bytes.Clone(priorEvent), ' '))
	run("commit", false, approvals...)
	save(archivedEvent, priorEvent)
	wrong := source
	wrong.Source = strings.Repeat("8", 64)
	write(sourcePath, wrong)
	run("commit", false, approvals...)
	if !strings.Contains(run("status", true), "state=adapter-replay-pending") {
		t.Fatal("incomplete replay rebind was not reported")
	}
	run("check", false)
	run("rollback", false)
	run("set-adapter", true, args...) // same public command can resume commit
	write(sourcePath, source)
	var receipt sharedInstallationReceipt
	if json.Unmarshal(mustRead(t, filepath.Join(generation, "installation.receipt")), &receipt) != nil ||
		receipt.AdapterRotation == nil || receipt.AdapterRotation.BaseAdapter != sharedSHA(old) ||
		receipt.AdapterRotation.PreviousAdapter != sharedSHA(old) || receipt.StorageBackend != "xfs" ||
		receipt.ProjectFirst != 17000 || receipt.ProjectLast != 19000 {
		t.Fatal("rotation did not retain base and XFS approvals")
	}
	binding, err := sharedReplayBinding(&receipt)
	if err != nil || binding == source.Source {
		t.Fatal("new adapter did not change replay binding", err)
	}
	// Simulate an interruption after the dependent receipt was prepared.
	activation.Source = binding
	write(filepath.Join(root, ".activation.receipt.rebind"), activation)
	run("commit", true, approvals...)
	run("set-adapter", true, args...)
	run("commit", true, approvals...)
	replay("check", true)
	if json.Unmarshal(mustRead(t, filepath.Join(root, "bucket.receipt")), &bucket) != nil ||
		bucket.Source != binding || !bucket.Created.Equal(created) || !bytes.Equal(seed, mustRead(t, filepath.Join(root, "source/installer.seed"))) {
		t.Fatal("rotation replaced the replay bucket or identity")
	}
	projected := run("project", true)
	private, err := sharedRoleReadLeaf(filepath.Join(projected, "platform/uac-adapter.json"), 10001, 0600, 2<<20)
	if err != nil || !bytes.Equal(private, next) {
		t.Fatal("Platform did not get the approved adapter", err)
	}
	if bytes.Contains(mustRead(t, filepath.Join(generation, "public/host.json")), []byte("proofSubjectPolicy")) {
		t.Fatal("Host projection exposed a private adapter field")
	}
	save(file, old)
	run("set-adapter", true, "-adapter-file", file, "-expected-adapter-sha256", sharedSHA(next), "-adapter-sha256", sharedSHA(old))
	run("commit", true)
	replay("check", true)
	if !bytes.Equal(mustRead(t, filepath.Join(generation, "platform/uac-adapter.json")), old) {
		t.Fatal("explicit reverse rotation did not restore the original adapter")
	}
}

func testNASSharedSignedUpgrade(t *testing.T, data, base, binary string, r runtimeInputs) func(string, bool) {
	t.Helper()
	dir := filepath.Dir(r.bundle)
	bundle := filepath.Join(dir, "shared-release8")
	_, err := runtimebundle.Sign(runtimebundle.SignOptions{Image: r.image, ArtifactID: "dsh-test-linux-amd64", Version: "1.2.8", OS: "linux", Arch: "amd64", Sequence: 8, IssuedAt: timestamppb.New(time.Now().Add(-time.Minute)), RootPath: r.root, PrivateKeyPath: filepath.Join(dir, "publisher.pem"), ManifestPath: filepath.Join(dir, "manifest.json"), ConfigPath: filepath.Join(dir, "config.json"), OutputDir: bundle})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(bundle, 0755); err != nil {
		t.Fatal(err)
	}
	// Explicit public fixture metadata, never a global umask change or repair of
	// existing source. All actual upgrade validation/mutations use the real CLI.
	out := filepath.Join(data, "config/runtime-source")
	if err := os.Mkdir(out, 0755); err != nil {
		t.Fatal(err)
	}
	return func(action string, success bool) {
		t.Helper()
		output, err := exec.Command(binary, "runtime-upgrade", "-base", base, "-out", out, "-action", action, "-bundle", bundle, "-image", r.image).CombinedOutput()
		if (err == nil) != success {
			t.Fatalf("original runtime %s success=%v: %v %s", action, success, err, output)
		}
	}
}
