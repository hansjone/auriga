package runtime

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hansjone/auriga/infra/agent/internal/state"
	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
	"google.golang.org/protobuf/proto"
)

func releasePoolMember(b *nodev1.SharedDshBinding) *nodev1.SharedDshRevocation {
	return &nodev1.SharedDshRevocation{SchemaVersion: 1, TenantId: b.TenantId, MemberId: b.MemberId, PlacementId: b.PlacementId, Epoch: b.Epoch + 1, Revision: b.Revision + 1, AuthGeneration: 2, Reason: "switch", RevokedAt: 1000}
}

type delayedPoolStop struct {
	entered, release chan struct{}
	calls            atomic.Int32
}

func (s *delayedPoolStop) Stop(context.Context, string, time.Duration) error {
	if s.calls.Add(1) == 1 {
		close(s.entered)
		<-s.release
	}
	return nil
}
func (s *delayedPoolStop) ResourceProcessStopped(context.Context, string) (bool, error) {
	return true, nil
}

func TestSharedPoolRecoveryWaitsForAllStopCalls(t *testing.T) {
	m, _, _ := newPoolTest(t)
	applyPool(t, m, poolIntent("prepare-empty", "p", "alice"))
	driver := &delayedPoolStop{entered: make(chan struct{}), release: make(chan struct{})}
	m.Supervisor = driver
	released := false
	defer func() {
		if !released {
			close(driver.release)
		}
	}()
	done := make(chan error, 1)
	go func() {
		_, e := m.Trip(context.Background(), poolID("pool"), poolID("first-stop"), "resource-expired")
		done <- e
	}()
	<-driver.entered
	if duplicate, e := m.Trip(context.Background(), poolID("pool"), poolID("first-stop"), "resource-expired"); e != nil || duplicate.State != "stopping" || driver.calls.Load() != 1 {
		t.Fatal("duplicate stop issued", duplicate, e)
	}
	if _, e := m.Trip(context.Background(), poolID("pool"), poolID("second-stop"), "resource-revoked"); e != nil {
		t.Fatal(e)
	}
	if e := m.RecoverPool(context.Background(), poolID("pool"), poolViewDouble{}); e == nil {
		t.Fatal("recovered while an older Engine Stop was still pending")
	}
	close(driver.release)
	released = true
	if e := <-done; e != nil {
		t.Fatal(e)
	}
	if e := m.RecoverPool(context.Background(), poolID("pool"), poolViewDouble{}); e != nil {
		t.Fatal(e)
	}
}

type heldPoolCleanup struct {
	poolViewDouble
	started, release chan struct{}
}

