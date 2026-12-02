package app

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/hansjone/auriga/infra/agent/internal/config"
	"github.com/hansjone/auriga/infra/agent/internal/reconciler"
	"github.com/hansjone/auriga/infra/agent/internal/runtime"
)

func TestLegacyArchiveActivationIsExplicitAndRequiresPrivateStorage(t *testing.T) {
	cfg := config.Config{DataRoot: t.TempDir()}
	if fn, err := legacyArchive(cfg, "fake", nil); err != nil || fn != nil {
		t.Fatal("default enabled", err)
	}
	cfg.LegacyWorkspaceArchive = true
	rec := &reconciler.Reconciler{Driver: &runtime.Preparing{Inner: &runtime.Docker{}}}
	cfg.AllowInsecure = true
	if fn, err := legacyArchive(cfg, "docker", rec); err == nil || fn != nil {
		t.Fatal("insecure archive enabled")
	}
	cfg.AllowInsecure = false
	if fn, err := legacyArchive(cfg, "docker", rec); err == nil || fn != nil {
		t.Fatal("unprovisioned archive enabled")
	}
	dir := filepath.Join(cfg.BackupsDir(), "legacy-workspaces")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0750); err != nil {
		t.Fatal(err)
	}
	if fn, err := legacyArchive(cfg, "docker", rec); err == nil || fn != nil {
		t.Fatal("nonprivate archive enabled")
	}
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if fn, err := legacyArchive(cfg, "docker", rec); err != nil || fn == nil {
		t.Fatal("configured archive unavailable", err)
	}
}
