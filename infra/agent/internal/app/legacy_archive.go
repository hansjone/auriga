package app

import (
	"context"
	"fmt"

	"github.com/hansjone/auriga/infra/agent/internal/config"
	"github.com/hansjone/auriga/infra/agent/internal/reconciler"
	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
)

type archiveCallback = func(context.Context, *nodev1.LegacyWorkspaceArchiveIntent) (string, error)

func legacyArchive(cfg config.Config, driver string, rec *reconciler.Reconciler) (archiveCallback, error) {
	if !cfg.LegacyWorkspaceArchive {
		return nil, nil
	}
	if cfg.AllowInsecure || driver != "docker" || rec == nil {
		return nil, fmt.Errorf("legacy workspace archive requires authenticated Docker control")
	}
	return linuxLegacyArchive(cfg, rec)
}
