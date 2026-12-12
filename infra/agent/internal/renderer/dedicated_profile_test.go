package renderer

import (
	"crypto/sha256"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDedicatedRendererExportsClosedPreparation(t *testing.T) {
	profile, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "deploy", "nas", "dedicated-runtime-profile.example.yml"))
	if err != nil {
		t.Fatal(err)
	}
	meta := t.TempDir()
	if output := os.Getenv("AURIGA_DEDICATED_PREPARATION_FIXTURE"); output != "" {
		if !filepath.IsAbs(output) {
			t.Fatal("absolute output required")
		}
		meta = filepath.Join(output, "input")
	}
	binding := json.RawMessage(`{"tenantId":"00000000-0000-4000-8000-000000000001","memberId":"00000000-0000-4000-8000-000000000003","placementId":"00000000-0000-4000-8000-000000000003","physicalInstanceId":"00000000-0000-4000-8000-000000000002","mode":"dedicated","epoch":1,"revision":1}`)
	view := append([]byte(`{"schemaVersion":1,"binding":`), binding...)
	view = append(view, []byte(`,"viewId":"00000000-0000-4000-8000-000000000004","source":"platform","authorizationSetDigest":"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","resources":[]}`)...)
	intent := append([]byte(`{"schemaVersion":1,"view":`), view...)
	intent = append(intent, []byte(`,"resources":[]}`)...)
	// All keys/integers in this empty fixture are ASCII/safe. Sorted JSON is the
	// same canonical form as the Host; production uses the materializer's JCS.
	var value map[string]any
	if err = json.Unmarshal(intent, &value); err != nil {
		t.Fatal(err)
	}
	intent, err = json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	input := DedicatedPreparation{SchemaVersion: 1, AttemptID: "00000000-0000-4000-8000-000000000005", Binding: binding, View: view, IntentDigest: fmt.Sprintf("sha256:%x", sha256.Sum256(intent)), ImageID: "sha256:" + strings.Repeat("b", 64)}
	digest, err := RenderDedicatedPool(profile, "00000000-0000-4000-8000-000000000002", meta, 7860, input, intent)
	if err != nil || len(digest) != 64 {
		t.Fatal(digest, err)
	}
	for _, target := range []string{"dedicated-resources", "dedicated-prepared", "skills-active/current"} {
		info, err := os.Lstat(filepath.Join(meta, target))
		if err != nil || !info.IsDir() {
			t.Fatalf("missing nested mount point %s: %v", target, err)
		}
	}
	if again, err := RenderDedicatedPool(profile, "00000000-0000-4000-8000-000000000002", meta, 7860, input, intent); err != nil || digest != again {
		t.Fatal("same immutable input changed", err)
	}
	input.AttemptID = "00000000-0000-4000-8000-000000000006"
	if _, err = RenderDedicatedPool(profile, "00000000-0000-4000-8000-000000000002", meta, 7860, input, intent); err == nil {
		t.Fatal("existing input was overwritten")
	}
}

func TestDedicatedFrozenProfileSealAndTrustedSlots(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "deploy", "nas", "dedicated-runtime-profile.example.yml"))
	if err != nil {
		t.Fatal(err)
	}
	if err = ValidateDedicatedPoolProfile(raw); err != nil {
		t.Fatal("frozen dedicated closure rejected", err)
	}
	trusted := strings.ReplaceAll(string(raw), "00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000009")
	trusted = strings.Replace(trusted, "host: 127.0.0.1", "host: 0.0.0.0", 1)
	trusted = strings.Replace(trusted, "port: 7860", "port: 7871", 1)
	trusted = strings.Replace(trusted, "model: auriga", "model: approved-platform-model", 1)
	if err = ValidateDedicatedPoolProfile([]byte(trusted)); err != nil {
		t.Fatal("trusted renderer slot rejected", err)
	}
	for _, unsafe := range []string{
		strings.Replace(string(raw), DedicatedModule, "auriga-dsh", 1),
		strings.Replace(string(raw), "policy: ask", "policy: never", 1),
		strings.Replace(string(raw), "includeDefaultRoots: true", "includeDefaultRoots: false", 1),
		strings.Replace(string(raw), "runnerCommand: []", "runnerCommand: [unapproved]", 1),
		strings.Replace(string(raw), "fallbackRegistries: []", "fallbackRegistries: [https://example.com]", 1),
		strings.Replace(string(raw), "maxConcurrentJobsPerOwner: 4", "maxConcurrentJobsPerOwner: 40", 1),
		string(raw) + "---\n[]\n",
	} {
		if err = ValidateDedicatedPoolProfile([]byte(unsafe)); err == nil {
			t.Fatal("modified dedicated baseline accepted")
		}
	}
	if err = ValidateProductionPoolProfile(raw); err == nil {
		t.Fatal("dedicated closure widened shared admission")
	}
}

func TestDedicatedCAProjectionAndRotation(t *testing.T) {
	profile, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "deploy", "nas", "dedicated-runtime-profile.example.yml"))
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	bundle := filepath.Join(root, "ca.pem")
	pool := "00000000-0000-4000-8000-000000000002"
	render := func(name string) (string, error) {
		return RenderDedicatedPool(profile, pool, filepath.Join(root, name), 7860, DedicatedPreparation{}, []byte("{}"))
	}
	t.Setenv("AURIGA_AGENT_MANAGED_CA_FILE", "")
	plain, err := render("plain")
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewTLSServer(nil)
	defer server.Close()
	ca := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw})
	if err = os.WriteFile(bundle, ca, 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("AURIGA_AGENT_MANAGED_CA_FILE", bundle)
	if _, current, err := DedicatedCA(filepath.Join(root, "plain")); current || err != nil {
		t.Fatal("missing projection did not trigger restart", err)
	}
	digest, err := render("secure")
	if err != nil || digest == plain {
		t.Fatal("CA missing from digest", err)
	}
	meta := filepath.Join(root, "secure")
	if path, current, err := DedicatedCA(meta); err != nil || !current || path != "/run/auriga/managed-ca.pem" {
		t.Fatal(path, current, err)
	}
	data, err := os.ReadFile(filepath.Join(meta, dedicatedCAFile))
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	opt := x509.VerifyOptions{DNSName: "127.0.0.1", Roots: roots}
	if _, err = server.Certificate().Verify(opt); err == nil {
		t.Fatal("wrong CA accepted")
	}
	if !roots.AppendCertsFromPEM(data) {
		t.Fatal("invalid projected certificate")
	}
	if _, err = server.Certificate().Verify(opt); err != nil {
		t.Fatal(err)
	}
	opt.DNSName = "wrong.invalid"
	if _, err = server.Certificate().Verify(opt); err == nil {
		t.Fatal("wrong hostname accepted")
	}
	if err = os.WriteFile(bundle, append(ca, ca...), 0600); err != nil {
		t.Fatal(err)
	}
	if _, current, err := DedicatedCA(meta); current || err != nil {
		t.Fatal("CA rotation not detected", err)
	}
	if after, err := render("changed"); err != nil || after == digest {
		t.Fatal("rotation did not change profile", err)
	}
	if err = os.WriteFile(bundle, []byte("bad certificate"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = render("invalid"); err == nil {
		t.Fatal("bad CA accepted")
	}
	t.Setenv("AURIGA_AGENT_MANAGED_CA_FILE", "")
	if _, current, err := DedicatedCA(meta); current || err != nil {
		t.Fatal("removed CA still trusted", err)
	}
}
