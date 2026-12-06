package runtime

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/hansjone/auriga/infra/agent/internal/storage"
	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
	"google.golang.org/protobuf/proto"
)

// PoolSupervisor lives outside the DSH host. Stopped must confirm the entire
// execution tree, not merely an HTTP health failure or a cooperative ACK.
type PoolSupervisor interface {
	Stop(context.Context, string, time.Duration) error
	ResourceProcessStopped(context.Context, string) (bool, error)
}
type PoolSessions interface {
	Cancel(context.Context, *nodev1.SharedDshBinding) error
	Discard(context.Context, *nodev1.SharedDshBinding) error
}
type poolOperation struct {
	Fingerprint string
	Binding     *nodev1.SharedDshBinding
	Action      string
	Receipt     *nodev1.SharedDshRuntimeReceipt
	Expires     int64
	Pending     bool
	StopFence   uint64 `json:",omitempty"`
}
type poolState struct {
	Tenant               string
	Bindings             map[string]*nodev1.SharedDshBinding
	Operations           map[string]*poolOperation
	Active               map[string]string
	Impacts              map[string]*nodev1.SharedDshGuardianImpact
	Contaminated         bool
	HistoryFence         map[string]*nodev1.SharedDshBinding `json:",omitempty"`
	Fence                uint64
	RecoverySource       *frozenPoolRecoverySource `json:",omitempty"`
	Quiesced             map[string]*nodev1.SharedDshBinding
	Released             map[string]*nodev1.SharedDshRevocation
	Retiring             map[string]*nodev1.SharedDshBinding
	DedicatedMaintenance *nodev1.SharedDshBinding
}

// SharedPools durably serializes state, with member execution outside the lock.
// One instance must own a
// PoolLayout (the agent's existing exclusive node data lock is required).
// NodeControl dispatch/outbound delivery is deliberately owned by the W wiring.
type SharedPools struct {
	Layout     *storage.PoolLayout
	Supervisor PoolSupervisor
	Sessions   PoolSessions
	Now        func() time.Time
	mu         sync.Mutex
	inflight   map[string]bool
	stopping   map[string]int
	recovering map[string]bool
}

// Bindings reads the node-owned ledger for complete resource admission snapshots.
func (m *SharedPools) Bindings(pool string) ([]*nodev1.SharedDshBinding, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, _, err := m.load(pool)
	if err != nil {
		return nil, err
	}
	var bindings []*nodev1.SharedDshBinding
	for _, b := range s.Bindings {
		bindings = append(bindings, proto.Clone(b).(*nodev1.SharedDshBinding))
	}
	sort.Slice(bindings, func(i, j int) bool { return bindings[i].MemberId < bindings[j].MemberId })
	return bindings, nil
}

