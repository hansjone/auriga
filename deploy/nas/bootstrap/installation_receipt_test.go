package main

import (
	"crypto/sha256"
	"fmt"
	"runtime"
	"strings"
	"testing"
)

func TestNASActivationPlatformBoundary(t *testing.T) {
	if runtime.GOOS == "linux" {
		return // Linux's real fixed-uid boundary is covered by the root integration parent.
	}
	if err := runAsInstaller("unused", nil, "", "", 15000, "", "", 512, false); err == nil || !strings.Contains(err.Error(), "requires Linux") {
		t.Fatalf("unsupported platform activation accepted: %v", err)
	}
	if err := runAsInstaller("", nil, "", "", 15000, "", "", 512, true); err != nil {
		t.Fatalf("read-only validation denied on this platform: %v", err)
	}
}

func TestNetworkWSSReceiptVersion(t *testing.T) {
	raw := []byte("original access bytes")
	old := sha256.Sum256(append(append([]byte{}, raw...), []byte("\n192.0.2.138\n192.0.2.128/26\n15000\n192.0.2.10\n192.0.2.0/26\n512")...))
	got := nasInputDigest(raw, "192.0.2.138", "192.0.2.128/26", 15000, "192.0.2.10", "192.0.2.0/26", 512)
	if got == fmt.Sprintf("%x", old) {
		t.Fatal("pre-WSS receipt input accepted")
	}
	current := sha256.Sum256(append(append([]byte{}, raw...), []byte("\n192.0.2.138\n192.0.2.128/26\n15000\n192.0.2.10\n192.0.2.0/26\n512\nnetwork-wss-v3-https-bifrost\nhttp-or-proxy")...))
	if got != fmt.Sprintf("%x", current) {
		t.Fatal("unexpected WSS receipt input")
	}
	if got == nasInputDigest(raw, "192.0.2.138", "192.0.2.128/26", 15000, "192.0.2.10", "192.0.2.0/26", 512, "changed-tls-digest") {
		t.Fatal("TLS material is not bound to the installation receipt")
	}
}
