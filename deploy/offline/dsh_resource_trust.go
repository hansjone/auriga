package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
)

const dshTrustName = "resource-trust.json"

var errDSHTrust = errors.New("站点资源验签公钥无效，请检查 resource-keys/resource-roots.json")

type dshPublicRoot struct {
	Kid  string `json:"kid"`
	SPKI string `json:"publicKeySpki"`
}
type dshMarketTrust struct {
	SchemaVersion int             `json:"schemaVersion"`
	Release       []dshPublicRoot `json:"releaseKeys"`
	Revocation    []dshPublicRoot `json:"revocationKeys"`
}

func validDSHTrust(raw []byte) bool {
	var doc dshMarketTrust
	if json.Unmarshal(raw, &doc) != nil || doc.SchemaVersion != 1 || len(doc.Release) != 1 || len(doc.Revocation) != 1 {
		return false
	}
	encoded, err := json.Marshal(doc)
	if err != nil || !bytes.Equal(append(encoded, '\n'), raw) || doc.Release[0].Kid == doc.Revocation[0].Kid || doc.Release[0].SPKI == doc.Revocation[0].SPKI {
		return false
	}
	for _, item := range []dshPublicRoot{doc.Release[0], doc.Revocation[0]} {
		der, err := base64.RawURLEncoding.Strict().DecodeString(item.SPKI)
		if err != nil || !dshKeyID.MatchString(item.Kid) || base64.RawURLEncoding.EncodeToString(der) != item.SPKI {
			return false
		}
		key, err := x509.ParsePKIXPublicKey(der)
		if err != nil {
			return false
		}
		pub, ok := key.(ed25519.PublicKey)
		if !ok || !validDSHPublicKey(base64.RawURLEncoding.EncodeToString(pub)) {
			return false
		}
		normalized, err := x509.MarshalPKIXPublicKey(pub)
		if err != nil || !bytes.Equal(normalized, der) {
			return false
		}
	}
	return true
}

// Only the public installer export is read. Never open platform/, offline/,
// or any key file named by the input. Old sites may have no resource service.
func dshSiteResourceTrust(site string) ([]byte, error) {
	dir := filepath.Join(site, "resource-keys")
	if _, err := os.Lstat(dir); os.IsNotExist(err) {
		return nil, nil
	}
	if dshDirectory("", dir, 0, 0700, false) != nil {
		return nil, errDSHTrust
	}
	raw, err := readDSHFile(filepath.Join(dir, "resource-roots.json"), 0644)
	var roots map[string]map[string]string
	if err != nil || rejectDuplicateKeys(raw) != nil || json.Unmarshal(raw, &roots) != nil || len(roots) != 3 {
		return nil, errDSHTrust
	}
	if _, err = buildAgentResourceTrust(roots, ""); err != nil {
		return nil, errDSHTrust
	}
	keys := map[string]dshPublicRoot{}
	seen := map[string]bool{}
	for _, role := range []string{"release", "revocation", "downgrade"} {
		entry := roots[role]
		id, encoded := entry["kid"], entry["publicKeySpkiBase64"]
		der, err := base64.StdEncoding.Strict().DecodeString(encoded)
		if len(entry) != 2 || err != nil || base64.StdEncoding.EncodeToString(der) != encoded || !dshKeyID.MatchString(id) || seen[id] {
			return nil, errDSHTrust
		}
		seen[id] = true
		keys[role] = dshPublicRoot{Kid: id, SPKI: base64.RawURLEncoding.EncodeToString(der)}
	}
	out, err := json.Marshal(dshMarketTrust{SchemaVersion: 1, Release: []dshPublicRoot{keys["release"]}, Revocation: []dshPublicRoot{keys["revocation"]}})
	if err != nil {
		return nil, errDSHTrust
	}
	out = append(out, '\n')
	if !validDSHTrust(out) {
		return nil, errDSHTrust
	}
	return out, nil
}
