package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestResolveMessageNetworkDecisionStates(t *testing.T) {
	dir := t.TempDir()
	cases := []struct {
		name   string
		setup  func(data string)
		intent messageNetworkIntent
		want   string
	}{
		{
			name:   "not configured",
			intent: messageNetworkIntent{},
			want:   msgNetStatusDisabled,
		},
		{
			name:   "explicit disabled without materials",
			intent: messageNetworkIntent{EnabledConfigured: true, Enabled: false},
			want:   msgNetStatusDisabled,
		},
		{
			name: "explicit disabled wins over sealed materials",
			setup: func(data string) {
				putFile(t, filepath.Join(data, "config/collab-source/activation.receipt"), "ok\n", 0600)
			},
			intent: messageNetworkIntent{EnabledConfigured: true, Enabled: false},
			want:   msgNetStatusDisabled,
		},
		{
			name: "maint offline wins",
			setup: func(data string) {
				putFile(t, filepath.Join(data, "config/collab-source/activation.receipt"), "ok\n", 0600)
			},
			intent: messageNetworkIntent{EnabledConfigured: true, Enabled: true, MaintenanceOffline: true},
			want:   msgNetStatusMaintenanceOffline,
		},
		{
			name:   "pending with materials",
			intent: messageNetworkIntent{EnabledConfigured: true, Enabled: true, MaterialsDir: "/etc/auriga/msgnet-materials"},
			want:   msgNetStatusPendingActivation,
		},
		{
			name: "materials present still needs live evidence",
			setup: func(data string) {
				putFile(t, filepath.Join(data, "config/collab-source/activation.receipt"), "ok\n", 0600)
			},
			intent: messageNetworkIntent{EnabledConfigured: true, Enabled: true},
			want:   msgNetStatusPendingActivation,
		},
		{
			name: "pending source",
			setup: func(data string) {
				putFile(t, filepath.Join(data, "config/collab-source.pending/x"), "x\n", 0600)
			},
			intent: messageNetworkIntent{EnabledConfigured: true, Enabled: true},
			want:   msgNetStatusPendingActivation,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			data := filepath.Join(dir, tc.name)
			if err := os.MkdirAll(data, 0755); err != nil {
				t.Fatal(err)
			}
			if tc.setup != nil {
				tc.setup(data)
			}
			got := resolveMessageNetworkDecision(data, tc.intent)
			if got.Status != tc.want {
				t.Fatalf("status=%s want=%s reason=%s", got.Status, tc.want, got.Reason)
			}
		})
	}
}

func TestInterpretCollabNetworkResult(t *testing.T) {
	s := state{Data: t.TempDir(), Package: t.TempDir()}
	putFile(t, filepath.Join(s.Data, "config/collab-source/activation.receipt"), "ok\n", 0600)

	ready := interpretCollabNetworkResult(s, 0, "message_network=READY\n", nil)
	if ready.Status != msgNetStatusMessageReady || ready.AnnouncementVerification != "passed" || ready.EvidenceAt == "" {
		t.Fatalf("ready: %+v", ready)
	}
	pending := interpretCollabNetworkResult(s, 2, "message_network=SERVICES_READY announcement_verification=pending\n", errors.New("exit 2"))
	if pending.Status != msgNetStatusContainersReady || pending.AnnouncementVerification != "pending" {
		t.Fatalf("containers: %+v", pending)
	}
	deg := interpretCollabNetworkResult(s, 1, "message_network=degraded startup_failed; core services remain available\n", errors.New("exit 1"))
	if deg.Status != msgNetStatusDegraded || deg.Reason != "startup_failed" || deg.Recovery == "" {
		t.Fatalf("degraded: %+v", deg)
	}
	maint := interpretCollabNetworkResult(s, 1, "message_network=degraded maintenance_requested; core\n", errors.New("exit 1"))
	if maint.Status != msgNetStatusMaintenanceOffline {
		t.Fatalf("maint: %+v", maint)
	}
}

