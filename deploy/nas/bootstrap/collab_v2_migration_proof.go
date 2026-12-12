package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"

	"github.com/hansjone/auriga/infra/gen/msgnetapi"
)

// The read-only query returns exactly one row for the approved installation.
// Only the encrypted key and public fields travel over stdin.
type migrationProof struct {
	Binding   string `json:"binding"`
	AAD       string `json:"aad"`
	SPKI      string `json:"spki"`
	Encrypted string `json:"encrypted"`
}

func (v *collabV2Input) migrationBinding() string {
	scope := strings.Join([]string{v.Spec.TenantID, v.Spec.Realm, v.Spec.Authority.SHA256, v.Spec.Control.SHA256, v.Spec.KekID}, "|")
	return fmt.Sprintf("%x", sha256.Sum256([]byte(scope)))
}

// Match MsgnetRenewal.aad, MsgnetKeyEncryption.decrypt and MsgnetPrivateKeyStore.install.
// Derive the expected canonical AAD only from the verified authority, never the row.
func (v *collabV2Input) verifyMigrationProof(r io.Reader) error {
	invalid := errors.New("msgnet v2 migration barrier or encrypted runtime key mismatch")
	const limit = 65536
	raw, err := io.ReadAll(io.LimitReader(r, limit+1))
	var row migrationProof
	if err != nil || len(raw) > limit || sharedUniqueJSON(raw) != nil || json.Unmarshal(raw, &row) != nil || row.Binding != v.migrationBinding() {
		return invalid
	}
	var authority msgnetapi.SignedRuntimeAuthority
	if json.Unmarshal(v.Files["authority.json"], &authority) != nil || row.SPKI != authority.Payload.PublicKeySpki {
		return invalid
	}
	var aad bytes.Buffer
	encoder := json.NewEncoder(&aad)
	encoder.SetEscapeHTML(false)
	if encoder.Encode(map[string]string{
		"alg": "Ed25519", "component": "collab", "kid": authority.Payload.RuntimeKid,
		"purpose": "runtime_authority", "realm": v.Spec.Realm, "tenant_id": v.Spec.TenantID,
	}) != nil {
		return invalid
	}
	expected := bytes.TrimSuffix(aad.Bytes(), []byte("\n"))
	if !bytes.Equal(expected, []byte(row.AAD)) {
		return invalid
	}
	var encrypted msgnetapi.EncryptedPrivateKey
	blob := []byte(row.Encrypted)
	if sharedUniqueJSON(blob) != nil || json.Unmarshal(blob, &encrypted) != nil || len(encrypted.AdditionalProperties) != 0 || encrypted.Alg != "AES-256-GCM" || encrypted.KekId != v.Spec.KekID {
		return invalid
	}
	var actual msgnetapi.PrivateKeyAad
	if json.Unmarshal(expected, &actual) != nil || len(encrypted.Aad.AdditionalProperties) != 0 ||
		actual.TenantId != encrypted.Aad.TenantId || actual.Realm != encrypted.Aad.Realm || actual.Kid != encrypted.Aad.Kid ||
		actual.Alg != encrypted.Aad.Alg || actual.Component != encrypted.Aad.Component || actual.Purpose != encrypted.Aad.Purpose {
		return invalid
	}
	decode := func(s string) []byte {
		data, err := base64.RawURLEncoding.Strict().DecodeString(s)
		if err != nil || base64.RawURLEncoding.EncodeToString(data) != s {
			return nil
		}
		return data
	}
	kek := v.Files["kek.bin"]
	if len(kek) != 32 {
		return invalid
	}
	block, err := aes.NewCipher(kek)
	if err != nil {
		return invalid
	}
	gcm, err := cipher.NewGCM(block)
	nonce, ciphertext := decode(encrypted.Nonce), decode(encrypted.Ciphertext)
	if err != nil || len(nonce) != gcm.NonceSize() || len(ciphertext) <= gcm.Overhead() {
		return invalid
	}
	plain, err := gcm.Open(nil, nonce, ciphertext, expected)
	defer clear(plain)
	if err != nil || subtle.ConstantTimeCompare(plain, v.Files["runtime-private.der"]) != 1 {
		return invalid
	}
	return nil
}