func (m *SharedPools) now() int64 {
	if m.Now != nil {
		return m.Now().Unix()
	}
	return time.Now().Unix()
}
func (m *SharedPools) load(pool string) (*poolState, string, error) {
	if m.Layout == nil || !filepath.IsAbs(m.Layout.Root) {
		return nil, "", fmt.Errorf("absolute node-owned pool layout required")
	}
	p, e := m.Layout.Path(pool, "control", "runtime-state")
	if e != nil {
		return nil, "", e
	}
	s := &poolState{Bindings: map[string]*nodev1.SharedDshBinding{}, Operations: map[string]*poolOperation{}}
	raw, e := os.ReadFile(p)
	if os.IsNotExist(e) {
		return s, p, nil
	}
	if e != nil {
		return nil, "", e
	}
	if e = json.Unmarshal(raw, s); e != nil {
		return nil, "", e
	}
	if s.Bindings == nil || s.Operations == nil {
		return nil, "", fmt.Errorf("corrupt pool state")
	}
	// Older ledgers used operation ID alone, although W reuses that ID for
	// successive actions. Preserve existing receipts while adding action scope.
	for key, operation := range s.Operations {
		if poolUUID.MatchString(key) {
			next := key + "/" + operation.Action
			if s.Operations[next] != nil {
				return nil, "", fmt.Errorf("conflicting operation ledger")
			}
			s.Operations[next] = operation
			delete(s.Operations, key)
		}
	}
	if s.Quiesced == nil {
		s.Quiesced = map[string]*nodev1.SharedDshBinding{}
	}
	if s.Released == nil {
		s.Released = map[string]*nodev1.SharedDshRevocation{}
	}
	if s.Active == nil {
		s.Active = map[string]string{}
	}
	if s.Impacts == nil {
		s.Impacts = map[string]*nodev1.SharedDshGuardianImpact{}
	}
	return s, p, nil
}
func savePool(p string, s *poolState) error {
	raw, e := json.Marshal(s)
	if e != nil {
		return e
	}
	if e = os.MkdirAll(filepath.Dir(p), 0700); e != nil {
		return e
	}
	f, e := os.CreateTemp(filepath.Dir(p), ".runtime-*")
	if e != nil {
		return e
	}
	defer func() { _ = os.Remove(f.Name()) }()
	if e = f.Chmod(0600); e == nil {
		_, e = f.Write(raw)
	}
	if e == nil {
		e = f.Sync()
	}
	ce := f.Close()
	if e != nil {
		return e
	}
	if ce != nil {
		return ce
	}
	return poolReplace(f.Name(), p)
}

var poolUUID = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func validPoolBinding(b *nodev1.SharedDshBinding) bool {
	return b != nil && len(b.ProtoReflect().GetUnknown()) == 0 && (b.Mode == nodev1.DshInstanceMode_DSH_INSTANCE_MODE_SHARED || b.Mode == nodev1.DshInstanceMode_DSH_INSTANCE_MODE_DEDICATED) && b.Epoch > 0 && b.Epoch <= 9007199254740991 && b.Revision > 0 && b.Revision <= 9007199254740991 && poolUUID.MatchString(b.TenantId) && poolUUID.MatchString(b.MemberId) && poolUUID.MatchString(b.PlacementId) && poolUUID.MatchString(b.PhysicalInstanceId)
}

func sameOperationIdentity(prev, next *nodev1.SharedDshBinding) bool {
	return prev != nil && next != nil &&
		prev.TenantId == next.TenantId &&
		prev.MemberId == next.MemberId &&
		prev.PlacementId == next.PlacementId &&
		prev.PhysicalInstanceId == next.PhysicalInstanceId &&
		prev.Mode == next.Mode
}

func newerOperationGeneration(prev, next *nodev1.SharedDshBinding) bool {
	if prev == nil || next == nil {
		return false
	}
	if next.Epoch < prev.Epoch {
		return false
	}
	return next.Revision > prev.Revision
}

// ValidInitialPoolIntent performs only pure wire validation on the Recv loop.
func ValidInitialPoolIntent(in *nodev1.SharedDshRuntimeIntent) bool {
	return in != nil && len(in.ProtoReflect().GetUnknown()) == 0 && in.SchemaVersion == 1 && validPoolBinding(in.Binding) && poolUUID.MatchString(in.OperationId) && in.Action == "prepare-empty" && in.OperationId == in.Binding.PlacementId && in.CancelWaitSeconds == 30 && in.ArchiveRetentionSeconds == 2592000 && in.WorkspacePolicy == "empty" && in.SessionPolicy == "discard"
}