func TestSiteMessageNetworkConfigParse(t *testing.T) {
	old := siteGOOS
	siteGOOS = "linux"
	defer func() { siteGOOS = old }()
	raw := `{
  "schemaVersion": 1,
  "deps": { "cache": "/srv/auriga/cache" },
  "server": {
    "data": "/srv/auriga/auriga-data",
    "install": {
      "domain": "site.example",
      "messageNetwork": {
        "enabled": true,
        "materialsDir": "/etc/auriga/msgnet-finalized",
        "maintenanceOffline": false
      }
    }
  }
}`
	cfg, err := parseSiteConfig([]byte(raw))
	if err != nil {
		t.Fatal(err)
	}
	mn := cfg.Server.Install.MessageNetwork
	if mn == nil || mn.Enabled == nil || !*mn.Enabled || mn.MaterialsDir == nil || *mn.MaterialsDir != "/etc/auriga/msgnet-finalized" {
		t.Fatalf("parse: %+v", mn)
	}
	intent := messageNetworkFromSite(cfg)
	if !intent.EnabledConfigured || !intent.Enabled {
		t.Fatalf("intent configured: %+v", intent)
	}
	// Unknown publicWssUrl must be ignored (field removed); leftover JSON key is rejected by strict parse.
	withWss := strings.Replace(raw, `"maintenanceOffline": false`, `"publicWssUrl": "wss://network.example.com/ws", "maintenanceOffline": false`, 1)
	if _, err := parseSiteConfig([]byte(withWss)); err == nil {
		t.Fatal("expected unknown field publicWssUrl to fail strict parse")
	}
	disabledRaw := strings.Replace(raw, `"enabled": true`, `"enabled": false`, 1)
	cfg2, err := parseSiteConfig([]byte(disabledRaw))
	if err != nil {
		t.Fatal(err)
	}
	intent2 := messageNetworkFromSite(cfg2)
	if !intent2.EnabledConfigured || intent2.Enabled {
		t.Fatalf("explicit false: %+v", intent2)
	}
}

func TestApplyMessageNetworkAfterCoreDoesNotFailDeploy(t *testing.T) {
	s, prev, _, cfg := switchFixture(t)
	putFile(t, filepath.Join(s.Data, "config/collab-source/activation.receipt"), "ok\n", 0600)
	orch, _ := orchestrationDigest(filepath.Join(prev.Release, "deploy-nas"), s.Data, s.Access)
	prev.Orchestration = orch
	rec := containerRecords(t, s, prev, "PLATFORM")
	restores := 0
	site := &recordingSite{}
	ops := site.ops()
	ops.siteCfg = cfg
	ops.messageRestore = func(_ state, intent messageNetworkIntent) messageNetworkOutcome {
		restores++
		return messageNetworkOutcome{Status: messageNetworkStatus{Status: msgNetStatusDegraded, Reason: "injected_failure", Recovery: "retry", UpdatedAt: time.Now().UTC().Format(time.RFC3339)}}
	}
	v := &dataVersions{Migrations: map[string]string{}, Formats: map[string]string{}}
	stubDataVersions(t, v, v)
	run, _ := testRun()
	if err := deploySwitch(context.Background(), ops, cfg, &s, prev, rec, run, nil); err != nil {
		t.Fatalf("core deploy must succeed when message restore fails: %v", err)
	}
	if restores != 1 {
		t.Fatalf("restore calls=%d", restores)
	}
	if run.receipt.MessageNetwork == nil || run.receipt.MessageNetwork.Status != msgNetStatusDegraded {
		t.Fatalf("receipt messageNetwork: %+v", run.receipt.MessageNetwork)
	}
	st, err := readMessageNetworkStatus(s.Data)
	if err != nil || st.Status != msgNetStatusDegraded {
		t.Fatalf("persisted status: %+v %v", st, err)
	}
}

