package runtime

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/hansjone/auriga/infra/agent/internal/state"
	"github.com/hansjone/auriga/infra/agent/internal/storage"
	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
	"google.golang.org/protobuf/proto"
)

type dedicatedInitialAbort struct {
	AttemptID string `json:"attemptId"`
}

// RecoverInitialDedicatedPreparation is restricted to a confirmed Engine
// failure before any preparation or DSH process ran. It retires only the
// exact failed helper, retains its journals, and preserves the release watermark.
func (d *Docker) RecoverInitialDedicatedPreparation(ctx context.Context, store *state.Store, dsh *nodev1.DshRuntime, instance, stoppedAgent, expect string) (state.RecoverySnapshot, error) {
	var zero state.RecoverySnapshot
	if d.Activation == nil || d.Activation.Store != store || !poolUUID.MatchString(instance) || !containerIDPattern.MatchString(stoppedAgent) {
		return zero, fmt.Errorf("initial preparation recovery requires the original store, dedicated pool, and stopped agent")
	}
	image, candidate, err := d.Activation.verify(dsh)
	if err != nil {
		return zero, err
	}
	snapshot, err := store.InspectInterruptedPreparation(instance, candidate)
	if err != nil {
		return zero, err
	}
	root := filepath.Join(d.DataRoot, "pools")
	layout := &storage.PoolLayout{Root: root}
	launchPath, err := layout.Path(instance, "control", "dedicated-launch-state")
	if err != nil {
		return zero, err
	}
	inspect := func(ctx context.Context, snapshot state.RecoverySnapshot) (string, string, string, error) {
		if err := d.verifyStoppedRecoveryAgent(ctx, stoppedAgent); err != nil {
			return "", "", "", err
		}
		launch, journal, err := d.readDedicatedPreparation(instance, &snapshot)
		if err != nil {
			return "", "", "", err
		}
		if launch == nil || journal == nil || launch.Binding.Mode != nodev1.DshInstanceMode_DSH_INSTANCE_MODE_DEDICATED || launch.Phase != "closing" || launch.Candidate != candidate || (launch.ImageID != image.ConfigID() && launch.ImageID != image.ManifestDigest()) || launch.ContainerID != "" || launch.ConfigDigest != "" || launch.PreviousHost != "" || journal.Phase != "closing" || !containerIDPattern.MatchString(journal.ContainerID) {
			return "", "", "", fmt.Errorf("recovery requires an exact failed initial dedicated preparation")
		}
		helper, err := d.inspectDedicatedCleanup(ctx, instance, launch, journal)
		if err != nil {
			return "", "", "", err
		}
		if !neverStartedFailedHelper(helper) {
			return "", "", "", fmt.Errorf("helper requires a definite Engine start failure before it ran")
		}
		if err := d.verifySolePreparation(ctx, layout, launchPath, instance, journal.ContainerID); err != nil {
			return "", "", "", err
		}
		evidence, err := json.Marshal([]any{snapshot.Expectation, stoppedAgent, launch, journal, helper["State"]})
		if err != nil {
			return "", "", "", err
		}
		return fmt.Sprintf("sha256:%x", sha256.Sum256(evidence)), journal.ContainerID, filepath.Join(filepath.Dir(launch.Meta), "aborted-launch-state"), nil
	}
	proof, _, _, err := inspect(ctx, snapshot)
	if err != nil {
		return zero, err
	}
	if expect != "" {
		if expect != proof {
			return zero, fmt.Errorf("initial preparation recovery expectation changed")
		}
		err = store.RecoverInterruptedPreparation(ctx, instance, snapshot.Expectation, candidate, func(ctx context.Context, current state.RecoverySnapshot) error {
			fresh, cid, archive, err := inspect(ctx, current)
			if err != nil {
				return err
			}
			if fresh != expect {
				return fmt.Errorf("initial preparation recovery expectation changed")
			}
			// Link first so both the original and retained attempt survive a failed removal.
			if err = os.Link(launchPath, archive); err != nil {
				return err
			}
			if err = unifiedSyncDirectory(filepath.Dir(archive)); err != nil {
				return err
			}
			if err = d.Client.containerRemove(ctx, cid, false, false); err != nil {
				return err
			}
			if err = d.verifySolePreparation(ctx, layout, launchPath, instance, ""); err != nil {
				return err
			}
			if err = unifiedAtomic(filepath.Join(filepath.Dir(launchPath), "dedicated-initial-abort"), dedicatedInitialAbort{AttemptID: filepath.Base(filepath.Dir(archive))}); err != nil {
				return err
			}
			if err = os.Remove(launchPath); err != nil {
				return err
			}
			return unifiedSyncDirectory(filepath.Dir(launchPath))
		})
		if err != nil {
			return zero, err
		}
	}
	snapshot.Expectation = proof
	return snapshot, nil
}

