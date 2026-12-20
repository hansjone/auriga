package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestPlatformResourceRoots(t *testing.T) {
	data := t.TempDir()
	keyRoot := filepath.Join(data, "resource-keys")
	if err := os.MkdirAll(keyRoot, 0700); err != nil {
		t.Fatal(err)
	}
	if err := writeResourceKeys(keyRoot); err != nil {
		t.Fatal(err)
	}
	var roots map[string]map[string]string
	if err := readJSON(filepath.Join(keyRoot, "resource-roots.json"), &roots); err != nil {
		t.Fatal(err)
	}
	if err := validateResourceRoots(roots); err != nil {
		t.Fatal(err)
	}
	for name, mutate := range map[string]func(map[string]map[string]string){
		"missing":   func(m map[string]map[string]string) { delete(m, "release") },
		"invalid":   func(m map[string]map[string]string) { m["release"]["publicKeySpkiBase64"] = "!" },
		"malformed": func(m map[string]map[string]string) { m["downgrade"]["publicKeySpkiBase64"] = "YQ==" },
		"reuse": func(m map[string]map[string]string) {
			m["revocation"]["publicKeySpkiBase64"] = m["release"]["publicKeySpkiBase64"]
		},
		"unsafe key ID": func(m map[string]map[string]string) { m["release"]["kid"] += "\nKEY=value" },
	} {
		t.Run(name, func(t *testing.T) {
			var input map[string]map[string]string
			if err := readJSON(filepath.Join(keyRoot, "resource-roots.json"), &input); err != nil {
				t.Fatal(err)
			}
			mutate(input)
			if validateResourceRoots(input) == nil {
				t.Fatal("invalid signing roots accepted")
			}
		})
	}
}