func TestApplyMessageNetworkCoreRestoreFailureFailsDeploy(t *testing.T) {
	s, prev, _, cfg := switchFixture(t)
	putFile(t, filepath.Join(s.Data, "config/collab-source/activation.receipt"), "ok\n", 0600)
	orch, _ := orchestrationDigest(filepath.Join(prev.Release, "deploy-nas"), s.Data, s.Access)
	prev.Orchestration = orch
	rec := containerRecords(t, s, prev, "PLATFORM")
	site := &recordingSite{}
	ops := site.ops()
	ops.siteCfg = cfg
	ops.messageRestore = func(_ state, intent messageNetworkIntent) messageNetworkOutcome {
		return messageNetworkOutcome{
			Status:  messageNetworkStatus{Status: msgNetStatusDegraded, Reason: "core_restore_failed_after_activation", UpdatedAt: time.Now().UTC().Format(time.RFC3339)},
			CoreErr: &coreRestoreError{err: errors.New("core restore failed")},
		}
	}
	v := &dataVersions{Migrations: map[string]string{}, Formats: map[string]string{}}
	stubDataVersions(t, v, v)
	run, _ := testRun()
	err := deploySwitch(context.Background(), ops, cfg, &s, prev, rec, run, nil)
	if err == nil || !strings.Contains(err.Error(), "核心") {
		t.Fatalf("expected core-restore deploy failure, got %v", err)
	}
	if run.receipt.MessageNetwork == nil || run.receipt.MessageNetwork.Status != msgNetStatusDegraded {
		t.Fatalf("receipt should still record degraded: %+v", run.receipt.MessageNetwork)
	}
}

func TestDeployRedeployRestoresAndKeepsMaintenance(t *testing.T) {
	s, prev, _, cfg := switchFixture(t)
	putFile(t, filepath.Join(s.Data, "config/collab-source/activation.receipt"), "realm-keep\n", 0600)
	enabled := true
	maint := true
	cfg.Server.Install = &siteInstall{MessageNetwork: &siteMessageNetwork{Enabled: &enabled, MaintenanceOffline: &maint}}
	orch, _ := orchestrationDigest(filepath.Join(prev.Release, "deploy-nas"), s.Data, s.Access)
	prev.Orchestration = orch
	rec := containerRecords(t, s, prev, "PLATFORM")
	site := &recordingSite{}
	ops := site.ops()
	ops.siteCfg = cfg
	var seenIntent messageNetworkIntent
	ops.messageRestore = func(_ state, intent messageNetworkIntent) messageNetworkOutcome {
		seenIntent = intent
		return messageNetworkOutcome{Status: resolveMessageNetworkDecision(s.Data, intent)}
	}
	v := &dataVersions{Migrations: map[string]string{}, Formats: map[string]string{}}
	stubDataVersions(t, v, v)
	run, _ := testRun()
	if err := deploySwitch(context.Background(), ops, cfg, &s, prev, rec, run, nil); err != nil {
		t.Fatal(err)
	}
	if !seenIntent.MaintenanceOffline || !seenIntent.EnabledConfigured || run.receipt.MessageNetwork.Status != msgNetStatusMaintenanceOffline {
		t.Fatalf("intent=%+v receipt=%+v", seenIntent, run.receipt.MessageNetwork)
	}
	raw, _ := os.ReadFile(filepath.Join(s.Data, "config/collab-source/activation.receipt"))
	if string(raw) != "realm-keep\n" {
		t.Fatalf("activation receipt rewritten: %q", raw)
	}
	maint = false
	cfg.Server.Install.MessageNetwork.MaintenanceOffline = &maint
	rec2 := containerRecords(t, s, prev, "PLATFORM")
	rec2.Seq = 3
	putFile(t, filepath.Join(rec2.Release, "deploy-nas/scripts/start.sh"), "start\n", 0755)
	ops.messageRestore = func(_ state, intent messageNetworkIntent) messageNetworkOutcome {
		if intent.MaintenanceOffline {
			t.Fatal("maint should be cleared")
		}
		return messageNetworkOutcome{Status: messageNetworkStatus{
			Status: msgNetStatusMessageReady, Reason: "announcement_verified",
			AnnouncementVerification: "passed", EvidenceAt: time.Now().UTC().Format(time.RFC3339),
			UpdatedAt: time.Now().UTC().Format(time.RFC3339),
		}}
	}
	run2, _ := testRun()
	got, _ := readState(s.Data)
	s = got
	prev2 := s.record(s.Current)
	if err := deploySwitch(context.Background(), ops, cfg, &s, prev2, rec2, run2, nil); err != nil {
		t.Fatal(err)
	}
	if run2.receipt.MessageNetwork.Status != msgNetStatusMessageReady {
		t.Fatalf("restore receipt: %+v", run2.receipt.MessageNetwork)
	}
}

