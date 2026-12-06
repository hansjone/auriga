package network

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/hpke"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"time"

	"github.com/hansjone/auriga/infra/gen/msgnetapi"
)

const (
	projectionControlPath  = "/api/collab/v2/network/bootstrap/controls"
	projectionKeysetPath   = "/api/collab/v2/network/bootstrap/keys"
	projectionBundlePath   = "/api/collab/v2/network/bootstrap/transport"
	projectionMaterialPath = "/api/collab/v2/network/bootstrap/materials"
	projectionHPKEInfo     = "Auriga.NetworkSealedMaterial.v2"
)

// ProtocolProjectorConfig is an installation-only input for one network
// projection identity. The projector and the signer each own their state file.
type ProtocolProjectorConfig struct {
	CollabOrigin    string                  `json:"collabOrigin"`
	CAFile          string                  `json:"caFile"`
	ClientCertFile  string                  `json:"clientCertFile"`
	ClientKeyFile   string                  `json:"clientKeyFile"`
	IdentityKeyFile string                  `json:"identityKeyFile"`
	SealingKeyFile  string                  `json:"sealingKeyFile"`
	GatewayID       string                  `json:"gatewayId"`
	ControlTargetID string                  `json:"controlTargetId,omitempty"`
	Projection      ProtocolSigningV2Config `json:"projection"`
}

type protocolProjector struct {
	config   ProtocolProjectorConfig
	client   *http.Client
	verifier v2ProtocolSigner
	identity ed25519.PrivateKey
	sealing  hpke.PrivateKey
	lock     *os.File
}

func LoadProtocolProjectorConfig(path string) (ProtocolProjectorConfig, error) {
	var cfg ProtocolProjectorConfig
	raw, err := readSigningInput(path, 32768, true)
	if err != nil {
		return cfg, errors.New("network projector: configuration unavailable")
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&cfg) != nil || decoder.Decode(new(any)) != io.EOF {
		return cfg, errors.New("network projector: invalid configuration")
	}
	return cfg, nil
}

func RunProtocolProjector(ctx context.Context, cfg ProtocolProjectorConfig, once bool) error {
	projector, err := openProtocolProjector(cfg)
	if err != nil {
		return err
	}
	defer projector.close()
	backoff := time.Second
	lastFailure := ""
	for {
		err := projector.refresh(ctx)
		if once {
			return err
		}
		if ctx.Err() != nil {
			return nil
		}
		next := 5 * time.Second
		if err != nil {
			if err.Error() != lastFailure {
				slog.Warn("Network signing projection refresh failed", "reason", err.Error())
				lastFailure = err.Error()
			}
			next, backoff = backoff, min(60*time.Second, 2*backoff)
		} else {
			if lastFailure != "" {
				slog.Info("Network signing projection recovered")
			}
			backoff, lastFailure = time.Second, ""
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(next):
		}
	}
}

func openProtocolProjector(cfg ProtocolProjectorConfig) (*protocolProjector, error) {
	origin, err := url.Parse(cfg.CollabOrigin)
	if err != nil || origin.Scheme != "https" || origin.Hostname() == "" || origin.User != nil ||
		cfg.CollabOrigin != "https://"+origin.Host || !opaqueID.MatchString(cfg.GatewayID) ||
		(cfg.ControlTargetID != "" && !opaqueID.MatchString(cfg.ControlTargetID)) {
		return nil, errors.New("network projector: fixed HTTPS Collab origin and gateway identity required")
	}
	projection := cfg.Projection
	directory := filepath.Dir(projection.MaterialFile)
	info, statErr := os.Lstat(directory)
	if statErr != nil || !info.IsDir() || info.Mode().Perm() != 0700 || !filepath.IsAbs(directory) ||
		projection.MaterialFile != filepath.Join(directory, "protocol.json") ||
		projection.RootControlFile != filepath.Join(directory, "control.json") ||
		projection.StateFile != filepath.Join(directory, "projector-state.json") {
		return nil, errors.New("network projector: protected protocol output directory required")
	}
	root, err := loadV2SigningRoot(projection)
	if err != nil {
		return nil, err
	}
	client, err := protocolProjectionClient(cfg)
	if err != nil {
		return nil, err
	}
	identity, err := loadProjectionIdentity(cfg.IdentityKeyFile)
	if err != nil {
		return nil, err
	}
	sealing, err := loadProjectionSealingKey(cfg.SealingKeyFile)
	if err != nil {
		clear(identity)
		return nil, err
	}
	lock, err := lockV2SigningState(projection.StateFile)
	if err != nil {
		clear(identity)
		return nil, err
	}
	return &protocolProjector{
		config: cfg, client: client, identity: identity, sealing: sealing, lock: lock,
		verifier: v2ProtocolSigner{config: projection, root: root},
	}, nil
}

