//go:build linux

package network

import (
	"context"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/hpke"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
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
	transportScopes := []map[string]any{{"component": "network", "identity_id": "gateway", "sans": []string{"gateway.example"}, "ekus": []string{"serverAuth"}}}
	authority := signed("Auriga.NetworkRuntimeAuthority.v2", "root_auth", "root", rootPrivate, map[string]any{
		"schema_version": 2, "tenant_id": cfg.Tenant, "realm": cfg.Realm, "authority_id": "a-1", "authority_revision": "1",
		"runtime_kid": "runtime", "public_key_spki": base64.RawURLEncoding.EncodeToString(spki(runtimePublic)),
		"not_before": now.Add(-time.Hour).Format(time.RFC3339), "expiry_policy": "no_hard_expiry", "review_period_days": 365,
		"capabilities": []string{"keyset", "network_transport"}, "transport_scope": transportScopes,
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
	project := func(version string, private []byte) (json.RawMessage, json.RawMessage, string) {
		keyset := signed("Auriga.NetworkKeyset.v2", "runtime_auth", "runtime", runtimePrivate, map[string]any{
			"schema_version": 2, "tenant_id": cfg.Tenant, "realm": cfg.Realm, "authority_id": "a-1", "authority_digest": v2Digest(authority),
			"control_revision": "1", "generation": "1", "keyset_version": version, "mode": "bootstrap",
			"issued_at": now.Add(-time.Minute).Format(time.RFC3339), "valid_until": now.Add(time.Hour).Format(time.RFC3339),
			"first_publications": []any{}, "archive": map[string]string{"before": now.Add(-time.Hour).Format(time.RFC3339), "history_digest": v2Digest(nil)},
			"keys": []map[string]string{{"purpose": "protocol_response", "state": "active", "kid": "protocol", "alg": "Ed25519",
				"not_before": now.Add(-time.Minute).Format(time.RFC3339), "not_after": now.Add(2 * time.Hour).Format(time.RFC3339), "public_key_spki": base64.RawURLEncoding.EncodeToString(spki(protocolPublic))}},
		})
		publication := encode(map[string]json.RawMessage{"authority": authority, "control": initialControl, "keyset": keyset})
		material := encode(map[string]any{
			"publication": json.RawMessage(publication),
			"active_kid":  "protocol", "active_pkcs8": base64.RawURLEncoding.EncodeToString(private),
		})
		write(cfg.MaterialFile, material)
		return publication, material, v2Digest(keyset)
	}
	publication, material, digest := project("7", der)
	t.Run("sealed projection over mTLS feeds signer and propagates revocation", func(t *testing.T) {
		bundle := signed("Auriga.NetworkTransportTrustBundle.v2", "runtime_auth", "runtime", runtimePrivate, map[string]any{
			"schema_version": 2, "tenant_id": cfg.Tenant, "realm": cfg.Realm, "authority_id": "a-1", "authority_digest": v2Digest(authority),
			"generation": "1", "control_revision": "1", "bundle_version": "1", "phase": "dual_trust",
			"issued_at": now.Add(-time.Minute).Format(time.RFC3339), "previous_bundle_digest": v2Digest(nil),
			"cas": []any{}, "scope": transportScopes, "required_reader_ids": []string{"gateway"},
		})
		verifyClient := func() (*x509.Certificate, ed25519.PrivateKey) {
			public, key := keyPair()
			cert := &x509.Certificate{
				SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "projection gateway"},
				NotBefore: now.Add(-time.Minute), NotAfter: now.Add(time.Hour),
				KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
			}
			der, err := x509.CreateCertificate(rand.Reader, cert, cert, public, key)
			if err != nil {
				t.Fatal(err)
			}
			result, err := x509.ParseCertificate(der)
			if err != nil {
				t.Fatal(err)
			}
			return result, key
		}
		cert, tlsKey := verifyClient()
		identityPublic, identity := keyPair()
		sealing, err := ecdh.X25519().GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		sealingPublic, err := hpke.NewDHKEMPublicKey(sealing.PublicKey())
		if err != nil {
			t.Fatal(err)
		}
		var requests atomic.Int32
		var revoke atomic.Bool
		server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "" || len(r.TLS.VerifiedChains) != 1 {
				t.Error("unexpected TLS or bearer identity")
				w.WriteHeader(403)
				return
			}
			switch r.URL.Path {
			case projectionControlPath:
				if revoke.Load() {
					_, _ = w.Write(control("2", []string{"gateway"}))
				} else {
					_, _ = w.Write(initialControl)
				}
			case projectionKeysetPath:
				_, _ = w.Write(publication)
			case projectionBundlePath:
				_, _ = w.Write(bundle)
			case projectionMaterialPath:
				requests.Add(1)
				var request map[string]any
				var auth struct {
					Signature string `json:"signature"`
				}
				if json.NewDecoder(r.Body).Decode(&request) != nil || json.Unmarshal(encode(request["identity_auth"]), &auth) != nil {
					w.WriteHeader(400)
					return
				}
				delete(request, "identity_auth")
				sig, _ := base64.RawURLEncoding.DecodeString(auth.Signature)
				nonce, nonceErr := base64.RawURLEncoding.Strict().DecodeString(request["nonce"].(string))
				if r.Method != "POST" || request["installation_id"] != cfg.InstallationID || request["gateway_id"] != "gateway-local" ||
					request["expected_generation"] != "1" || request["expected_keyset_version"] != "7" || len(nonce) != 32 || nonceErr != nil ||
					!ed25519.Verify(identityPublic, append([]byte("Auriga.NetworkProjectionRequest.v2\x00"), encode(request)...), sig) {
					w.WriteHeader(403)
					return
				}
				response := map[string]any{"tenant_id": cfg.Tenant, "realm": cfg.Realm, "component": "network",
					"installation_id": cfg.InstallationID, "nonce": request["nonce"], "generation": "1", "keyset_version": "7"}
				payload := make(map[string]any)
				for key, value := range response {
					payload[key] = value
				}
				payload["bundle"], payload["protocol"], payload["publication_digest"] = bundle, material, digest
				payload["leaves"] = []string{"test leaf is not written into the signing directory"}
				response["kem"], response["kdf"], response["aead"], response["bundle_digest"] = "DHKEM(X25519,HKDF-SHA256)", "HKDF-SHA256", "AES-256-GCM", v2Digest(bundle)
				enc, sender, err := hpke.NewSender(sealingPublic, hpke.HKDFSHA256(), hpke.AES256GCM(), []byte(projectionHPKEInfo))
				if err != nil {
					t.Error(err)
					w.WriteHeader(500)
					return
				}
				cipher, err := sender.Seal(encode(response), encode(payload))
				if err != nil {
					t.Error(err)
					w.WriteHeader(500)
					return
				}
				response["enc"], response["ciphertext"] = base64.RawURLEncoding.EncodeToString(enc), base64.RawURLEncoding.EncodeToString(cipher)
				_, _ = w.Write(encode(response))
			default:
				w.WriteHeader(404)
			}
		}))
		clientCA := x509.NewCertPool()
		clientCA.AddCert(cert)
		server.TLS = &tls.Config{ClientAuth: tls.RequireAndVerifyClientCert, ClientCAs: clientCA}
		server.StartTLS()
		t.Cleanup(server.Close)
		dir := t.TempDir()
		if err := os.Chmod(dir, 0700); err != nil {
			t.Fatal(err)
		}
		projection := cfg
		projection.MaterialFile = filepath.Join(dir, "protocol.json")
		projection.RootControlFile = filepath.Join(dir, "control.json")
		projection.StateFile = filepath.Join(dir, "projector-state.json")
		projector := ProtocolProjectorConfig{
			CollabOrigin: server.URL, GatewayID: "gateway-local", Projection: projection,
			CAFile: filepath.Join(dir, "ca.pem"), ClientCertFile: filepath.Join(dir, "tls.pem"), ClientKeyFile: filepath.Join(dir, "tls.key"),
			IdentityKeyFile: filepath.Join(dir, "identity.der"), SealingKeyFile: filepath.Join(dir, "sealing.der"),
		}
		write(projector.CAFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw}))
		write(projector.ClientCertFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Raw}))
		privateFiles := map[string]any{projector.ClientKeyFile: tlsKey, projector.IdentityKeyFile: identity, projector.SealingKeyFile: sealing}
		for path, key := range privateFiles {
			der, err := x509.MarshalPKCS8PrivateKey(key)
			if err != nil {
				t.Fatal(err)
			}
			if path == projector.ClientKeyFile {
				der = pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})
			}
			write(path, der)
		}
		for range 2 {
			if err := RunProtocolProjector(t.Context(), projector, true); err != nil {
				t.Fatal(err)
			}
		}
		if requests.Load() != 1 {
			t.Fatalf("unchanged generation requested %d times", requests.Load())
		}
		projection.StateFile = filepath.Join(dir, "gateway-state.json")
		signer, err := newErrorSigner(ProtocolSigningConfig{V2: &projection})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(signer.close)
		revoke.Store(true)
		if err := RunProtocolProjector(context.Background(), projector, true); err == nil {
			t.Fatal("revoked projector accepted")
		}
		signer.v2.nextCheck = time.Time{}
		if _, err := signer.encode(liveBinding{Tenant: cfg.Tenant, Realm: cfg.Realm}, "fixture", &AppError{Code: CodeProtocolError}); err == nil {
			t.Fatal("signer ignored revoked control")
		}
	})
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
