package runtime_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hansjone/auriga/infra/agent/internal/runtime"
	"github.com/hansjone/auriga/infra/agent/internal/storage"
	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
	"google.golang.org/protobuf/proto"
)

type persistentQuota struct{ fail bool }

func (q *persistentQuota) Ensure(_ context.Context, _ string, bytes, inodes int64) error {
	if q.fail || bytes != storage.MemberBytes || inodes != storage.MemberInodes {
		return errors.New("kernel quota readback failed")
	}
	return nil
}

func persistentIntent(member int) *nodev1.SharedDshRuntimeIntent {
	id := func(n string) string { return "00000000-0000-4000-8000-0000000000" + n }
	part := "03"
	if member == 2 {
		part = "04"
	}
	return &nodev1.SharedDshRuntimeIntent{SchemaVersion: 1, OperationId: id(part),
		Binding: &nodev1.SharedDshBinding{TenantId: id("01"), MemberId: id(part), PlacementId: id(part),
			PhysicalInstanceId: id("02"), Mode: nodev1.DshInstanceMode_DSH_INSTANCE_MODE_SHARED, Epoch: 1, Revision: 1},
		Action: "prepare-empty", CancelWaitSeconds: 30, ArchiveRetentionSeconds: 2592000, WorkspacePolicy: "empty", SessionPolicy: "discard"}
}

func persistentView(command *nodev1.SharedDshRuntimeIntent) *nodev1.SharedDshResourceView {
	return &nodev1.SharedDshResourceView{SchemaVersion: 1, Binding: proto.Clone(command.Binding).(*nodev1.SharedDshBinding),
		ViewId: command.OperationId, Source: "platform", AuthorizationSetDigest: "sha256:" + strings.Repeat("a", 64)}
}

func persistentFixture(t *testing.T) (*runtime.PersistentPools, *releaseEngine, *persistentQuota) {
	t.Helper()
	engine, docker, release := newReleaseEngine(t)
	docker.DataRoot = t.TempDir()
	quota := &persistentQuota{}
	layout := &storage.PoolLayout{Root: filepath.Join(docker.DataRoot, "pools"), Quota: quota}
	pools := &runtime.SharedPools{Layout: layout, Supervisor: docker}
	profile, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "deploy", "nas", "shared-runtime-profile.example.yml"))
	if err != nil {
		t.Fatal(err)
	}
	return &runtime.PersistentPools{Pools: pools, Driver: docker, UIDs: storage.NewUIDTable(release.dir),
		Chown: func(path string, uid, gid int) error {
			if uid != 200000 || gid != uid {
				t.Fatalf("incorrect pool ownership %d:%d", uid, gid)
			}
			if _, err := os.Stat(path); err != nil {
				t.Fatal(err)
			}
			return nil
		},
		Template:  &nodev1.InstanceSpec{Generation: 1, Dsh: release.dsh, Resources: &nodev1.Resources{MemoryMb: 512, CpuMillis: 500, Pids: 128}},
		Profile:   profile,
		Resources: &runtime.EmptyPoolResources{Root: layout.Root}}, engine, quota
}

