export const runtimeZh = {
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

  opsActualImages: '实际运行镜像',
  opsReportUnavailable: '此站点尚未提供服务状态。可联系运维检查状态上报配置。',
  opsReportEmpty: '尚未收到运行镜像清单。',
  opsImageId: '实际镜像摘要',
  opsSetup: '长任务执行中请等待回执后刷新；首次使用须由运维启用执行器。',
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
  opsServiceStatus: '服务状态',
  opsBackups: '备份与恢复',
  runtimeImages: '镜像',
  backupMissing:
    'PG 备份计划、执行器与结果存储尚未接入，暂不能手动触发或下载备份。',
  backupScope: '备份范围',
  backupScopeText:
    '归档包含已配置的 auriga、bifrost 数据库和无口令角色定义，实际范围见结果表。Agent 数据目录、资源包和部署密钥需要单独备份。恢复角色口令需要使用原密钥。',
  backupRestore: '恢复前检查',
  backupRestoreText:
    '请运维先确认目标库和维护窗口，备份当前数据后，在隔离的空库中用 pg_restore 验证归档、角色和扩展。按部署流程恢复后，检查数据库版本、登录、资源与 Agent 状态。此页仅提供指引。',
  backupDownload: '下载与保存',
  backupDownloadText:
    '由浏览器下载管理器流式保存，请查看浏览器下载结果并刷新审计。校验 SHA-256 后离线加密保存；恢复能力须经隔离演练验证。',
};
export const runtimeEn: Record<keyof typeof runtimeZh, string> = {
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
  opsActualImages: 'Running images',
  opsReportUnavailable:
    'Service status is unavailable on this site. Ask the operator to check reporting settings.',
  opsReportEmpty: 'No running image inventory has been reported yet.',
  opsImageId: 'Actual image digest',
  opsSetup:
    'Wait for running tasks before refreshing; initial use requires the host worker.',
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

  opsServiceStatus: 'Service status',
  opsBackups: 'Backup and restore',
  runtimeImages: 'Image',
  backupMissing:
    'PG backup schedules, execution and result storage are not connected. Manual backup and download are unavailable.',
  backupScope: 'Backup scope',
  backupScopeText:
    'Archives include configured auriga and bifrost databases and roles without passwords. Check the coverage column. Agent data directories, resource archives and deployment keys require separate backups.',
  backupRestore: 'Before restoring',
  backupRestoreText:
    'Confirm the database and maintenance window, then back up current data. Validate with pg_restore in an isolated empty database. Follow the restore procedure and verify the schema version, login, resources and agents. This page provides guidance only.',
  backupDownload: 'Download and retention',
  backupDownloadText:
    'Obtain the archive and checksum from controlled deployment backup storage, verify and retain offline. A backup inventory and successful restore validation are required to establish recoverability.',
};
