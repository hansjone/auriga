package main

// 消息网络纳入正式部署：切换中保持维护离线，核心健康后按站点持久意图恢复。
// 状态写入收据与 data/config/message-network/，供 status/doctor 与 NAS 脚本共用。

import (
	"bytes"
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
	msgNetStatusDisabled            = "disabled"
	msgNetStatusPendingActivation   = "pending_activation"
	msgNetStatusMaintenanceOffline  = "maintenance_offline"
	msgNetStatusDegraded            = "degraded"
	msgNetStatusContainersReady     = "containers_ready"
	msgNetStatusMessageReady        = "message_ready"

	msgNetIntentRel = "config/message-network/intent.json"
	msgNetStatusRel = "config/message-network/status.json"
)

// siteMessageNetwork：site.json 中仅表达启用意图、已验签材料引用、可选公开 WSS，以及显式维护离线。
type siteMessageNetwork struct {
	Enabled              *bool   `json:"enabled,omitempty"`
	MaterialsDir         *string `json:"materialsDir,omitempty"`
	PublicWssURL         *string `json:"publicWssUrl,omitempty"`
	MaintenanceOffline   *bool   `json:"maintenanceOffline,omitempty"`
}

// messageNetworkIntent 是写入受保护数据目录的跨进程意图（NAS start.sh 也读它）。
type messageNetworkIntent struct {
	Enabled              bool   `json:"enabled"`
	MaterialsDir         string `json:"materialsDir,omitempty"`
	PublicWssURL         string `json:"publicWssUrl,omitempty"`
	MaintenanceOffline   bool   `json:"maintenanceOffline"`
	UpdatedAt            string `json:"updatedAt"`
}

// messageNetworkStatus / receiptMessageNetwork：六态状态，供收据、status、doctor、T1.2 消费。
type messageNetworkStatus struct {
	Status                   string `json:"status"`
	Reason                   string `json:"reason,omitempty"`
	Recovery                 string `json:"recovery,omitempty"`
	AnnouncementVerification string `json:"announcementVerification,omitempty"`
	UpdatedAt                string `json:"updatedAt"`
}

type receiptMessageNetwork struct {
	Status                   string `json:"status"`
	Reason                   string `json:"reason,omitempty"`
	Recovery                 string `json:"recovery,omitempty"`
	AnnouncementVerification string `json:"announcementVerification,omitempty"`
	UpdatedAt                string `json:"updatedAt"`
}

func (s messageNetworkStatus) toReceipt() *receiptMessageNetwork {
	return &receiptMessageNetwork{
		Status:                   s.Status,
		Reason:                   s.Reason,
		Recovery:                 s.Recovery,
		AnnouncementVerification: s.AnnouncementVerification,
		UpdatedAt:                s.UpdatedAt,
	}
}

func messageNetworkDir(data string) string {
	return filepath.Join(data, "config", "message-network")
}

func messageNetworkIntentPath(data string) string {
	return filepath.Join(data, msgNetIntentRel)
}

func messageNetworkStatusPath(data string) string {
	return filepath.Join(data, msgNetStatusRel)
}

func collabSourcePending(data string) bool {
	_, err := os.Lstat(filepath.Join(data, "config", "collab-source.pending"))
	return err == nil
}

func messageNetworkFromSite(cfg *siteConfig) messageNetworkIntent {
	intent := messageNetworkIntent{UpdatedAt: time.Now().UTC().Format(time.RFC3339)}
	if cfg == nil || cfg.Server == nil || cfg.Server.Install == nil || cfg.Server.Install.MessageNetwork == nil {
		return intent
	}
	mn := cfg.Server.Install.MessageNetwork
	if mn.Enabled != nil {
		intent.Enabled = *mn.Enabled
	}
	if mn.MaintenanceOffline != nil {
		intent.MaintenanceOffline = *mn.MaintenanceOffline
	}
	if mn.MaterialsDir != nil {
		intent.MaterialsDir = strings.TrimSpace(*mn.MaterialsDir)
	}
	if mn.PublicWssURL != nil {
		intent.PublicWssURL = strings.TrimSpace(*mn.PublicWssURL)
	}
	return intent
}

