package main

// 消息网络纳入正式部署：切换中保持维护离线，核心健康后按站点持久意图恢复。
// 状态写入收据与 data/config/message-network/，供 status/doctor 与 NAS 脚本共用。

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const (
	msgNetStatusDisabled           = "disabled"
	msgNetStatusPendingActivation  = "pending_activation"
	msgNetStatusMaintenanceOffline = "maintenance_offline"
	msgNetStatusDegraded           = "degraded"
	msgNetStatusContainersReady    = "containers_ready"
	msgNetStatusMessageReady       = "message_ready"

	msgNetIntentRel = "config/message-network/intent.json"
	msgNetStatusRel = "config/message-network/status.json"
)

// siteMessageNetwork：site.json 只表达启用意图、已验签材料目录与显式维护离线。
// 公开 WSS 仍由受信 access / AURIGA_COLLAB_PUBLIC_ORIGIN 决定，不在此重复。
type siteMessageNetwork struct {
	Enabled                  *bool   `json:"enabled,omitempty"`
	MaterialsDir             *string `json:"materialsDir,omitempty"`
	RootPublicFile           *string `json:"rootPublicFile,omitempty"`
	ProjectorIdentityKeyFile *string `json:"projectorIdentityKeyFile,omitempty"`
	ProjectorSealingKeyFile  *string `json:"projectorSealingKeyFile,omitempty"`
	MaintenanceOffline       *bool   `json:"maintenanceOffline,omitempty"`
}

// messageNetworkIntent 跨进程意图。EnabledConfigured 区分「未配置」与「显式 enabled:false」。
type messageNetworkIntent struct {
	EnabledConfigured        bool   `json:"enabledConfigured"`
	Enabled                  bool   `json:"enabled"`
	MaterialsDir             string `json:"materialsDir,omitempty"`
	RootPublicFile           string `json:"rootPublicFile,omitempty"`
	ProjectorIdentityKeyFile string `json:"projectorIdentityKeyFile,omitempty"`
	ProjectorSealingKeyFile  string `json:"projectorSealingKeyFile,omitempty"`
	MaintenanceOffline       bool   `json:"maintenanceOffline"`
	UpdatedAt                string `json:"updatedAt"`
}

type messageNetworkStatus struct {
	Status                   string `json:"status"`
	Reason                   string `json:"reason,omitempty"`
	Recovery                 string `json:"recovery,omitempty"`
	AnnouncementVerification string `json:"announcementVerification,omitempty"`
	EvidenceAt               string `json:"evidenceAt,omitempty"`
	UpdatedAt                string `json:"updatedAt"`
}

type receiptMessageNetwork struct {
	Status                   string `json:"status"`
	Reason                   string `json:"reason,omitempty"`
	Recovery                 string `json:"recovery,omitempty"`
	AnnouncementVerification string `json:"announcementVerification,omitempty"`
	EvidenceAt               string `json:"evidenceAt,omitempty"`
	UpdatedAt                string `json:"updatedAt"`
}

// messageNetworkOutcome：消息失败不挡部署；激活停机后核心恢复失败必须让部署失败。
type messageNetworkOutcome struct {
	Status  messageNetworkStatus
	CoreErr error
}

func (s messageNetworkStatus) toReceipt() *receiptMessageNetwork {
	return &receiptMessageNetwork{
		Status:                   s.Status,
		Reason:                   s.Reason,
		Recovery:                 s.Recovery,
		AnnouncementVerification: s.AnnouncementVerification,
		EvidenceAt:               s.EvidenceAt,
		UpdatedAt:                s.UpdatedAt,
	}
}

func messageNetworkDir(data string) string {
	return filepath.Join(data, "config", "message-network")
}

func messageNetworkIntentPath(data string) string { return filepath.Join(data, msgNetIntentRel) }
func messageNetworkStatusPath(data string) string { return filepath.Join(data, msgNetStatusRel) }
func messageNetworkInstallationDir(data string) string {
	return filepath.Join(data, "config", "message-network", "installation")
}

func collabSourcePending(data string) bool {
	_, err := os.Lstat(filepath.Join(data, "config", "collab-source.pending"))
	return err == nil
}

func stagedMsgnetInstallation(data string) bool {
	_, err := os.Lstat(filepath.Join(messageNetworkInstallationDir(data), "installation.json"))
	return err == nil
}