func protocolProjectionClient(cfg ProtocolProjectorConfig) (*http.Client, error) {
	ca, caErr := readSigningInput(cfg.CAFile, 1<<20, false)
	cert, certErr := readSigningInput(cfg.ClientCertFile, 1<<20, false)
	private, keyErr := readSigningInput(cfg.ClientKeyFile, 32768, true)
	defer clear(private)
	if errors.Join(caErr, certErr, keyErr) != nil {
		return nil, errors.New("network projector: TLS installation material unavailable")
	}
	pool := x509.NewCertPool()
	pair, err := tls.X509KeyPair(cert, private)
	if err != nil || !pool.AppendCertsFromPEM(ca) {
		return nil, errors.New("network projector: invalid TLS installation material")
	}
	return &http.Client{
		Timeout: 8 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{
				MinVersion: tls.VersionTLS12, RootCAs: pool, Certificates: []tls.Certificate{pair},
			},
		},
	}, nil
}

func loadProjectionIdentity(path string) (ed25519.PrivateKey, error) {
	raw, err := readSigningInput(path, 4096, true)
	if err != nil {
		return nil, errors.New("network projector: signing identity unavailable")
	}
	defer clear(raw)
	der := raw
	if value, rest := pem.Decode(raw); value != nil {
		defer clear(value.Bytes)
		if value.Type != "PRIVATE KEY" || len(rest) != 0 {
			return nil, errors.New("network projector: invalid signing identity")
		}
		der = value.Bytes
	}
	parsed, err := x509.ParsePKCS8PrivateKey(der)
	identity, ok := parsed.(ed25519.PrivateKey)
	if err != nil || !ok {
		return nil, errors.New("network projector: invalid signing identity")
	}
	return identity, nil
}

func (p *protocolProjector) close() {
	clear(p.identity)
	p.client.CloseIdleConnections()
	_ = p.lock.Close()
}

func loadProjectionSealingKey(path string) (hpke.PrivateKey, error) {
	raw, err := readSigningInput(path, 4096, true)
	if err != nil {
		return nil, errors.New("network projector: sealing key unavailable")
	}
	defer clear(raw)
	parsed, err := x509.ParsePKCS8PrivateKey(raw)
	key, ok := parsed.(*ecdh.PrivateKey)
	if err != nil || !ok || key.Curve() != ecdh.X25519() {
		return nil, errors.New("network projector: invalid sealing key")
	}
	return hpke.NewDHKEMPrivateKey(key)
}

func (p *protocolProjector) refresh(ctx context.Context) error {
	control, err := p.request(ctx, projectionControlPath, nil)
	if err != nil {
		return err
	}
	now := time.Now()
	latest, floor, err := p.verifier.verifyControl(control, now)
	if err != nil || commitSigningFloor(p.config.Projection.StateFile, floor) != nil {
		return errors.New("network projector: control signature or revision rejected")
	}
	if err := publishProtocolFile(p.config.Projection.RootControlFile, control); err != nil {
		return err
	}
	if slices.Contains(latest.RevokedInstallationIds, p.config.Projection.InstallationID) {
		return errors.New("network projector: installation revoked")
	}
	if p.config.ControlTargetID != "" {
		if err := p.confirmInstallationControl(ctx, floor, latest); err != nil {
			return err
		}
	}
	publication, err := p.request(ctx, projectionKeysetPath, nil)
	if err != nil {
		return err
	}
	var signed v2ProtocolPublication
	if json.Unmarshal(publication, &signed) != nil {
		return errors.New("network projector: invalid publication")
	}
	keyset, _, expected, err := p.verifier.verifyPublication(signed, latest, floor, now)
	if err != nil {
		return errors.New("network projector: publication not authorized by current control")
	}
	if p.currentMaterialMatches(latest, floor, expected, now) {
		return commitSigningFloor(p.config.Projection.StateFile, expected)
	}
	bundle, err := p.request(ctx, projectionBundlePath, nil)
	if err != nil {
		return err
	}
	if !p.verifyBundle(bundle, signed.Authority, latest, keyset, now) {
		return errors.New("network projector: transport bundle not authorized by current control")
	}
	request, nonce, err := p.signRequest(keyset.Generation, keyset.KeysetVersion)
	if err != nil {
		return err
	}
	sealed, err := p.request(ctx, projectionMaterialPath, request)
	if err != nil {
		return err
	}
	material, err := p.openMaterial(sealed, v2Digest(bundle), v2Digest(signed.Keyset), nonce, keyset)
	if err != nil {
		return err
	}
	defer clear(material)
	signer, verified, err := p.verifier.verifyMaterial(material, latest, floor, time.Now())
	if signer != nil {
		signer.close()
	}
	if err != nil || verified != expected || commitSigningFloor(p.config.Projection.StateFile, verified) != nil {
		return errors.New("network projector: signing material rejected")
	}
	return publishProtocolFile(p.config.Projection.MaterialFile, material)
}

