package reconciler

import (
	"context"
	"fmt"

	"github.com/hansjone/auriga/infra/agent/internal/storage"
	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
)

// LegacyArchiveHandler binds the data paths once from node configuration.
// The control stream must authenticate the exact maintenance operation and node.
func (r *Reconciler) LegacyArchiveHandler(layout *storage.Layout, archiveDir string) func(context.Context, *nodev1.LegacyWorkspaceArchiveIntent) (string, error) {
	return func(ctx context.Context, intent *nodev1.LegacyWorkspaceArchiveIntent) (string, error) {
		b := intent.GetSource()
		if b == nil || b.GetMode() != nodev1.DshInstanceMode_DSH_INSTANCE_MODE_DEDICATED {
			return "", fmt.Errorf("legacy archive requires a dedicated source")
		}
		return r.archiveLegacyWorkspace(ctx, layout, archiveDir, b.GetPhysicalInstanceId(), intent.GetOperationId(), b.GetTenantId(), b.GetMemberId(), intent.GetStoppedGeneration())
	}
}

// commitLegacyArchive shares the desired-write lock in apply. Bulk copying,
// engine calls, and archive verification never hold this lock.
func (r *Reconciler) commitLegacyArchive(check, link func() error) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return fmt.Errorf("reconciler closed")
	}
	if err := check(); err != nil {
		return err
	}
	return link()
}

// archiveLegacyWorkspace runs on the source instance worker.
func (r *Reconciler) archiveLegacyWorkspace(ctx context.Context, layout *storage.Layout, archiveDir, instance, operation, tenant, member string, generation int64) (string, error) {
	if instance == "" || tenant == "" || member == "" || generation < 1 {
		return "", fmt.Errorf("invalid held legacy generation")
	}
	driver, ok := r.Driver.(interface {
		ResourceProcessStopped(context.Context, string) (bool, error)
	})
	if !ok {
		return "", fmt.Errorf("legacy stop proof provider unavailable")
	}
	type result struct {
		digest string
		err    error
	}
	done := make(chan result, 1)
	item := workItem{stoppedWork: func() {
		checkDesired := func() error {
			spec, err := r.Store.GetDesired(instance)
			if err != nil {
				return err
			}
			if spec == nil || spec.GetInstanceId() != instance || spec.GetTenantId() != tenant || spec.GetOwnerId() != member || spec.GetGeneration() != generation || spec.GetDesired() != nodev1.DesiredState_DESIRED_STATE_STOPPED {
				return fmt.Errorf("held legacy generation changed")
			}
			return nil
		}
		digest, err := storage.ArchiveLegacyWorkspace(ctx, layout, archiveDir, instance, operation, func(ctx context.Context) error {
			if err := ctx.Err(); err != nil {
				return err
			}
			if err := checkDesired(); err != nil {
				return err
			}
			actual, err := r.Store.GetActual(instance)
			if err != nil {
				return err
			}
			if actual.Status == nil || actual.Status.GetObservedGeneration() != generation || actual.Status.GetPhase() != nodev1.InstancePhase_INSTANCE_PHASE_STOPPED || actual.Status.GetReady() {
				return fmt.Errorf("held legacy generation not observed stopped")
			}
			stopped, err := driver.ResourceProcessStopped(ctx, instance)
			if err != nil {
				return err
			}
			if !stopped {
				return fmt.Errorf("legacy execution tree not stopped")
			}
			return checkDesired()
		}, func(link func() error) error {
			return r.commitLegacyArchive(checkDesired, link)
		})
		done <- result{digest, err}
	}}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return "", fmt.Errorf("reconciler closed")
	}
	select {
	case r.workerLocked(instance) <- item:
		r.mu.Unlock()
	default:
		r.mu.Unlock()
		return "", fmt.Errorf("legacy instance worker busy")
	}
	select {
	case res := <-done:
		return res.digest, res.err
	case <-ctx.Done():
		return "", ctx.Err()
	}
}