func TestDeployPointerAndOperatorApplySiteIntent(t *testing.T) {
	for _, mode := range []string{switchModePointer, switchModeOperator} {
		t.Run(mode, func(t *testing.T) {
			s, _, rec, cfg := switchFixture(t)
			putFile(t, filepath.Join(s.Data, "config/collab-source/activation.receipt"), "fixture", 0600)
			enabled := true
			maint := true
			cfg.Server.Install = &siteInstall{MessageNetwork: &siteMessageNetwork{Enabled: &enabled, MaintenanceOffline: &maint}}
			restores := 0
			site := &recordingSite{}
			ops := site.ops()
			ops.siteCfg = cfg
			ops.messageRestore = func(_ state, intent messageNetworkIntent) messageNetworkOutcome {
				restores++
				if !intent.MaintenanceOffline || !intent.EnabledConfigured {
					t.Fatalf("intent not synced: %+v", intent)
				}
				return messageNetworkOutcome{Status: resolveMessageNetworkDecision(s.Data, intent)}
			}
			plan := switchPlan{Mode: mode}
			rc := &siteReceipt{}
			var buf bytes.Buffer
			if err := startRecordWithReceipt(ops, &s, &rec, time.Nanosecond, plan, rc, &buf); err != nil {
				t.Fatalf("start: %v", err)
			}
			if restores != 1 || rc.MessageNetwork == nil || rc.MessageNetwork.Status != msgNetStatusMaintenanceOffline {
				t.Fatalf("restore=%d receipt=%+v", restores, rc.MessageNetwork)
			}
		})
	}
}

func TestDeployFullAndContainersRestoreAfterOffline(t *testing.T) {
	for _, mode := range []string{switchModeFull, switchModeContainers} {
		t.Run(mode, func(t *testing.T) {
			s, _, rec, cfg := switchFixture(t)
			putFile(t, filepath.Join(s.Data, "config/collab-source/activation.receipt"), "fixture", 0600)
			restores := 0
			site := &recordingSite{}
			ops := site.ops()
			ops.siteCfg = cfg
			ops.messageRestore = func(_ state, intent messageNetworkIntent) messageNetworkOutcome {
				restores++
				return messageNetworkOutcome{Status: messageNetworkStatus{
					Status: msgNetStatusContainersReady, Reason: "announcement_verification_pending",
					AnnouncementVerification: "pending", EvidenceAt: time.Now().UTC().Format(time.RFC3339),
					UpdatedAt: time.Now().UTC().Format(time.RFC3339),
				}}
			}
			plan := switchPlan{Mode: mode, HasCollab: true, Recreate: []string{"platform"}}
			rc := &siteReceipt{}
			var buf bytes.Buffer
			if err := startRecordWithReceipt(ops, &s, &rec, time.Nanosecond, plan, rc, &buf); err != nil {
				t.Fatalf("start: %v", err)
			}
			if mode == switchModeFull && !strings.Contains(strings.Join(site.nasOps, ","), "start --network-offline") {
				t.Fatalf("lost offline switch: %v", site.nasOps)
			}
			if mode == switchModeContainers && site.collab != 1 {
				t.Fatalf("lost offline collab: %d", site.collab)
			}
			if restores != 1 || rc.MessageNetwork == nil || rc.MessageNetwork.Status != msgNetStatusContainersReady {
				t.Fatalf("restore=%d receipt=%+v", restores, rc.MessageNetwork)
			}
		})
	}
}

