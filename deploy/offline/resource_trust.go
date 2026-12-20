package main

import (
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base64"
	"fmt"
	"regexp"
	"strings"
)

var resourceKeyID = regexp.MustCompile("^[A-Za-z0-9._-]{1,128}$")

// Check platform signing metadata before exporting key IDs into stack.env.
func validateResourceRoots(roots map[string]map[string]string) error {
	seenKeys := map[string]string{}
	for _, purpose := range []string{"release", "revocation", "downgrade"} {
		entry := roots[purpose]
		kid := entry["kid"]
		spkiB64 := strings.TrimSpace(entry["publicKeySpkiBase64"])
		if !resourceKeyID.MatchString(kid) || spkiB64 == "" {
			return fmt.Errorf("resource-roots.json 缺少 %s 公钥材料", purpose)
		}
		spki, err := base64.StdEncoding.DecodeString(spkiB64)
		if err != nil {
			return fmt.Errorf("resource-roots.json %s 公钥解码失败: %w", purpose, err)
		}
		parsed, err := x509.ParsePKIXPublicKey(spki)
		if err != nil {
			return fmt.Errorf("resource-roots.json %s SPKI 解析失败: %w", purpose, err)
		}
		pub, ok := parsed.(ed25519.PublicKey)
		if !ok || len(pub) != ed25519.PublicKeySize {
			return fmt.Errorf("resource-roots.json %s 需要 Ed25519 公钥", purpose)
		}
		rawKey := string(pub)
		if prior, exists := seenKeys[rawKey]; exists {
			return fmt.Errorf("resource-roots.json %s 与 %s 复用了同一公钥", purpose, prior)
		}
		seenKeys[rawKey] = purpose
	}
	return nil
}