func TestPersistentPoolTwoMembersAndRestartReuseOneSignedProcess(t *testing.T) {
	m, engine, _ := persistentFixture(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	first, second := persistentIntent(1), persistentIntent(2)
	if err := m.View(ctx, persistentView(first)); err != nil {
		t.Fatal(err)
	}
	if receipt, err := m.Prepare(ctx, first); err != nil || receipt.Outcome != "confirmed" {
		t.Fatalf("first start: %v", err)
	}
	mountpoint, err := m.Pools.Layout.Path(first.Binding.PhysicalInstanceId, "control", "meta", "skills-active", "current")
	if err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(mountpoint); err != nil || !info.IsDir() {
		t.Fatalf("nested read-only skills mountpoint missing before start: %v", err)
	}
	if err := m.View(ctx, persistentView(second)); err != nil {
		t.Fatal(err)
	}
	if receipt, err := m.Prepare(ctx, second); err != nil || receipt.Outcome != "confirmed" {
		t.Fatalf("join: %v", err)
	}
	engine.mu.Lock()
	creates, starts := engine.creates, len(engine.starts)
	engine.mu.Unlock()
	if creates != 1 || starts != 1 {
		t.Fatalf("created=%d started=%d", creates, starts)
	}
	cache := filepath.Join(m.Pools.Layout.Root, first.Binding.PhysicalInstanceId, "members", "message-trust", "ledger.json")
	if err := os.WriteFile(cache, []byte(`{"synthetic":"anti-rollback"}`), 0600); err != nil {
		t.Fatal(err)
	}
	legacyFiles := map[string]os.FileInfo{}
	for _, dir := range []string{"message-preferences", "message-inboxes"} {
		file := filepath.Join(m.Pools.Layout.Root, first.Binding.PhysicalInstanceId, "members", ".host", dir, "retained")
		if err := os.WriteFile(file, []byte("synthetic durable message state"), 0600); err != nil {
			t.Fatal("Host message directory not provisioned", dir, err)
		}
		// Host owns atomic migration. Node must preserve the old complete ledger
		// and its high-water values rather than moving or removing its inode.
		legacy := filepath.Join(m.Pools.Layout.Root, first.Binding.PhysicalInstanceId, "members", dir)
		if err := os.MkdirAll(legacy, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(legacy, "legacy.json"), []byte(`{"receipt":"retained","highWater":"11"}`), 0600); err != nil {
			t.Fatal(err)
		}
		info, err := os.Stat(filepath.Join(legacy, "legacy.json"))
		if err != nil {
			t.Fatal(err)
		}
		legacyFiles[dir] = info
	}
	record, err := m.Driver.Activation.Store.GetExecution(first.Binding.PhysicalInstanceId)
	if err != nil {
		t.Fatal(err)
	}
	before := record.ContainerID
	workspace, err := m.Pools.Layout.Workspace(first.Binding.PhysicalInstanceId, first.Binding.TenantId, first.Binding.MemberId, 1)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(workspace, "retained.txt"), []byte("synthetic member data"), 0600); err != nil {
		t.Fatal(err)
	}
	// Rebuild the authority around the same durable ledger, execution DB and Engine.
	recoveredDriver := runtime.NewDockerWithClient(m.Driver.Client, m.Driver.DataRoot)
	recoveredDriver.Policy, recoveredDriver.Activation = m.Driver.Policy, m.Driver.Activation
	reconnected := &runtime.PersistentPools{Pools: &runtime.SharedPools{Layout: m.Pools.Layout, Supervisor: recoveredDriver},
		Driver: recoveredDriver, UIDs: storage.NewUIDTable(filepath.Dir(m.UIDs.Path)), Template: m.Template, Profile: m.Profile, Ports: m.Ports, Resources: m.Resources, Chown: m.Chown}
	if receipt, err := reconnected.Prepare(ctx, first); err == nil || receipt == nil || receipt.Outcome != "unconfirmed" {
		t.Fatal("reconnect accepted stale resource snapshots")
	}
	if err := reconnected.View(ctx, persistentView(first)); err == nil {
		t.Fatal("partial resource snapshot accepted")
	}
	if err := reconnected.View(ctx, persistentView(second)); err != nil {
		t.Fatal(err)
	}
	if _, err := reconnected.Prepare(ctx, first); err != nil {
		t.Fatal(err)
	}
	reconnected.Watch(ctx)
	if raw, err := os.ReadFile(cache); err != nil || string(raw) != `{"synthetic":"anti-rollback"}` {
		t.Fatal("message trust ledger lost across restart", err)
	}
	for _, dir := range []string{"message-preferences", "message-inboxes"} {
		file := filepath.Join(m.Pools.Layout.Root, first.Binding.PhysicalInstanceId, "members", ".host", dir, "retained")
		if raw, err := os.ReadFile(file); err != nil || string(raw) != "synthetic durable message state" {
			t.Fatal("message state discarded across restart", dir, err)
		}
		legacy := filepath.Join(m.Pools.Layout.Root, first.Binding.PhysicalInstanceId, "members", dir, "legacy.json")
		if raw, err := os.ReadFile(legacy); err != nil || string(raw) != `{"receipt":"retained","highWater":"11"}` {
			t.Fatal("legacy receipts/highWater changed across restart", dir, err)
		}
		if info, err := os.Stat(legacy); err != nil || !os.SameFile(legacyFiles[dir], info) {
			t.Fatal("Node replaced the original legacy ledger inode", dir, err)
		}
	}
	after, err := m.Driver.Activation.Store.GetExecution(first.Binding.PhysicalInstanceId)
	if err != nil || after.ContainerID != before {
		t.Fatal("reconnect replaced execution")
	}
	engine.mu.Lock()
	defer engine.mu.Unlock()
	if engine.creates != 1 || len(engine.starts) != 1 || engine.containers[before]["running"] != true {
		t.Fatal("reopen or observation changed the process")
	}
	body := engine.containers[before]
	for _, value := range body["Env"].([]any) {
		text := value.(string)
		if strings.Contains(text, "TOKEN") || strings.Contains(text, "OWNER") || strings.Contains(text, "CREDENTIAL") {
			t.Fatal("personal material in process env")
		}
	}
	if _, err := os.ReadFile(filepath.Join(workspace, "retained.txt")); err != nil {
		t.Fatal(err)
	}
}