func ValidPoolControlIntent(in *nodev1.SharedDshRuntimeIntent) bool {
	if in == nil || in.Binding == nil || !poolUUID.MatchString(in.OperationId) {
		return false
	}
	if in.Action == "prepare-empty" {
		return ValidInitialPoolIntent(in)
	}
	if in.Action != "stop-pool" {
		return false
	}
	copy := proto.Clone(in).(*nodev1.SharedDshRuntimeIntent)
	copy.Action, copy.OperationId = "prepare-empty", copy.Binding.PlacementId
	return ValidInitialPoolIntent(copy)
}
func (m *SharedPools) stopped(ctx context.Context, pool string) bool {
	if m.Supervisor == nil {
		return false
	}
	ok, e := m.Supervisor.ResourceProcessStopped(ctx, pool)
	return e == nil && ok
}
func (m *SharedPools) stop(ctx context.Context, pool string) bool {
	if m.Supervisor == nil {
		return false
	}
	// Always inspect after an error: a timed out Engine response may have stopped it.
	_ = m.Supervisor.Stop(ctx, pool, 0)
	return m.stopped(ctx, pool)
}

func (m *SharedPools) Apply(ctx context.Context, in *nodev1.SharedDshRuntimeIntent) (*nodev1.SharedDshRuntimeReceipt, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.Layout == nil || in == nil || len(in.ProtoReflect().GetUnknown()) != 0 || !poolUUID.MatchString(in.OperationId) || in.SchemaVersion != 1 || !validPoolBinding(in.Binding) || in.CancelWaitSeconds != 30 || in.ArchiveRetentionSeconds != 2592000 || in.WorkspacePolicy != "empty" || in.SessionPolicy != "discard" {
		return nil, fmt.Errorf("common.validation_failed")
	}
	in = proto.Clone(in).(*nodev1.SharedDshRuntimeIntent)
	b := in.Binding
	switch in.Action {
	case "prepare-empty", "archive-reset", "stop-pool", "discard-sessions", "cooperative-cancel":
	default:
		return nil, fmt.Errorf("unknown action")
	}
	if m.recovering[b.PhysicalInstanceId] && in.Action != "stop-pool" {
		return nil, fmt.Errorf("pool recovery already in progress")
	}
	s, p, e := m.load(b.PhysicalInstanceId)
	if e != nil {
		return nil, e
	}
	if s.Tenant != "" && s.Tenant != b.TenantId {
		return nil, fmt.Errorf("shared.binding_mismatch")
	}
	if rev := s.Released[b.MemberId]; rev != nil && (b.Epoch < rev.Epoch || b.Revision < rev.Revision) {
		return nil, fmt.Errorf("released binding")
	}
	if recoveryCandidatesPending(s) && in.Action != "stop-pool" && !s.RecoverySource.acceptsPreparation(in) {
		return nil, fmt.Errorf("shared recovery source is frozen")
	}
	// Still allow stopping an exact current binding. A retired binding must
	// neither register itself again nor replay work against historical data.
	if !historyFenceAllows(s, b) && (in.Action != "stop-pool" || !proto.Equal(s.Bindings[b.MemberId], b)) {
		return nil, fmt.Errorf("runtime intent belongs to retired placement epoch")
	}
	key := b.PhysicalInstanceId + "/" + b.MemberId
	if m.inflight[key] {
		return nil, fmt.Errorf("member operation in progress")
	}
	wire, _ := proto.MarshalOptions{Deterministic: true}.Marshal(in)
	sum := sha256.Sum256(wire)
	fingerprint := hex.EncodeToString(sum[:])
	operationKey := in.OperationId + "/" + in.Action
	supersedeOp := false
	if op := s.Operations[operationKey]; op != nil {
		if op.Fingerprint != fingerprint {
			if in.Action != "prepare-empty" || in.OperationId != b.PlacementId || !sameOperationIdentity(op.Binding, b) || !newerOperationGeneration(op.Binding, b) {
				return nil, fmt.Errorf("operation fingerprint conflict")
			}
			supersedeOp = true
		} else if op.Receipt != nil && op.Receipt.Outcome == "confirmed" {
			return proto.Clone(op.Receipt).(*nodev1.SharedDshRuntimeReceipt), nil
		}
	}
	prior := s.Bindings[b.MemberId]
	quiet := s.Active[b.MemberId] == "" || proto.Equal(s.Quiesced[b.MemberId], prior)
	if !quiet && ValidInitialPoolIntent(in) &&
		b.Mode == nodev1.DshInstanceMode_DSH_INSTANCE_MODE_DEDICATED &&
		len(s.Bindings) == 1 && sameOperationIdentity(prior, b) &&
		b.Epoch > prior.Epoch && b.Revision > prior.Revision &&
		m.stopping[b.PhysicalInstanceId] == 0 && !poolStopPending(s) &&
		s.hasCurrentStoppedTree(prior) {
		// The fenced, fully stopped lifetime cannot complete its ordinary task.
		// Retire the old slot in the same write that installs the new binding.
		delete(s.Active, b.MemberId)
		quiet = true
	}
	if prior != nil && !proto.Equal(prior, b) {
		if prior.PlacementId != b.PlacementId || prior.Epoch > b.Epoch || prior.Revision >= b.Revision || !quiet {
			return nil, fmt.Errorf("stale or conflicting binding")
		}
		delete(s.Quiesced, b.MemberId)
	}
	if prior == nil && len(s.Bindings) >= 20 {
		return nil, fmt.Errorf("pool registration capacity")
	}
	if (in.Action == "discard-sessions" || in.Action == "archive-reset") && !quiet {
		return nil, fmt.Errorf("member cancellation unconfirmed")
	}
	s.Tenant = b.TenantId
	s.Bindings[b.MemberId] = proto.Clone(b).(*nodev1.SharedDshBinding)
	op := s.Operations[operationKey]
	if op == nil || supersedeOp {
		op = &poolOperation{Fingerprint: fingerprint, Action: in.Action, Binding: proto.Clone(b).(*nodev1.SharedDshBinding)}
		s.Operations[operationKey] = op
	}
	op.Pending = true
	if in.Action == "archive-reset" && op.Expires == 0 {
		op.Expires = m.now() + 2592000
	}
	if in.Action == "stop-pool" {
		s.Contaminated = true
		s.Fence++
	}
	fence, expires := s.Fence, op.Expires
	if e = savePool(p, s); e != nil {
		return nil, e
	}
	if m.inflight == nil {
		m.inflight = map[string]bool{}
	}
	m.inflight[key] = true
	// Host calls, quota commands, the 30-second wait and Engine Stop never hold
	// the state mutex. Guardian Trip can preempt them; Fence rejects late ACKs.
	m.mu.Unlock()
	r := m.executeIntent(ctx, in, expires)
	m.mu.Lock()
	delete(m.inflight, key)
	s, p, e = m.load(b.PhysicalInstanceId)
	if e != nil {
		return nil, e
	}
	op = s.Operations[operationKey]
	if op == nil || op.Fingerprint != fingerprint {
		return nil, fmt.Errorf("operation superseded")
	}
	current := proto.Equal(s.Bindings[b.MemberId], b) && s.Fence == fence
	if !current {
		r.Outcome = "unconfirmed"
	}
	if current && r.Outcome == "confirmed" && in.Action == "cooperative-cancel" {
		if s.Quiesced == nil {
			s.Quiesced = map[string]*nodev1.SharedDshBinding{}
		}
		s.Quiesced[b.MemberId] = b
		delete(s.Active, b.MemberId)
	}
	op.Pending = false
	op.Receipt = r
	if current && in.Action == "stop-pool" && r.Outcome == "confirmed" && r.ExecutionTreeStopped {
		op.StopFence = fence
	}
	if current && in.Action == "prepare-empty" && r.Outcome == "confirmed" {
		noteRecoveryPreparation(s)
	}
	if e = savePool(p, s); e != nil {
		return nil, e
	}
	return proto.Clone(r).(*nodev1.SharedDshRuntimeReceipt), nil
}

