//go:build linux

package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNASV2RecoverUnusedSeed(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("protected NAS source requires root")
	}
	parent := t.TempDir()
	source := filepath.Join(parent, "collab-source")
	candidate := filepath.Join(parent, "candidate")
	if err := os.Mkdir(candidate, 0700); err != nil {
		t.Fatal(err)
	}
	oldSeed := base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{17}, 24))
	oldProps := fmt.Sprintf("other=unchanged\nauriga.iam.internal-secret-hashes.collab=%x\n", sha256.Sum256([]byte(oldSeed)))
	fixture := map[string][]byte{}
	for _, leaf := range nasCollabV2Files(false) {
		payload := []byte("unchanged-" + leaf)
		switch leaf {
		case "network-platform/collab.secret":
			payload = []byte(oldSeed)
		case "network-platform/platform.properties":
			payload = []byte(oldProps)
		}
		fixture[leaf] = payload
		dest := filepath.Join(source, leaf)
		if err := os.MkdirAll(filepath.Dir(dest), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(dest, payload, 0600); err != nil {
			t.Fatal(err)
		}
	}
	base, input, origin := strings.Repeat("a", 64), strings.Repeat("b", 64), "https://192.0.2.10:18443"
	digest, err := nasCollabV2SourceDigest(source, false)
	if err != nil {
		t.Fatal(err)
	}
	receipt, _ := json.Marshal(nasCollabReceipt{Version: 2, Base: base, Input: input, Materials: digest, Origin: origin})
	if err := os.WriteFile(filepath.Join(source, "activation.receipt"), receipt, 0600); err != nil {
		t.Fatal(err)
	}
	if selected, err := sharedVerifiedEdgeSource(filepath.Join(parent, "base"), parent, base, true); err != nil || selected != filepath.Join(source, "edge.config.json") {
		t.Fatalf("verified v2 Edge projection not selected: %v", err)
	}
	if selected, err := sharedVerifiedEdgeSource(filepath.Join(parent, "base"), parent, strings.Repeat("d", 64), true); err != nil || selected != filepath.Join(parent, "base", "edge.config.json") {
		t.Fatalf("unverified v2 Edge did not fall back to core: %v", err)
	}
	if err := writeNASCollabV2RecoveredSeed(candidate, source, base, input, "https://changed.example", false); err == nil {
		t.Fatal("wrong origin accepted")
	}
	if err := writeNASCollabV2RecoveredSeed(candidate, source, base, strings.Repeat("c", 64), origin, false); err == nil {
		t.Fatal("wrong input accepted")
	}
	if err := writeNASCollabV2RecoveredSeed(candidate, source, base, input, origin, false); err != nil {
		t.Fatal(err)
	}
	var newSeed []byte
	for leaf, want := range fixture {
		old, err := os.ReadFile(filepath.Join(source, leaf))
		if err != nil || !bytes.Equal(old, want) {
			t.Fatalf("old seal changed: %s", leaf)
		}
		got, err := os.ReadFile(filepath.Join(candidate, leaf))
		if err != nil {
			t.Fatal(err)
		}
		switch leaf {
		case "network-platform/collab.secret":
			raw, err := base64.RawURLEncoding.Strict().DecodeString(string(got))
			if err != nil || len(raw) != 32 || len(got) != 43 {
				t.Fatal("invalid new token seed")
			}
			newSeed = got
		case "network-platform/platform.properties":
		default:
			if !bytes.Equal(got, want) {
				t.Fatalf("unrelated material changed: %s", leaf)
			}
		}
	}
	props, err := os.ReadFile(filepath.Join(candidate, "network-platform/platform.properties"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(props, []byte(fmt.Sprintf("other=unchanged\nauriga.iam.internal-secret-hashes.collab=%x\n", sha256.Sum256(newSeed)))) {
		t.Fatal("wrong new seed binding")
	}
	newDigest, err := nasCollabV2SourceDigest(candidate, false)
	if err != nil {
		t.Fatal(err)
	}
	freshReceipt, _ := json.Marshal(nasCollabReceipt{Version: 2, Base: base, Input: input, Materials: newDigest, Origin: origin})
	if err := os.WriteFile(filepath.Join(candidate, "activation.receipt"), freshReceipt, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := checkNASCollabV2Source(candidate, base); err != nil {
		t.Fatal(err)
	}
	if err := writeNASCollabV2RecoveredSeed(filepath.Join(parent, "unused"), candidate, base, input, origin, false); err == nil {
		t.Fatal("valid seal unexpectedly accepted for recovery")
	}
}
