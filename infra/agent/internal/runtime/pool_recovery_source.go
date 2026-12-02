package runtime

import (
	"context"
	"fmt"
	"sort"
	"strings"

	"github.com/hansjone/auriga/infra/agent/internal/storage"

	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
	"google.golang.org/protobuf/proto"
)

type frozenPoolRecoverySource struct {
	Committed              bool                       `json:",omitempty"`
	CandidatesInstalled    bool                       `json:",omitempty"`
	CandidateViewsVerified bool                       `json:",omitempty"`
	WorkspacesPrepared     bool                       `json:",omitempty"`
	HistorySealed          bool                       `json:",omitempty"`
	Candidates             []*nodev1.SharedDshBinding `json:",omitempty"`
	RequestID              string
	StopID                 string
	Fence                  uint64
	Bindings               []*nodev1.SharedDshBinding
}

// freezePoolRecoverySource persists exact source evidence for a later recovery
// phase. It does not clear contamination, alter bindings, or permit startup.
func (m *SharedPools) freezePoolRecoverySource(ctx context.Context, pool, request string, receipt *nodev1.SharedDshRuntimeReceipt) error {
	if !poolUUID.MatchString(request) {
		return fmt.Errorf("invalid shared recovery request")
	}
	observed, err := m.inspectPoolRecoverySource(ctx, pool, receipt)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	s, path, err := m.load(pool)
	if err != nil {
		return err
	}
	current, err := m.recoverySourceLocked(s, pool, receipt)
	if err != nil {
		return err
	}
	if !sameRecoverySource(observed, current) {
		return fmt.Errorf("shared recovery source changed before freeze")
	}
	if prior := s.RecoverySource; prior != nil && prior.Fence == current.fence {
		if prior.RequestID != request || prior.StopID != receipt.GetOperationId() ||
			!sameRecoverySource(poolRecoverySource{prior.Fence, prior.Bindings}, current) {
			return fmt.Errorf("conflicting shared recovery source freeze")
		}
		return nil
	}
	s.RecoverySource = &frozenPoolRecoverySource{RequestID: request, StopID: receipt.GetOperationId(), Fence: current.fence, Bindings: current.bindings}
	return savePool(path, s)
}

func sameRecoverySource(a, b poolRecoverySource) bool {
	if a.fence != b.fence || len(a.bindings) != len(b.bindings) {
		return false
	}
	for i := range a.bindings {
		if !proto.Equal(a.bindings[i], b.bindings[i]) {
			return false
		}
	}
	return true
}

