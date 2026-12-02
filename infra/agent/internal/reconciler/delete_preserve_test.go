package reconciler

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/hansjone/auriga/infra/agent/internal/runtime"
	"github.com/hansjone/auriga/infra/agent/internal/state"
	"github.com/hansjone/auriga/infra/agent/internal/storage"
	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
)

type blockedRemoveDriver struct {
	*runtime.Fake
	entered, release chan struct{}
}

func (d blockedRemoveDriver) Remove(ctx context.Context, id string) error {
	close(d.entered)
	<-d.release
	return d.Fake.Remove(ctx, id)
}

func TestDeleteSerializesDesiredWriteWhileRemoving(t *testing.T) {
	st, err := state.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	d := blockedRemoveDriver{runtime.NewFake(), make(chan struct{}), make(chan struct{})}
	r := New(st, d, nil, 1)
	defer r.Close()
	released := false
	defer func() {
		if !released {
			close(d.release)
		}
	}()
	if err := r.Delete(t.Context(), "legacy", 2, true); err != nil {
		t.Fatal(err)
	}
	select {
	case <-d.entered:
	case <-time.After(2 * time.Second):
		t.Fatal("removal did not start")
	}
	done := make(chan error, 1)
	go func() {
		done <- r.Apply(&nodev1.InstanceSpec{InstanceId: "legacy", Generation: 3, Desired: nodev1.DesiredState_DESIRED_STATE_STOPPED})
	}()
	select {
	case err := <-done:
		t.Fatal("applied during removal", err)
	case <-time.After(75 * time.Millisecond):
	}
	close(d.release)
	released = true
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("desired write remained blocked")
	}
	if desired, err := st.GetDesired("legacy"); err != nil || desired.GetGeneration() != 3 {
		t.Fatal(desired, err)
	}
}