func (s *poolState) hasCurrentStoppedTree(binding *nodev1.SharedDshBinding) bool {
	if !s.Contaminated || s.Fence == 0 {
		return false
	}
	for _, op := range s.Operations {
		if op.Action == "stop-pool" && !op.Pending && op.StopFence == s.Fence &&
			proto.Equal(op.Binding, binding) && op.Receipt.GetOutcome() == "confirmed" &&
			op.Receipt.GetExecutionTreeStopped() {
			return true
		}
	}
	return false
}

func (m *SharedPools) executeIntent(ctx context.Context, in *nodev1.SharedDshRuntimeIntent, expires int64) *nodev1.SharedDshRuntimeReceipt {
	b := in.Binding
	r := &nodev1.SharedDshRuntimeReceipt{SchemaVersion: 1, OperationId: in.OperationId, Binding: b, ReceiptId: in.OperationId, Action: in.Action, Outcome: "unconfirmed", ObservedAt: m.now()}
	switch in.Action {
	case "stop-pool":
		r.ExecutionTreeStopped = m.stop(ctx, b.PhysicalInstanceId)
		if r.ExecutionTreeStopped {
			r.Outcome = "confirmed"
		}
	case "cooperative-cancel":
		if m.Sessions != nil {
			wait, cancel := context.WithTimeout(ctx, 30*time.Second)
			result := make(chan error, 1)
			go func() { result <- m.Sessions.Cancel(wait, proto.Clone(b).(*nodev1.SharedDshBinding)) }()
			var err error
			select {
			case err = <-result:
			case <-wait.Done():
				err = wait.Err()
			}
			cancel()
			if err == nil {
				r.Outcome = "confirmed"
			} else {
				impact, err := m.Trip(ctx, b.PhysicalInstanceId, in.OperationId, "cancel-timeout")
				r.ExecutionTreeStopped = err == nil && impact.State == "stopped"
			}
		}
	case "discard-sessions":
		if m.Sessions != nil && m.Sessions.Discard(ctx, b) == nil {
			r.SessionsDiscarded = true
			r.Outcome = "confirmed"
		}
	case "prepare-empty":
		if _, err := m.Layout.Prepare(ctx, b.PhysicalInstanceId, b.TenantId, b.MemberId, b.Epoch); err == nil {
			r.WorkspaceEmpty = true
			r.Outcome = "confirmed"
		}
	case "archive-reset":
		if _, err := m.Layout.ArchiveReset(ctx, b.PhysicalInstanceId, b.TenantId, b.MemberId, b.Epoch, in.OperationId); err == nil {
			r.WorkspaceEmpty = true
			r.ArchiveId = in.OperationId
			r.ArchiveExpiresAt = expires
			r.ObservedAt = expires - 2592000
			r.Outcome = "confirmed"
		}
	}
	return r
}