// syncMessageNetworkIntent 把 site.json 意图落到数据目录；无 messageNetwork 段时不改写已有意图。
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

// resolveMessageNetworkDecision 在不执行恢复前判定目标状态（测试与 dry 路径复用）。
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
	if hasPending {
		st.Status = msgNetStatusPendingActivation
		st.Reason = "collab_source_pending"
		return st
	}
	if !hasSource {
		if intent.Enabled && intent.MaterialsDir != "" {
			st.Status = msgNetStatusPendingActivation
			st.Reason = "materials_ready_awaiting_activation"
			return st
		}
		if intent.Enabled {
			st.Status = msgNetStatusPendingActivation
			st.Reason = "enabled_without_materials"
			return st
		}
		st.Status = msgNetStatusDisabled
		st.Reason = "not_enabled"
		return st
	}
	// 有有效材料：由调用方执行恢复脚本后再细分 containers_ready / message_ready / degraded。
	st.Status = msgNetStatusContainersReady
	st.Reason = "materials_present"
	return st
}

func (ops siteOps) siteMessageRestore() func(s state, intent messageNetworkIntent) messageNetworkStatus {
	if ops.messageRestore != nil {
		return ops.messageRestore
	}
	return restoreMessageNetwork
}

// applyMessageNetworkAfterCore：核心健康后调用。失败只记状态，不返回错误（核心部署仍成功）。
func applyMessageNetworkAfterCore(ops siteOps, s state, cfg *siteConfig, rc *siteReceipt, w io.Writer) {
	intent, err := syncMessageNetworkIntent(s.Data, cfg)
	if err != nil {
		st := messageNetworkStatus{
			Status: msgNetStatusDegraded,
			Reason: "intent_sync_failed: " + err.Error(),
			Recovery: messageNetworkRecoveryCommand(s.Data, s.Package),
			UpdatedAt: time.Now().UTC().Format(time.RFC3339),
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
		return
	}
	st := ops.siteMessageRestore()(s, intent)
	_ = writeMessageNetworkStatus(s.Data, st)
	if rc != nil {
		rc.MessageNetwork = st.toReceipt()
		rc.Notes = append(rc.Notes, fmt.Sprintf("消息网络状态=%s", st.Status))
		if st.Reason != "" {
			rc.Notes = append(rc.Notes, "消息网络原因："+st.Reason)
		}
	}
	if w != nil {
		fmt.Fprintf(w, "消息网络：status=%s", st.Status)
		if st.Reason != "" {
			fmt.Fprintf(w, " reason=%s", st.Reason)
		}
		fmt.Fprintln(w)
		if st.Status == msgNetStatusDegraded || st.Status == msgNetStatusPendingActivation {
			if st.Recovery != "" {
				fmt.Fprintf(w, "消息网络恢复入口：%s\n", st.Recovery)
			}
			fmt.Fprintln(w, "消息网络未就绪不影响核心登录与模型服务")
		}
	}
}

// restoreMessageNetwork 按意图恢复：显式维护离线优先；首次启用走 activate；已激活站点复用原 realm 材料拉起。
func restoreMessageNetwork(s state, intent messageNetworkIntent) messageNetworkStatus {
	st := resolveMessageNetworkDecision(s.Data, intent)
	switch st.Status {
	case msgNetStatusDisabled, msgNetStatusMaintenanceOffline:
		if st.Status == msgNetStatusMaintenanceOffline {
			_, _, _ = runCollabNetworkMode(s, true)
		}
		return st
	case msgNetStatusPendingActivation:
		if !intent.Enabled || intent.MaterialsDir == "" || collabSourcePresent(s.Data) || collabSourcePending(s.Data) {
			if st.Recovery == "" {
				st.Recovery = messageNetworkActivateCommand(s.Data, s.Package)
			}
			return st
		}
		if err := activateMessageNetworkMaterials(s, intent.MaterialsDir); err != nil {
			st.Status = msgNetStatusPendingActivation
			st.Reason = "activation_failed: " + err.Error()
			st.Recovery = messageNetworkActivateCommand(s.Data, s.Package)
			return st
		}
		if !collabSourcePresent(s.Data) {
			st.Status = msgNetStatusPendingActivation
			st.Reason = "activation_sealed_missing_source"
			st.Recovery = messageNetworkActivateCommand(s.Data, s.Package)
			return st
		}
		// 激活可能短暂停过 platform/edge：先确保核心回到离线维护态再恢复消息。
		if err := nas(s, "start", "--network-offline"); err != nil {
			st.Status = msgNetStatusDegraded
			st.Reason = "core_restart_after_activation_failed: " + err.Error()
			st.Recovery = messageNetworkRecoveryCommand(s.Data, s.Package)
			return st
		}
		if err := waitDeployHealthyFor(s, 2*time.Minute); err != nil {
			st.Status = msgNetStatusDegraded
			st.Reason = "core_unhealthy_after_activation: " + err.Error()
			st.Recovery = messageNetworkRecoveryCommand(s.Data, s.Package)
			return st
		}
	}

	code, out, err := runCollabNetworkMode(s, false)
	return interpretCollabNetworkResult(s, code, out, err)
}

func interpretCollabNetworkResult(s state, code int, out string, err error) messageNetworkStatus {
	st := messageNetworkStatus{
		UpdatedAt:                time.Now().UTC().Format(time.RFC3339),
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
		st.Reason = "not_enabled"
		st.Recovery = ""
		return st
	case code == 0 && err == nil:
		// 脚本成功但未打印 READY（例如测试替身）：按容器就绪记，避免虚报消息就绪。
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

func activateMessageNetworkMaterials(s state, materialsDir string) error {
	if err := checkConfigPath("server.install.messageNetwork.materialsDir", materialsDir); err != nil {
		return err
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
	return command(os.Stdin, os.Stdout, env, "sh", filepath.Join(s.Package, "deploy-nas/scripts/activate-collab.sh"))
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

// runCollabNetworkMode：offline=true 等价切换中的维护离线；false 为正式恢复。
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

func printMessageNetworkStatusLine(w io.Writer, s state) {
	st, err := readMessageNetworkStatus(s.Data)
	if err != nil {
		intent, ierr := readMessageNetworkIntent(s.Data)
		if ierr != nil && !collabSourcePresent(s.Data) {
			fmt.Fprintf(w, "消息网络 status=%s reason=not_recorded\n", msgNetStatusDisabled)
			return
		}
		st = resolveMessageNetworkDecision(s.Data, intent)
	}
	fmt.Fprintf(w, "消息网络 status=%s", st.Status)
	if st.Reason != "" {
		fmt.Fprintf(w, " reason=%s", st.Reason)
	}
	if st.AnnouncementVerification != "" && st.AnnouncementVerification != "n/a" {
		fmt.Fprintf(w, " announcement=%s", st.AnnouncementVerification)
	}
	fmt.Fprintln(w)
}

func doctorMessageNetworkLine(s state) string {
	st, err := readMessageNetworkStatus(s.Data)
	if err != nil {
		intent, _ := readMessageNetworkIntent(s.Data)
		st = resolveMessageNetworkDecision(s.Data, intent)
	}
	switch st.Status {
	case msgNetStatusMessageReady:
		return "PASS 消息网络 — status=message_ready（公告验签与入口检查已通过）"
	case msgNetStatusDisabled:
		return "INFO 消息网络 — status=disabled（未启用；核心登录与模型不受影响）"
	case msgNetStatusMaintenanceOffline:
		return "WARN 消息网络 — status=maintenance_offline（运维显式维护离线仍有效）"
	case msgNetStatusContainersReady:
		return "WARN 消息网络 — status=containers_ready（容器已就绪，公告验签仍待通过；核心仍可用）"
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