func (p *protocolProjector) signRequest(generation, version string) ([]byte, string, error) {
	nonce := make([]byte, 32)
	if _, err := rand.Read(nonce); err != nil {
		return nil, "", errors.New("network projector: nonce generation failed")
	}
	nonceText := base64.RawURLEncoding.EncodeToString(nonce)
	request := map[string]any{
		"tenant_id": p.config.Projection.Tenant, "realm": p.config.Projection.Realm,
		"installation_id": p.config.Projection.InstallationID, "component": "network", "gateway_id": p.config.GatewayID,
		"nonce": nonceText, "expected_generation": generation, "expected_keyset_version": version,
	}
	// All values are installation-pinned ASCII identifiers or canonical numbers.
	canonical, err := json.Marshal(request)
	if err != nil {
		return nil, "", err
	}
	signature := ed25519.Sign(p.identity, append([]byte("Auriga.NetworkProjectionRequest.v2\x00"), canonical...))
	request["identity_auth"] = map[string]string{
		"alg": "Ed25519", "kid": p.config.Projection.InstallationID, "signature": base64.RawURLEncoding.EncodeToString(signature),
	}
	raw, err := json.Marshal(request)
	return raw, nonceText, err
}

func (p *protocolProjector) currentMaterialMatches(latest msgnetapi.RootControl, floor, expected signingFloor, now time.Time) bool {
	raw, err := readSigningInput(p.config.Projection.MaterialFile, 1<<20, true)
	if err != nil {
		return false
	}
	defer clear(raw)
	signer, seen, err := p.verifier.verifyMaterial(raw, latest, floor, now)
	if signer != nil {
		signer.close()
	}
	return err == nil && seen == expected
}

func (p *protocolProjector) verifyBundle(raw, authorityRaw []byte, latest msgnetapi.RootControl, keyset msgnetapi.KeysetPayload, now time.Time) bool {
	var authority msgnetapi.RuntimeAuthority
	if !verifyV2Document(authorityRaw, true, "Auriga.NetworkRuntimeAuthority.v2", p.config.Projection.RootKeyID, p.verifier.root, &authority) ||
		!slices.Contains(authority.Capabilities, "network_transport") {
		return false
	}
	der, err := base64.RawURLEncoding.Strict().DecodeString(authority.PublicKeySpki)
	if err != nil {
		return false
	}
	key, err := parseV2Public(der)
	var bundle msgnetapi.TransportTrustBundle
	if err != nil || !verifyV2Document(raw, false, "Auriga.NetworkTransportTrustBundle.v2", authority.RuntimeKid, key, &bundle) ||
		bundle.SchemaVersion != float64(2) || !p.verifier.scope(bundle.TenantId, bundle.Realm) ||
		bundle.AuthorityId != keyset.AuthorityId || bundle.AuthorityDigest != keyset.AuthorityDigest ||
		bundle.Generation != keyset.Generation || !validNetworkNumber(bundle.BundleVersion) || !validNetworkNumber(bundle.ControlRevision) ||
		signingNumber(bundle.ControlRevision) > signingNumber(latest.ControlRevision) {
		return false
	}
	issued, err := time.Parse(time.RFC3339, bundle.IssuedAt)
	if err != nil || issued.After(now.Add(time.Minute)) || !slices.Contains([]string{"dual_trust", "new_leaves", "retire_old"}, bundle.Phase) {
		return false
	}
	var scoped bool
	for _, reader := range bundle.Scope {
		if !slices.ContainsFunc(authority.TransportScope, func(allowed msgnetapi.TransportScope) bool {
			return reflect.DeepEqual(allowed, reader)
		}) {
			return false
		}
		if reader.Component == "network" && reader.IdentityId == p.config.Projection.InstallationID {
			scoped = true
		}
	}
	return scoped
}

