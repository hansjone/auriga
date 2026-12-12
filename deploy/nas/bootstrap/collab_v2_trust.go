package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strconv"
	"time"

	"github.com/hansjone/auriga/infra/gen/msgnetapi"
)

// The original root is an independent installation input. Never use the
// candidate runtime key as a trust anchor. Finalize emits JCS without a newline,
// so the raw payload bytes are the exact signed bytes. Collab still enforces
// full policy, the monotonic PG floor and its revocation ledger on startup.
func verifyCollabV2Trust(spec collabV2InstallationSpec, files map[string][]byte, root ed25519.PublicKey, now time.Time) error {
	verify := func(name, domain string, target any) bool {
		raw := files[name]
		var envelope struct {
			Payload   json.RawMessage     `json:"payload"`
			Signature msgnetapi.Signature `json:"root_auth"`
		}
		if sharedUniqueJSON(raw) != nil || json.Unmarshal(raw, &envelope) != nil || json.Unmarshal(raw, target) != nil || envelope.Signature.Kid != spec.RootKid || envelope.Signature.Alg != "Ed25519" {
			return false
		}
		sig, err := base64.RawURLEncoding.Strict().DecodeString(envelope.Signature.Signature)
		return err == nil && ed25519.Verify(root, append([]byte(domain+"\x00"), envelope.Payload...), sig)
	}
	var authority msgnetapi.SignedRuntimeAuthority
	var control msgnetapi.SignedRootControl
	if !verify("authority.json", "Auriga.NetworkRuntimeAuthority.v2", &authority) || !verify("control.json", "Auriga.NetworkRootControl.v2", &control) {
		return fmt.Errorf("msgnet v2 original root signature or document refused")
	}
	a, c := authority.Payload, control.Payload
	if a.SchemaVersion != float64(2) || c.SchemaVersion != float64(2) || a.Realm != spec.Realm || c.Realm != spec.Realm || a.TenantId != spec.TenantID || c.TenantId != spec.TenantID || a.ExpiryPolicy != "no_hard_expiry" {
		return fmt.Errorf("msgnet v2 signed installation scope mismatch")
	}
	for _, n := range []string{spec.Realm, a.AuthorityRevision, c.ControlRevision, c.MinimumGeneration, c.MinimumKeysetVersion} {
		v, err := strconv.ParseUint(n, 10, 64)
		if err != nil || v == 0 || strconv.FormatUint(v, 10) != n {
			return fmt.Errorf("msgnet v2 invalid revision or realm")
		}
	}
	start, err := time.Parse(time.RFC3339, a.NotBefore)
	issued, issueErr := time.Parse(time.RFC3339, c.IssuedAt)
	if err != nil || issueErr != nil || start.After(now) || issued.After(now.Add(time.Minute)) {
		return fmt.Errorf("msgnet v2 authority or control is not yet valid")
	}
	digest := fmt.Sprintf("sha256:%x", sha256.Sum256(files["authority.json"]))
	if !slices.ContainsFunc(c.AllowedAuthorities, func(ref msgnetapi.AuthorityReference) bool {
		return ref.AuthorityId == a.AuthorityId && ref.AuthorityDigest == digest
	}) ||
		slices.Contains(c.RevokedAuthorityIds, a.AuthorityId) || slices.Contains(c.RevokedInstallationIds, spec.ProjectorIdentityID) ||
		!slices.ContainsFunc(a.TransportScope, func(scope msgnetapi.TransportScope) bool {
			return scope.Component == "network" && scope.IdentityId == spec.ProjectorIdentityID
		}) {
		return fmt.Errorf("msgnet v2 authority or projector is not authorized")
	}
	for _, capability := range []string{"keyset", "announcement", "business_rotation", "restart_recovery", "history_archive", "network_transport"} {
		if !slices.Contains(a.Capabilities, capability) {
			return fmt.Errorf("msgnet v2 runtime capability missing")
		}
	}
	parsed, err := x509.ParsePKCS8PrivateKey(files["runtime-private.der"])
	private, ok := parsed.(ed25519.PrivateKey)
	if err != nil || !ok || len(files["kek.bin"]) != 32 {
		return fmt.Errorf("msgnet v2 runtime key or KEK refused")
	}
	defer clear(private)
	public, err := x509.MarshalPKIXPublicKey(private.Public())
	if err != nil || base64.RawURLEncoding.EncodeToString(public) != a.PublicKeySpki || bytes.Equal(private.Public().(ed25519.PublicKey), root) {
		return fmt.Errorf("msgnet v2 runtime key does not match the signed delegation")
	}
	return nil
}

func decodeV2Manifest(raw []byte) (collabV2InstallationSpec, error) {
	var spec collabV2InstallationSpec
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if sharedUniqueJSON(raw) != nil || decoder.Decode(&spec) != nil || spec.Version != 1 ||
		!v2TokenIDRe.MatchString(spec.RootKid) || !v2FpRe.MatchString(spec.RootFingerprint) ||
		!v2TokenIDRe.MatchString(spec.KekID) || !v2TokenIDRe.MatchString(spec.ProjectorIdentityID) {
		return spec, fmt.Errorf("msgnet v2 installation.json fields invalid")
	}
	// Reject case-folded aliases and null optional objects accepted by encoding/json.
	var input, roundTrip any
	encoded, err := json.Marshal(spec)
	if err != nil || json.Unmarshal(raw, &input) != nil || json.Unmarshal(encoded, &roundTrip) != nil || !reflect.DeepEqual(input, roundTrip) {
		return spec, fmt.Errorf("msgnet v2 installation.json shape invalid")
	}
	return spec, nil
}
