package reconciler

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/hansjone/auriga/infra/agent/internal/runtime"
	"github.com/hansjone/auriga/infra/agent/internal/state"
	"github.com/hansjone/auriga/infra/agent/internal/storage"
	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
)

type archiveStopDriver struct {
	runtime.Driver
	verify func() (bool, error)
}

func (d archiveStopDriver) ResourceProcessStopped(context.Context, string) (bool, error) {
	return d.verify()
}

func TestLegacyWorkspaceArchiveRequiresExactHeldGeneration(t *testing.T) {
	const instance = "11111111-1111-4111-8111-111111111111"
	const operation = "22222222-2222-4222-8222-222222222222"
	store, err := state.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	spec := &nodev1.InstanceSpec{InstanceId: instance, TenantId: "tenant", OwnerId: "member", Generation: 4, Desired: nodev1.DesiredState_DESIRED_STATE_STOPPED}
	if err := store.PutDesiredWithTrace(spec, ""); err != nil {
		t.Fatal(err)
	}
	if err := store.PutActual(state.ActualRecord{Status: &nodev1.InstanceStatus{InstanceId: instance, ObservedGeneration: 4, Phase: nodev1.InstancePhase_INSTANCE_PHASE_STOPPED}}); err != nil {
		t.Fatal(err)
	}
	layout := &storage.Layout{InstancesDir: t.TempDir()}
	paths, err := layout.Ensure(instance, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(paths.Home, "workspace", "sample.txt")
	if err := os.WriteFile(file, []byte("sample"), 0600); err != nil {
		t.Fatal(err)
	}
	out := t.TempDir()
	if err := os.Chmod(out, 0700); err != nil {
		t.Fatal(err)
	}
	checks := 0
	stopVerified := false
	var onCheck func() error
	driver := &runtime.Preparing{Inner: archiveStopDriver{runtime.NewFake(), func() (bool, error) {
		checks++
		if onCheck != nil {
			return stopVerified, onCheck()
		}
		return stopVerified, nil
	}}}
	rec := New(store, driver, nil, 1)
	defer rec.Close()
	archive := func(owner string, gen int64) (string, error) {
		return rec.archiveLegacyWorkspace(t.Context(), layout, out, instance, operation, "tenant", owner, gen)
	}
	if _, err := archive("other", 4); err == nil || checks != 0 {
		t.Fatal(err, checks)
	}
	if _, err := archive("member", 3); err == nil || checks != 0 {
		t.Fatal(err, checks)
	}
	if _, err := archive("member", 4); err == nil || checks != 1 {
		t.Fatal(err, checks)
	}
	stopVerified = true
	if digest, err := archive("member", 4); err != nil || digest == "" || checks != 3 {
		t.Fatal(digest, err, checks)
	}
	// Desired state can be persisted by the control stream while the worker
	// is occupied; a stop result for the superseded generation is not enough.
	onCheck = func() error {
		if checks == 5 {
			spec.Generation = 5
			return store.PutDesiredWithTrace(spec, "")
		}
		return nil
	}
	second := t.TempDir()
	if err := os.Chmod(second, 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := rec.archiveLegacyWorkspace(t.Context(), layout, second, instance, operation, "tenant", "member", 4); err == nil || checks != 5 {
		t.Fatal(err, checks)
	}
	if files, err := os.ReadDir(second); err != nil || len(files) != 0 {
		t.Fatal(files, err)
	}
}

func TestLegacyArchivePublicationHoldsDesiredWriteLock(t *testing.T) {
	r := &Reconciler{}
	linked := false
	if err := r.commitLegacyArchive(func() error { return nil }, func() error {
		if r.mu.TryLock() {
			r.mu.Unlock()
			t.Fatal("publication can race apply")
		}
		linked = true
		return nil
	}); err != nil || !linked {
		t.Fatal(err, linked)
	}
	if err := r.commitLegacyArchive(func() error { return context.Canceled }, func() error {
		t.Fatal("published superseded archive")
		return nil
	}); err != context.Canceled {
		t.Fatal(err)
	}
}

func TestPreparingDoesNotSubstituteStatusForStopProof(t *testing.T) {
	driver := &runtime.Preparing{Inner: runtime.NewFake()}
	if stopped, err := driver.ResourceProcessStopped(t.Context(), "instance"); stopped || err == nil {
		t.Fatal(stopped, err)
	}
}