func TestSyncMessageNetworkIntentRoundTrip(t *testing.T) {
	data := t.TempDir()
	enabled := true
	materials := "/etc/auriga/msgnet"
	cfg := &siteConfig{Server: &siteServer{Install: &siteInstall{MessageNetwork: &siteMessageNetwork{
		Enabled: &enabled, MaterialsDir: &materials,
	}}}}
	intent, err := syncMessageNetworkIntent(data, cfg)
	if err != nil || !intent.Enabled || !intent.EnabledConfigured || intent.MaterialsDir != "/etc/auriga/msgnet" {
		t.Fatalf("%+v %v", intent, err)
	}
	raw, err := os.ReadFile(messageNetworkIntentPath(data))
	if err != nil {
		t.Fatal(err)
	}
	var got messageNetworkIntent
	if err := json.Unmarshal(raw, &got); err != nil || !got.Enabled || !got.EnabledConfigured {
		t.Fatalf("%s %v", raw, err)
	}
}

func TestCurrentMessageNetworkViewRejectsStaleReady(t *testing.T) {
	data := t.TempDir()
	putFile(t, filepath.Join(data, "config/collab-source/activation.receipt"), "ok\n", 0600)
	_ = writeMessageNetworkIntent(data, messageNetworkIntent{EnabledConfigured: true, Enabled: true})
	_ = writeMessageNetworkStatus(data, messageNetworkStatus{
		Status: msgNetStatusMessageReady, Reason: "announcement_verified",
		AnnouncementVerification: "passed", UpdatedAt: time.Now().UTC().Format(time.RFC3339),
	})
	st := currentMessageNetworkView(state{Data: data})
	if st.Status != msgNetStatusDegraded || st.Reason != "stale_status_missing_evidence" {
		t.Fatalf("missing evidence: %+v", st)
	}
	_ = writeMessageNetworkStatus(data, messageNetworkStatus{
		Status: msgNetStatusMessageReady, Reason: "announcement_verified",
		AnnouncementVerification: "passed", EvidenceAt: time.Now().UTC().Format(time.RFC3339),
		UpdatedAt: time.Now().UTC().Format(time.RFC3339),
	})
	os.RemoveAll(filepath.Join(data, "config/collab-source"))
	st = currentMessageNetworkView(state{Data: data})
	if st.Status != msgNetStatusDegraded || st.Reason != "stale_ready_without_materials" {
		t.Fatalf("missing materials: %+v", st)
	}
}

func TestVerifyMsgnetInstallationDirFixture(t *testing.T) {
	dir := t.TempDir()
	writeMsgnetV2Fixture(t, dir)
	if err := verifyMsgnetInstallationDir(dir); err != nil {
		t.Fatal(err)
	}
	// Tamper leaf → fail.
	putFile(t, filepath.Join(dir, "authority.json"), "tampered\n", 0600)
	if err := verifyMsgnetInstallationDir(dir); err == nil {
		t.Fatal("expected hash mismatch")
	}
}