func TestPersistentPoolGuardianReplayWithoutFreshViews(t *testing.T) {
	m, _, _ := persistentFixture(t)
	ctx := context.Background()
	command := persistentIntent(1)
	if e := m.View(ctx, persistentView(command)); e != nil {
		t.Fatal(e)
	}
	if receipt, e := m.Prepare(ctx, command); e != nil || receipt.Outcome != "confirmed" {
		t.Fatal("shared start", e)
	}
	impact, e := m.Pools.Trip(ctx, command.Binding.PhysicalInstanceId, command.OperationId, "crash")
	if e != nil || impact.State != "stopped" {
		t.Fatal("guardian", e)
	}
	m.ResetViews()
	reports := make(chan *nodev1.SessionRequest, 4)
	m.Report = func(r *nodev1.SessionRequest) { reports <- r }
	m.Watch(ctx)
	select {
	case r := <-reports:
		if !proto.Equal(r.GetSharedDshGuardianImpact(), impact) {
			t.Fatal("wrong durable impact")
		}
	default:
		t.Fatal("blocked pool did not replay after reconnect")
	}
	stop := proto.Clone(command).(*nodev1.SharedDshRuntimeIntent)
	stop.Action = "stop-pool"
	if receipt, e := m.Prepare(ctx, stop); e != nil || receipt.Outcome != "confirmed" {
		t.Fatal("operation action scope conflicts with initial prepare", e)
	}
}

func TestPersistentDedicatedCannotBorrowSharedLauncher(t *testing.T) {
	m, engine, _ := persistentFixture(t)
	command := persistentIntent(1)
	command.Binding.Mode = nodev1.DshInstanceMode_DSH_INSTANCE_MODE_DEDICATED
	if err := m.View(t.Context(), persistentView(command)); err != nil {
		t.Fatal(err)
	}
	if receipt, err := m.Prepare(t.Context(), command); err == nil || receipt == nil || receipt.Outcome != "unconfirmed" {
		t.Fatal("dedicated borrowed the readonly shared launcher")
	}
	engine.mu.Lock()
	defer engine.mu.Unlock()
	if engine.creates != 0 || len(engine.starts) != 0 {
		t.Fatal("dedicated reached shared Engine startup")
	}
}

