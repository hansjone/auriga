package runtime

import (
	"context"
	"fmt"
	"os"
	"regexp"
	"sort"
	"strings"

	"github.com/hansjone/auriga/infra/agent/internal/observer"

	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
	"google.golang.org/protobuf/proto"
)

// PoolResourceVerifier bridges the existing signed unified-resource manager.
// Verify must recheck platform signatures/revocations, readonly active root and
// live leases. Cleanup removes that view; neither is a DSH/plugin callback.
type PoolResourceVerifier interface {
	Verify(context.Context, string, []*nodev1.SharedDshResourceView) error
	Cleanup(context.Context, string) error
}

var poolDigest = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

// CheckViews takes a fresh W snapshot, not a caller-owned session declaration.
// A missing placement or mismatched authorization set rejects admission.
// Only a verified resource expiry/revocation triggers the pool guardian. Empty platform views are legal; personal sources are not.
func CheckPoolViews(bindings []*nodev1.SharedDshBinding, views []*nodev1.SharedDshResourceView, now int64) error {
	if len(bindings) == 0 || len(bindings) > 20 || len(bindings) != len(views) {
		return fmt.Errorf("%w: incomplete pool resource snapshot", observer.ErrPoolSnapshotRejected)
	}
	seen := map[string]bool{}
	digest := ""
	content := map[string]string{}
	tenant, pool := bindings[0].GetTenantId(), bindings[0].GetPhysicalInstanceId()
	mode := bindings[0].GetMode()
	if mode == nodev1.DshInstanceMode_DSH_INSTANCE_MODE_DEDICATED && len(bindings) != 1 {
		return fmt.Errorf("%w: dedicated requires one placement", observer.ErrPoolSnapshotRejected)
	}
	for i, b := range bindings {
		if !validPoolBinding(b) || b.Mode != mode || b.TenantId != tenant || b.PhysicalInstanceId != pool || seen[b.MemberId] {
			return fmt.Errorf("%w: shared.binding_mismatch", observer.ErrPoolSnapshotRejected)
		}
		seen[b.MemberId] = true
		v := views[i]
		if v == nil || len(v.ProtoReflect().GetUnknown()) != 0 || v.SchemaVersion != 1 || !proto.Equal(v.Binding, b) || v.Source != "platform" || !poolUUID.MatchString(v.ViewId) || !poolDigest.MatchString(v.AuthorizationSetDigest) {
			return fmt.Errorf("%w: invalid platform resource view", observer.ErrPoolSnapshotRejected)
		}
		if digest == "" {
			digest = v.AuthorizationSetDigest
		}
		if digest != v.AuthorizationSetDigest {
			return fmt.Errorf("%w: authorization-mismatch", observer.ErrPoolSnapshotRejected)
		}
		resources := map[string]bool{}
		for _, r := range v.Resources {
			if r == nil || len(r.ProtoReflect().GetUnknown()) != 0 || !poolUUID.MatchString(r.ResourceId) || resources[r.ResourceId] || !poolUUID.MatchString(r.LeaseId) || !poolDigest.MatchString(r.Digest) || r.ExpiresAt < 0 || r.ExpiresAt > 9007199254740991 {
				return fmt.Errorf("%w: expired or invalid resource", observer.ErrPoolSnapshotRejected)
			}
			resources[r.ResourceId] = true
			if i == 0 {
				content[r.ResourceId] = r.Digest
			} else if content[r.ResourceId] != r.Digest {
				return fmt.Errorf("%w: resource set mismatch", observer.ErrPoolSnapshotRejected)
			}
		}
		// Each placement owns its lease ID and expiry. Equal authorization sets
		// must select identical content; every individual lease is checked below
		// and against its signed reference by PoolMaterializer.
		if i > 0 {
			a := views[0].Resources
			if len(a) != len(v.Resources) {
				return fmt.Errorf("%w: resource set mismatch", observer.ErrPoolSnapshotRejected)
			}
		}
	}
	for _, v := range views {
		for _, r := range v.Resources {
			if r.ExpiresAt <= now {
				return observer.ErrPoolResourceExpired
			}
		}
	}
	return nil
}

// PoolHistoryFence retires old execution handles while preserving owned history
// for read-only access. It must not delete sessions as a pool recovery shortcut.
type PoolHistoryFence interface {
	MakeHistoryReadOnly(context.Context, string, []*nodev1.SharedDshBinding) error
}

func (m *SharedPools) RecoverPool(ctx context.Context, pool string, v PoolResourceVerifier) error {
	return m.recoverPoolHistory(ctx, pool, "", v, nil)
}