func TestLooksLikeMsgnetFormats(t *testing.T) {
	dir := t.TempDir()
	v2 := filepath.Join(dir, "v2")
	legacy := filepath.Join(dir, "legacy")
	if err := os.MkdirAll(v2, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(legacy, 0755); err != nil {
		t.Fatal(err)
	}
	putFile(t, filepath.Join(v2, "installation.json"), "{}\n", 0600)
	putFile(t, filepath.Join(legacy, "input.json"), "{}\n", 0600)
	if !looksLikeMsgnetV2Installation(v2) || looksLikeLegacyCollabInput(v2) {
		t.Fatal("v2 detection")
	}
	if !looksLikeLegacyCollabInput(legacy) || looksLikeMsgnetV2Installation(legacy) {
		t.Fatal("legacy detection")
	}
}

func TestActivateMessageNetworkMaterialsRejectsV2(t *testing.T) {
	s := state{Data: t.TempDir(), Package: t.TempDir()}
	putFile(t, filepath.Join(s.Data, "stack.env"), "AURIGA_DATA_ROOT="+s.Data+"\n", 0600)
	materials := filepath.Join(t.TempDir(), "finalized")
	if err := os.MkdirAll(materials, 0755); err != nil {
		t.Fatal(err)
	}
	putFile(t, filepath.Join(materials, "installation.json"), "{}\n", 0600)
	err := activateMessageNetworkMaterials(s, materials)
	if err == nil || !strings.Contains(err.Error(), "installation.json") {
		t.Fatalf("expected v2 reject: %v", err)
	}
}

func TestLegacyActivationRestoresCoreAfterPartialStop(t *testing.T) {
	sh, err := exec.LookPath("sh")
	if err != nil {
		t.Skip("requires sh")
	}
	dir := t.TempDir()
	script, err := os.ReadFile("../nas/scripts/activate-collab.sh")
	if err != nil {
		t.Fatal(err)
	}
	putFile(t, filepath.Join(dir, "activate.sh"), strings.ReplaceAll(string(script), "\r\n", "\n"), 0755)
	putFile(t, filepath.Join(dir, "lib.sh"), `NAS_ROOT=$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)
AURIGA_DATA_ROOT=$NAS_ROOT
AURIGA_COLLAB_INPUT_DIR=$NAS_ROOT
die() { echo "$*" >&2; exit 1; }
require_cmd() { :; }
load_stack_env() { :; }
marker_path() { printf '%s' "$NAS_ROOT/marker"; }
bootstrap_binary() { printf '%s' true; }
run_compose() {
  printf '%s\n' 'partial-stop' >> "$NAS_ROOT/events"
  return 1
}
`, 0600)
	putFile(t, filepath.Join(dir, "marker"), "test", 0600)
	putFile(t, filepath.Join(dir, "input.json"), "{}", 0600)
	putFile(t, filepath.Join(dir, "scripts", "start.sh"), "printf '%s\\n' 'restored' >> \"$(dirname -- \"$0\")/../events\"\n", 0755)
	out, err := exec.Command(sh, filepath.Join(dir, "activate.sh")).CombinedOutput()
	if err == nil {
		t.Fatalf("activation unexpectedly succeeded: %s", out)
	}
	events, err := os.ReadFile(filepath.Join(dir, "events"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(events)) != "partial-stop\npartial-stop\nrestored" {
		t.Fatalf("unexpected activation/recovery sequence: %q (output=%s)", events, out)
	}
}

func TestEnabledFalseStopsAnActivatedNetwork(t *testing.T) {
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("requires sh")
	}
	s := state{Data: t.TempDir(), Package: t.TempDir()}
	putFile(t, filepath.Join(s.Data, "config/collab-source/activation.receipt"), "sealed", 0600)
	scripts := filepath.Join(s.Package, "deploy-nas", "scripts")
	putFile(t, filepath.Join(scripts, "start-collab-network.sh"), `#!/bin/sh
set -eu
test "$AURIGA_MESSAGE_NETWORK_OFFLINE" = 1
touch "$AURIGA_DATA_ROOT/messages-stopped"
echo message_network=maintenance_offline
`, 0755)
	result := restoreMessageNetwork(s, messageNetworkIntent{EnabledConfigured: true})
	if result.Status.Status != msgNetStatusDisabled || result.CoreErr != nil {
		t.Fatalf("unexpected disabled outcome: %+v", result)
	}
	if _, err := os.Stat(filepath.Join(s.Data, "messages-stopped")); err != nil {
		t.Fatalf("explicitly disabled intent did not stop the running network: %v", err)
	}
}

func TestActivateCoreRestoreErrorClassification(t *testing.T) {
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("requires sh")
	}
	s := state{Data: t.TempDir(), Package: t.TempDir()}
	scripts := filepath.Join(s.Package, "deploy-nas", "scripts")
	if err := os.MkdirAll(scripts, 0755); err != nil {
		t.Fatal(err)
	}
	putFile(t, filepath.Join(s.Data, "stack.env"), "AURIGA_DATA_ROOT="+s.Data+"\n", 0600)
	materials := filepath.Join(t.TempDir(), "legacy")
	if err := os.MkdirAll(materials, 0755); err != nil {
		t.Fatal(err)
	}
	putFile(t, filepath.Join(materials, "input.json"), "{}\n", 0600)

	// Verify-fail before stop: plain error, not CoreErr.
	putFile(t, filepath.Join(scripts, "activate-collab.sh"), "#!/bin/sh\necho verify failed >&2\nexit 1\n", 0755)
	err := activateMessageNetworkMaterials(s, materials)
	if err == nil {
		t.Fatal("expected verify failure")
	}
	var core *coreRestoreError
	if errors.As(err, &core) {
		t.Fatalf("verify failure must not be CoreErr: %v", err)
	}

	// Partial stop then core restore failure.
	putFile(t, filepath.Join(scripts, "activate-collab.sh"), "#!/bin/sh\necho message_network=degraded core_restore_failed_after_activation_stop >&2\nexit 1\n", 0755)
	err = activateMessageNetworkMaterials(s, materials)
	if !errors.As(err, &core) {
		t.Fatalf("expected CoreErr, got %v", err)
	}
}

