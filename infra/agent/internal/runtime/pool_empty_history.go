package runtime

import (
	"context"
	"fmt"

	"github.com/hansjone/auriga/infra/agent/internal/storage"
	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
)

// Empty history is a narrow proof, not a general migration or deletion adapter.
// The caller owns a freshly stopped execution tree and seals the node's history
// fence; the platform independently revokes and checks its session authority.
type emptyPoolHistoryFence struct{ layout *storage.PoolLayout }

func (v emptyPoolHistoryFence) MakeHistoryReadOnly(ctx context.Context, pool string, bindings []*nodev1.SharedDshBinding) error {
	if v.layout == nil || !poolUUID.MatchString(pool) || len(bindings) == 0 {
		return fmt.Errorf("empty history storage proof unavailable")
	}
	for _, b := range bindings {
		if !validPoolBinding(b) || b.GetPhysicalInstanceId() != pool || b.GetMode() != nodev1.DshInstanceMode_DSH_INSTANCE_MODE_SHARED {
			return fmt.Errorf("invalid empty history source binding")
		}
	}
	quota, ok := v.layout.Quota.(*storage.XFSProjectQuota)
	if !ok || quota == nil {
		return fmt.Errorf("empty history adapter requires configured XFS project quota")
	}
	members, err := v.layout.Path(pool, "members")
	if err != nil {
		return err
	}
	if err := verifyEmptyPoolHistory(ctx, quota.Mount, members); err != nil {
		return err
	}
	// Verify twice. No path is created, remounted, emptied or chmod'ed; the
	// stop/fence check in recovery also brackets the verifier and later commit.
	return verifyEmptyPoolHistory(ctx, quota.Mount, members)
}