func collabSourceIsV2(data string) bool {
	_, err := os.Lstat(filepath.Join(data, "config", "collab-source", "msgnet-v2.marker"))
	return err == nil
}

func hasCompleteMsgnetV2RuntimeInputs(intent messageNetworkIntent) bool {
	return intent.RootPublicFile != "" && intent.ProjectorIdentityKeyFile != "" && intent.ProjectorSealingKeyFile != ""
}

func messageNetworkFromSite(cfg *siteConfig) messageNetworkIntent {
	intent := messageNetworkIntent{UpdatedAt: time.Now().UTC().Format(time.RFC3339)}
	if cfg == nil || cfg.Server == nil || cfg.Server.Install == nil || cfg.Server.Install.MessageNetwork == nil {
		return intent
	}
	mn := cfg.Server.Install.MessageNetwork
	if mn.Enabled != nil {
		intent.EnabledConfigured = true
		intent.Enabled = *mn.Enabled
	}
	if mn.MaintenanceOffline != nil {
		intent.MaintenanceOffline = *mn.MaintenanceOffline
	}
	if mn.MaterialsDir != nil {
		intent.MaterialsDir = strings.TrimSpace(*mn.MaterialsDir)
	}
	if mn.RootPublicFile != nil {
		intent.RootPublicFile = strings.TrimSpace(*mn.RootPublicFile)
	}
	if mn.ProjectorIdentityKeyFile != nil {
		intent.ProjectorIdentityKeyFile = strings.TrimSpace(*mn.ProjectorIdentityKeyFile)
	}
	if mn.ProjectorSealingKeyFile != nil {
		intent.ProjectorSealingKeyFile = strings.TrimSpace(*mn.ProjectorSealingKeyFile)
	}
	return intent
}

func syncMessageNetworkIntent(data string, cfg *siteConfig) (messageNetworkIntent, error) {
	if cfg == nil || cfg.Server == nil || cfg.Server.Install == nil || cfg.Server.Install.MessageNetwork == nil {
		if existing, err := readMessageNetworkIntent(data); err == nil {
			return existing, nil
		}
		return messageNetworkIntent{UpdatedAt: time.Now().UTC().Format(time.RFC3339)}, nil
	}
	intent := messageNetworkFromSite(cfg)
	if err := writeMessageNetworkIntent(data, intent); err != nil {
		return intent, err
	}
	return intent, nil
}

