//go:build !linux

package app

import (
	"fmt"
	"github.com/hansjone/auriga/infra/agent/internal/config"
	"github.com/hansjone/auriga/infra/agent/internal/reconciler"
)

func linuxLegacyArchive(config.Config, *reconciler.Reconciler) (archiveCallback, error) {
	return nil, fmt.Errorf("legacy workspace archive requires Linux")
}