func TestStaleDeletePreservesNewerInstance(t *testing.T) {
	st, err := state.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	layout := &storage.Layout{InstancesDir: t.TempDir()}
	paths, err := layout.Ensure("legacy", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(paths.Home, "workspace", "sample.txt")
	if err := os.WriteFile(file, []byte("newer"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := st.PutDesired(&nodev1.InstanceSpec{InstanceId: "legacy", Generation: 3, Desired: nodev1.DesiredState_DESIRED_STATE_RUNNING}); err != nil {
		t.Fatal(err)
	}
	rec := New(st, &runtime.Preparing{Inner: runtime.NewFake(), Layout: layout}, nil, 1)
	if err := rec.Delete(t.Context(), "legacy", 2, true); err != nil {
		t.Fatal(err)
	}
	rec.Close()
	got, err := os.ReadFile(file)
	if err != nil || string(got) != "newer" {
		t.Fatal(got, err)
	}
	if removed, err := st.DeleteDesiredThrough("legacy", 2); err != nil || removed {
		t.Fatal(removed, err)
	}
	if desired, err := st.GetDesired("legacy"); err != nil || desired.GetGeneration() != 3 {
		t.Fatal(desired, err)
	}
}

type supersedingStopDriver struct {
	runtime.Driver
	store *state.Store
}

func (d supersedingStopDriver) Stop(_ context.Context, id string, _ time.Duration) error {
	return d.store.PutDesired(&nodev1.InstanceSpec{InstanceId: id, Generation: 3, Desired: nodev1.DesiredState_DESIRED_STATE_RUNNING})
}

func TestDeleteRechecksGenerationAfterStop(t *testing.T) {
	st, err := state.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	layout := &storage.Layout{InstancesDir: t.TempDir()}
	paths, err := layout.Ensure("legacy", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(paths.Home, "workspace", "sample.txt")
	if err := os.WriteFile(file, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	rec := New(st, &runtime.Preparing{Inner: supersedingStopDriver{runtime.NewFake(), st}, Layout: layout}, nil, 1)
	if err := rec.Delete(t.Context(), "legacy", 2, true); err != nil {
		t.Fatal(err)
	}
	rec.Close()
	if contents, err := os.ReadFile(file); err != nil || string(contents) != "keep" {
		t.Fatal(contents, err)
	}
	if desired, err := st.GetDesired("legacy"); err != nil || desired.GetGeneration() != 3 {
		t.Fatal(desired, err)
	}
}

func TestPurgeLayoutFailureRetainsUIDAndRequiresRetry(t *testing.T) {
	st, err := state.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	layout := &storage.Layout{InstancesDir: t.TempDir()}
	paths, err := layout.Ensure("legacy", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	neighbor, err := layout.Ensure("neighbor", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	uidTable := storage.NewUIDTable(t.TempDir())
	uid, err := uidTable.Allocate("legacy")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.PutDesired(&nodev1.InstanceSpec{InstanceId: "legacy", Generation: 2, Desired: nodev1.DesiredState_DESIRED_STATE_STOPPED}); err != nil {
		t.Fatal(err)
	}
	preparing := &runtime.Preparing{Inner: runtime.NewFake(), Layout: &storage.Layout{}, UIDs: uidTable}
	r := New(st, preparing, nil, 1)
	defer r.Close()
	var absent *nodev1.InstanceStatus
	r.Sink = func(status *nodev1.InstanceStatus) {
		if status.GetPhase() == nodev1.InstancePhase_INSTANCE_PHASE_ABSENT {
			absent = status
		}
	}
	deletion := &nodev1.DeleteInstance{InstanceId: "legacy", Generation: 3, PurgeData: true}
	r.handleDelete(t.Context(), "legacy", deletion)
	if absent != nil {
		t.Fatalf("reported absence despite purge error: %v", absent)
	}
	if actual, err := st.GetActual("legacy"); err != nil || actual.Status.GetPhase() != nodev1.InstancePhase_INSTANCE_PHASE_FAILED {
		t.Fatalf("expected persisted failure: %v, %v", actual, err)
	}
	if desired, err := st.GetDesired("legacy"); err != nil || desired.GetGeneration() != 2 {
		t.Fatalf("lost stopped desired state: %v, %v", desired, err)
	}
	if got, err := uidTable.Allocate("legacy"); err != nil || got != uid {
		t.Fatalf("lost UID reservation after failed purge: %d, %v", got, err)
	}
	if _, err := os.Stat(paths.Home); err != nil {
		t.Fatal(err)
	}
	preparing.Layout = layout
	r.handleDelete(t.Context(), "legacy", deletion)
	if absent.GetInstanceId() != "legacy" || absent.GetObservedGeneration() != 3 {
		t.Fatalf("retry did not report generation-bound absence: %v", absent)
	}
	if _, err := os.Stat(paths.Root); !os.IsNotExist(err) {
		t.Fatalf("retry did not purge instance tree: %v", err)
	}
	if _, err := os.Stat(neighbor.Home); err != nil {
		t.Fatalf("purge touched neighboring instance: %v", err)
	}
	if got, err := uidTable.Allocate("legacy"); err != nil || got == uid {
		t.Fatalf("retained UID reservation after successful purge: %d, %v", got, err)
	}
}

func TestDeleteRetryAfterLostStatusAndAgentRestart(t *testing.T) {
	stateDir := t.TempDir()
	store, err := state.Open(stateDir)
	if err != nil {
		t.Fatal(err)
	}
	layout := &storage.Layout{InstancesDir: t.TempDir()}
	paths, err := layout.Ensure("legacy", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	uidTable := storage.NewUIDTable(t.TempDir())
	if _, err := uidTable.Allocate("legacy"); err != nil {
		t.Fatal(err)
	}
	if err := store.PutDesired(&nodev1.InstanceSpec{InstanceId: "legacy", Generation: 2, Desired: nodev1.DesiredState_DESIRED_STATE_STOPPED}); err != nil {
		t.Fatal(err)
	}
	driver := &runtime.Preparing{Inner: runtime.NewFake(), Layout: layout, UIDs: uidTable}
	delete := &nodev1.DeleteInstance{InstanceId: "legacy", Generation: 3, PurgeData: true}
	first := New(store, driver, nil, 1)
	// No sink simulates a status dropped after the runtime and state commits.
	first.handleDelete(t.Context(), "legacy", delete)
	first.Close()
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(paths.Root); !os.IsNotExist(err) {
		t.Fatalf("initial purge failed: %v", err)
	}
	store, err = state.Open(stateDir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	if desired, err := store.GetDesired("legacy"); err != nil || desired != nil {
		t.Fatalf("initial agent state cleanup not durable: %v %v", desired, err)
	}
	var status *nodev1.InstanceStatus
	retry := New(store, driver, nil, 1)
	defer retry.Close()
	retry.Sink = func(st *nodev1.InstanceStatus) { status = st }
	retry.handleDelete(t.Context(), "legacy", delete)
	if status.GetInstanceId() != "legacy" || status.GetObservedGeneration() != 3 || status.GetPhase() != nodev1.InstancePhase_INSTANCE_PHASE_ABSENT {
		t.Fatalf("redelivery failed to reconstruct exact-generation completion: %v", status)
	}
}

func TestDeleteRespectsPurgeData(t *testing.T) {
	for _, purge := range []bool{false, true} {
		name := "preserve"
		if purge {
			name = "purge"
		}
		t.Run(name, func(t *testing.T) {
			st, err := state.Open(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = st.Close() }()
			layout := &storage.Layout{InstancesDir: t.TempDir()}
			paths, err := layout.Ensure("legacy", 0, 0)
			if err != nil {
				t.Fatal(err)
			}
			file := filepath.Join(paths.Home, "workspace", "sample.txt")
			if err := os.WriteFile(file, []byte("data"), 0600); err != nil {
				t.Fatal(err)
			}
			rec := New(st, &runtime.Preparing{Inner: runtime.NewFake(), Layout: layout}, nil, 1)
			var absent *nodev1.InstanceStatus
			rec.Sink = func(status *nodev1.InstanceStatus) {
				if status.GetPhase() == nodev1.InstancePhase_INSTANCE_PHASE_ABSENT {
					absent = status
				}
			}
			if err := rec.Delete(t.Context(), "legacy", 2, purge); err != nil {
				t.Fatal(err)
			}
			rec.Close()
			if absent.GetInstanceId() != "legacy" || absent.GetObservedGeneration() != 2 {
				t.Fatalf("expected generation-bound ABSENT status, got %v", absent)
			}
			got, err := os.ReadFile(file)
			if purge {
				if !os.IsNotExist(err) {
					t.Fatal("purge did not remove fixture:", err)
				}
			} else if err != nil || string(got) != "data" {
				t.Fatal("non-purging deletion lost fixture:", err)
			}
		})
	}
}