func writeMessageNetworkIntent(data string, intent messageNetworkIntent) error {
	if err := os.MkdirAll(messageNetworkDir(data), 0750); err != nil {
		return err
	}
	intent.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	raw, err := json.MarshalIndent(intent, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(messageNetworkIntentPath(data), append(raw, '\n'), 0600)
}

func readMessageNetworkIntent(data string) (messageNetworkIntent, error) {
	var intent messageNetworkIntent
	if err := readJSON(messageNetworkIntentPath(data), &intent); err != nil {
		return intent, err
	}
	return intent, nil
}

func writeMessageNetworkStatus(data string, st messageNetworkStatus) error {
	if err := os.MkdirAll(messageNetworkDir(data), 0750); err != nil {
		return err
	}
	st.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(messageNetworkStatusPath(data), append(raw, '\n'), 0600)
}

func readMessageNetworkStatus(data string) (messageNetworkStatus, error) {
	var st messageNetworkStatus
	if err := readJSON(messageNetworkStatusPath(data), &st); err != nil {
		return st, err
	}
	return st, nil
}

func messageNetworkRecoveryCommand(data, packageDir string) string {
	script := filepath.Join(packageDir, "deploy-nas", "scripts", "start-collab-network.sh")
	return fmt.Sprintf("AURIGA_DATA_ROOT=%q sh %q", data, script)
}

func messageNetworkActivateCommand(data, packageDir string) string {
	script := filepath.Join(packageDir, "deploy-nas", "scripts", "activate-collab.sh")
	return fmt.Sprintf("AURIGA_DATA_ROOT=%q sh %q", data, script)
}

func messageNetworkStageCommand(data, packageDir, materials string) string {
	script := filepath.Join(packageDir, "deploy-nas", "scripts", "stage-msgnet-installation.sh")
	return fmt.Sprintf("AURIGA_DATA_ROOT=%q sh %q %q", data, script, materials)
}

func resolveMessageNetworkDecision(data string, intent messageNetworkIntent) messageNetworkStatus {
	now := time.Now().UTC().Format(time.RFC3339)
	hasSource := collabSourcePresent(data)
	hasPending := collabSourcePending(data)
	st := messageNetworkStatus{UpdatedAt: now, AnnouncementVerification: "n/a"}

	if intent.MaintenanceOffline {
		st.Status = msgNetStatusMaintenanceOffline
		st.Reason = "site_maintenance_offline"
		st.Recovery = "清除 site.json server.install.messageNetwork.maintenanceOffline 后重新 deploy/start"
		return st
	}
	if intent.EnabledConfigured && !intent.Enabled {
		st.Status = msgNetStatusDisabled
		st.Reason = "explicitly_disabled"
		return st
	}
	if hasPending {
		st.Status = msgNetStatusPendingActivation
		st.Reason = "collab_source_pending"
		return st
	}
	if looksLikeMsgnetV2Installation(intent.MaterialsDir) && !collabSourceIsV2(data) {
		st.Status = msgNetStatusPendingActivation
		st.Reason = "v2_installation_awaiting_runtime"
		return st
	}
	if !hasSource {
		if intent.MaterialsDir != "" || stagedMsgnetInstallation(data) {
			st.Status = msgNetStatusPendingActivation
			if stagedMsgnetInstallation(data) {
				st.Reason = "v2_installation_awaiting_runtime"
			} else if intent.MaterialsDir != "" {
				st.Reason = "materials_ready_awaiting_activation"
			} else {
				st.Reason = "enabled_without_materials"
			}
			return st
		}
		if intent.EnabledConfigured && intent.Enabled {
			st.Status = msgNetStatusPendingActivation
			st.Reason = "enabled_without_materials"
			return st
		}
		st.Status = msgNetStatusDisabled
		if intent.EnabledConfigured {
			st.Reason = "explicitly_disabled"
		} else {
			st.Reason = "not_configured"
		}
		return st
	}
	// 有封存材料时仍须经本轮恢复脚本取证；此处只表示「可尝试恢复」。
	st.Status = msgNetStatusPendingActivation
	st.Reason = "materials_present_awaiting_live_evidence"
	return st
}

func (ops siteOps) siteMessageRestore() func(s state, intent messageNetworkIntent) messageNetworkOutcome {
	if ops.messageRestore != nil {
		return ops.messageRestore
	}
	return restoreMessageNetwork
}

// applyMessageNetworkAfterCore：默认消息失败不挡部署；返回非 nil 表示核心已被危及。
func applyMessageNetworkAfterCore(ops siteOps, s state, cfg *siteConfig, rc *siteReceipt, w io.Writer) error {
	intent, err := syncMessageNetworkIntent(s.Data, cfg)
	if err != nil {
		st := messageNetworkStatus{
			Status:                   msgNetStatusDegraded,
			Reason:                   "intent_sync_failed: " + err.Error(),
			Recovery:                 messageNetworkRecoveryCommand(s.Data, s.Package),
			UpdatedAt:                time.Now().UTC().Format(time.RFC3339),
			AnnouncementVerification: "n/a",
		}
		_ = writeMessageNetworkStatus(s.Data, st)
		if rc != nil {
			rc.MessageNetwork = st.toReceipt()
			rc.Notes = append(rc.Notes, "消息网络意图同步失败："+err.Error())
		}
		if w != nil {
			fmt.Fprintf(w, "消息网络意图同步失败（核心仍可用）：%v\n", err)
		}
		return nil
	}
	out := ops.siteMessageRestore()(s, intent)
	_ = writeMessageNetworkStatus(s.Data, out.Status)
	if rc != nil {
		rc.MessageNetwork = out.Status.toReceipt()
		rc.Notes = append(rc.Notes, fmt.Sprintf("消息网络状态=%s", out.Status.Status))
		if out.Status.Reason != "" {
			rc.Notes = append(rc.Notes, "消息网络原因："+out.Status.Reason)
		}
	}
	if w != nil {
		fmt.Fprintf(w, "消息网络：status=%s", out.Status.Status)
		if out.Status.Reason != "" {
			fmt.Fprintf(w, " reason=%s", out.Status.Reason)
		}
		fmt.Fprintln(w)
		if out.CoreErr != nil {
			fmt.Fprintf(w, "消息网络激活后核心恢复失败：%v\n", out.CoreErr)
		} else if out.Status.Status == msgNetStatusDegraded || out.Status.Status == msgNetStatusPendingActivation {
			if out.Status.Recovery != "" {
				fmt.Fprintf(w, "消息网络恢复入口：%s\n", out.Status.Recovery)
			}
			fmt.Fprintln(w, "消息网络未就绪不影响核心登录与模型服务")
		}
	}
	return out.CoreErr
}

func restoreMessageNetwork(s state, intent messageNetworkIntent) messageNetworkOutcome {
	st := resolveMessageNetworkDecision(s.Data, intent)
	switch st.Status {
	case msgNetStatusDisabled, msgNetStatusMaintenanceOffline:
		if collabSourcePresent(s.Data) || collabSourcePending(s.Data) {
			if _, output, err := runCollabNetworkMode(s, true); err != nil || !strings.Contains(output, "message_network=maintenance_offline") {
				st.Status = msgNetStatusDegraded
				st.Reason = "maintenance_stop_failed"
				st.Recovery = messageNetworkRecoveryCommand(s.Data, s.Package)
			}
		}
		return messageNetworkOutcome{Status: st}
	}

	if collabSourcePending(s.Data) {
		st.Recovery = "运行既有 collab 恢复流程，完成或清理已校验的待激活状态"
		return messageNetworkOutcome{Status: st}
	}
	if looksLikeMsgnetV2Installation(intent.MaterialsDir) {
		if err := stageMsgnetV2Installation(s, intent.MaterialsDir); err != nil {
			st.Status = msgNetStatusPendingActivation
			st.Reason = "v2_stage_failed: " + err.Error()
			st.Recovery = messageNetworkStageCommand(s.Data, s.Package, intent.MaterialsDir)
			return messageNetworkOutcome{Status: st}
		}
		if collabSourcePresent(s.Data) && !collabSourceIsV2(s.Data) {
			st.Reason = "v2_installation_staged_pending_legacy_migration"
			st.Recovery = "先用原根批准的计划完成 v1 迁移并核实数据库回执，再提供原根与投影器密钥执行 " + messageNetworkActivateV2Command(s.Data, s.Package) + " --after-migration"
			return messageNetworkOutcome{Status: st}
		}
	}
	if !collabSourcePresent(s.Data) {
		switch {
		case stagedMsgnetInstallation(s.Data):
			if hasCompleteMsgnetV2RuntimeInputs(intent) {
				if err := activateMsgnetV2Materials(s, intent); err != nil {
					var core *coreRestoreError
					if errors.As(err, &core) {
						st.Status = msgNetStatusDegraded
						st.Reason = "core_restore_failed_after_activation: " + core.Error()
						st.Recovery = "sudo ./auriga doctor；必要时 auriga rollback"
						return messageNetworkOutcome{Status: st, CoreErr: err}
					}
					st.Status = msgNetStatusPendingActivation
					st.Reason = "v2_activation_failed: " + err.Error()
					st.Recovery = messageNetworkActivateV2Command(s.Data, s.Package)
					return messageNetworkOutcome{Status: st}
				}
			} else {
				st.Status = msgNetStatusPendingActivation
				st.Reason = "v2_installation_staged_missing_root_seal"
				st.Recovery = "先完成独立原根登记与 v2 网关材料投影（配置 rootPublicFile、projectorIdentityKeyFile、projectorSealingKeyFile）；已有 v1 数据须按原流程迁移"
				return messageNetworkOutcome{Status: st}
			}
		case looksLikeLegacyCollabInput(intent.MaterialsDir):
			if err := activateMessageNetworkMaterials(s, intent.MaterialsDir); err != nil {
				var core *coreRestoreError
				if errors.As(err, &core) {
					st.Status = msgNetStatusDegraded
					st.Reason = "core_restore_failed_after_activation: " + core.Error()
					st.Recovery = "sudo ./auriga doctor；必要时 auriga rollback"
					return messageNetworkOutcome{Status: st, CoreErr: err}
				}
				st.Status = msgNetStatusPendingActivation
				st.Reason = "activation_failed: " + err.Error()
				st.Recovery = messageNetworkActivateCommand(s.Data, s.Package)
				return messageNetworkOutcome{Status: st}
			}
			if !collabSourcePresent(s.Data) {
				st.Reason = "activation_sealed_missing_source"
				st.Recovery = messageNetworkActivateCommand(s.Data, s.Package)
				return messageNetworkOutcome{Status: st}
			}
		default:
			if intent.MaterialsDir != "" {
				st.Reason = "materials_format_unrecognized"
			}
			st.Recovery = "materialsDir 须为已批准的 msgnet v2 finalize 目录或 legacy input.json 目录"
			return messageNetworkOutcome{Status: st}
		}
	}

	code, out, err := runCollabNetworkMode(s, false)
	return messageNetworkOutcome{Status: interpretCollabNetworkResult(s, code, out, err)}
}

type coreRestoreError struct{ err error }

func (e *coreRestoreError) Error() string { return e.err.Error() }
func (e *coreRestoreError) Unwrap() error { return e.err }

func interpretCollabNetworkResult(s state, code int, out string, err error) messageNetworkStatus {
	now := time.Now().UTC().Format(time.RFC3339)
	st := messageNetworkStatus{
		UpdatedAt:                now,
		EvidenceAt:               now,
		Recovery:                 messageNetworkRecoveryCommand(s.Data, s.Package),
		AnnouncementVerification: "n/a",
	}
	combined := out
	if err != nil && !strings.Contains(combined, err.Error()) {
		combined = strings.TrimSpace(combined + "\n" + err.Error())
	}
	switch {
	case strings.Contains(combined, "maintenance_requested"):
		st.Status = msgNetStatusMaintenanceOffline
		st.Reason = "maintenance_requested"
		return st
	case code == 0 && strings.Contains(combined, "message_network=READY"):
		st.Status = msgNetStatusMessageReady
		st.Reason = "announcement_verified"
		st.AnnouncementVerification = "passed"
		st.Recovery = ""
		return st
	case code == 2 || strings.Contains(combined, "SERVICES_READY") || strings.Contains(combined, "announcement_verification=pending"):
		st.Status = msgNetStatusContainersReady
		st.Reason = "announcement_verification_pending"
		st.AnnouncementVerification = "pending"
		return st
	case code == 0 && err == nil && !collabSourcePresent(s.Data):
		st.Status = msgNetStatusDisabled
		st.Reason = "not_configured"
		st.Recovery = ""
		return st
	case code == 0 && err == nil:
		st.Status = msgNetStatusContainersReady
		st.Reason = "services_started_without_announcement_proof"
		st.AnnouncementVerification = "pending"
		return st
	}
	reason := "restore_failed"
	if m := extractMessageNetworkReason(combined); m != "" {
		reason = m
	} else if err != nil {
		reason = err.Error()
	}
	st.Status = msgNetStatusDegraded
	st.Reason = reason
	if strings.Contains(combined, "announcement_verification_failed") {
		st.AnnouncementVerification = "failed"
	}
	return st
}

func extractMessageNetworkReason(out string) string {
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "message_network=degraded ") {
			rest := strings.TrimPrefix(line, "message_network=degraded ")
			if i := strings.Index(rest, ";"); i >= 0 {
				rest = rest[:i]
			}
			return strings.TrimSpace(rest)
		}
	}
	return ""
}

