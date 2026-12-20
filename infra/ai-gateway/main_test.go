package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBifrostRejectsRetiredListenersBeforeStarting(t *testing.T) {
	for _, field := range []string{"sharedModel", "sharedMessages"} {
		t.Run(field, func(t *testing.T) {
			file := filepath.Join(t.TempDir(), "gateway.json")
			if err := os.WriteFile(file, []byte("{\""+field+"\":{}}"), 0600); err != nil {
				t.Fatal(err)
			}
			if err := serveBifrost(file); err == nil || err.Error() != "invalid Bifrost runtime configuration" {
				t.Fatalf("unrecognized configuration expected, got %v", err)
			}
		})
	}
}

func TestVersionAndMissingRuntimeConfiguration(t *testing.T) {
	var out, logs bytes.Buffer
	if err := run([]string{"--version"}, &out, &logs); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "auriga-ai-gateway "+version) {
		t.Fatal(out.String())
	}
	if logs.Len() != 0 {
		t.Fatal("version must not initialize services")
	}
	if err := run(nil, &out, &logs); err == nil {
		t.Fatal("missing runtime configuration must fail startup")
	}
}

func TestNetworkRuntimeRequiresCompleteConfiguration(t *testing.T) {
	for _, content := range []string{`{}`, `{"serverAudience":"server-a"}`, `{"unknown":true}`} {
		path := filepath.Join(t.TempDir(), "network.json")
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
		var out, logs bytes.Buffer
		err := run([]string{"--network-config", path}, &out, &logs)
		if err == nil || strings.Contains(err.Error(), "flag provided but not defined") {
			t.Fatalf("expected runtime config validation, got %v", err)
		}
	}
}

func TestRemovedRelayRuntimesCannotStart(t *testing.T) {
	for _, flag := range []string{"--admin-config", "--device-config"} {
		var out, logs bytes.Buffer
		if err := run([]string{flag, "unused.json"}, &out, &logs); err == nil || !strings.Contains(err.Error(), "flag provided but not defined") {
			t.Fatalf("obsolete runtime accepted: %s %v", flag, err)
		}
	}
}
