package app

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"syscall"

	"github.com/hansjone/auriga/infra/agent/internal/config"
	"github.com/hansjone/auriga/infra/agent/internal/reconciler"
	"github.com/hansjone/auriga/infra/agent/internal/storage"
)

func linuxLegacyArchive(cfg config.Config, rec *reconciler.Reconciler) (archiveCallback, error) {
	if !filepath.IsAbs(cfg.DataRoot) {
		return nil, fmt.Errorf("legacy archive requires an absolute data root")
	}
	if _, ok := rec.Driver.(interface {
		RemoveKeepingData(context.Context, string) error
	}); !ok {
		return nil, fmt.Errorf("legacy archive requires non-purging retirement support")
	}
	// Pre-provision deliberately: enabling the feature never changes ownership or
	// mode of an existing mount and cannot pick a destination from a wire request.
	dir := filepath.Join(cfg.BackupsDir(), "legacy-workspaces")
	if err := storage.CheckNoSymlink("/", dir); err != nil {
		return nil, err
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode().Perm() != 0700 || info.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
		return nil, fmt.Errorf("legacy workspace archive directory must be provisioned as node-owned 0700")
	}
	return rec.LegacyArchiveHandler(&storage.Layout{InstancesDir: cfg.InstancesDir()}, dir), nil
}