func (p *protocolProjector) openMaterial(raw []byte, bundleDigest, publicationDigest, nonce string, keys msgnetapi.KeysetPayload) ([]byte, error) {
	var sealed msgnetapi.SealedMaterial
	errProjection := errors.New("network projector: sealed response binding rejected")
	const kem, kdf, aead = "DHKEM(X25519,HKDF-SHA256)", "HKDF-SHA256", "AES-256-GCM"
	if json.Unmarshal(raw, &sealed) != nil || !p.verifier.scope(sealed.TenantId, sealed.Realm) ||
		sealed.InstallationId != p.config.Projection.InstallationID || sealed.Component != "network" ||
		sealed.Nonce != nonce || sealed.Generation != keys.Generation || sealed.KeysetVersion != keys.KeysetVersion ||
		sealed.BundleDigest != bundleDigest || sealed.Kem != kem || sealed.Kdf != kdf || sealed.Aead != aead {
		return nil, errProjection
	}
	enc, encErr := base64.RawURLEncoding.Strict().DecodeString(sealed.Enc)
	ciphertext, cipherErr := base64.RawURLEncoding.Strict().DecodeString(sealed.Ciphertext)
	if errors.Join(encErr, cipherErr) != nil || len(enc) != 32 {
		return nil, errProjection
	}
	aad, err := json.Marshal(map[string]string{
		"tenant_id": sealed.TenantId, "realm": sealed.Realm, "installation_id": sealed.InstallationId,
		"component": sealed.Component, "nonce": nonce, "generation": sealed.Generation, "keyset_version": sealed.KeysetVersion,
		"bundle_digest": bundleDigest, "kem": kem, "kdf": kdf, "aead": aead,
	})
	if err != nil {
		return nil, errProjection
	}
	recipient, err := hpke.NewRecipient(enc, p.sealing, hpke.HKDFSHA256(), hpke.AES256GCM(), []byte(projectionHPKEInfo))
	if err != nil {
		return nil, errProjection
	}
	plaintext, err := recipient.Open(aad, ciphertext)
	if err != nil {
		return nil, errProjection
	}
	defer clear(plaintext)
	var material struct {
		Tenant            string          `json:"tenant_id"`
		Realm             string          `json:"realm"`
		InstallationID    string          `json:"installation_id"`
		Component         string          `json:"component"`
		Nonce             string          `json:"nonce"`
		Generation        string          `json:"generation"`
		Version           string          `json:"keyset_version"`
		PublicationDigest string          `json:"publication_digest"`
		Bundle            json.RawMessage `json:"bundle"`
		Protocol          json.RawMessage `json:"protocol"`
	}
	if json.Unmarshal(plaintext, &material) != nil || !p.verifier.scope(material.Tenant, material.Realm) ||
		material.InstallationID != sealed.InstallationId || material.Component != sealed.Component ||
		material.Nonce != nonce || material.Generation != keys.Generation || material.Version != keys.KeysetVersion ||
		material.PublicationDigest != publicationDigest || v2Digest(material.Bundle) != bundleDigest || len(material.Protocol) == 0 {
		clear(material.Protocol)
		return nil, errProjection
	}
	return material.Protocol, nil
}

func (p *protocolProjector) request(ctx context.Context, path string, body []byte) ([]byte, error) {
	return p.requestWithEmpty(ctx, path, body, false)
}

func (p *protocolProjector) requestWithEmpty(ctx context.Context, path string, body []byte, allowEmpty bool) ([]byte, error) {
	method := http.MethodGet
	if body != nil {
		method = http.MethodPost
	}
	request, err := http.NewRequestWithContext(ctx, method, p.config.CollabOrigin+path, bytes.NewReader(body))
	if err != nil {
		return nil, errors.New("network projector: invalid Collab request")
	}
	request.Header.Set("Accept", "application/json")
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := p.client.Do(request)
	if err != nil {
		return nil, errors.New("network projector: Collab TLS request failed")
	}
	defer func() { _ = response.Body.Close() }()
	if allowEmpty && response.StatusCode == http.StatusNoContent {
		return nil, nil
	}
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("network projector: Collab returned HTTP %d", response.StatusCode)
	}
	limit := int64(1 << 20)
	if path == projectionMaterialPath {
		limit = 2 << 20 // base64url expands the bounded sealed material
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil || int64(len(raw)) > limit {
		clear(raw)
		return nil, errors.New("network projector: invalid Collab response size")
	}
	return raw, nil
}

func publishProtocolFile(path string, raw []byte) error {
	if previous, err := readSigningInput(path, 1<<20, true); err == nil {
		same := bytes.Equal(previous, raw)
		clear(previous)
		if same {
			return nil
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return errors.New("network projector: invalid previous projection file")
	}
	dir := filepath.Dir(path)
	file, err := os.CreateTemp(dir, ".protocol-projection-")
	if err != nil {
		return errors.New("network projector: output unavailable")
	}
	defer func() { _ = os.Remove(file.Name()) }()
	_, writeErr := file.Write(raw)
	syncErr := file.Sync()
	closeErr := file.Close()
	if errors.Join(writeErr, syncErr, closeErr) != nil || os.Rename(file.Name(), path) != nil {
		return errors.New("network projector: commit failed")
	}
	directory, err := os.Open(dir)
	if err != nil {
		return errors.New("network projector: output unavailable")
	}
	defer func() { _ = directory.Close() }()
	return directory.Sync()
}
