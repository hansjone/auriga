package config_test

import (
	"testing"

	"github.com/hansjone/auriga/infra/agent/internal/config"
)

func TestLegacyWorkspaceArchiveEnvironment(t *testing.T) {
	for _, value := range []string{"true", "false", "", "yes"} {
		t.Run(value, func(t *testing.T) {
			t.Setenv("AURIGA_AGENT_LEGACY_WORKSPACE_ARCHIVE", value)
			cfg, err := config.Load("")
			if value != "true" && value != "false" {
				if err == nil {
					t.Fatal("invalid opt-in accepted")
				}
				return
			}
			if err != nil || cfg.LegacyWorkspaceArchive != (value == "true") {
				t.Fatal(cfg.LegacyWorkspaceArchive, err)
			}
		})
	}
}

func TestAllowInsecureFromEnv(t *testing.T) {
	t.Setenv("AURIGA_AGENT_ALLOW_INSECURE", "true")
	t.Setenv("AURIGA_AGENT_DATA_ROOT", t.TempDir())
	cfg, err := config.Load("")
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.AllowInsecure {
		t.Fatal("expected allowInsecure")
	}
}