// sealFrozenPoolHistory handles only the history phase of explicit recovery.
// The stopped pool remains contaminated and cannot start or admit tasks.
func (m *SharedPools) sealFrozenPoolHistory(ctx context.Context, pool, request string, v PoolResourceVerifier) error {
	if !poolUUID.MatchString(request) {
		return fmt.Errorf("invalid shared recovery request")
	}
	return m.recoverPoolHistory(ctx, pool, request, v, nil)
}

// sealFrozenEmptyPoolHistory uses the Linux XFS adapter only for an explicit
// recovery request. Wire callers must require platform proof that no active or
// retired sessions exist; the adapter independently verifies node storage.
func (m *SharedPools) sealFrozenEmptyPoolHistory(ctx context.Context, pool, request string, v PoolResourceVerifier) error {
	if !poolUUID.MatchString(request) {
		return fmt.Errorf("invalid shared recovery request")
	}
	return m.recoverPoolHistory(ctx, pool, request, v, emptyPoolHistoryFence{layout: m.Layout})
}

func (m *SharedPools) recoverPoolHistory(ctx context.Context, pool, request string, v PoolResourceVerifier, history PoolHistoryFence) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, _, e := m.load(pool)
	if e != nil {
		return e
	}
	if !s.Contaminated {
		if request != "" {
			return fmt.Errorf("shared recovery source is not stopped")
		}
		return nil
	}
	if poolStopPending(s) || m.stopping[pool] > 0 {
		return fmt.Errorf("pool stop still in progress")
	}
	if m.recovering[pool] {
		return fmt.Errorf("pool recovery already in progress")
	}
	for key := range m.inflight {
		if strings.HasPrefix(key, pool+"/") {
			return fmt.Errorf("pool operation still in progress")
		}
	}
	if history == nil {
		history, _ = m.Sessions.(PoolHistoryFence)
	}
	if history == nil || v == nil {
		return fmt.Errorf("pool history fence unavailable")
	}
	fence := s.Fence
	var bindings []*nodev1.SharedDshBinding
	for _, b := range s.Bindings {
		bindings = append(bindings, proto.Clone(b).(*nodev1.SharedDshBinding))
	}
	sort.Slice(bindings, func(i, j int) bool { return bindings[i].GetMemberId() < bindings[j].GetMemberId() })
	if request != "" {
		frozen := s.RecoverySource
		if frozen == nil || frozen.RequestID != request || !sameRecoverySource(poolRecoverySource{frozen.Fence, frozen.Bindings}, poolRecoverySource{fence, bindings}) {
			return fmt.Errorf("shared recovery source is not current")
		}
		if frozen.HistorySealed {
			return nil
		}
	} else if s.RecoverySource != nil {
		return fmt.Errorf("explicit shared recovery phase required")
	}
	if m.recovering == nil {
		m.recovering = map[string]bool{}
	}
	// Serialize cleanup for this pool without preventing a new guardian trip.
	// The final persisted fence check rejects that superseded recovery.
	m.recovering[pool] = true
	defer delete(m.recovering, pool)
	m.mu.Unlock()
	err := func() error {
		defer m.mu.Lock()
		if !m.stopped(ctx, pool) {
			return fmt.Errorf("shared.stop_unconfirmed")
		}
		if err := v.Cleanup(ctx, pool); err != nil {
			return err
		}
		if err := history.MakeHistoryReadOnly(ctx, pool, bindings); err != nil {
			return err
		}
		if !m.stopped(ctx, pool) {
			return fmt.Errorf("shared.stop_unconfirmed")
		}
		return ctx.Err()
	}()
	if err != nil {
		return err
	}
	s, p, e := m.load(pool)
	if e != nil {
		return e
	}
	if s.Fence != fence {
		return fmt.Errorf("pool recovery superseded")
	}
	// Even a successful read-only adapter cannot authorize execution under a
	// pre-recovery binding. Future preparation must install a newer epoch.
	if s.HistoryFence == nil {
		s.HistoryFence = map[string]*nodev1.SharedDshBinding{}
	}
	for _, b := range bindings {
		s.HistoryFence[b.MemberId] = b
	}
	if request != "" {
		if s.RecoverySource == nil || s.RecoverySource.RequestID != request {
			return fmt.Errorf("shared recovery request superseded")
		}
		s.RecoverySource.HistorySealed = true
	} else {
		s.Contaminated = false
		s.Active = map[string]string{}
	}
	return savePool(p, s)
}

