export const runtimeZh = {
  opsBackupCurrent: '本次备份',
  opsBackupUnlisted:
    '尚未查到本次任务，请刷新核对。历史备份不代表本次操作成功。',
  opsBackupInProgress: '已有任务排队、执行中或等待取消确认，请刷新查看结果。',
  opsBackupStale:
    '执行器上报时间异常，任务可能无法受理。请先刷新，并核对执行器和系统时钟。',
  opsWorkerMissing: '未收到执行器上报，请联系运维确认已启用备份执行器。',
  opsReportOld:
    '上报时间与浏览器时间相差过大。请刷新并检查上报配置和系统时钟。',
  opsBackupQueued: '排队中',
  opsBackupRunning: '执行中',
  opsBackupFailed: '失败',
  opsBackupSucceeded: '成功',
  opsMinimumSuccesses: '保底成功备份（份）',
  opsRetentionFloor:
    '自动清理至少保留最近 {count} 份成功备份；显式手动删除不受此保底限制。',
  opsSkippedDatabases: '未安装，已跳过',
  opsDownloadFailed: '下载未成功开始或被服务器拒绝，请刷新会话和审计后重试。',
  opsDownloadSubmitted:
    '下载已交给浏览器，请核对下载结果；若没有开始或中途失败，请刷新审计后重试。',
  opsRetentionCount: '最多保留（份）',
  opsRetentionDays: '最长保留（天）',
  opsFreeMiB: '最低剩余空间（MiB）',
  opsDelete: '删除备份',
  opsDeleteConfirm: '确认永久删除备份？授权立即撤销，文件由执行器清理。',
  opsCoverage: '覆盖范围',
  opsLegacy: '旧版单库归档',
  opsAudit: '下载与删除审计',
  opsStorageAlert: '备份存储告警，请检查磁盘与保留清理结果。',

  opsActualImages: '最近上报的镜像清单',
  opsSnapshot:
    '执行器采集容器运行状态和 Docker 健康检查。未配置健康检查的服务仅显示运行状态。',
  opsServiceHealth: '健康检查',
  opsHealthy: '健康',
  opsUnhealthy: '异常',
  opsStarting: '启动中',
  opsNotRunning: '未运行',
  opsNoHealth: '未上报',
  opsReportStale:
    '上报已超过 3 分钟或时钟异常，以下仅为历史快照。请刷新并检查部署执行器。',
  opsExpired: '快照过期',
  opsDisk: '备份存储可用空间',
  opsLowSpace: '空间不足',
  opsThreshold: '最低要求',
  opsTargetMissing: '本次上报未找到告警对象。',
  opsReportUnavailable: '此站点未提供镜像清单，请联系运维检查上报配置。',
  opsReportEmpty: '尚未收到运行镜像清单。',
  opsImageId: '实际镜像摘要',
  opsCheckResult:
    '请先刷新核对操作结果，再决定是否重试。页面不会自动重复提交。',
  opsCreated: '登记时间',
  opsBackupPlan: 'PG 备份计划',
  opsPlanEnabled: '启用定时备份',
  opsPlanDisabled: '关闭定时备份',
  opsInterval: '间隔（小时）',
  opsNext: '下次计划',
  opsBytes: '字节数',
  opsBackupNow: '立即备份',
  opsPlanInvalid:
    '保底数量须在 1 与保留份数之间；保留天数须覆盖备份间隔（天数×24≥小时数）；间隔 1–720 小时，保留 1–365 份、1–3650 天，空间阈值 64–1048576 MiB。',
  opsPlanConfirm: '确认修改 PG 备份计划？',
  opsBackupConfirm: '确认触发 PG 备份？备份将消耗数据库和磁盘资源。',
  opsDownloadConfirm:
    '确认下载数据库归档？需近期验证，授权仅限本会话一次使用、60 秒有效。',
  opsServiceStatus: '运行镜像',
  opsBackups: '数据库备份',
  runtimeImages: '镜像',
  backupScope: '备份范围',
  backupScopeText:
    '归档包含已配置的 auriga、bifrost 数据库和无口令角色定义，实际范围见结果表。Agent 数据目录、资源包和部署密钥需要单独备份。恢复角色口令需要使用原密钥。',
  backupRestore: '数据库恢复指引',
  backupRestoreText:
    '由运维核对归档校验值和备份范围，在隔离环境准备角色、扩展和空库，用 pg_restore 逐库试恢复。演练通过后再安排维护窗口，备份当前数据，按部署流程恢复并检查版本、登录、资源和 Agent 状态。本页不执行恢复。',
  backupDownload: '下载与保存',
  backupDownloadText:
    '由浏览器下载管理器流式保存，请查看浏览器下载结果并刷新审计。校验 SHA-256 后离线加密保存；恢复能力须经隔离演练验证。',
};
export const runtimeEn: Record<keyof typeof runtimeZh, string> = {
  opsBackupCurrent: 'This backup',
  opsBackupUnlisted:
    'This task is missing from the list. Refresh to verify its status.',
  opsBackupInProgress:
    'Another backup is queued, running or awaiting cancellation. Refresh to check its status.',
  opsBackupStale:
    'The worker report may be stale. Refresh and check the worker and system clock before proceeding.',
  opsWorkerMissing:
    'No worker report received. Ask your operator to check that the backup worker is enabled.',
  opsReportOld:
    'The report timestamp differs from the browser clock. Refresh and check reporting and system clocks.',
  opsBackupQueued: 'Queued',
  opsBackupRunning: 'Running',
  opsBackupFailed: 'Failed',
  opsBackupSucceeded: 'Succeeded',
  opsMinimumSuccesses: 'Minimum successful backups',
  opsRetentionFloor:
    'Automatic cleanup keeps at least the latest {count} successful backups. Explicit manual deletion can remove it.',
  opsSkippedDatabases: 'Not installed; skipped',
  opsDownloadFailed:
    'The download did not start or was rejected. Refresh the session and audit before retrying.',
  opsDownloadSubmitted:
    'Submitted to the browser. Check its download result; refresh the audit before retrying a failed or missing download.',
  opsRetentionCount: 'Maximum copies',
  opsRetentionDays: 'Maximum age (days)',
  opsFreeMiB: 'Minimum free space (MiB)',
  opsDelete: 'Delete backup',
  opsDeleteConfirm:
    'Permanently delete this backup? Download access is revoked immediately; the worker removes files.',
  opsCoverage: 'Coverage',
  opsLegacy: 'Legacy single database',
  opsAudit: 'Download and deletion audit',
  opsStorageAlert:
    'Backup storage alert. Check disk space and retention cleanup.',
  opsActualImages: 'Last reported image inventory',
  opsSnapshot:
    'The reporter collects container state and Docker health checks. Services without checks show runtime state only.',
  opsServiceHealth: 'Health check',
  opsHealthy: 'Healthy',
  opsUnhealthy: 'Unhealthy',
  opsStarting: 'Starting',
  opsNotRunning: 'Not running',
  opsNoHealth: 'Not reported',
  opsReportStale:
    'The report is over three minutes old or clocks disagree. This snapshot is historical. Refresh and check the deployment reporter.',
  opsExpired: 'Out of date',
  opsDisk: 'Backup storage available',
  opsLowSpace: 'Low space',
  opsThreshold: 'Minimum',
  opsTargetMissing: 'The alert subject is absent from this report.',
  opsReportUnavailable:
    'Image inventory is unavailable on this site. Ask the operator to check reporting settings.',
  opsReportEmpty: 'No running image inventory has been reported yet.',
  opsImageId: 'Actual image digest',
  opsCheckResult:
    'Refresh and check the outcome before trying again. Actions are never retried automatically.',
  opsCreated: 'Requested at',
  opsBackupPlan: 'PG backup schedule',
  opsPlanEnabled: 'Enable scheduled backups',
  opsPlanDisabled: 'Disable scheduled backups',
  opsInterval: 'Interval (hours)',
  opsNext: 'Next scheduled',
  opsBytes: 'Bytes',
  opsBackupNow: 'Back up now',
  opsPlanInvalid:
    'Minimum successes must be between one and maximum copies. Retention days × 24 must cover the backup interval. Use 1–720 hours, 1–365 copies, 1–3650 days and 64–1048576 MiB reserve.',
  opsPlanConfirm: 'Change the PG backup schedule?',
  opsBackupConfirm:
    'Trigger a PG backup? This uses database and disk resources.',
  opsDownloadConfirm:
    'Download the database archive? Recent verification is required. The grant is single-use, bound to this session, and expires in 60 seconds.',

  opsServiceStatus: 'Running images',
  opsBackups: 'Database backups',
  runtimeImages: 'Image',
  backupScope: 'Backup scope',
  backupScopeText:
    'Archives include configured auriga and bifrost databases and roles without passwords. Check the coverage column. Agent data directories, resource archives and deployment keys require separate backups.',
  backupRestore: 'Database recovery guide',
  backupRestoreText:
    'Have an operator verify the checksum and coverage. Prepare roles, extensions and empty databases in isolation. Rehearse each restore with pg_restore. After validation, schedule downtime, back up current data, follow the deployment recovery procedure and verify version, login, resources and agents. This page does not perform restores.',
  backupDownload: 'Download and retention',
  backupDownloadText:
    'Obtain the archive and checksum from controlled deployment backup storage, verify and retain offline. A backup inventory and successful restore validation are required to establish recoverability.',
};