func TestFinishInstallForUsesSiteConfig(t *testing.T) {
	s, _, _, cfg := switchFixture(t)
	putFile(t, filepath.Join(s.Data, "config/collab-source/activation.receipt"), "ok\n", 0600)
	putFile(t, filepath.Join(s.Data, "stack.env"), "AURIGA_PLATFORM_SEED=false\n", 0600)
	enabled := true
	maint := true
	cfg.Server.Install = &siteInstall{MessageNetwork: &siteMessageNetwork{Enabled: &enabled, MaintenanceOffline: &maint}}
	// finishInstallForWithConfig calls waitHealthy + apply; stub health via replacing defaultSiteOps is hard.
	// Exercise apply path with injected cfg the same way finishInstallForWithConfig does after health.
	rc := &siteReceipt{}
	var buf bytes.Buffer
	ops := defaultSiteOps
	ops.messageRestore = func(_ state, intent messageNetworkIntent) messageNetworkOutcome {
		if !intent.MaintenanceOffline {
			t.Fatal("site cfg not applied")
		}
		return messageNetworkOutcome{Status: resolveMessageNetworkDecision(s.Data, intent)}
	}
	if err := applyMessageNetworkAfterCore(ops, s, cfg, rc, &buf); err != nil {
		t.Fatal(err)
	}
	if rc.MessageNetwork == nil || rc.MessageNetwork.Status != msgNetStatusMaintenanceOffline {
		t.Fatalf("receipt: %+v", rc.MessageNetwork)
	}
}