// RevokeMember consumes K's existing switch/member-disabled revocation after
// W has confirmed member quiescence/archive. It is not a new wire action. An
// early revoke is retried by orchestration after cancellation; no pool stop.
func (m *SharedPools) RevokeMember(ctx context.Context, pool string, r *nodev1.SharedDshRevocation) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.recovering[pool] {
		return fmt.Errorf("pool recovery already in progress")
	}
	if r == nil || r.SchemaVersion != 1 || len(r.ProtoReflect().GetUnknown()) != 0 || !poolUUID.MatchString(r.TenantId) || !poolUUID.MatchString(r.MemberId) || !poolUUID.MatchString(r.PlacementId) || r.Epoch < 1 || r.Epoch > 9007199254740991 || r.Revision < 1 || r.Revision > 9007199254740991 || r.AuthGeneration < 1 || r.AuthGeneration > 9007199254740991 || r.RevokedAt < 0 || r.RevokedAt > 9007199254740991 || (r.Reason != "switch" && r.Reason != "member-disabled") {
		return fmt.Errorf("invalid member release revocation")
	}
	r = proto.Clone(r).(*nodev1.SharedDshRevocation)
	s, p, e := m.load(pool)
	if e != nil {
		return e
	}
	if s.Tenant != r.TenantId {
		return fmt.Errorf("shared.binding_mismatch")
	}
	if recoveryCandidatesPending(s) {
		return fmt.Errorf("shared recovery source is frozen")
	}
	if m.inflight[pool+"/"+r.MemberId] {
		return fmt.Errorf("member operation in progress")
	}
	duplicate := false
	if old := s.Released[r.MemberId]; old != nil {
		if proto.Equal(old, r) {
			duplicate = true
		}
		if !duplicate && (r.Epoch < old.Epoch || r.Revision <= old.Revision) {
			return fmt.Errorf("stale member release")
		}
	}
	if !duplicate {
		if s.Retiring[r.MemberId] != nil {
			return fmt.Errorf("prior member directory retirement pending")
		}
		if b := s.Bindings[r.MemberId]; b != nil {
			if b.PlacementId != r.PlacementId || r.Epoch <= b.Epoch || r.Revision <= b.Revision {
				return fmt.Errorf("stale member release")
			}
			if s.Active[r.MemberId] != "" && !proto.Equal(s.Quiesced[r.MemberId], b) {
				return fmt.Errorf("member cancellation unconfirmed")
			}
			workspace, err := m.Layout.Workspace(pool, b.TenantId, b.MemberId, b.Epoch)
			if err != nil {
				return err
			}
			entries, err := os.ReadDir(workspace)
			if err != nil && !os.IsNotExist(err) {
				return err
			}
			if len(entries) != 0 {
				return fmt.Errorf("member workspace not archived")
			}
			if s.Retiring == nil {
				s.Retiring = map[string]*nodev1.SharedDshBinding{}
			}
			s.Retiring[r.MemberId] = proto.Clone(b).(*nodev1.SharedDshBinding)
		}
		if s.Released == nil {
			s.Released = map[string]*nodev1.SharedDshRevocation{}
		}
		s.Released[r.MemberId] = proto.Clone(r).(*nodev1.SharedDshRevocation)
		delete(s.Bindings, r.MemberId)
		delete(s.Active, r.MemberId)
		delete(s.Quiesced, r.MemberId)
		if e = savePool(p, s); e != nil {
			return e
		}
	}
	retired := s.Retiring[r.MemberId]
	if retired == nil {
		return nil
	}
	key := pool + "/" + r.MemberId
	if m.inflight == nil {
		m.inflight = map[string]bool{}
	}
	m.inflight[key] = true
	m.mu.Unlock()
	err := m.Layout.RetireWorkspace(ctx, pool, retired.TenantId, retired.MemberId, retired.Epoch)
	m.mu.Lock()
	delete(m.inflight, key)
	if err != nil {
		return err
	}
	s, p, e = m.load(pool)
	if e != nil {
		return e
	}
	if proto.Equal(s.Retiring[r.MemberId], retired) {
		delete(s.Retiring, r.MemberId)
	}
	return savePool(p, s)
}

func historyFenceAllows(s *poolState, b *nodev1.SharedDshBinding) bool {
	old := s.HistoryFence[b.MemberId]
	return old == nil || (b.GetEpoch() > old.GetEpoch() && b.GetRevision() > old.GetRevision())
}

// taskBindingAvailable is shared by new task admission and ongoing capability checks.
// Caller must hold m.mu.
func (m *SharedPools) taskBindingAvailable(s *poolState, b *nodev1.SharedDshBinding) bool {
	pool := b.PhysicalInstanceId
	return historyFenceAllows(s, b) && !s.Contaminated && !recoveryCandidatesPending(s) && !poolStopPending(s) && m.stopping[pool] == 0 &&
		!m.recovering[pool] && s.DedicatedMaintenance == nil &&
		!m.inflight[pool+"/"+b.MemberId] && !memberOperationBlocked(s, b) &&
		!proto.Equal(s.Quiesced[b.MemberId], b) && proto.Equal(s.Bindings[b.MemberId], b)
}

