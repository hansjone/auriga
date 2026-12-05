package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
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
			name:   "disabled",
			intent: messageNetworkIntent{},
			want:   msgNetStatusDisabled,
		},
		{
			name:   "maint offline wins",
			setup:  func(data string) { putFile(t, filepath.Join(data, "config/collab-source/activation.receipt"), "ok\n", 0600) },
			intent: messageNetworkIntent{Enabled: true, MaintenanceOffline: true},
			want:   msgNetStatusMaintenanceOffline,
		},
		{
			name:   "pending with materials",
			intent: messageNetworkIntent{Enabled: true, MaterialsDir: "/etc/auriga/msgnet-materials"},
			want:   msgNetStatusPendingActivation,
		},
		{
			name:   "materials present ready for restore",
			setup:  func(data string) { putFile(t, filepath.Join(data, "config/collab-source/activation.receipt"), "ok\n", 0600) },
			intent: messageNetworkIntent{Enabled: true},
			want:   msgNetStatusContainersReady,
		},
		{
			name:   "pending source",
			setup:  func(data string) { putFile(t, filepath.Join(data, "config/collab-source.pending/x"), "x\n", 0600) },
			intent: messageNetworkIntent{Enabled: true},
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
	if ready.Status != msgNetStatusMessageReady || ready.AnnouncementVerification != "passed" {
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
        "publicWssUrl": "wss://network.example.com/ws",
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
	bad := strings.Replace(raw, "wss://network.example.com/ws", "ws://insecure.example", 1)
	if _, err := parseSiteConfig([]byte(bad)); err == nil {
		t.Fatal("expected publicWssUrl scheme error")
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
	ops.messageRestore = func(_ state, intent messageNetworkIntent) messageNetworkStatus {
		restores++
		return messageNetworkStatus{Status: msgNetStatusDegraded, Reason: "injected_failure", Recovery: "retry", UpdatedAt: time.Now().UTC().Format(time.RFC3339)}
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
	ops.messageRestore = func(_ state, intent messageNetworkIntent) messageNetworkStatus {
		seenIntent = intent
		return resolveMessageNetworkDecision(s.Data, intent)
	}
	v := &dataVersions{Migrations: map[string]string{}, Formats: map[string]string{}}
	stubDataVersions(t, v, v)
	run, _ := testRun()
	if err := deploySwitch(context.Background(), ops, cfg, &s, prev, rec, run, nil); err != nil {
		t.Fatal(err)
	}
	if !seenIntent.MaintenanceOffline || run.receipt.MessageNetwork.Status != msgNetStatusMaintenanceOffline {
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
	ops.messageRestore = func(_ state, intent messageNetworkIntent) messageNetworkStatus {
		if intent.MaintenanceOffline {
			t.Fatal("maint should be cleared")
		}
		return messageNetworkStatus{Status: msgNetStatusMessageReady, Reason: "announcement_verified", AnnouncementVerification: "passed", UpdatedAt: time.Now().UTC().Format(time.RFC3339)}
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

func TestDeployFullAndContainersRestoreAfterOffline(t *testing.T) {
	for _, mode := range []string{switchModeFull, switchModeContainers} {
		t.Run(mode, func(t *testing.T) {
			s, _, rec, cfg := switchFixture(t)
			putFile(t, filepath.Join(s.Data, "config/collab-source/activation.receipt"), "fixture", 0600)
			restores := 0
			site := &recordingSite{}
			ops := site.ops()
			ops.siteCfg = cfg
			ops.messageRestore = func(_ state, intent messageNetworkIntent) messageNetworkStatus {
				restores++
				return messageNetworkStatus{Status: msgNetStatusContainersReady, Reason: "announcement_verification_pending", AnnouncementVerification: "pending", UpdatedAt: time.Now().UTC().Format(time.RFC3339)}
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
	if err != nil || !intent.Enabled || intent.MaterialsDir != "/etc/auriga/msgnet" {
		t.Fatalf("%+v %v", intent, err)
	}
	raw, err := os.ReadFile(messageNetworkIntentPath(data))
	if err != nil {
		t.Fatal(err)
	}
	var got messageNetworkIntent
	if err := json.Unmarshal(raw, &got); err != nil || !got.Enabled {
		t.Fatalf("%s %v", raw, err)
	}
}