func (v heldPoolCleanup) Cleanup(ctx context.Context, _ string) error {
	close(v.started)
	select {
	case <-v.release:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func TestSharedPoolRecoverySerializesCleanupWithoutBlockingGuardian(t *testing.T) {
	m, _, _ := newPoolTest(t)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	alice := poolIntent("prepare-empty", "p", "alice")
	applyPool(t, m, alice)
	pool := alice.Binding.PhysicalInstanceId
	if _, err := m.Trip(ctx, pool, poolID("first stop"), "resource-expired"); err != nil {
		t.Fatal(err)
	}
	v := heldPoolCleanup{started: make(chan struct{}), release: make(chan struct{})}
	done := make(chan error, 1)
	go func() { done <- m.RecoverPool(ctx, pool, v) }()
	select {
	case <-v.started:
	case <-ctx.Done():
		t.Fatal("cleanup did not start")
	}
	if err := m.RecoverPool(ctx, pool, poolViewDouble{}); err == nil {
		t.Fatal("concurrent recovery passed")
	}
	if _, err := m.Apply(ctx, poolIntent("prepare-empty", "bob-prepare", "bob")); err == nil {
		t.Fatal("new member prepared during recovery")
	}
	if _, err := m.Trip(ctx, pool, poolID("superseding stop"), "resource-revoked"); err != nil {
		t.Fatal(err)
	}
	close(v.release)
	select {
	case err := <-done:
		if err == nil || err.Error() != "pool recovery superseded" {
			t.Fatal(err)
		}
	case <-ctx.Done():
		t.Fatal("recovery did not finish")
	}
	if err := m.AuthorizePoolStart(ctx, pool, []*nodev1.SharedDshResourceView{poolView(alice.Binding)}, poolViewDouble{}); err == nil {
		t.Fatal("superseded recovery opened the start gate")
	}
	if err := m.RecoverPool(ctx, pool, poolViewDouble{}); err != nil {
		t.Fatal("retry did not recover under the current fence", err)
	}
}

func TestRecoveryCandidatesMustCoverNewEpochsAndRemainPrivate(t *testing.T) {
	m, _, _ := newPoolTest(t)
	a := poolIntent("prepare-empty", "a", "alice")
	b := poolIntent("prepare-empty", "b", "bob")
	applyPool(t, m, a)
	applyPool(t, m, b)
	pool := a.Binding.PhysicalInstanceId
	stop := poolIntent("stop-pool", "stop", "alice")
	stop.Binding.Epoch, stop.Binding.Revision = 2, 2
	proof := applyPool(t, m, stop)
	request := poolID("candidates")
	if err := m.freezePoolRecoverySource(t.Context(), pool, request, proof); err != nil {
		t.Fatal(err)
	}
	nextA := proto.Clone(stop.Binding).(*nodev1.SharedDshBinding)
	nextB := proto.Clone(b.Binding).(*nodev1.SharedDshBinding)
	nextA.Epoch, nextA.Revision = 3, 3
	nextB.Epoch, nextB.Revision = 2, 2
	both := []*nodev1.SharedDshBinding{nextA, nextB}
	if err := m.stagePoolRecoveryCandidates(t.Context(), pool, request, both); err == nil {
		t.Fatal("stage before history seal")
	}
	if err := m.sealFrozenPoolHistory(t.Context(), pool, request, poolViewDouble{}); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range [][]*nodev1.SharedDshBinding{{nextA}, {nextA, nextA}, {stop.Binding, nextB}} {
		if err := m.stagePoolRecoveryCandidates(t.Context(), pool, request, invalid); err == nil {
			t.Fatal("accepted incomplete, duplicate or stale candidate set")
		}
	}
	if err := m.stagePoolRecoveryCandidates(t.Context(), pool, request, both); err != nil {
		t.Fatal(err)
	}
	m = &SharedPools{Layout: m.Layout, Supervisor: m.Supervisor, Sessions: m.Sessions, Now: m.Now}
	if err := m.stagePoolRecoveryCandidates(t.Context(), pool, request, []*nodev1.SharedDshBinding{nextB, nextA}); err != nil {
		t.Fatal(err)
	}
	changed := proto.Clone(nextA).(*nodev1.SharedDshBinding)
	changed.Revision++
	if err := m.stagePoolRecoveryCandidates(t.Context(), pool, request, []*nodev1.SharedDshBinding{changed, nextB}); err == nil {
		t.Fatal("mutated staged set")
	}
	if err := m.AuthorizePoolStart(t.Context(), pool, []*nodev1.SharedDshResourceView{poolView(nextA), poolView(nextB)}, poolViewDouble{}); err == nil {
		t.Fatal("staging enabled startup")
	}
	oldWorkspace, err := m.Layout.Workspace(pool, a.Binding.TenantId, a.Binding.MemberId, a.Binding.Epoch)
	if err != nil {
		t.Fatal(err)
	}
	oldFile := filepath.Join(oldWorkspace, "retained.txt")
	if err := os.WriteFile(oldFile, []byte("old workspace"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := m.prepareRecoveryWorkspaces(t.Context(), pool, request); err != nil {
		t.Fatal(err)
	}
	if content, err := os.ReadFile(oldFile); err != nil || string(content) != "old workspace" {
		t.Fatal(string(content), err)
	}
	for _, next := range both {
		path, err := m.Layout.Workspace(pool, next.TenantId, next.MemberId, next.Epoch)
		if err != nil {
			t.Fatal(err)
		}
		if entries, err := os.ReadDir(path); err != nil || len(entries) != 0 {
			t.Fatal(entries, err)
		}
	}
	saved, _, err := m.load(pool)
	if err != nil || !saved.RecoverySource.WorkspacesPrepared || !saved.Contaminated {
		t.Fatal(saved, err)
	}
	views := []*nodev1.SharedDshResourceView{poolView(nextA), poolView(nextB)}
	if err := m.verifyRecoveryCandidateViews(t.Context(), pool, request, views[:1], poolViewDouble{}); err == nil {
		t.Fatal("verified incomplete candidate views")
	}
	if err := m.verifyRecoveryCandidateViews(t.Context(), pool, request, views, poolViewDouble{fail: true}); err == nil {
		t.Fatal("ignored verifier failure")
	}
	if err := m.verifyRecoveryCandidateViews(t.Context(), pool, request, views, poolViewDouble{}); err != nil {
		t.Fatal(err)
	}
	saved, _, err = m.load(pool)
	if err != nil || !saved.RecoverySource.CandidateViewsVerified || !saved.Contaminated {
		t.Fatal(saved, err)
	}
	if err := m.AuthorizePoolStart(t.Context(), pool, []*nodev1.SharedDshResourceView{poolView(nextA), poolView(nextB)}, poolViewDouble{}); err == nil {
		t.Fatal("prepared directories enabled startup")
	}
	actual, err := m.Bindings(pool)
	if err != nil || len(actual) != 2 {
		t.Fatal(actual, err)
	}
	for _, current := range actual {
		if current.GetMemberId() == nextA.GetMemberId() && current.GetEpoch() != 2 {
			t.Fatal("candidate became live")
		}
	}
}

func TestFrozenHistorySealStaysBlockedAndSurvivesRestart(t *testing.T) {
	m, _, _ := newPoolTest(t)
	prepare := poolIntent("prepare-empty", "p", "alice")
	applyPool(t, m, prepare)
	pool := prepare.Binding.PhysicalInstanceId
	proof := applyPool(t, m, poolIntent("stop-pool", "stop", "alice"))
	request := poolID("history request")
	if err := m.freezePoolRecoverySource(t.Context(), pool, request, proof); err != nil {
		t.Fatal(err)
	}
	history := m.Sessions.(*poolSessionDouble)
	m.Sessions = nil
	if err := m.sealFrozenPoolHistory(t.Context(), pool, request, poolViewDouble{}); err == nil {
		t.Fatal("sealed without history adapter")
	}
	m.Sessions = history
	if err := m.RecoverPool(t.Context(), pool, poolViewDouble{}); err == nil {
		t.Fatal("ordinary recovery bypassed the explicit phase")
	}
	if err := m.sealFrozenPoolHistory(t.Context(), pool, request, poolViewDouble{}); err != nil {
		t.Fatal(err)
	}
	m = &SharedPools{Layout: m.Layout, Supervisor: m.Supervisor, Sessions: history, Now: m.Now}
	if err := m.sealFrozenPoolHistory(t.Context(), pool, request, poolViewDouble{}); err != nil || history.histories != 1 {
		t.Fatal(err, history.histories)
	}
	if err := m.AuthorizePoolStart(t.Context(), pool, []*nodev1.SharedDshResourceView{poolView(prepare.Binding)}, poolViewDouble{}); err == nil {
		t.Fatal("history seal started pool")
	}
	if _, err := m.Trip(t.Context(), pool, poolID("later stop"), "resource-revoked"); err != nil {
		t.Fatal(err)
	}
	if err := m.sealFrozenPoolHistory(t.Context(), pool, request, poolViewDouble{}); err == nil {
		t.Fatal("replayed seal under a newer fence")
	}
}

func TestRecoverySourceRejectsOldOrSupersededNodeStop(t *testing.T) {
	m, _, _ := newPoolTest(t)
	prepare := poolIntent("prepare-empty", "p", "alice")
	applyPool(t, m, prepare)
	pool := prepare.Binding.PhysicalInstanceId
	stop := poolIntent("stop-pool", "stop", "alice")
	stop.Binding.Epoch++
	stop.Binding.Revision++
	proof := applyPool(t, m, stop)
	m = &SharedPools{Layout: m.Layout, Supervisor: m.Supervisor, Sessions: m.Sessions, Now: m.Now}
	source, err := m.inspectPoolRecoverySource(t.Context(), pool, proof)
	if err != nil || source.fence == 0 || len(source.bindings) != 1 || source.bindings[0].GetEpoch() != 2 {
		t.Fatal(source, err)
	}
	s, path, err := m.load(pool)
	if err != nil {
		t.Fatal(err)
	}
	op := s.Operations[proof.GetOperationId()+"/stop-pool"]
	request := poolID("request")
	if err := m.freezePoolRecoverySource(t.Context(), pool, request, proof); err != nil {
		t.Fatal(err)
	}
	m = &SharedPools{Layout: m.Layout, Supervisor: m.Supervisor, Sessions: m.Sessions, Now: m.Now}
	if err := m.freezePoolRecoverySource(t.Context(), pool, request, proof); err != nil {
		t.Fatal(err)
	}
	if err := m.freezePoolRecoverySource(t.Context(), pool, poolID("other request"), proof); err == nil {
		t.Fatal("competing request replaced frozen source")
	}
	newBinding := poolIntent("prepare-empty", "new", "bob")
	if _, err := m.Apply(t.Context(), newBinding); err == nil {
		t.Fatal("frozen source accepted another member")
	}
	if err := m.RevokeMember(t.Context(), pool, releasePoolMember(stop.Binding)); err == nil {
		t.Fatal("frozen source allowed workspace retirement")
	}
	s, path, err = m.load(pool)
	if err != nil || s.RecoverySource == nil || !s.Contaminated || s.RecoverySource.RequestID != request {
		t.Fatal(s, err)
	}
	op = s.Operations[proof.GetOperationId()+"/stop-pool"]
	fence := op.StopFence
	op.StopFence = 0
	if err := savePool(path, s); err != nil {
		t.Fatal(err)
	}
	if _, err := m.inspectPoolRecoverySource(t.Context(), pool, proof); err == nil {
		t.Fatal("old ledger inferred a stop fence")
	}
	op.StopFence = fence
	if err := savePool(path, s); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Trip(t.Context(), pool, poolID("new-stop"), "resource-revoked"); err != nil {
		t.Fatal(err)
	}
	if _, err := m.inspectPoolRecoverySource(t.Context(), pool, proof); err == nil {
		t.Fatal("superseded stop authorized recovery")
	}
}

func TestSharedReadyPublicationRejectsLateGuardianAndReplacedProcess(t *testing.T) {
	for _, scenario := range []string{"guardian", "process-change", "unchanged"} {
		t.Run(scenario, func(t *testing.T) {
			pools, _, _ := newPoolTest(t)
			command := poolIntent("prepare-empty", "start", "alice")
			applyPool(t, pools, command)
			pool := command.Binding.PhysicalInstanceId
			endpoint := Endpoint{URL: "http://127.0.0.1:8080"}
			process := processLifetime{startedAt: time.Unix(5, 0), pid: 42}
			proof := dockerEndpoint{record: &state.ExecutionRecord{}, process: process, url: endpoint.URL}
			driver := &Docker{endpoints: map[string]dockerEndpoint{pool: proof}}
			published := 0
			m := &PersistentPools{Pools: pools, Driver: driver, Publish: func(string, Endpoint) { published++ }}
			if scenario == "guardian" {
				if _, err := pools.Trip(t.Context(), pool, poolID("stop"), "resource-revoked"); err != nil {
					t.Fatal(err)
				}
			}
			if scenario == "process-change" {
				changed := proof
				changed.process.pid++
				driver.endpoints[pool] = changed
			}
			err := m.publishSharedReady(t.Context(), pool, []*nodev1.SharedDshBinding{command.Binding}, process, proof, endpoint)
			if scenario == "unchanged" {
				if err != nil || published != 1 {
					t.Fatal(err, published)
				}
			} else if err == nil || published != 0 {
				t.Fatal(err, published)
			}
		})
	}
}

func TestDedicatedMaintenanceRejectsRetiredBinding(t *testing.T) {
	m, _, _ := newPoolTest(t)
	command := poolIntent("prepare-empty", "p", "alice")
	command.OperationId = command.Binding.PlacementId
	command.Binding.Mode = nodev1.DshInstanceMode_DSH_INSTANCE_MODE_DEDICATED
	if got := applyPool(t, m, command); got.Outcome != "confirmed" {
		t.Fatal(got)
	}
	pool := command.Binding.PhysicalInstanceId
	if _, err := m.Trip(t.Context(), pool, poolID("retire"), "resource-expired"); err != nil {
		t.Fatal(err)
	}
	if err := m.RecoverPool(t.Context(), pool, poolViewDouble{}); err != nil {
		t.Fatal(err)
	}
	if err := m.dedicatedMaintenance(command.Binding, true); err == nil {
		t.Fatal("accepted retired dedicated binding")
	}
	command.Binding.Epoch++
	command.Binding.Revision++
	if got := applyPool(t, m, command); got.Outcome != "confirmed" {
		t.Fatal(got)
	}
	if err := m.dedicatedMaintenance(command.Binding, true); err != nil {
		t.Fatal(err)
	}
}

func TestTaskFencesAgreeDuringRecoveryAndMaintenance(t *testing.T) {
	for _, guard := range []string{"recovery", "maintenance", "pending-stop", "engine-stop"} {
		t.Run(guard, func(t *testing.T) {
			m, _, _ := newPoolTest(t)
			command := poolIntent("prepare-empty", "p", "alice")
			applyPool(t, m, command)
			b := command.Binding
			s, path, err := m.load(b.PhysicalInstanceId)
			if err != nil {
				t.Fatal(err)
			}
			task := poolID("existing task")
			s.Active[b.MemberId] = task
			switch guard {
			case "recovery":
				m.recovering = map[string]bool{b.PhysicalInstanceId: true}
			case "maintenance":
				s.DedicatedMaintenance = b
			case "pending-stop":
				s.Operations["stop"] = &poolOperation{Action: "stop-pool", Pending: true}
			case "engine-stop":
				m.stopping = map[string]int{b.PhysicalInstanceId: 1}
			}
			if err := savePool(path, s); err != nil {
				t.Fatal(err)
			}
			if err := m.AdmitTask(t.Context(), b, task, 1, 100); err == nil {
				t.Fatal("admitted task through fence")
			}
			if _, err := m.activeTask(b, true); err == nil {
				t.Fatal("allowed execution through fence")
			}
			if got, err := m.activeTask(b, false); err != nil || got != task {
				t.Fatal("cleanup cannot see task", got, err)
			}
		})
	}
}

func TestSharedPoolRecoveryRechecksWholeTreeAfterCleanup(t *testing.T) {
	m, supervisor, _ := newPoolTest(t)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	alice := poolIntent("prepare-empty", "p", "alice")
	applyPool(t, m, alice)
	pool := alice.Binding.PhysicalInstanceId
	if _, err := m.Trip(ctx, pool, poolID("first stop"), "resource-expired"); err != nil {
		t.Fatal(err)
	}
	v := heldPoolCleanup{started: make(chan struct{}), release: make(chan struct{})}
	done := make(chan error, 1)
	go func() { done <- m.RecoverPool(ctx, pool, v) }()
	select {
	case <-v.started:
	case <-ctx.Done():
		t.Fatal("cleanup did not start")
	}
	supervisor.stopped = false
	close(v.release)
	select {
	case err := <-done:
		if err == nil || err.Error() != "shared.stop_unconfirmed" {
			t.Fatal(err)
		}
	case <-ctx.Done():
		t.Fatal("recovery did not finish")
	}
	if err := m.AuthorizePoolStart(ctx, pool, []*nodev1.SharedDshResourceView{poolView(alice.Binding)}, poolViewDouble{}); err == nil {
		t.Fatal("recovery opened start gate with unconfirmed tree")
	}
}

func TestSharedPoolMemberJoinSwitchAndReleasePreserveOtherMember(t *testing.T) {
	ctx := context.Background()
	m, supervisor, _ := newPoolTest(t)
	supervisor.stopped = false
	alice := poolIntent("prepare-empty", "alice-prepare", "alice")
	applyPool(t, m, alice)
	if e := m.AdmitTask(ctx, alice.Binding, poolID("alice-task"), 1, 100); e != nil {
		t.Fatal(e)
	}
	bob := poolIntent("prepare-empty", "bob-prepare", "bob")
	applyPool(t, m, bob)
	if e := m.AdmitTask(ctx, bob.Binding, poolID("bob-task"), 1, 100); e != nil {
		t.Fatal(e)
	}
	if _, e := m.Apply(ctx, poolIntent("archive-reset", "bob-busy-archive", "bob")); e == nil {
		t.Fatal("active member archived")
	}
	if r := applyPool(t, m, poolIntent("cooperative-cancel", "bob-cancel", "bob")); r.Outcome != "confirmed" {
		t.Fatal(r)
	}
	if r := applyPool(t, m, poolIntent("archive-reset", "bob-archive", "bob")); r.Outcome != "confirmed" {
		t.Fatal(r)
	}
	if r := applyPool(t, m, poolIntent("discard-sessions", "bob-discard", "bob")); !r.SessionsDiscarded {
		t.Fatal(r)
	}
	sessions := m.Sessions.(*poolSessionDouble)
	if supervisor.stops != 0 || sessions.discards != 1 || sessions.discarded[0] != bob.Binding.MemberId {
		t.Fatal("member action touched other sessions")
	}
	if e := m.RevokeMember(ctx, poolID("pool"), releasePoolMember(bob.Binding)); e != nil {
		t.Fatal(e)
	}
	if e := m.AuthorizePoolStart(ctx, poolID("pool"), []*nodev1.SharedDshResourceView{poolView(alice.Binding)}, poolViewDouble{}); e != nil {
		t.Fatal("released member still required", e)
	}
	if e := m.CompleteTask(alice.Binding, poolID("alice-task")); e != nil {
		t.Fatal("other task interrupted", e)
	}
	restarted := &SharedPools{Layout: m.Layout, Supervisor: supervisor, Sessions: sessions, Now: m.Now}
	if _, e := restarted.Apply(ctx, bob); e == nil {
		t.Fatal("released epoch replay accepted")
	}
	rejoin := poolIntent("prepare-empty", "bob-rejoin", "bob")
	rejoin.Binding.Epoch = 2
	rejoin.Binding.Revision = 2
	if r := applyPool(t, restarted, rejoin); r.Outcome != "confirmed" {
		t.Fatal(r)
	}
	// Late duplicate release from the prior switch cannot remove the new epoch.
	if e := restarted.RevokeMember(ctx, poolID("pool"), releasePoolMember(bob.Binding)); e != nil {
		t.Fatal(e)
	}
	if e := restarted.AuthorizePoolStart(ctx, poolID("pool"), []*nodev1.SharedDshResourceView{poolView(alice.Binding), poolView(rejoin.Binding)}, poolViewDouble{}); e != nil {
		t.Fatal(e)
	}
}

func TestSharedPoolReleasedMemberFreesRegistration(t *testing.T) {
	m, _, _ := newPoolTest(t)
	ctx := context.Background()
	for i := 0; i < 20; i++ {
		applyPool(t, m, poolIntent("prepare-empty", fmt.Sprint("p", i), fmt.Sprint("m", i)))
	}
	if _, e := m.Apply(ctx, poolIntent("prepare-empty", "full", "replacement")); e == nil {
		t.Fatal("capacity exceeded")
	}
	old := poolIntent("prepare-empty", "p0", "m0").Binding
	if e := m.RevokeMember(ctx, poolID("pool"), releasePoolMember(old)); e != nil {
		t.Fatal(e)
	}
	if r := applyPool(t, m, poolIntent("prepare-empty", "replacement", "replacement")); r.Outcome != "confirmed" {
		t.Fatal(r)
	}
	impact, e := m.Trip(ctx, poolID("pool"), poolID("trip"), "resource-revoked")
	if e != nil || len(impact.Affected) != 20 {
		t.Fatal(impact, e)
	}
	for _, b := range impact.Affected {
		if b.MemberId == old.MemberId {
			t.Fatal("released member in impact")
		}
	}
}

type signaledPoolSessions struct{ started, release chan struct{} }

func (s *signaledPoolSessions) Cancel(context.Context, *nodev1.SharedDshBinding) error {
	close(s.started)
	<-s.release
	return nil
}
func (s *signaledPoolSessions) Discard(context.Context, *nodev1.SharedDshBinding) error { return nil }

func TestSharedPoolGuardianPreemptsBlockedCancellation(t *testing.T) {
	m, _, _ := newPoolTest(t)
	applyPool(t, m, poolIntent("prepare-empty", "p", "alice"))
	host := &signaledPoolSessions{started: make(chan struct{}), release: make(chan struct{})}
	m.Sessions = host
	released := false
	defer func() {
		if !released {
			close(host.release)
		}
	}()
	result := make(chan *nodev1.SharedDshRuntimeReceipt, 1)
	failed := make(chan error, 1)
	go func() {
		r, e := m.Apply(context.Background(), poolIntent("cooperative-cancel", "cancel", "alice"))
		result <- r
		failed <- e
	}()
	<-host.started
	trip := make(chan error, 1)
	go func() {
		_, e := m.Trip(context.Background(), poolID("pool"), poolID("expiry"), "resource-expired")
		trip <- e
	}()
	select {
	case e := <-trip:
		if e != nil {
			t.Fatal(e)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("guardian delayed by cancellation lock")
	}
	close(host.release)
	released = true
	r := <-result
	if e := <-failed; e != nil || r.Outcome != "unconfirmed" {
		t.Fatal("late ACK advanced a fenced operation", r, e)
	}
	if e := m.AuthorizePoolStart(context.Background(), poolID("pool"), []*nodev1.SharedDshResourceView{poolView(r.Binding)}, poolViewDouble{}); e == nil {
		t.Fatal("late ACK cleared contamination")
	}
}