func looksLikeMsgnetV2Installation(dir string) bool {
	if strings.TrimSpace(dir) == "" {
		return false
	}
	_, err := os.Lstat(filepath.Join(dir, "installation.json"))
	return err == nil
}

func looksLikeLegacyCollabInput(dir string) bool {
	if strings.TrimSpace(dir) == "" {
		return false
	}
	_, err := os.Lstat(filepath.Join(dir, "input.json"))
	return err == nil
}

func stageMsgnetV2Installation(s state, materialsDir string) error {
	if err := checkConfigPath("server.install.messageNetwork.materialsDir", materialsDir); err != nil {
		return err
	}
	env := []string{
		"AURIGA_DATA_ROOT=" + s.Data,
		"NAS_ROOT=" + filepath.Join(s.Package, "deploy-nas"),
		"STACK_ENV=" + filepath.Join(s.Data, "stack.env"),
	}
	script := filepath.Join(s.Package, "deploy-nas/scripts/stage-msgnet-installation.sh")
	return command(os.Stdin, os.Stdout, env, "sh", script, materialsDir)
}

func messageNetworkActivateV2Command(data, packageDir string) string {
	script := filepath.Join(packageDir, "deploy-nas", "scripts", "activate-collab-v2.sh")
	return fmt.Sprintf("AURIGA_DATA_ROOT=%q sh %q", data, script)
}

