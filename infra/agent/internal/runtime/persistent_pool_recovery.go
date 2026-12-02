package runtime

import (
	"context"
	"fmt"
	"runtime"

	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
)

func (m *PersistentPools) SupportsEmptyRecovery() bool {
	return runtime.GOOS == "linux" && m != nil && m.Pools != nil && m.Resources != nil
}

// ApplyEmptyRecovery only runs on authenticated platform commands. Ordinary prepare and
// signed resource admission remain responsible for process startup after commit.
func (m *PersistentPools) ApplyEmptyRecovery(ctx context.Context, in *nodev1.EmptySharedPoolRecoveryIntent) error {
	if !m.SupportsEmptyRecovery() || in == nil || in.SchemaVersion != 1 || !poolUUID.MatchString(in.RequestId) ||
		len(in.ProtoReflect().GetUnknown()) != 0 || in.Stop.GetAction() != "stop-pool" || len(in.Candidates) < 1 || len(in.Candidates) > 20 {
		return fmt.Errorf("invalid empty shared pool recovery")
	}
	pool := in.Stop.GetBinding().GetPhysicalInstanceId()
	candidates := make([]*nodev1.SharedDshBinding, 0, len(in.Candidates))
	for _, view := range in.Candidates {
		candidates = append(candidates, view.GetBinding())
	}
	if in.Commit {
		return m.Pools.commitVerifiedPoolRecovery(ctx, pool, in.RequestId, in.Stop.GetOperationId(), candidates)
	}
	if err := m.Pools.freezePoolRecoverySource(ctx, pool, in.RequestId, in.Stop); err != nil {
		return err
	}
	if err := m.Pools.sealFrozenEmptyPoolHistory(ctx, pool, in.RequestId, m.Resources); err != nil {
		return err
	}
	if err := m.Pools.stagePoolRecoveryCandidates(ctx, pool, in.RequestId, candidates); err != nil {
		return err
	}
	if err := m.Pools.prepareRecoveryWorkspaces(ctx, pool, in.RequestId); err != nil {
		return err
	}
	return m.Pools.verifyRecoveryCandidateViews(ctx, pool, in.RequestId, in.Candidates, m.Resources)
}