func TestPersistentPoolQuotaSnapshotReleaseAndProfileGates(t *testing.T) {
	for _, gate := range []string{"quota", "snapshot", "personal", "profile", "release", "resource", "ownership"} {
		t.Run(gate, func(t *testing.T) {
			m, engine, quota := persistentFixture(t)
			command := persistentIntent(1)
			view := persistentView(command)
			if gate == "quota" {
				quota.fail = true
			}
			if gate == "ownership" {
				m.Chown = func(string, int, int) error { return errors.New("synthetic EPERM") }
			}
			if gate == "personal" {
				m.Template.Secrets = &nodev1.Secrets{}
			}
			if gate == "profile" {
				m.Profile = []byte(strings.Replace(string(m.Profile), "name: auriga-dsh/shared\n", "name: auriga-dsh\n", 1))
			}
			if gate == "release" {
				m.Template.Dsh.ReleaseEnvelope.Signature.Value = "invalid"
			}
			if gate == "resource" {
				view.Resources = []*nodev1.SharedDshResource{{ResourceId: command.OperationId, LeaseId: command.OperationId, Digest: "sha256:" + strings.Repeat("a", 64), ExpiresAt: time.Now().Add(time.Hour).Unix()}}
			}
			if gate != "snapshot" {
				if err := m.View(context.Background(), view); err != nil {
					t.Fatal(err)
				}
			}
			if receipt, err := m.Prepare(context.Background(), command); err == nil && receipt != nil && receipt.Outcome == "confirmed" {
				t.Fatal("invalid runtime started")
			}
			engine.mu.Lock()
			defer engine.mu.Unlock()
			if engine.creates != 0 || len(engine.starts) != 0 {
				t.Fatal("gate failed after Engine mutation")
			}
		})
	}
}

type persistentFilesystem struct {
	*persistentQuota
	root string
}

func (s *persistentFilesystem) MountPool(_ context.Context, pool string) (storage.PoolMount, error) {
	root := filepath.Join(s.root, pool, "members")
	if err := os.MkdirAll(root, 0700); err != nil {
		return storage.PoolMount{}, err
	}
	return storage.PoolMount{Device: "/dev/loop7", Root: root}, nil
}

func TestPersistentExt4VolumeSharesTheDeviceAndRejectsRebinding(t *testing.T) {
	m, engine, quota := persistentFixture(t)
	m.Pools.Layout.Quota = &persistentFilesystem{persistentQuota: quota, root: m.Pools.Layout.Root}
	command := persistentIntent(1)
	if err := m.View(context.Background(), persistentView(command)); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Prepare(context.Background(), command); err != nil {
		t.Fatal(err)
	}
	name := "auriga-pool-" + command.Binding.PhysicalInstanceId
	engine.mu.Lock()
	volume := engine.volumes[name]
	if volume == nil || volume["Options"].(map[string]any)["device"] != "/dev/loop7" {
		t.Fatal("Engine did not mount the node-attested pool device")
	}
	volume["Options"].(map[string]any)["device"] = "/dev/loop8"
	engine.mu.Unlock()
	if receipt, err := m.Prepare(context.Background(), command); err == nil || receipt.Outcome != "unconfirmed" {
		t.Fatal("rebound volume was adopted")
	}
	engine.mu.Lock()
	defer engine.mu.Unlock()
	if engine.creates != 1 || len(engine.starts) != 1 {
		t.Fatal("recovery replaced the pool process")
	}
}

func TestPersistentPoolRejectsChangedProcessAndDoesNotRestartStoppedPool(t *testing.T) {
	for _, scenario := range []string{"changed", "stopped"} {
		t.Run(scenario, func(t *testing.T) {
			m, engine, _ := persistentFixture(t)
			command := persistentIntent(1)
			if err := m.View(context.Background(), persistentView(command)); err != nil {
				t.Fatal(err)
			}
			if _, err := m.Prepare(context.Background(), command); err != nil {
				t.Fatal(err)
			}
			engine.mu.Lock()
			if scenario == "changed" {
				engine.mode = "process-lifetime"
			} else {
				for _, container := range engine.containers {
					container["running"] = false
				}
			}
			engine.mu.Unlock()
			if _, err := m.Prepare(context.Background(), command); err == nil {
				t.Fatal("unexpected process was adopted")
			}
			engine.mu.Lock()
			defer engine.mu.Unlock()
			if len(engine.starts) != 1 || engine.creates != 1 {
				t.Fatal("pool was automatically replaced or restarted")
			}
		})
	}
}

type lostAuthorityAfterStart struct {
	runtime.PoolResourceVerifier
	engine *releaseEngine
}