func activateMsgnetV2Materials(s state, intent messageNetworkIntent) error {
	if intent.MaterialsDir != "" {
		if rel, err := filepath.Rel(intent.MaterialsDir, intent.RootPublicFile); err == nil && filepath.IsLocal(rel) {
			return errors.New("msgnet v2 root must come from an independent trusted file outside materialsDir")
		}
	}
	for field, path := range map[string]string{
		"server.install.messageNetwork.rootPublicFile":           intent.RootPublicFile,
		"server.install.messageNetwork.projectorIdentityKeyFile": intent.ProjectorIdentityKeyFile,
		"server.install.messageNetwork.projectorSealingKeyFile":  intent.ProjectorSealingKeyFile,
	} {
		if err := checkConfigPath(field, path); err != nil {
			return err
		}
	}
	envFile := filepath.Join(s.Data, "stack.env")
	if err := upsertStackEnv(envFile, map[string]string{
		"AURIGA_MSGNET_ROOT_PUBLIC_FILE":       intent.RootPublicFile,
		"AURIGA_MSGNET_PROJECTOR_IDENTITY_KEY": intent.ProjectorIdentityKeyFile,
		"AURIGA_MSGNET_PROJECTOR_SEALING_KEY":  intent.ProjectorSealingKeyFile,
	}); err != nil {
		return err
	}
	env := []string{
		"AURIGA_DATA_ROOT=" + s.Data,
		"NAS_ROOT=" + filepath.Join(s.Package, "deploy-nas"),
		"STACK_ENV=" + envFile,
		"AURIGA_MSGNET_INSTALLATION_DIR=" + messageNetworkInstallationDir(s.Data),
		"AURIGA_MSGNET_ROOT_PUBLIC_FILE=" + intent.RootPublicFile,
		"AURIGA_MSGNET_PROJECTOR_IDENTITY_KEY=" + intent.ProjectorIdentityKeyFile,
		"AURIGA_MSGNET_PROJECTOR_SEALING_KEY=" + intent.ProjectorSealingKeyFile,
	}
	var buf bytes.Buffer
	cmd := exec.Command("sh", filepath.Join(s.Package, "deploy-nas/scripts/activate-collab-v2.sh"))
	cmd.Env = append(os.Environ(), env...)
	cmd.Stdout = io.MultiWriter(os.Stdout, &buf)
	cmd.Stderr = io.MultiWriter(os.Stderr, &buf)
	err := cmd.Run()
	combined := buf.String()
	if err != nil && strings.Contains(combined, "core_restore_failed_after_activation_stop") {
		return &coreRestoreError{err: fmt.Errorf("%w；核心重启命令失败", err)}
	}
	if strings.Contains(combined, "collab_activation_core_stop_attempted") {
		if healthErr := waitDeployHealthyFor(s, 2*time.Minute); healthErr != nil {
			return &coreRestoreError{err: errors.Join(err, healthErr)}
		}
	}
	return err
}