// observeCrash does not invent a new crash operation after the pool has already
// been fenced and its execution tree is stopped. Existing impacts still replay.
func (m *SharedPools) observeCrash(ctx context.Context, pool, operation string) (*nodev1.SharedDshGuardianImpact, error) {
	return m.trip(ctx, pool, operation, "crash", true)
}

// Trip must be called by the out-of-process resource/health observer. Persisting
// contamination precedes Stop; all placements are included, never just the owner.
func (m *SharedPools) Trip(ctx context.Context, pool, operation, reason string) (*nodev1.SharedDshGuardianImpact, error) {
	return m.trip(ctx, pool, operation, reason, false)
}

func (m *SharedPools) trip(ctx context.Context, pool, operation, reason string, suppressStopped bool) (*nodev1.SharedDshGuardianImpact, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.Layout == nil || !poolUUID.MatchString(pool) || !poolUUID.MatchString(operation) {
		return nil, fmt.Errorf("invalid guardian binding")
	}
	switch reason {
	case "resource-expired", "resource-revoked", "cancel-timeout", "credential-stop-unconfirmed", "crash":
	default:
		return nil, fmt.Errorf("invalid guardian reason")
	}
	if _, e := m.Layout.Path(pool, "control", operation); e != nil {
		return nil, e
	}
	s, p, e := m.load(pool)
	if e != nil {
		return nil, e
	}
	if len(s.Bindings) == 0 {
		return nil, fmt.Errorf("unknown pool")
	}
	key := pool + "/guardian/" + operation
	if old := s.Impacts[operation]; old != nil && old.State == "stopped" {
		return proto.Clone(old).(*nodev1.SharedDshGuardianImpact), nil
	}
	if suppressStopped && s.Contaminated && s.Impacts[operation] == nil {
		checkedFence := s.Fence
		m.mu.Unlock()
		stopped := m.stopped(ctx, pool)
		m.mu.Lock()
		s, p, e = m.load(pool)
		if e != nil {
			return nil, e
		}
		if stopped && s.Contaminated && s.Fence == checkedFence && s.Impacts[operation] == nil {
			return nil, nil
		}
		if old := s.Impacts[operation]; old != nil && old.State == "stopped" {
			return proto.Clone(old).(*nodev1.SharedDshGuardianImpact), nil
		}
	}
	if m.inflight[key] {
		return proto.Clone(s.Impacts[operation]).(*nodev1.SharedDshGuardianImpact), nil
	}
	s.Contaminated = true
	s.Fence++
	r := poolImpact(s, pool, operation, reason, m.now())
	if old := s.Impacts[operation]; old != nil {
		r = proto.Clone(old).(*nodev1.SharedDshGuardianImpact)
		r.State = "stopping"
	}
	s.Impacts[operation] = r
	if e = savePool(p, s); e != nil {
		return nil, e
	}
	if m.inflight == nil {
		m.inflight = map[string]bool{}
	}
	m.inflight[key] = true
	if m.stopping == nil {
		m.stopping = map[string]int{}
	}
	m.stopping[pool]++
	m.mu.Unlock()
	stopped := m.stop(ctx, pool)
	m.mu.Lock()
	delete(m.inflight, key)
	m.stopping[pool]--
	s, p, e = m.load(pool)
	if e != nil {
		return nil, e
	}
	r = s.Impacts[operation]
	if r == nil {
		return nil, fmt.Errorf("guardian impact missing")
	}
	r.State = "blocked"
	if stopped {
		r.State = "stopped"
	}
	if e = savePool(p, s); e != nil {
		return nil, e
	}
	return proto.Clone(r).(*nodev1.SharedDshGuardianImpact), nil
}

