package main

import (
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	networkdeploy "github.com/hansjone/auriga/deploy/bootstrap/network"
)

func TestNASCollabV2RenderAndValidation(t *testing.T) {
	raw, cfg, err := loadNASAccess("../access-domain.example.json", "192.0.2.138", "192.0.2.128/26", 15000)
	if err != nil {
		t.Fatal(err)
	}
	rootPub, rootPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	rootSPKI, err := x509.MarshalPKIXPublicKey(rootPub)
	if err != nil {
		t.Fatal(err)
	}
	rootSum := sha256.Sum256(rootSPKI)
	rootFP := "sha256:" + hex.EncodeToString(rootSum[:])

	idPub, idPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	idPubSPKI, err := x509.MarshalPKIXPublicKey(idPub)
	if err != nil {
		t.Fatal(err)
	}
	idPrivDER, err := x509.MarshalPKCS8PrivateKey(idPriv)
	if err != nil {
		t.Fatal(err)
	}

	_, wrongIDPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	wrongIDPrivDER, err := x509.MarshalPKCS8PrivateKey(wrongIDPriv)
	if err != nil {
		t.Fatal(err)
	}

	sealPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	sealPubSPKI, err := x509.MarshalPKIXPublicKey(sealPriv.PublicKey())
	if err != nil {
		t.Fatal(err)
	}
	sealPrivDER, err := x509.MarshalPKCS8PrivateKey(sealPriv)
	if err != nil {
		t.Fatal(err)
	}

	instDir := t.TempDir()
	keyDir := t.TempDir()
	rootPubPath := filepath.Join(keyDir, "root-public.der")
	idKeyPath := filepath.Join(keyDir, "identity.der")
	wrongIDKeyPath := filepath.Join(keyDir, "wrong-identity.der")
	sealKeyPath := filepath.Join(keyDir, "sealing.der")
	if err := os.WriteFile(rootPubPath, rootSPKI, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(idKeyPath, idPrivDER, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(wrongIDKeyPath, wrongIDPrivDER, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sealKeyPath, sealPrivDER, 0600); err != nil {
		t.Fatal(err)
	}

	writeLeaf := func(name string, body []byte) collabV2LeafRef {
		if err := os.WriteFile(filepath.Join(instDir, name), body, 0600); err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(body)
		return collabV2LeafRef{Path: name, SHA256: hex.EncodeToString(sum[:])}
	}
	runtimePub, runtimePriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	runtimeSPKI, err := x509.MarshalPKIXPublicKey(runtimePub)
	if err != nil {
		t.Fatal(err)
	}
	runtimeDER, err := x509.MarshalPKCS8PrivateKey(runtimePriv)
	if err != nil {
		t.Fatal(err)
	}
	sign := func(domain string, payload map[string]any) []byte {
		data, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		sig := ed25519.Sign(rootPriv, append([]byte(domain+"\x00"), data...))
		out, err := json.Marshal(map[string]any{"payload": payload, "root_auth": map[string]string{"alg": "Ed25519", "kid": "root-v2", "signature": base64.RawURLEncoding.EncodeToString(sig)}})
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	const timestamp = "2026-01-01T00:00:00Z"
	authRef := writeLeaf("authority.json", sign("Auriga.NetworkRuntimeAuthority.v2", map[string]any{
		"tenant_id": cfg.TenantID(), "realm": "1", "schema_version": 2, "authority_id": "auth-1", "authority_revision": "1",
		"runtime_kid": "rt-1", "public_key_spki": base64.RawURLEncoding.EncodeToString(runtimeSPKI), "not_before": timestamp,
		"expiry_policy": "no_hard_expiry", "review_period_days": 365,
		"capabilities":    []string{"keyset", "announcement", "business_rotation", "restart_recovery", "history_archive", "network_transport"},
		"limits":          map[string]int{"keyset_seconds": 86400, "business_key_seconds": 691200, "restart_key_seconds": 604800, "next_maturity_seconds": 86400, "overlap_seconds": 360, "archive_grace_seconds": 360},
		"transport_scope": []any{map[string]any{"identity_id": "proj-nas-1", "component": "network", "sans": []string{"network"}, "ekus": []string{"serverAuth", "clientAuth"}}},
	}))
	control := map[string]any{"tenant_id": cfg.TenantID(), "realm": "1", "schema_version": 2, "control_revision": "1", "issued_at": timestamp,
		"allowed_authorities":   []any{map[string]string{"authority_id": "auth-1", "authority_digest": "sha256:" + authRef.SHA256}},
		"revoked_authority_ids": []string{}, "revoked_installation_ids": []string{}, "minimum_generation": "1", "minimum_keyset_version": "2"}
	ctrlRef := writeLeaf("control.json", sign("Auriga.NetworkRootControl.v2", control))
	rtRef := writeLeaf("runtime-private.der", runtimeDER)
	kekRef := writeLeaf("kek.bin", make([]byte, 32))
	identitiesBody, err := json.Marshal(map[string]any{
		"pins": []map[string]any{{
			"identity_id":  "proj-nas-1",
			"component":    "network",
			"gateway_id":   "gw-nas-1",
			"target_id":    "target-nas-1",
			"subject":      "CN=network-projector",
			"signing_spki": base64.RawURLEncoding.EncodeToString(idPubSPKI),
			"sealing_spki": base64.RawURLEncoding.EncodeToString(sealPubSPKI),
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	idRef := writeLeaf("identities.json", identitiesBody)

	spec := collabV2InstallationSpec{
		Version:             1,
		TenantID:            cfg.TenantID(),
		Realm:               "1",
		RootKid:             "root-v2",
		RootFingerprint:     rootFP,
		KekID:               "kek-v1",
		ProjectorIdentityID: "proj-nas-1",
		Authority:           authRef,
		Control:             ctrlRef,
		RuntimePrivate:      rtRef,
		Kek:                 kekRef,
		Identities:          idRef,
	}
	specRaw, err := json.Marshal(spec)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(instDir, "installation.json"), specRaw, 0600); err != nil {
		t.Fatal(err)
	}
	specSum := sha256.Sum256(specRaw)
	if err := os.WriteFile(filepath.Join(instDir, "installation.sha256"), []byte(hex.EncodeToString(specSum[:])+"  installation.json\n"), 0600); err != nil {
		t.Fatal(err)
	}

	v2, err := readCollabV2Input(instDir, rootPubPath, idKeyPath, sealKeyPath, cfg.TenantID())
	if err != nil {
		t.Fatalf("readCollabV2Input failed: %v", err)
	}
	defer v2.Clear()
	for _, tc := range []string{"wrong-scope", "runtime-mismatch", "invalid-kek", "future", "revoked", "changed-signature", "wrong-control-digest"} {
		t.Run(tc, func(t *testing.T) {
			files := map[string][]byte{}
			for name, b := range v2.Files {
				files[name] = append([]byte(nil), b...)
			}
			input := v2.Spec
			now := time.Now()
			switch tc {
			case "wrong-scope":
				input.Realm = "2"
			case "runtime-mismatch":
				files["runtime-private.der"] = idPrivDER
			case "invalid-kek":
				files["kek.bin"] = make([]byte, 31)
			case "future":
				now = time.Unix(123, 0)
			case "revoked", "wrong-control-digest":
				c := map[string]any{}
				for k, v := range control {
					c[k] = v
				}
				if tc == "revoked" {
					c["revoked_installation_ids"] = []string{"proj-nas-1"}
				} else {
					c["allowed_authorities"] = []any{}
				}
				files["control.json"] = sign("Auriga.NetworkRootControl.v2", c)
			case "changed-signature":
				files["authority.json"][len(files["authority.json"])-6] ^= 1
			}
			if err := verifyCollabV2Trust(input, files, rootPub, now); err == nil {
				t.Fatal("invalid v2 material accepted")
			}
		})
	}

	// Wrong tenant or mismatched projector key must fail closed.
	if _, err := readCollabV2Input(instDir, rootPubPath, idKeyPath, sealKeyPath, "00000000-0000-0000-0000-000000000000"); err == nil {
		t.Fatal("expected tenant mismatch error")
	}
	if _, err := readCollabV2Input(instDir, rootPubPath, wrongIDKeyPath, sealKeyPath, cfg.TenantID()); err == nil {
		t.Fatal("expected mismatched projector identity key error")
	}

	base, out := t.TempDir(), t.TempDir()
	mustMkdir(filepath.Join(base, "pki"), 0755)
	mustPKI(filepath.Join(base, "pki"))
	rpc := map[string]string{"Target": "platform:9091", "ServiceTokenFile": "/run/auriga-network-token/gateway/service.jwt", "CertFile": "/etc/auriga/pki/gateway.crt", "KeyFile": "/etc/auriga/pki/gateway.key", "CAFile": "/etc/auriga/pki/ca.crt", "ServerName": "platform"}
	if err := networkdeploy.Generate(filepath.Join(base, "network"), networkdeploy.Options{PlatformDirectory: filepath.Join(base, "network-platform"), Root: "/etc/auriga/network", SubmitListen: "0.0.0.0:18443", BrokerHost: "0.0.0.0", BrokerURL: "tls://network-broker:14224", BrokerPort: 14224, WebsocketPort: 18444, Audience: "auriga-network", IAM: rpc, Collab: rpc, ExportServiceToken: true}); err != nil {
		t.Fatal(err)
	}
	writeNASConfig(base, raw, cfg, "192.0.2.138", 15000, "192.0.2.10", 512)

	if err := writeCollabV2From(out, base, v2, cfg, cfg.PortalURL()); err != nil {
		t.Fatalf("writeCollabV2From failed: %v", err)
	}

	collabTokenSeed, err := os.ReadFile(filepath.Join(out, "network-platform", "collab.secret"))
	if err != nil {
		t.Fatal(err)
	}
	seed, err := base64.RawURLEncoding.Strict().DecodeString(string(collabTokenSeed))
	if err != nil || len(seed) != 32 || len(collabTokenSeed) != 43 {
		t.Fatal("collab token publisher requires a base64url-encoded 32-byte seed")
	}

	props, err := os.ReadFile(filepath.Join(out, "collab-installation", "collab.properties"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"auriga.collab.network.key-operations.enabled=false",
		"auriga.collab.network.auto-renew.enabled=true",
		"auriga.collab.network.auto-renew.kek-secret-file=/etc/auriga/collab/kek.bin",
		"auriga.collab.network.auto-renew.authority-source=/etc/auriga/collab/authority.json",
		"auriga.collab.network.auto-renew.control-source=/etc/auriga/collab/control.json",
		"auriga.collab.network.auto-renew.runtime-private-file=/etc/auriga/collab/runtime-private.der",
		"auriga.collab.network.auto-renew.identities-file=/etc/auriga/collab/identities.json",
		"auriga.collab.network.auto-renew.projector-identity-id=proj-nas-1",
	} {
		if !strings.Contains(string(props), want) {
			t.Fatalf("collab.properties missing %s", want)
		}
	}

	var projCfg map[string]any
	projRaw, err := os.ReadFile(filepath.Join(out, "projector", "config.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(projRaw, &projCfg); err != nil {
		t.Fatal(err)
	}
	if projCfg["gatewayId"] != "gw-nas-1" || projCfg["controlTargetId"] != "target-nas-1" || projCfg["collabOrigin"] != "https://collab:8085" {
		t.Fatalf("unexpected projector config: %v", projCfg)
	}
	projSection, ok := projCfg["projection"].(map[string]any)
	if !ok || projSection["installationId"] != "proj-nas-1" {
		t.Fatalf("unexpected projector projection section: %v", projCfg["projection"])
	}

	var netCfg map[string]any
	netRaw, err := os.ReadFile(filepath.Join(out, "network", "runtime.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(netRaw, &netCfg); err != nil {
		t.Fatal(err)
	}
	signing, ok := netCfg["protocolSigning"].(map[string]any)
	if !ok || signing["v2"] == nil {
		t.Fatalf("network runtime.json missing protocolSigning.v2: %v", netCfg)
	}
	v2Section, ok := signing["v2"].(map[string]any)
	if !ok || v2Section["installationId"] != "proj-nas-1" {
		t.Fatalf("unexpected protocolSigning.v2: %v", signing["v2"])
	}
	if _, err := os.Stat(filepath.Join(out, "network", "sealing.der")); !os.IsNotExist(err) {
		t.Fatal("sealing key must not be placed in network directory")
	}

	marker, err := os.ReadFile(filepath.Join(out, "msgnet-v2.marker"))
	if err != nil || strings.TrimSpace(string(marker)) != "2" {
		t.Fatalf("invalid msgnet-v2.marker: %q %v", string(marker), err)
	}
}