// RecoverInitialDedicatedBootstrap handles a different case from an unresolved
// helper start. The Engine recorded a DSH execution, and the process exited
// before the node recorded the process lifetime required to publish it.
func (d *Docker) RecoverInitialDedicatedBootstrap(ctx context.Context, store *state.Store, dsh *nodev1.DshRuntime, instance, stoppedAgent, expect string) (state.RecoverySnapshot, error) {
	var zero state.RecoverySnapshot
	if d.Activation == nil || d.Activation.Store != store || !poolUUID.MatchString(instance) || !containerIDPattern.MatchString(stoppedAgent) {
		return zero, fmt.Errorf("bootstrap recovery requires the original store, dedicated pool, and stopped agent")
	}
	if err := d.verifyStoppedRecoveryAgent(ctx, stoppedAgent); err != nil {
		return zero, err
	}
	image, candidate, err := d.Activation.verify(dsh)
	if err != nil {
		return zero, err
	}
	launch, journal, err := d.preparationForCleanup(instance)
	if err != nil {
		return zero, err
	}
	if launch == nil || journal == nil || launch.Binding.Mode != nodev1.DshInstanceMode_DSH_INSTANCE_MODE_DEDICATED || launch.Phase != "closing" || launch.Candidate != candidate || launch.ContainerID != "" || !uDigest.MatchString(launch.ConfigDigest) || launch.PreviousHost != "" || journal.Phase != "exited" {
		return zero, fmt.Errorf("no failed initial bootstrap journal")
	}
	if err = store.CheckReleaseExecution(candidate); err != nil {
		return zero, err
	}
	root := filepath.Join(d.DataRoot, "pools")
	control := filepath.Join(root, instance, "control")
	if err = storage.CheckNoSymlink(root, control); err != nil {
		return zero, err
	}
	if helper, err := d.inspectDedicatedCleanup(ctx, instance, launch, journal); err != nil || helper != nil {
		return zero, fmt.Errorf("preparation helper absence could not be confirmed")
	}
	record, err := store.GetExecution(instance)
	if err != nil || record == nil || !executionMatchesImage(record, image, candidate) || !proto.Equal(record.DSH, dsh) {
		return zero, fmt.Errorf("bootstrap recovery requires the exact signed execution record")
	}
	processPath := filepath.Join(control, "process-state")
	priorProcess, err := dedicatedRead(root, processPath, 4096)
	if err != nil && !os.IsNotExist(err) {
		return zero, err
	}
	if err == nil {
		var prior poolProcess
		if json.Unmarshal(priorProcess, &prior) != nil || !containerIDPattern.MatchString(prior.Container) || prior.Container == record.ContainerID || prior.PID < 1 || prior.StartedAt.IsZero() {
			return zero, fmt.Errorf("bootstrap recovery cannot retire an admitted or unverifiable process")
		}
		if old, err := d.Client.ContainerInspect(ctx, prior.Container); err != nil || old != nil {
			return zero, fmt.Errorf("bootstrap recovery requires the exact predecessor container to be absent")
		}
	}
	actual, err := d.verifyContainer(ctx, record)
	if err != nil {
		return zero, err
	}
	live, _ := actual["State"].(map[string]any)
	exit, haveExit := live["ExitCode"].(float64)
	if !definitelyStopped(actual) || live["Status"] != "exited" || live["Pid"] != float64(0) || !haveExit || exit == 0 || actual["RestartCount"] != float64(0) {
		return zero, fmt.Errorf("no definite failed bootstrap exit")
	}
	if byName, err := d.Client.ContainerInspect(ctx, containerName(instance)); err != nil || byName["Id"] != record.ContainerID {
		return zero, fmt.Errorf("bootstrap container name has changed")
	}
	all, err := d.Client.ContainerList(ctx, true, map[string][]string{"label": {"auriga.managed=true"}})
	if err != nil || len(all) != 1 || all[0]["Id"] != record.ContainerID {
		return zero, fmt.Errorf("unexpected managed container inventory during bootstrap recovery")
	}
	evidence, err := json.Marshal([]any{stoppedAgent, launch, journal, record, live, priorProcess})
	if err != nil {
		return zero, err
	}
	proof := fmt.Sprintf("sha256:%x", sha256.Sum256(evidence))
	if expect != "" {
		if proof != expect {
			return zero, fmt.Errorf("bootstrap recovery expectation changed")
		}
		path := filepath.Join(control, "dedicated-launch-state")
		archive := filepath.Join(filepath.Dir(launch.Meta), "aborted-launch-state")
		if err = os.Link(path, archive); err != nil {
			return zero, err
		}
		if len(priorProcess) != 0 {
			if err = os.Link(processPath, filepath.Join(filepath.Dir(archive), "superseded-process-state")); err != nil {
				return zero, err
			}
		}
		if err = unifiedSyncDirectory(filepath.Dir(archive)); err != nil {
			return zero, err
		}
		if err = d.Client.containerRemove(ctx, record.ContainerID, false, false); err != nil {
			return zero, err
		}
		if err = d.verifySolePreparation(ctx, &storage.PoolLayout{Root: root}, path, instance, ""); err != nil {
			return zero, err
		}
		if err = store.DeleteExecution(instance, record.ContainerID); err != nil {
			return zero, err
		}
		if err = unifiedAtomic(filepath.Join(control, "dedicated-initial-abort"), dedicatedInitialAbort{AttemptID: launch.AttemptID}); err != nil {
			return zero, err
		}
		if err = os.Remove(path); err != nil {
			return zero, err
		}
		if len(priorProcess) != 0 {
			if err = os.Remove(processPath); err != nil {
				return zero, err
			}
		}
		if err = unifiedSyncDirectory(control); err != nil {
			return zero, err
		}
	}
	return state.RecoverySnapshot{InstanceID: instance, Candidate: candidate, Expectation: proof}, nil
}