// AdmitTask is an additional node-side budget gate. W remains the authority for
// 20 registrations, pool expansion and member validity. Persisted in-flight
// slots are not released on restart; stopped-tree/session cleanup is required.
func (m *SharedPools) AdmitTask(ctx context.Context, b *nodev1.SharedDshBinding, task string, used, total int64) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !validPoolBinding(b) || !poolUUID.MatchString(task) || total <= 0 || used < 0 || used >= total-total/5 {
		return fmt.Errorf("pool admission closed")
	}
	s, p, e := m.load(b.PhysicalInstanceId)
	if e != nil {
		return e
	}
	if s.Active == nil {
		s.Active = map[string]string{}
	}
	if !m.taskBindingAvailable(s, b) {
		return fmt.Errorf("pool binding unavailable")
	}
	if old := s.Active[b.MemberId]; old != "" {
		if old == task {
			return nil
		}
		return fmt.Errorf("member already active")
	}
	if len(s.Active) >= 4 {
		return fmt.Errorf("pool active capacity")
	}
	s.Active[b.MemberId] = task
	return savePool(p, s)
}
func (m *SharedPools) CompleteTask(b *nodev1.SharedDshBinding, task string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !validPoolBinding(b) {
		return fmt.Errorf("invalid binding")
	}
	s, p, e := m.load(b.PhysicalInstanceId)
	if e != nil {
		return e
	}
	if !proto.Equal(s.Bindings[b.MemberId], b) || s.Active[b.MemberId] != task {
		return fmt.Errorf("late task completion")
	}
	delete(s.Active, b.MemberId)
	return savePool(p, s)
}

func (m *SharedPools) AuthorizePoolStart(ctx context.Context, pool string, views []*nodev1.SharedDshResourceView, v PoolResourceVerifier) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, _, e := m.load(pool)
	if e != nil {
		return e
	}
	if s.Contaminated || recoveryCandidatesPending(s) || poolStopPending(s) || m.stopping[pool] > 0 || len(s.Bindings) == 0 || v == nil {
		return fmt.Errorf("pool cleanup unconfirmed")
	}
	for _, op := range s.Operations {
		opBinding := op.Binding
		if opBinding == nil && op.Receipt != nil {
			opBinding = op.Receipt.Binding
		}
		if opBinding != nil && !proto.Equal(s.Bindings[opBinding.MemberId], opBinding) {
			continue
		}
		if op.Pending {
			return fmt.Errorf("runtime operation pending")
		}
		if (op.Action == "prepare-empty" || op.Action == "archive-reset") && (op.Receipt == nil || op.Receipt.Outcome != "confirmed") {
			return fmt.Errorf("runtime operation unconfirmed")
		}
	}
	bindings := make([]*nodev1.SharedDshBinding, len(views))
	for i, view := range views {
		if view == nil || view.Binding == nil {
			return fmt.Errorf("missing view binding")
		}
		b := s.Bindings[view.Binding.MemberId]
		if !proto.Equal(b, view.Binding) {
			return fmt.Errorf("shared.binding_mismatch")
		}
		if !historyFenceAllows(s, b) {
			return fmt.Errorf("pool requires a new placement epoch after recovery")
		}
		bindings[i] = b
	}
	if len(bindings) != len(s.Bindings) {
		return fmt.Errorf("incomplete resource views")
	}
	if e = CheckPoolViews(bindings, views, m.now()); e != nil {
		return e
	}
	return v.Verify(ctx, pool, views)
}

func poolStopPending(s *poolState) bool {
	for _, impact := range s.Impacts {
		if impact.State == "stopping" {
			return true
		}
	}
	for _, op := range s.Operations {
		if op.Action == "stop-pool" && op.Pending {
			return true
		}
	}
	return false
}

func memberOperationBlocked(s *poolState, b *nodev1.SharedDshBinding) bool {
	for _, op := range s.Operations {
		binding := op.Binding
		if binding == nil && op.Receipt != nil {
			binding = op.Receipt.Binding
		}
		if proto.Equal(binding, b) && (op.Pending || ((op.Action == "prepare-empty" || op.Action == "archive-reset") && (op.Receipt == nil || op.Receipt.Outcome != "confirmed"))) {
			return true
		}
	}
	return false
}