func activateMessageNetworkMaterials(s state, materialsDir string) error {
	if err := checkConfigPath("server.install.messageNetwork.materialsDir", materialsDir); err != nil {
		return err
	}
	if looksLikeMsgnetV2Installation(materialsDir) {
		return errors.New("materialsDir 是 msgnet v2 installation.json，不能交给 activate-collab.sh")
	}
	envFile := filepath.Join(s.Data, "stack.env")
	if err := upsertStackEnv(envFile, map[string]string{"AURIGA_COLLAB_INPUT_DIR": materialsDir}); err != nil {
		return err
	}
	env := []string{
		"AURIGA_DATA_ROOT=" + s.Data,
		"NAS_ROOT=" + filepath.Join(s.Package, "deploy-nas"),
		"STACK_ENV=" + envFile,
		"AURIGA_COLLAB_INPUT_DIR=" + materialsDir,
	}
	var buf bytes.Buffer
	cmd := exec.Command("sh", filepath.Join(s.Package, "deploy-nas/scripts/activate-collab.sh"))
	cmd.Env = append(os.Environ(), env...)
	cmd.Stdout = io.MultiWriter(os.Stdout, &buf)
	cmd.Stderr = io.MultiWriter(os.Stderr, &buf)
	err := cmd.Run()
	combined := buf.String()
	if err != nil && strings.Contains(combined, "core_restore_failed_after_activation_stop") {
		return &coreRestoreError{err: fmt.Errorf("%w；核心重启命令失败", err)}
	}
	if strings.Contains(combined, "collab_activation_core_stop_attempted") {
		if healthErr := waitDeployHealthyFor(s, 2*time.Minute); healthErr != nil {
			return &coreRestoreError{err: errors.Join(err, healthErr)}
		}
	}
	return err
}

