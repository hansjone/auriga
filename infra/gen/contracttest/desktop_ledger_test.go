// Package contracttest verifies cross-language contract fixtures.
package contracttest

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"testing"

	"github.com/hansjone/auriga/infra/gen/resourceapi"
)

func TestDesktopLedgerPreservesSignedManifest(t *testing.T) {
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, platform, channel string
		schema                  json.Number
		rollback                any
	}{
		{"legacy Windows omits rollback", "win-x64", "stable", "1", nil},
		{"Linux beta explicit null", "linux-x64", "beta", "2", nil},
		{"Linux rollback version", "linux-x64", "beta", "2", "3.0.0"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			doc := map[string]any{
				"schema": tc.schema, "product": "Auriga Desktop", "platform": tc.platform, "channel": tc.channel,
				"version": "2.1.0", "sequence": json.Number("7"), "minimumVersion": "1.0.0",
				"packageId": "build-7", "sizeBytes": json.Number("3"), "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
				"publishedAt": "2026-12-01T12:00:00.000Z", "notAfter": "2027-12-01T12:00:00.100Z",
				"notes": "test", "components": map[string]any{"dshVersion": "1.0.0", "pluginVersion": "1.0.0", "nodeVersion": "22.19.0"},
			}
			if tc.schema == "2" {
				doc["rolloutPercentage"] = json.Number("25")
				doc["rollbackFrom"] = tc.rollback
			}
			original, err := canonicalJSON(doc)
			if err != nil {
				t.Fatal(err)
			}
			signature := ed25519.Sign(private, []byte(original))
			doc["signature"] = map[string]string{"alg": "Ed25519", "kid": "auriga-desktop-release-1", "value": base64.RawURLEncoding.EncodeToString(signature)}
			data, err := json.Marshal(map[string]any{"platforms": map[string]any{tc.platform: map[string]any{tc.channel: doc}}})
			if err != nil {
				t.Fatal(err)
			}
			var ledger resourceapi.DesktopReleaseLedger
			if err := json.Unmarshal(data, &ledger); err != nil {
				t.Fatal(err)
			}
			data, err = json.Marshal(ledger)
			if err != nil {
				t.Fatal(err)
			}
			var decoded struct {
				Platforms map[string]map[string]map[string]any
			}
			decoder := json.NewDecoder(bytes.NewReader(data))
			decoder.UseNumber()
			if err := decoder.Decode(&decoded); err != nil {
				t.Fatal(err)
			}
			body := decoded.Platforms[tc.platform][tc.channel]
			sig, ok := body["signature"].(map[string]any)
			if !ok || sig["value"] != base64.RawURLEncoding.EncodeToString(signature) {
				t.Fatal("signature changed in ledger")
			}
			delete(body, "signature")
			recovered, err := canonicalJSON(body)
			if err != nil {
				t.Fatal(err)
			}
			if !ed25519.Verify(public, []byte(recovered), signature) {
				t.Fatalf("roundtrip changed the signed manifest:\nwant %s\ngot %s", original, recovered)
			}
		})
	}
}