func poolImpact(s *poolState, pool, operation, reason string, now int64) *nodev1.SharedDshGuardianImpact {
	r := &nodev1.SharedDshGuardianImpact{SchemaVersion: 1, TenantId: s.Tenant, PhysicalInstanceId: pool, OperationId: operation, Reason: reason, Scope: "pool", State: "stopping", ObservedAt: now}
	for _, b := range s.Bindings {
		r.Affected = append(r.Affected, proto.Clone(b).(*nodev1.SharedDshBinding))
	}
	sort.Slice(r.Affected, func(i, j int) bool { return r.Affected[i].PlacementId < r.Affected[j].PlacementId })
	return r
}

// GuardianImpacts replays durable reports after transport failure/restart.
// The NodeControl consumer deduplicates by pool+operationId, retaining updates.
func (m *SharedPools) GuardianImpacts(pool string) ([]*nodev1.SharedDshGuardianImpact, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, _, e := m.load(pool)
	if e != nil {
		return nil, e
	}
	var out []*nodev1.SharedDshGuardianImpact
	for _, r := range s.Impacts {
		out = append(out, proto.Clone(r).(*nodev1.SharedDshGuardianImpact))
	}
	return out, nil
}

func (m *SharedPools) SweepArchives(ctx context.Context, pool string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, p, e := m.load(pool)
	if e != nil {
		return e
	}
	for id, op := range s.Operations {
		if op.Expires > 0 && m.now() >= op.Expires {
			if e = m.Layout.DeleteArchive(ctx, pool, strings.SplitN(id, "/", 2)[0]); e != nil {
				return e
			}
			op.Expires = 0
		}
	}
	return savePool(p, s)
}