func upsertStackEnv(path string, updates map[string]string) error {
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	lines := strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n")
	seen := map[string]bool{}
	for i, line := range lines {
		key, _, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		if value, hit := updates[key]; hit {
			lines[i] = key + "=" + value
			seen[key] = true
		}
	}
	for key, value := range updates {
		if !seen[key] {
			lines = append(lines, key+"="+value)
		}
	}
	return writeFileAtomic(path, []byte(strings.Join(lines, "\n")), 0600)
}

func runCollabNetworkMode(s state, offline bool) (int, string, error) {
	var buf bytes.Buffer
	env := []string{
		"AURIGA_DATA_ROOT=" + s.Data,
		"NAS_ROOT=" + filepath.Join(s.Package, "deploy-nas"),
		"STACK_ENV=" + filepath.Join(s.Data, "stack.env"),
	}
	if offline {
		env = append(env, "AURIGA_MESSAGE_NETWORK_OFFLINE=1")
	}
	script := filepath.Join(s.Package, "deploy-nas/scripts/start-collab-network.sh")
	cmd := exec.Command("sh", script)
	cmd.Env = append(os.Environ(), env...)
	cmd.Stdout = io.MultiWriter(os.Stdout, &buf)
	cmd.Stderr = io.MultiWriter(os.Stderr, &buf)
	err := cmd.Run()
	code := 0
	if err != nil {
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			code = ee.ExitCode()
		} else {
			code = 1
		}
	}
	return code, buf.String(), err
}

func startCollabNetworkOffline(s state) error {
	_, _, err := runCollabNetworkMode(s, true)
	return err
}

// currentMessageNetworkView：展示用；无本轮证据时不得把历史 message_ready 当成当前就绪。
func currentMessageNetworkView(s state) messageNetworkStatus {
	intent, _ := readMessageNetworkIntent(s.Data)
	st, err := readMessageNetworkStatus(s.Data)
	if err != nil {
		return resolveMessageNetworkDecision(s.Data, intent)
	}
	switch st.Status {
	case msgNetStatusMessageReady, msgNetStatusContainersReady:
		if st.EvidenceAt == "" {
			st.Status = msgNetStatusDegraded
			st.Reason = "stale_status_missing_evidence"
			st.AnnouncementVerification = "n/a"
			return st
		}
		// 无实时探测时，仅当封存材料仍在且非显式关闭/维护时保留上次证据说明，并标注可能过期。
		if intent.MaintenanceOffline || intent.EnabledConfigured && !intent.Enabled || (looksLikeMsgnetV2Installation(intent.MaterialsDir) && !collabSourceIsV2(s.Data)) {
			return resolveMessageNetworkDecision(s.Data, intent)
		}
		if !collabSourcePresent(s.Data) {
			st.Status = msgNetStatusDegraded
			st.Reason = "stale_ready_without_materials"
			st.AnnouncementVerification = "n/a"
			return st
		}
		if st.Status == msgNetStatusMessageReady {
			st.Reason = "last_verified_evidence; confirm with start-collab-network.sh for live READY"
		}
		return st
	default:
		return st
	}
}

func printMessageNetworkStatusLine(w io.Writer, s state) {
	st := currentMessageNetworkView(s)
	fmt.Fprintf(w, "消息网络 status=%s", st.Status)
	if st.Reason != "" {
		fmt.Fprintf(w, " reason=%s", st.Reason)
	}
	if st.AnnouncementVerification != "" && st.AnnouncementVerification != "n/a" {
		fmt.Fprintf(w, " announcement=%s", st.AnnouncementVerification)
	}
	if st.EvidenceAt != "" {
		fmt.Fprintf(w, " evidenceAt=%s", st.EvidenceAt)
	}
	fmt.Fprintln(w)
}