// Release the node-side maintenance gate only after the platform has accepted
// the exact pool stop and requested a fresh, empty workspace for the same role.
func (m *PersistentPools) releaseInitialDedicatedGate(ctx context.Context, b *nodev1.SharedDshBinding) error {
	pool := b.PhysicalInstanceId
	layout := m.Pools.Layout
	launchPath, err := m.dedicatedLaunchPath(pool)
	if err != nil {
		return err
	}
	marker, err := layout.Path(pool, "control", "dedicated-initial-abort")
	if err != nil {
		return err
	}
	var abort dedicatedInitialAbort
	var prior dedicatedLaunchState
	if err = unifiedRead(marker, &abort); os.IsNotExist(err) {
		if err = unifiedRead(launchPath, &prior); os.IsNotExist(err) {
			return nil
		} else if err != nil {
			return err
		}
		if proto.Equal(prior.Binding, b) || prior.Phase != "running" {
			return nil
		}
		abort.AttemptID = prior.AttemptID
	} else if err != nil || !poolUUID.MatchString(abort.AttemptID) {
		return fmt.Errorf("invalid dedicated initial abort record")
	}
	archive, err := layout.Path(pool, "control", "dedicated-preparations", abort.AttemptID, "aborted-launch-state")
	if err != nil {
		return err
	}
	aborted := prior
	if prior.Binding == nil {
		if err = unifiedRead(archive, &aborted); err != nil {
			return err
		}
	}
	if !validPoolBinding(aborted.Binding) || aborted.AttemptID != abort.AttemptID || !sameOperationIdentity(aborted.Binding, b) || b.Epoch <= aborted.Binding.Epoch || !newerOperationGeneration(aborted.Binding, b) {
		return fmt.Errorf("initial abort journal does not match the newer dedicated placement")
	}
	if err = m.Driver.Activation.Store.CheckReleaseExecution(aborted.Candidate); err != nil {
		return err
	}
	unlock, err := m.Driver.lockPoolProcess(ctx, pool)
	if err != nil {
		return err
	}
	defer unlock()
	m.Pools.mu.Lock()
	defer m.Pools.mu.Unlock()
	s, ledger, err := m.Pools.load(pool)
	if err != nil {
		return err
	}
	prep := s.Operations[b.PlacementId+"/prepare-empty"]
	if len(s.Bindings) != 1 || !proto.Equal(s.Bindings[b.MemberId], b) || (s.DedicatedMaintenance != nil && !proto.Equal(s.DedicatedMaintenance, aborted.Binding)) || len(s.Active) != 0 || len(s.Impacts) != 0 || len(s.Retiring) != 0 || s.RecoverySource != nil || poolStopPending(s) || m.Pools.stopping[pool] != 0 || prep == nil || prep.Pending || !proto.Equal(prep.Binding, b) || prep.Receipt.GetOutcome() != "confirmed" || !prep.Receipt.GetWorkspaceEmpty() {
		return fmt.Errorf("dedicated initial abort requires confirmed replacement workspace")
	}
	stopped := false
	for _, op := range s.Operations {
		if op.Action == "stop-pool" && op.StopFence > 0 && op.StopFence == s.Fence && op.Receipt.GetExecutionTreeStopped() && op.Receipt.GetOutcome() == "confirmed" && sameOperationIdentity(op.Binding, b) && newerOperationGeneration(op.Binding, b) {
			stopped = true
		}
	}
	if !stopped || !s.Contaminated {
		return fmt.Errorf("dedicated initial abort requires the current stop receipt")
	}
	if aborted.Phase == "running" {
		if err = m.retireStoppedDedicated(ctx, &aborted, launchPath, archive, marker); err != nil {
			return err
		}
	} else if r, err := m.Driver.Activation.Store.GetExecution(pool); err != nil || r != nil {
		return fmt.Errorf("dedicated execution exists or cannot be verified")
	} else if err = m.Driver.verifySolePreparation(ctx, layout, launchPath, pool, ""); err != nil {
		return err
	}
	directory, err := layout.Path(pool, "control", "host-relay")
	if err != nil {
		return err
	}
	host := filepath.Join(directory, "dedicated-host.json")
	// Retain the stopped host configuration and let normal admission render
	// the new binding. Persistent home and resource revision floors stay intact.
	if _, err = os.Lstat(host); err == nil {
		if err = storage.CheckNoSymlink(layout.Root, host); err != nil {
			return err
		}
		if err = os.Rename(host, filepath.Join(filepath.Dir(archive), "aborted-host.json")); err != nil {
			return err
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	materializer, ok := m.Resources.(*PoolMaterializer)
	if !ok {
		return fmt.Errorf("dedicated initial recovery requires the signed resource ledger")
	}
	if err = materializer.rebindInitialDedicated(aborted, b); err != nil {
		return err
	}
	s.Contaminated = false
	s.DedicatedMaintenance = nil
	if err = savePool(ledger, s); err != nil {
		return err
	}
	return os.Remove(marker)
}

// Only the recorded stopped lifetime for this placement may be retired. The
// caller holds the process and preparation fences. Retrying after a successful
// Engine removal still uses the original archived attempt and process proof.
func (m *PersistentPools) retireStoppedDedicated(ctx context.Context, prior *dedicatedLaunchState, launchPath, archive, marker string) error {
	pool := prior.Binding.PhysicalInstanceId
	path := filepath.Join(filepath.Dir(launchPath), "process-state")
	archivedProcess := filepath.Join(filepath.Dir(archive), "stopped-process-state")
	var saved poolProcess
	if err := unifiedRead(path, &saved); os.IsNotExist(err) {
		if err = unifiedRead(archivedProcess, &saved); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	if saved.Container != prior.ContainerID || saved.PID < 1 || saved.StartedAt.IsZero() {
		return fmt.Errorf("stopped dedicated process proof changed")
	}
	d := m.Driver
	store := d.Activation.Store
	r, err := store.GetExecution(pool)
	if err != nil {
		return err
	}
	// Recovery may run after a new signed template has been projected. Cleanup
	// must verify the stopped container against the original release.
	originalRuntime := m.Template.GetDsh()
	archivedRuntime := filepath.Join(filepath.Dir(archive), "stopped-runtime")
	if r != nil {
		originalRuntime = r.DSH
	} else {
		var savedRuntime nodev1.DshRuntime
		if err := unifiedRead(archivedRuntime, &savedRuntime); err == nil {
			originalRuntime = &savedRuntime
		} else if !os.IsNotExist(err) {
			return err
		}
	}
	image, candidate, err := d.Activation.verify(originalRuntime)
	if err != nil || candidate != prior.Candidate || (image.ConfigID() != prior.ImageID && image.ManifestDigest() != prior.ImageID) {
		return fmt.Errorf("stopped dedicated release proof changed")
	}
	main, err := d.Client.ContainerInspect(ctx, containerName(pool))
	if err != nil {
		return err
	}
	if r != nil && (r.ContainerID != prior.ContainerID || !executionMatchesImage(r, image, candidate)) {
		return fmt.Errorf("stopped dedicated execution record changed")
	}
	if main != nil {
		if r == nil || main["Id"] != r.ContainerID {
			return fmt.Errorf("unexpected dedicated main container")
		}
		actual, err := d.verifyContainer(ctx, r)
		if err != nil {
			return err
		}
		live, _ := actual["State"].(map[string]any)
		started, startErr := time.Parse(time.RFC3339Nano, stringValue(live["StartedAt"]))
		finished, endErr := time.Parse(time.RFC3339Nano, stringValue(live["FinishedAt"]))
		if !definitelyStopped(actual) || live["Status"] != "exited" || live["Pid"] != float64(0) || startErr != nil || endErr != nil || !started.Equal(saved.StartedAt) || finished.Before(started) {
			return fmt.Errorf("dedicated container has no matching stopped lifetime")
		}
	}
	if helper, err := d.inspectDedicatedCleanup(ctx, pool, prior, nil); err != nil || helper != nil {
		return fmt.Errorf("old dedicated helper is not confirmed absent")
	}
	if err = unifiedAtomic(archive, prior); err != nil {
		return err
	}
	if err = unifiedAtomic(archivedProcess, saved); err != nil {
		return err
	}
	if err = unifiedAtomic(archivedRuntime, originalRuntime); err != nil {
		return err
	}
	if err = unifiedAtomic(marker, dedicatedInitialAbort{AttemptID: prior.AttemptID}); err != nil {
		return err
	}
	if main != nil {
		if err = d.Client.containerRemove(ctx, prior.ContainerID, false, false); err != nil {
			return err
		}
	}
	for _, ref := range []string{prior.ContainerID, containerName(pool)} {
		if actual, err := d.Client.ContainerInspect(ctx, ref); err != nil || actual != nil {
			return fmt.Errorf("stopped dedicated process retirement unconfirmed")
		}
	}
	if r != nil {
		if err = store.DeleteExecution(pool, prior.ContainerID); err != nil {
			return err
		}
	}
	for _, file := range []string{path, launchPath} {
		if err = os.Remove(file); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	return unifiedSyncDirectory(filepath.Dir(launchPath))
}

func neverStartedFailedHelper(helper map[string]any) bool {
	s, _ := helper["State"].(map[string]any)
	started, startErr := time.Parse(time.RFC3339Nano, stringValue(s["StartedAt"]))
	finished, endErr := time.Parse(time.RFC3339Nano, stringValue(s["FinishedAt"]))
	failure := stringValue(s["Error"])
	mountFailed := strings.Contains(failure, "error during container init: error mounting ") && strings.Contains(failure, "create mountpoint for /run/auriga/") && strings.HasSuffix(failure, ": read-only file system")
	return definitelyStopped(helper) && s["Status"] == "created" && s["Pid"] == float64(0) && mountFailed && startErr == nil && endErr == nil && started.IsZero() && finished.IsZero()
}

func (d *Docker) verifySolePreparation(ctx context.Context, layout *storage.PoolLayout, launchPath, instance, cid string) error {
	main, err := d.Client.ContainerInspect(ctx, containerName(instance))
	if err != nil {
		return err
	}
	if main != nil {
		return fmt.Errorf("main DSH container prevents initial preparation recovery")
	}
	all, err := d.Client.ContainerList(ctx, true, map[string][]string{"label": {"auriga.managed=true"}})
	if err != nil {
		return err
	}
	if (cid == "" && len(all) != 0) || (cid != "" && (len(all) != 1 || all[0]["Id"] != cid)) {
		return fmt.Errorf("managed container inventory changed during initial preparation recovery")
	}
	pools, err := os.ReadDir(layout.Root)
	if err != nil {
		return err
	}
	for _, pool := range pools {
		if !poolUUID.MatchString(pool.Name()) {
			continue
		}
		path, err := layout.Path(pool.Name(), "control", "dedicated-launch-state")
		if err != nil {
			return err
		}
		if path == launchPath {
			continue
		}
		if _, err = os.Lstat(path); !os.IsNotExist(err) {
			return fmt.Errorf("another dedicated launch journal prevents initial preparation recovery")
		}
	}
	return ctx.Err()
}
