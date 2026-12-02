package runtime

import (
	"testing"

	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
	"google.golang.org/protobuf/proto"
)

func TestVerifiedPoolRecoveryCommit(t *testing.T) {
	m, sup, _ := newPoolTest(t)
	ctx := t.Context()
	a := poolIntent("prepare-empty", "placement-alice", "alice")
	b := poolIntent("prepare-empty", "placement-bob", "bob")
	applyPool(t, m, a)
	applyPool(t, m, b)
	pool := a.Binding.PhysicalInstanceId
	request := poolID("request")
	stop := poolIntent("stop-pool", "stop", "alice")
	proof := applyPool(t, m, stop)
	if err := m.freezePoolRecoverySource(ctx, pool, request, proof); err != nil {
		t.Fatal(err)
	}
	if err := m.sealFrozenPoolHistory(ctx, pool, request, poolViewDouble{}); err != nil {
		t.Fatal(err)
	}
	oldA := a.Binding
	a = proto.Clone(a).(*nodev1.SharedDshRuntimeIntent)
	b = proto.Clone(b).(*nodev1.SharedDshRuntimeIntent)
	a.Binding.Epoch, a.Binding.Revision = 2, 2
	b.Binding.Epoch, b.Binding.Revision = 2, 2
	candidates := []*nodev1.SharedDshBinding{b.Binding, a.Binding}
	views := []*nodev1.SharedDshResourceView{poolView(a.Binding), poolView(b.Binding)}
	if err := m.stagePoolRecoveryCandidates(ctx, pool, request, candidates); err != nil {
		t.Fatal(err)
	}
	if err := m.prepareRecoveryWorkspaces(ctx, pool, request); err != nil {
		t.Fatal(err)
	}
	commit := func() error { return m.commitVerifiedPoolRecovery(ctx, pool, request, stop.OperationId, candidates) }
	if err := commit(); err == nil {
		t.Fatal("commit accepted unverified resources")
	}
	if err := m.verifyRecoveryCandidateViews(ctx, pool, request, views, poolViewDouble{}); err != nil {
		t.Fatal(err)
	}
	if err := m.commitVerifiedPoolRecovery(ctx, pool, request, poolID("old-stop"), candidates); err == nil {
		t.Fatal("commit accepted wrong stop")
	}
	if err := m.commitVerifiedPoolRecovery(ctx, pool, request, stop.OperationId, candidates[:1]); err == nil {
		t.Fatal("commit accepted partial candidate set")
	}
	sup.stopped = false
	if err := commit(); err == nil {
		t.Fatal("commit skipped fresh whole-tree stop confirmation")
	}
	sup.stopped = true
	if err := commit(); err != nil {
		t.Fatal(err)
	}
	m = &SharedPools{Layout: m.Layout, Supervisor: m.Supervisor, Sessions: m.Sessions, Now: m.Now}
	if err := commit(); err != nil {
		t.Fatalf("same authorized commit must be replayable after restart: %v", err)
	}
	if err := m.AuthorizePoolStart(ctx, pool, views, poolViewDouble{}); err == nil {
		t.Fatal("commit enabled startup before preparing candidates")
	}
	wrong := proto.Clone(a).(*nodev1.SharedDshRuntimeIntent)
	wrong.Binding.Revision++
	if _, err := m.Apply(ctx, wrong); err == nil {
		t.Fatal("commit allowed a superseding binding outside the authorized candidate set")
	}
	applyPool(t, m, a)
	if err := m.AdmitTask(ctx, a.Binding, poolID("task"), 10, 100); err == nil {
		t.Fatal("one successful member preparation enabled tasks prematurely")
	}
	if err := m.AuthorizePoolStart(ctx, pool, views, poolViewDouble{}); err == nil {
		t.Fatal("partial candidate set enabled startup")
	}
	applyPool(t, m, b)
	if got, err := m.currentCommittedRecovery(pool); err != nil || got != request {
		t.Fatalf("candidate-complete startup authorization not bound to request: %v", err)
	}
	if err := m.AuthorizePoolStart(ctx, pool, views, poolViewDouble{fail: true}); err == nil {
		t.Fatal("startup used stale verification instead of normal verifier")
	}
	if err := m.AuthorizePoolStart(ctx, pool, views, poolViewDouble{}); err != nil {
		t.Fatal(err)
	}
	if err := m.AdmitTask(ctx, oldA, poolID("old-task"), 10, 100); err == nil {
		t.Fatal("recovery revived a retired binding")
	}
	if err := m.AdmitTask(ctx, a.Binding, poolID("new-task"), 10, 100); err != nil {
		t.Fatal(err)
	}
	if err := m.CompleteTask(a.Binding, poolID("new-task")); err != nil {
		t.Fatal(err)
	}
	applyPool(t, m, poolIntent("prepare-empty", "placement-carol", "carol"))
	laterStop := poolIntent("stop-pool", "new-stop", "alice")
	laterStop.Binding = a.Binding
	applyPool(t, m, laterStop)
	if err := commit(); err == nil {
		t.Fatal("replayed commit crossed a newer trusted stop fence")
	}
}