func doctorMessageNetworkLine(s state) string {
	st := currentMessageNetworkView(s)
	switch st.Status {
	case msgNetStatusMessageReady:
		return "WARN 消息网络 — status=message_ready（" + st.Reason + "；请以本轮 start-collab-network/公告钩子为实时证据）"
	case msgNetStatusDisabled:
		return "INFO 消息网络 — status=disabled（" + st.Reason + "；核心登录与模型不受影响）"
	case msgNetStatusMaintenanceOffline:
		return "WARN 消息网络 — status=maintenance_offline（运维显式维护离线仍有效）"
	case msgNetStatusContainersReady:
		return "WARN 消息网络 — status=containers_ready（容器曾就绪，公告验签仍待/或证据非实时；核心仍可用）"
	case msgNetStatusPendingActivation:
		return "WARN 消息网络 — status=pending_activation（" + st.Reason + "；核心仍可用）"
	default:
		msg := "WARN 消息网络 — status=" + st.Status
		if st.Reason != "" {
			msg += "（" + st.Reason + "）"
		}
		msg += "；核心登录与模型仍可用"
		if st.Recovery != "" {
			msg += "；恢复：" + st.Recovery
		}
		return msg
	}
}

// verifyMsgnetInstallationDir 供单测复用：核对 finalize 目录闭包（与 verify-msgnet-installation.sh 同规则）。
func verifyMsgnetInstallationDir(dir string) error {
	specPath := filepath.Join(dir, "installation.json")
	raw, err := os.ReadFile(specPath)
	if err != nil {
		return err
	}
	sum := sha256.Sum256(raw)
	digest := hex.EncodeToString(sum[:])
	listed, err := os.ReadFile(filepath.Join(dir, "installation.sha256"))
	if err != nil {
		return err
	}
	fields := strings.Fields(string(listed))
	if len(fields) < 1 || fields[0] != digest {
		return errors.New("installation.sha256 与 installation.json 字节不符")
	}
	var spec map[string]json.RawMessage
	if err := json.Unmarshal(raw, &spec); err != nil {
		return err
	}
	var version int
	if err := json.Unmarshal(spec["version"], &version); err != nil || version != 1 {
		return errors.New("installation.json version 须为 1")
	}
	for _, key := range []string{"tenantId", "realm", "rootKid", "rootFingerprint", "kekId", "projectorIdentityId"} {
		var s string
		if err := json.Unmarshal(spec[key], &s); err != nil || strings.TrimSpace(s) == "" {
			return fmt.Errorf("缺少 %s", key)
		}
	}
	checkRef := func(name string, required bool) error {
		rawRef, ok := spec[name]
		if !ok {
			if required {
				return fmt.Errorf("缺少 %s", name)
			}
			return nil
		}
		var ref struct {
			Path   string `json:"path"`
			SHA256 string `json:"sha256"`
		}
		if err := json.Unmarshal(rawRef, &ref); err != nil {
			return err
		}
		if ref.Path == "" || strings.ContainsAny(ref.Path, `/\`) || ref.Path == "." || ref.Path == ".." {
			return fmt.Errorf("%s.path 须为相邻叶名", name)
		}
		b, err := os.ReadFile(filepath.Join(dir, ref.Path))
		if err != nil {
			return err
		}
		got := sha256.Sum256(b)
		if hex.EncodeToString(got[:]) != ref.SHA256 {
			return fmt.Errorf("%s 摘要不符", name)
		}
		return nil
	}
	for _, name := range []string{"authority", "control", "runtimePrivate", "kek", "identities"} {
		if err := checkRef(name, true); err != nil {
			return err
		}
	}
	return checkRef("nodeControlPins", false)
}

func loadSiteConfigIfPresent(data string) *siteConfig {
	if _, err := os.Lstat(defaultSiteConfigPath()); err != nil {
		return nil
	}
	cfg, _, err := loadSiteConfig("", siteInvocation{Root: true})
	if err != nil || cfg.Server == nil || filepath.Clean(cfg.Server.Data) != filepath.Clean(data) {
		return nil
	}
	return cfg
}
