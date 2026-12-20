package main

import (
	"bytes"
	"encoding/base64"
	"os"
	"path/filepath"
	"testing"
)

func TestPanelOwnerEnvironmentIsBoundToKeyMetadata(t *testing.T) {
	out := t.TempDir()
	if err := os.WriteFile(filepath.Join(out, "panel-signing.key"), []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	owner, err := panelOwnerEnvironment(out)
	if err != nil {
		t.Fatal(err)
	}
	keys, access := []byte("KEY=fixture\n"), []byte("ACCESS=fixture\n")
	ops := []byte(base64.StdEncoding.EncodeToString(make([]byte, 32)))
	prefix := "KEY=fixture\nAURIGA_OPS_NOTIFICATION_KEY=" + string(ops) + "\n"
	valid := []byte(prefix + string(owner) + string(access))
	if !matchesPanelComposeEnvironment(out, keys, ops, access, valid) {
		t.Fatal("trusted environment rejected")
	}
	for _, env := range [][]byte{
		[]byte(prefix + string(access)),
		[]byte("KEY=fixture\nAURIGA_AGENT_CA_SHA256=retired\n" + string(owner) + string(access)),
		[]byte("KEY=fixture\n" + string(owner) + string(access)),
		bytes.Replace(valid, ops, []byte("changed"), 1),
		bytes.Replace(valid, []byte("AURIGA_PANEL_UID="), []byte("AURIGA_PANEL_UID=9"), 1),
		append(append([]byte{}, valid...), []byte("AURIGA_PANEL_UID=0\n")...),
		append(append([]byte{}, valid...), []byte("COMPOSE_FILE=foreign\n")...),
	} {
		if matchesPanelComposeEnvironment(out, keys, ops, access, env) {
			t.Fatal("caller-selected environment accepted")
		}
	}
}