// stagePoolRecoveryCandidates records an exact replacement set after the history
// checkpoint. It does not create workspaces, install bindings or enable startup.
func (m *SharedPools) stagePoolRecoveryCandidates(ctx context.Context, pool, request string, candidates []*nodev1.SharedDshBinding) error {
	if !poolUUID.MatchString(pool) || !poolUUID.MatchString(request) {
		return fmt.Errorf("invalid shared recovery candidate request")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	s, path, err := m.load(pool)
	if err != nil {
		return err
	}
	frozen := s.RecoverySource
	if !s.Contaminated || frozen == nil || !frozen.HistorySealed || frozen.RequestID != request ||
		frozen.Fence != s.Fence || poolStopPending(s) || m.stopping[pool] > 0 || m.recovering[pool] ||
		len(candidates) == 0 || len(candidates) != len(frozen.Bindings) || len(s.Bindings) != len(frozen.Bindings) {
		return fmt.Errorf("shared recovery candidate source is not current")
	}
	byMember := make(map[string]*nodev1.SharedDshBinding, len(candidates))
	for _, candidate := range candidates {
		if !validPoolBinding(candidate) || candidate.GetMode() != nodev1.DshInstanceMode_DSH_INSTANCE_MODE_SHARED ||
			byMember[candidate.GetMemberId()] != nil {
			return fmt.Errorf("invalid shared recovery candidate")
		}
		byMember[candidate.GetMemberId()] = candidate
	}
	ordered := make([]*nodev1.SharedDshBinding, 0, len(candidates))
	for _, old := range frozen.Bindings {
		if !validPoolBinding(old) || !proto.Equal(s.Bindings[old.GetMemberId()], old) {
			return fmt.Errorf("frozen member binding changed")
		}
		next := byMember[old.GetMemberId()]
		if next == nil || next.GetTenantId() != old.GetTenantId() || next.GetPhysicalInstanceId() != pool ||
			next.GetPlacementId() != old.GetPlacementId() || next.GetEpoch() <= old.GetEpoch() ||
			next.GetRevision() <= old.GetRevision() || !historyFenceAllows(s, next) {
			return fmt.Errorf("shared recovery candidate requires a strictly newer binding")
		}
		ordered = append(ordered, proto.Clone(next).(*nodev1.SharedDshBinding))
	}
	if len(frozen.Candidates) != 0 {
		if !sameRecoverySource(poolRecoverySource{s.Fence, frozen.Candidates}, poolRecoverySource{s.Fence, ordered}) {
			return fmt.Errorf("conflicting shared recovery candidate set")
		}
		return nil
	}
	frozen.Candidates = ordered
	return savePool(path, s)
}

// prepareRecoveryWorkspaces prepares only new epoch directories. Partial work
// can be retried; existing nonempty workspaces are never emptied or reused.
func (m *SharedPools) prepareRecoveryWorkspaces(ctx context.Context, pool, request string) error {
	if !poolUUID.MatchString(pool) || !poolUUID.MatchString(request) {
		return fmt.Errorf("invalid recovery workspace request")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	s, _, err := m.load(pool)
	if err != nil {
		return err
	}
	frozen := s.RecoverySource
	if !s.Contaminated || frozen == nil || frozen.RequestID != request || frozen.Fence != s.Fence ||
		!frozen.HistorySealed || len(frozen.Candidates) == 0 || len(s.Bindings) != len(frozen.Bindings) ||
		poolStopPending(s) || m.stopping[pool] > 0 || m.recovering[pool] {
		return fmt.Errorf("recovery workspaces are not current")
	}
	for key := range m.inflight {
		if strings.HasPrefix(key, pool+"/") {
			return fmt.Errorf("pool command in flight")
		}
	}
	if len(frozen.Candidates) != len(frozen.Bindings) {
		return fmt.Errorf("inconsistent recovery member sets")
	}
	candidates := make([]*nodev1.SharedDshBinding, 0, len(frozen.Candidates))
	for i, b := range frozen.Candidates {
		old := frozen.Bindings[i]
		if !validPoolBinding(old) || !validPoolBinding(b) || !proto.Equal(s.Bindings[old.GetMemberId()], old) ||
			!sameOperationIdentity(old, b) || b.GetPhysicalInstanceId() != pool || b.GetEpoch() <= old.GetEpoch() ||
			b.GetRevision() <= old.GetRevision() || !historyFenceAllows(s, b) {
			return fmt.Errorf("recovery member set changed")
		}
		candidates = append(candidates, proto.Clone(b).(*nodev1.SharedDshBinding))
	}
	if m.recovering == nil {
		m.recovering = map[string]bool{}
	}
	m.recovering[pool] = true
	defer delete(m.recovering, pool)
	m.mu.Unlock()
	err = func() error {
		defer m.mu.Lock()
		if err := ctx.Err(); err != nil {
			return err
		}
		if !m.stopped(ctx, pool) {
			return fmt.Errorf("shared.stop_unconfirmed")
		}
		for _, b := range candidates {
			if err := ctx.Err(); err != nil {
				return err
			}
			path, err := m.Layout.Workspace(pool, b.GetTenantId(), b.GetMemberId(), b.GetEpoch())
			if err != nil {
				return err
			}
			if err = storage.CheckNoSymlink(m.Layout.Root, path); err != nil {
				return err
			}
			if _, err = m.Layout.Prepare(ctx, pool, b.GetTenantId(), b.GetMemberId(), b.GetEpoch()); err != nil {
				return err
			}
		}
		if !m.stopped(ctx, pool) {
			return fmt.Errorf("shared.stop_unconfirmed")
		}
		return ctx.Err()
	}()
	if err != nil {
		return err
	}
	s, path, err := m.load(pool)
	if err != nil {
		return err
	}
	current := s.RecoverySource
	if !s.Contaminated || current == nil || current.RequestID != request || !current.HistorySealed ||
		s.Fence != frozen.Fence || current.Fence != frozen.Fence ||
		!sameRecoverySource(poolRecoverySource{frozen.Fence, candidates}, poolRecoverySource{current.Fence, current.Candidates}) {
		return fmt.Errorf("recovery workspace preparation superseded")
	}
	current.WorkspacesPrepared = true
	return savePool(path, s)
}

// verifyRecoveryCandidateViews records validation for the exact staged set. A
// later startup must still revalidate leases and signatures; this is not a grant.
func (m *SharedPools) verifyRecoveryCandidateViews(ctx context.Context, pool, request string, views []*nodev1.SharedDshResourceView, verifier PoolResourceVerifier) error {
	if !poolUUID.MatchString(pool) || !poolUUID.MatchString(request) || verifier == nil {
		return fmt.Errorf("invalid candidate verification request")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	s, _, err := m.load(pool)
	if err != nil {
		return err
	}
	f := s.RecoverySource
	if f == nil || !s.Contaminated || !f.HistorySealed || !f.WorkspacesPrepared || f.RequestID != request ||
		f.Fence != s.Fence || poolStopPending(s) || m.stopping[pool] > 0 || m.recovering[pool] {
		return fmt.Errorf("candidate workspaces are not current")
	}
	byMember := map[string]*nodev1.SharedDshResourceView{}
	for _, view := range views {
		member := view.GetBinding().GetMemberId()
		if member == "" || byMember[member] != nil {
			return fmt.Errorf("invalid candidate snapshot member")
		}
		byMember[member] = view
	}
	if len(views) != len(f.Candidates) {
		return fmt.Errorf("incomplete candidate view set")
	}
	ordered := make([]*nodev1.SharedDshResourceView, 0, len(views))
	for _, b := range f.Candidates {
		view := byMember[b.GetMemberId()]
		if view == nil {
			return fmt.Errorf("missing candidate view")
		}
		ordered = append(ordered, proto.Clone(view).(*nodev1.SharedDshResourceView))
	}
	if err := CheckPoolViews(f.Candidates, ordered, m.now()); err != nil {
		return err
	}
	if m.recovering == nil {
		m.recovering = map[string]bool{}
	}
	m.recovering[pool] = true
	defer delete(m.recovering, pool)
	m.mu.Unlock()
	err = func() error {
		defer m.mu.Lock()
		if err := ctx.Err(); err != nil {
			return err
		}
		if !m.stopped(ctx, pool) {
			return fmt.Errorf("shared.stop_unconfirmed")
		}
		// Pass private copies; a verifier cannot change the bytes checked below.
		copies := make([]*nodev1.SharedDshResourceView, 0, len(ordered))
		for _, view := range ordered {
			copies = append(copies, proto.Clone(view).(*nodev1.SharedDshResourceView))
		}
		if err := verifier.Verify(ctx, pool, copies); err != nil {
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
	s, path, err := m.load(pool)
	if err != nil {
		return err
	}
	current := s.RecoverySource
	if current == nil || !s.Contaminated || !current.WorkspacesPrepared || !current.HistorySealed || current.RequestID != request ||
		current.Fence != s.Fence || s.Fence != f.Fence || !sameRecoverySource(poolRecoverySource{f.Fence, f.Candidates}, poolRecoverySource{current.Fence, current.Candidates}) {
		return fmt.Errorf("candidate verification superseded")
	}
	if err := CheckPoolViews(current.Candidates, ordered, m.now()); err != nil {
		return err
	}
	current.CandidateViewsVerified = true
	return savePool(path, s)
}

// commitVerifiedPoolRecovery is the node's final checkpoint for a commit already
// authorized by the platform. The caller must bind that authority to the same
// pool, request, stop and full candidate set. This does not start a process or
// publish an endpoint. Only exact prepare-empty commands remain admissible until
// every candidate has its own durable preparation receipt.
func (m *SharedPools) commitVerifiedPoolRecovery(ctx context.Context, pool, request, stopID string, candidates []*nodev1.SharedDshBinding) error {
	if !poolUUID.MatchString(pool) || !poolUUID.MatchString(request) || !poolUUID.MatchString(stopID) || len(candidates) == 0 {
		return fmt.Errorf("invalid shared recovery commit")
	}
	ordered := make([]*nodev1.SharedDshBinding, 0, len(candidates))
	for _, candidate := range candidates {
		if !validPoolBinding(candidate) || candidate.GetPhysicalInstanceId() != pool {
			return fmt.Errorf("invalid shared recovery commit binding")
		}
		ordered = append(ordered, proto.Clone(candidate).(*nodev1.SharedDshBinding))
	}
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].GetMemberId() < ordered[j].GetMemberId() })
	m.mu.Lock()
	defer m.mu.Unlock()
	check := func() (*poolState, string, error) {
		if err := ctx.Err(); err != nil {
			return nil, "", err
		}
		s, path, err := m.load(pool)
		if err != nil {
			return nil, "", err
		}
		f := s.RecoverySource
		if f == nil || f.RequestID != request || f.StopID != stopID ||
			!f.CandidateViewsVerified || !f.HistorySealed || !f.WorkspacesPrepared ||
			!sameRecoverySource(poolRecoverySource{f.Fence, f.Candidates}, poolRecoverySource{s.Fence, ordered}) {
			return nil, "", fmt.Errorf("shared recovery commit is not current")
		}
		if f.Committed {
			return s, path, nil
		}
		op := s.Operations[stopID+"/stop-pool"]
		if !s.Contaminated || s.Fence == 0 || op == nil || op.Pending || op.StopFence != f.Fence ||
			op.Receipt.GetOutcome() != "confirmed" || !op.Receipt.GetExecutionTreeStopped() ||
			poolStopPending(s) || m.stopping[pool] > 0 || len(s.Bindings) != len(ordered) || len(f.Bindings) != len(ordered) {
			return nil, "", fmt.Errorf("shared recovery stop proof is not current")
		}
		for i, b := range ordered {
			old := f.Bindings[i]
			if !sameOperationIdentity(old, b) || !proto.Equal(s.Bindings[b.GetMemberId()], old) ||
				!proto.Equal(s.HistoryFence[b.GetMemberId()], old) || !historyFenceAllows(s, b) {
				return nil, "", fmt.Errorf("shared recovery history fence is not current")
			}
		}
		return s, path, nil
	}
	s, _, err := check()
	if err != nil || s.RecoverySource.Committed {
		return err
	}
	if m.recovering[pool] {
		return fmt.Errorf("pool recovery already in progress")
	}
	for key := range m.inflight {
		if strings.HasPrefix(key, pool+"/") {
			return fmt.Errorf("pool command in flight")
		}
	}
	if m.recovering == nil {
		m.recovering = map[string]bool{}
	}
	m.recovering[pool] = true
	defer delete(m.recovering, pool)
	m.mu.Unlock()
	stopped := func() bool {
		defer m.mu.Lock()
		return m.stopped(ctx, pool)
	}()
	if !stopped {
		return fmt.Errorf("shared.stop_unconfirmed")
	}
	s, path, err := check()
	if err != nil {
		return err
	}
	// Keep history fences and the commit identity for idempotent wire retries.
	s.RecoverySource.Committed = true
	s.Active = map[string]string{}
	s.Contaminated = false
	return savePool(path, s)
}

func (m *SharedPools) currentCommittedRecovery(pool string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, _, err := m.load(pool)
	if err != nil {
		return "", err
	}
	f := s.RecoverySource
	if f == nil || f.Fence != s.Fence || !f.Committed || !f.CandidatesInstalled || s.Contaminated || poolStopPending(s) || m.stopping[pool] > 0 {
		return "", nil
	}
	return f.RequestID, nil
}

func (f *frozenPoolRecoverySource) acceptsPreparation(in *nodev1.SharedDshRuntimeIntent) bool {
	if !f.Committed || !ValidInitialPoolIntent(in) {
		return false
	}
	for _, candidate := range f.Candidates {
		if proto.Equal(candidate, in.Binding) {
			return true
		}
	}
	return false
}

func recoveryCandidatesPending(s *poolState) bool {
	f := s.RecoverySource
	return f != nil && f.Fence == s.Fence && (!f.Committed || !f.CandidatesInstalled)
}

func noteRecoveryPreparation(s *poolState) {
	f := s.RecoverySource
	if f == nil || !f.Committed || f.CandidatesInstalled || f.Fence != s.Fence || len(f.Candidates) != len(s.Bindings) {
		return
	}
	for _, b := range f.Candidates {
		op := s.Operations[b.GetPlacementId()+"/prepare-empty"]
		if !proto.Equal(s.Bindings[b.GetMemberId()], b) || op == nil || op.Pending ||
			!proto.Equal(op.Binding, b) || op.Receipt.GetOutcome() != "confirmed" || !op.Receipt.GetWorkspaceEmpty() {
			return
		}
	}
	f.CandidatesInstalled = true
}

// poolRecoverySource is node evidence, not authority to recover, start or publish.
type poolRecoverySource struct {
	fence    uint64
	bindings []*nodev1.SharedDshBinding
}

// inspectPoolRecoverySource freezes the exact node binding set against a current
// stop receipt. Older ledgers without StopFence are not upgraded by inference;
// recovery of those pools requires a fresh trusted stop operation.
func (m *SharedPools) inspectPoolRecoverySource(ctx context.Context, pool string, receipt *nodev1.SharedDshRuntimeReceipt) (poolRecoverySource, error) {
	if receipt.GetAction() != "stop-pool" || receipt.GetOutcome() != "confirmed" || !receipt.GetExecutionTreeStopped() || !poolUUID.MatchString(pool) || !poolUUID.MatchString(receipt.GetOperationId()) || receipt.GetBinding().GetPhysicalInstanceId() != pool {
		return poolRecoverySource{}, fmt.Errorf("invalid shared recovery stop evidence")
	}
	// Check the real execution tree outside the state lock, then recheck the
	// journal to ensure the result did not race a newer guardian fence.
	before, err := m.recoverySourceFromLedger(pool, receipt)
	if err != nil {
		return poolRecoverySource{}, err
	}
	if !m.stopped(ctx, pool) {
		return poolRecoverySource{}, fmt.Errorf("shared.stop_unconfirmed")
	}
	if err := ctx.Err(); err != nil {
		return poolRecoverySource{}, err
	}
	after, err := m.recoverySourceFromLedger(pool, receipt)
	if err != nil {
		return poolRecoverySource{}, err
	}
	if !sameRecoverySource(before, after) {
		return poolRecoverySource{}, fmt.Errorf("shared recovery source changed")
	}
	return after, nil
}

func (m *SharedPools) recoverySourceFromLedger(pool string, receipt *nodev1.SharedDshRuntimeReceipt) (poolRecoverySource, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, _, err := m.load(pool)
	if err != nil {
		return poolRecoverySource{}, err
	}
	return m.recoverySourceLocked(s, pool, receipt)
}

func (m *SharedPools) recoverySourceLocked(s *poolState, pool string, receipt *nodev1.SharedDshRuntimeReceipt) (poolRecoverySource, error) {
	op := s.Operations[receipt.GetOperationId()+"/stop-pool"]
	if !s.Contaminated || op == nil || op.Pending || op.StopFence == 0 || op.StopFence != s.Fence || !proto.Equal(op.Receipt, receipt) || poolStopPending(s) || m.stopping[pool] > 0 || m.recovering[pool] || len(s.Bindings) == 0 {
		return poolRecoverySource{}, fmt.Errorf("shared recovery stop fence unavailable")
	}
	for key := range m.inflight {
		if len(key) > len(pool) && key[:len(pool)+1] == pool+"/" {
			return poolRecoverySource{}, fmt.Errorf("shared recovery member operation still in flight")
		}
	}
	result := poolRecoverySource{fence: s.Fence}
	for _, b := range s.Bindings {
		if !validPoolBinding(b) || b.GetTenantId() != receipt.GetBinding().GetTenantId() || b.GetPhysicalInstanceId() != pool || b.GetMode() != nodev1.DshInstanceMode_DSH_INSTANCE_MODE_SHARED {
			return poolRecoverySource{}, fmt.Errorf("invalid shared recovery member binding")
		}
		result.bindings = append(result.bindings, proto.Clone(b).(*nodev1.SharedDshBinding))
	}
	sort.Slice(result.bindings, func(i, j int) bool { return result.bindings[i].MemberId < result.bindings[j].MemberId })
	return result, nil
}