func (v lostAuthorityAfterStart) Verify(ctx context.Context, pool string, views []*nodev1.SharedDshResourceView) error {
	v.engine.mu.Lock()
	started := len(v.engine.starts) > 0
	v.engine.mu.Unlock()
	if started {
		return errors.New("resource authority expired during activation")
	}
	return v.PoolResourceVerifier.Verify(ctx, pool, views)
}

func TestPersistentPoolRechecksAuthorityBeforePublishing(t *testing.T) {
	m, engine, _ := persistentFixture(t)
	m.Resources = lostAuthorityAfterStart{m.Resources, engine}
	var published int
	m.Publish = func(string, runtime.Endpoint) { published++ }
	command := persistentIntent(1)
	if err := m.View(t.Context(), persistentView(command)); err != nil {
		t.Fatal(err)
	}
	if receipt, err := m.Prepare(t.Context(), command); err == nil || receipt.GetOutcome() == "confirmed" || published != 0 {
		t.Fatal(receipt, err, published)
	}
	engine.mu.Lock()
	defer engine.mu.Unlock()
	if len(engine.starts) != 1 {
		t.Fatal("expected initial Engine activation")
	}
}

func TestPersistentPoolExpiredAuthorityProducesActualStopReceipt(t *testing.T) {
	m, engine, _ := persistentFixture(t)
	command := persistentIntent(1)
	if err := m.View(context.Background(), persistentView(command)); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Prepare(context.Background(), command); err != nil {
		t.Fatal(err)
	}
	var impact *nodev1.SharedDshGuardianImpact
	m.Report = func(report *nodev1.SessionRequest) {
		if report.GetSharedDshGuardianImpact() != nil {
			impact = report.GetSharedDshGuardianImpact()
		}
	}
	view := persistentView(command)
	view.Resources = []*nodev1.SharedDshResource{{ResourceId: command.OperationId, LeaseId: command.OperationId, Digest: "sha256:" + strings.Repeat("a", 64), ExpiresAt: time.Now().Add(-time.Second).Unix()}}
	if err := m.View(context.Background(), view); err == nil {
		t.Fatal("expired authority accepted")
	}
	if impact == nil || impact.State != "stopped" || impact.Reason != "resource-expired" {
		t.Fatal("missing actual guardian stop proof")
	}
	engine.mu.Lock()
	defer engine.mu.Unlock()
	for _, container := range engine.containers {
		if container["running"] == true {
			t.Fatal("expired pool remains running")
		}
	}
}

// restartedFilesystem models a new Agent mount namespace: member paths are
// absent until the node mounts the pool filesystem again.
type restartedFilesystem struct {
	*persistentFilesystem
	hidden string
}

func (s *restartedFilesystem) MountPool(ctx context.Context, pool string) (storage.PoolMount, error) {
	if s.hidden != "" {
		if err := os.Rename(s.hidden, filepath.Join(s.root, pool, "members")); err != nil {
			return storage.PoolMount{}, err
		}
		s.hidden = ""
	}
	return s.persistentFilesystem.MountPool(ctx, pool)
}

func TestPersistentPoolRemountsMembersBeforeTouchingWorkspacesAfterRestart(t *testing.T) {
	m, _, quota := persistentFixture(t)
	fs := &restartedFilesystem{persistentFilesystem: &persistentFilesystem{persistentQuota: quota, root: m.Pools.Layout.Root}}
	m.Pools.Layout.Quota = fs
	command := persistentIntent(1)
	ctx := context.Background()
	if err := m.View(ctx, persistentView(command)); err != nil {
		t.Fatal(err)
	}
	if receipt, err := m.Prepare(ctx, command); err != nil || receipt.Outcome != "confirmed" {
		t.Fatalf("first start: %v", err)
	}
	members := filepath.Join(m.Pools.Layout.Root, command.Binding.PhysicalInstanceId, "members")
	fs.hidden = members + ".unmounted"
	if err := os.Rename(members, fs.hidden); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(members, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(members); err != nil {
		t.Fatal(err)
	}
	m.ResetViews()
	if err := m.View(ctx, persistentView(command)); err != nil {
		t.Fatalf("reconnect touched member paths before remounting the pool: %v", err)
	}
}
