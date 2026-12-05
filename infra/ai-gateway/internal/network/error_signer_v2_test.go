//go:build linux

package network

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestV2ProtocolSignerUsesCurrentPublicationAndPersistsVersion(t *testing.T) {
	dir := t.TempDir()
	now := time.Now().UTC().Truncate(time.Second)
	keyPair := func() (ed25519.PublicKey, ed25519.PrivateKey) {
		t.Helper()
		public, private, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		return public, private
	}
	spki := func(key ed25519.PublicKey) []byte {
		t.Helper()
		der, err := x509.MarshalPKIXPublicKey(key)
		if err != nil {
			t.Fatal(err)
		}
		return der
	}
	encode := func(value any) []byte {
		t.Helper()
		raw, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	write := func(path string, value []byte) {
		t.Helper()
		if err := os.WriteFile(path, value, 0600); err != nil {
			t.Fatal(err)
		}
	}
	signed := func(domain, auth, kid string, private ed25519.PrivateKey, value map[string]any) json.RawMessage {
		payload := encode(value)
		sig := ed25519.Sign(private, append([]byte(domain+"\x00"), payload...))
		return encode(map[string]any{
			"payload": json.RawMessage(payload),
			auth:      map[string]any{"kid": kid, "alg": "Ed25519", "signature": base64.RawURLEncoding.EncodeToString(sig)},
		})
	}
	rootPublic, rootPrivate := keyPair()
	runtimePublic, runtimePrivate := keyPair()
	protocolPublic, protocolPrivate := keyPair()
	der, err := x509.MarshalPKCS8PrivateKey(protocolPrivate)
	if err != nil {
		t.Fatal(err)
	}
	cfg := ProtocolSigningV2Config{
		MaterialFile: filepath.Join(dir, "protocol.json"), RootControlFile: filepath.Join(dir, "control.json"),
		RootPublicFile: filepath.Join(dir, "root.der"), StateFile: filepath.Join(dir, "state.json"),
		RootKeyID: "root", RootFingerprint: v2Digest(spki(rootPublic)), InstallationID: "gateway",
		Tenant: "11111111-1111-4111-8111-111111111111", Realm: "17",
	}
	write(cfg.RootPublicFile, spki(rootPublic))
	authority := signed("Auriga.NetworkRuntimeAuthority.v2", "root_auth", "root", rootPrivate, map[string]any{
		"schema_version": 2, "tenant_id": cfg.Tenant, "realm": cfg.Realm, "authority_id": "a-1", "authority_revision": "1",
		"runtime_kid": "runtime", "public_key_spki": base64.RawURLEncoding.EncodeToString(spki(runtimePublic)),
		"not_before": now.Add(-time.Hour).Format(time.RFC3339), "expiry_policy": "no_hard_expiry", "review_period_days": 365,
		"capabilities": []string{"keyset"}, "transport_scope": []any{},
		"limits": map[string]int{"keyset_seconds": 86400, "business_key_seconds": 691200, "restart_key_seconds": 604800,
			"next_maturity_seconds": 86400, "overlap_seconds": 360, "archive_grace_seconds": 360},
	})
	control := func(revision string, revoked []string) json.RawMessage {
		return signed("Auriga.NetworkRootControl.v2", "root_auth", "root", rootPrivate, map[string]any{
			"schema_version": 2, "tenant_id": cfg.Tenant, "realm": cfg.Realm, "control_revision": revision,
			"issued_at": now.Add(-time.Minute).Format(time.RFC3339), "minimum_generation": "1", "minimum_keyset_version": "1",
			"revoked_authority_ids": []string{}, "revoked_installation_ids": revoked,
			"allowed_authorities": []map[string]string{{"authority_id": "a-1", "authority_digest": v2Digest(authority)}},
		})
	}
	initialControl := control("1", []string{})
	write(cfg.RootControlFile, initialControl)
	project := func(version string, private []byte) {
		keyset := signed("Auriga.NetworkKeyset.v2", "runtime_auth", "runtime", runtimePrivate, map[string]any{
			"schema_version": 2, "tenant_id": cfg.Tenant, "realm": cfg.Realm, "authority_id": "a-1", "authority_digest": v2Digest(authority),
			"control_revision": "1", "generation": "1", "keyset_version": version, "mode": "bootstrap",
			"issued_at": now.Add(-time.Minute).Format(time.RFC3339), "valid_until": now.Add(time.Hour).Format(time.RFC3339),
			"first_publications": []any{}, "archive": map[string]string{"before": now.Add(-time.Hour).Format(time.RFC3339), "history_digest": v2Digest(nil)},
			"keys": []map[string]string{{"purpose": "protocol_response", "state": "active", "kid": "protocol", "alg": "Ed25519",
				"not_before": now.Add(-time.Minute).Format(time.RFC3339), "not_after": now.Add(2 * time.Hour).Format(time.RFC3339), "public_key_spki": base64.RawURLEncoding.EncodeToString(spki(protocolPublic))}},
		})
		write(cfg.MaterialFile, encode(map[string]any{
			"publication": map[string]json.RawMessage{"authority": authority, "control": initialControl, "keyset": keyset},
			"active_kid":  "protocol", "active_pkcs8": base64.RawURLEncoding.EncodeToString(private),
		}))
	}
	project("7", der)
	signer, err := newErrorSigner(ProtocolSigningConfig{V2: &cfg})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(signer.close)
	binding := liveBinding{Tenant: cfg.Tenant, Realm: cfg.Realm, Node: "2", NotAfter: now.Add(time.Hour), Incarnation: "test", ChannelNonce: "test", Epoch: 1}
	frame, err := signer.encode(binding, "req-v2", &AppError{Code: CodeProtocolError})
	if err != nil {
		t.Fatal(err)
	}
	var result struct {
		Auth map[string]any `json:"server_auth"`
	}
	if err := json.Unmarshal(frame, &result); err != nil || result.Auth["kid"] != "protocol" || result.Auth["keyset_version"] != "7" {
		t.Fatalf("incorrect v2 frame metadata: %s (%v)", frame, err)
	}
	signature, err := base64.RawURLEncoding.DecodeString(result.Auth["signature"].(string))
	delete(result.Auth, "signature")
	unsigned, unsignedErr := EncodeError(&AppError{Code: CodeProtocolError, RequestID: "req-v2"}, result.Auth)
	if errors.Join(err, unsignedErr) != nil || !ed25519.Verify(protocolPublic, append([]byte("Auriga.ServerEnvelope.v1\x00"), unsigned...), signature) {
		t.Fatal("frame was not signed with the v2 publication's protocol key")
	}
	other := binding
	other.Realm = "19"
	if _, err := signer.encode(other, "req-v2", &AppError{Code: CodeProtocolError}); !errors.Is(err, errV2Signer) {
		t.Fatal("signed outside configured realm")
	}
	if _, err := newErrorSigner(ProtocolSigningConfig{V2: &cfg}); !errors.Is(err, errV2Signer) {
		t.Fatal("two signers acquired the same state", err)
	}
	signer.close()
	project("6", der)
	if _, err := newErrorSigner(ProtocolSigningConfig{V2: &cfg}); !errors.Is(err, errV2Signer) {
		t.Fatal("rollback survived restart", err)
	}
	project("8", der)
	nextSigner, err := newErrorSigner(ProtocolSigningConfig{V2: &cfg})
	if err != nil {
		t.Fatal("restart with new keyset failed", err)
	}
	t.Cleanup(nextSigner.close)
	write(cfg.RootControlFile, control("2", []string{"gateway"}))
	nextSigner.v2.nextCheck = time.Time{}
	if _, err := nextSigner.encode(binding, "req-v2", &AppError{Code: CodeProtocolError}); !errors.Is(err, errV2Signer) {
		t.Fatal("revoked installation could still sign", err)
	}
	nextSigner.close()
	write(cfg.RootControlFile, initialControl)
	if _, err := newErrorSigner(ProtocolSigningConfig{V2: &cfg}); !errors.Is(err, errV2Signer) {
		t.Fatal("control rollback revived a revoked installation", err)
	}
}