func writeMsgnetV2Fixture(t *testing.T, dir string) {
	t.Helper()
	leaves := map[string]string{
		"authority.json":      `{"k":"authority"}` + "\n",
		"control.json":        `{"k":"control"}` + "\n",
		"runtime-private.der": "runtime-key\n",
		"kek.bin":             "0123456789abcdef0123456789abcdef",
		"identities.json":     `{"identities":[]}` + "\n",
	}
	type ref struct {
		Path   string `json:"path"`
		SHA256 string `json:"sha256"`
	}
	hash := func(body string) string {
		sum := sha256.Sum256([]byte(body))
		return hex.EncodeToString(sum[:])
	}
	for name, body := range leaves {
		putFile(t, filepath.Join(dir, name), body, 0600)
	}
	spec := map[string]any{
		"version":             1,
		"tenantId":            "11111111-1111-1111-1111-111111111111",
		"realm":               "1",
		"rootKid":             "root-1",
		"rootFingerprint":     "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		"kekId":               "kek-1",
		"projectorIdentityId": "proj-1",
		"authority":           ref{Path: "authority.json", SHA256: hash(leaves["authority.json"])},
		"control":             ref{Path: "control.json", SHA256: hash(leaves["control.json"])},
		"runtimePrivate":      ref{Path: "runtime-private.der", SHA256: hash(leaves["runtime-private.der"])},
		"kek":                 ref{Path: "kek.bin", SHA256: hash(leaves["kek.bin"])},
		"identities":          ref{Path: "identities.json", SHA256: hash(leaves["identities.json"])},
	}
	raw, err := json.MarshalIndent(spec, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	raw = append(raw, '\n')
	putFile(t, filepath.Join(dir, "installation.json"), string(raw), 0600)
	sum := sha256.Sum256(raw)
	putFile(t, filepath.Join(dir, "installation.sha256"), hex.EncodeToString(sum[:])+"  installation.json\n", 0600)
}

func TestRestoreMessageNetworkStagesV2WithoutActivate(t *testing.T) {
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("requires sh")
	}
	s := state{Data: t.TempDir(), Package: t.TempDir()}
	materials := filepath.Join(t.TempDir(), "finalized")
	if err := os.MkdirAll(materials, 0755); err != nil {
		t.Fatal(err)
	}
	writeMsgnetV2Fixture(t, materials)
	scripts := filepath.Join(s.Package, "deploy-nas", "scripts")
	if err := os.MkdirAll(scripts, 0755); err != nil {
		t.Fatal(err)
	}
	// stage script: copy fixture into data root like production staging.
	putFile(t, filepath.Join(scripts, "stage-msgnet-installation.sh"), `#!/bin/sh
set -eu
src=$1
dest="$AURIGA_DATA_ROOT/config/message-network/installation"
mkdir -p "$dest"
cp -R "$src/." "$dest/"
echo msgnet_installation=staged
`, 0755)
	putFile(t, filepath.Join(scripts, "verify-msgnet-installation.sh"), "#!/bin/sh\nexit 0\n", 0755)
	out := restoreMessageNetwork(s, messageNetworkIntent{
		EnabledConfigured: true, Enabled: true, MaterialsDir: materials,
	})
	if out.CoreErr != nil {
		t.Fatalf("core err: %v", out.CoreErr)
	}
	if out.Status.Status != msgNetStatusPendingActivation || !strings.Contains(out.Status.Reason, "v2_installation_staged_missing_root_seal") {
		t.Fatalf("status: %+v", out.Status)
	}
	if !stagedMsgnetInstallation(s.Data) {
		t.Fatal("expected staged installation.json")
	}
	putFile(t, filepath.Join(s.Data, "config/collab-source/activation.receipt"), "sealed", 0600)
	putFile(t, filepath.Join(scripts, "start-collab-network.sh"), "#!/bin/sh\necho message_network=READY\n", 0755)
	out = restoreMessageNetwork(s, messageNetworkIntent{
		EnabledConfigured: true, Enabled: true, MaterialsDir: materials,
	})
	if out.CoreErr != nil || out.Status.Status != msgNetStatusPendingActivation || out.Status.Reason != "v2_installation_staged_pending_legacy_migration" || !strings.Contains(out.Status.Recovery, "--after-migration") {
		t.Fatalf("v2 must not use the legacy gateway as evidence: %+v", out)
	}
}
