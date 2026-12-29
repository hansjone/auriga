const hints: Record<string, [string, string]> = {
  guardian_missing: [
    '当前宿主尚无可信 guardian，共享安装暂不可用。请用 Auriga 桌面启动器打开 DSH 后刷新。',
    'Shared install needs a trusted guardian. Open DSH via the Auriga desktop launcher, then refresh.',
  ],
  trust_roots_missing: [
    '签名信任根缺失或不可读。请管理员检查验签公钥后刷新。',
    'Cannot read trust roots. Ask an admin to check the public keys, then refresh.',
  ],
  trust_roots_invalid: [
    '签名信任根配置无效。请管理员核对公钥、格式与 kid。',
    'Invalid trust roots. Ask an admin to check keys, format and key IDs.',
  ],
  signature_invalid: [
    '资源签名、摘要、撤销或有效期校验失败。请检查本机时间，并联系管理员重新发布或续签。',
    'Signature, digest, revocation or expiry checks failed. Check your clock and ask an admin to publish or renew.',
  ],
  clock_skew: [
    '时钟偏差导致验签失败。请校准系统时间后刷新。',
    'Clock error during verification. Sync the clock and refresh.',
  ],
  trust_root_kid_missing: [
    '找不到对应的验签公钥（kid）。请更新信任根后重试。',
    'Missing public key (kid). Update trust roots and retry.',
  ],
  release_expired: [
    '签名或 24 小时租约已过期。请刷新重试，仍失败请管理员续签。',
    'Signature or 24h lease expired. Refresh or ask an admin to renew.',
  ],
  revocation_expired: [
    '吊销列表已过期。请刷新信任根并同步后重试。',
    'Revocation list expired. Refresh trust and sync, then retry.',
  ],
  artifact_revoked: [
    '管理员已吊销该版本或签名密钥，无法安装或启用。请升级。',
    'Version or signing key revoked. Upgrade to install or enable this resource.',
  ],
  rollback_detected: [
    '版本回滚或高水位冲突，已拒绝降级。请刷新选择最新版或申请管理员授权。',
    'Rollback or high-watermark conflict. Refresh for the latest version or request downgrade approval.',
  ],
  local_apply_timeout: [
    '安装超时。请在“诊断”中检查锁和队列，必要时使用自修复。',
    'Install timed out. Check locks and queues in Diagnostics or run self-repair.',
  ],
  platform_unreachable: [
    '平台不可达。请检查连接，刷新确认安装状态。',
    'Cannot reach the platform. Check the connection and refresh.',
  ],
  storage_unavailable: [
    '本机资源目录不可用。请确认是本机真实可写路径后刷新。',
    'Check that the resource directory is local and writable, then refresh.',
  ],
  host_busy: [
    '资源同步中。请等待同步完成，勿重复安装。',
    'The client is syncing shared resources. Please wait and do not resubmit installs.',
  ],
  state_conflict: [
    '资源版本或安装状态已变化。请刷新并重选精确版本。',
    'The resource version or installation state changed. Refresh and select the exact version again.',
  ],
  runtime_unavailable: [
    '平台连接尚未就绪。请重新登录后刷新。',
    'Platform unavailable. Sign in again and refresh.',
  ],
  installer_unavailable: [
    '安装组件未就绪。请更新并重启客户端。',
    'Installer unavailable. Update and restart the client.',
  ],
  unauthenticated: [
    '登录已失效，请重新登录后刷新。',
    'Your sign-in expired. Sign in again, then refresh.',
  ],
  forbidden: [
    '当前账号或设备没有资源访问权限。请刷新凭据后重试，仍失败请联系管理员。',
    'Your account or device is not authorized for resources. Refresh sign-in and retry, or ask an admin.',
  ],
  validation_failed: [
    '资源或请求格式无效。请刷新，仍失败请管理员检查版本。',
    'Resource or request format is invalid. Refresh or ask an admin to check versions.',
  ],
  not_found: [
    '资源或版本不可用，请刷新市场。',
    'Resource or version unavailable. Refresh the market.',
  ],
  rate_limited: [
    '请求过于频繁，请稍后手动刷新。',
    'Too many requests. Wait, then refresh manually.',
  ],
  apply_failed: [
    '本机操作失败。请刷新并查看诊断日志。',
    'Local operation failed. Refresh and check logs.',
  ],
  plugin_install_network: [
    '依赖下载失败，请检查安装源和代理。',
    'Dependency download failed. Check the registry and proxy.',
  ],
  plugin_install_timeout: [
    '安装超时，请检查网络。',
    'Install timed out. Check your connection.',
  ],
  plugin_install_offline_metadata: [
    '离线缓存缺少依赖信息。请管理员补齐后重试。',
    'Missing dependency metadata in the offline cache. Ask an admin to restore it.',
  ],
  plugin_install_offline_archive: [
    '离线缓存缺少依赖安装包。请管理员补齐后重试。',
    'Missing dependency archive in the offline cache. Ask an admin to restore it.',
  ],
  plugin_install_dependency: [
    '安装源缺少所需的依赖版本。',
    'The registry is missing a required dependency version.',
  ],
  plugin_install_disk_full: ['磁盘空间不足。', 'The disk is full.'],
  plugin_install_permission: [
    '没有插件目录写入权限。',
    'Cannot write to the plugin directory.',
  ],
  plugin_install_build_blocked: [
    '依赖安装脚本未经批准。',
    'A dependency install script requires approval.',
  ],
  plugin_install_incompatible: [
    '插件不兼容此 DSH 版本。',
    'Incompatible DSH version.',
  ],
  plugin_platform_incompatible: [
    '此插件不支持目标系统。',
    'Unsupported operating system.',
  ],
  plugin_schema_invalid: [
    '插件已写入，配置不兼容，DSH 激活失败。请作者修正 JSON Schema 后重新发布。',
    'Installed but inactive. Ask the author to fix the JSON schema and republish.',
  ],
  plugin_activation_failed: [
    '插件已写入，DSH 激活失败。请到“状态”页检查组件错误或联系作者。',
    'Installed but inactive. Check component errors in Status or contact the author.',
  ],
  plugin_version_mismatch: [
    '升级未生效。请刷新并核对本机版本。',
    'Upgrade failed. Refresh and check the installed version.',
  ],
  guardian_lease_expired: [
    '守护器租约已过期，共享技能未激活。请刷新在线授权并同步，或重启桌面端。',
    'Guardian lease expired. To activate shared skills, refresh trust and sync or restart Desktop.',
  ],
  fresh_trust_required: [
    '守护器需本次启动后签发的授权才能恢复共享技能。请刷新在线授权并同步。',
    'Shared skills require trust issued since startup. Refresh trust and sync.',
  ],
  guardian_verification_failed: [
    '守护器校验失败，共享技能仍被隔离。请检查诊断或刷新在线授权。',
    'Guardian verification failed. Shared skills remain isolated. Check Diagnostics or refresh trust.',
  ],
  identity_changed: [
    '账号或主机已变更，守护器已隔离共享技能。请重新登录并刷新同步。',
    'Account or host changed. Shared skills are isolated. Sign in again and refresh.',
  ],
  plugin_install_cancelled: ['安装已取消。', 'Install cancelled.'],
  plugin_not_active: [
    'DSH 未确认插件加载，请查看日志。',
    'DSH could not confirm plugin activation.',
  ],
  archive_invalid_format: [
    '插件包须为标准 USTAR .tgz，且大小与压缩比不超限。',
    'Use a USTAR .tgz within size and compression limits.',
  ],
  archive_manifest_mismatch: [
    'package.json 与发布版本不符或缺少 dsh.bundle.patch。',
    'Release mismatch in package.json or missing dsh.bundle.patch.',
  ],
  archive_scripts_disallowed: [
    '插件或依赖的 package.json 含禁用脚本或构建钩子。',
    'Disallowed scripts or build hooks in plugin or dependency package.json.',
  ],
  archive_unbundled_dependency: [
    '有外部依赖未打包进 bundledDependencies / node_modules。',
    'Missing bundled dependency in node_modules.',
  ],
  archive_peer_disallowed: [
    'peerDependencies 仅支持 @deepseek-ai/dsh*。',
    'Only @deepseek-ai/dsh* peer dependencies are supported.',
  ],
  internal_error: [
    '操作未完成。请刷新核对状态，仍失败请将关联编号交给管理员。',
    'Refresh to check status. If this persists, send the trace ID to an admin.',
  ],
};
export class ResourceDiagnosticError extends Error {
  readonly reason: string;
  readonly trace?: string;
  readonly detail?: string;
  constructor(reason: string, trace?: string, detail?: string) {
    super(detail || reason);
    this.reason = Object.hasOwn(hints, reason) ? reason : 'internal_error';
    this.trace =
      typeof trace === 'string' && /^[a-f0-9]{32}$/.test(trace)
        ? trace
        : undefined;
    this.detail =
      typeof detail === 'string' && detail.trim() ? detail.trim() : undefined;
  }
}
export async function resourceResponseError(response: Response) {
  const body = await response.json().catch(() => ({}));
  const byStatus: Record<number, string> = {
    400: 'validation_failed',
    401: 'unauthenticated',
    403: 'forbidden',
    404: 'not_found',
    409: 'state_conflict',
    412: 'state_conflict',
    422: 'signature_invalid',
    429: 'rate_limited',
    503: 'platform_unreachable',
  };
  const byCode: Record<string, string> = {
    'resource.storage_unavailable': 'storage_unavailable',
    'resource.signature_invalid': 'signature_invalid',
    'resource.digest_mismatch': 'signature_invalid',
    'resource.apply_failed': 'apply_failed',
    'resource.platform_incompatible': 'plugin_platform_incompatible',
  };
  return new ResourceDiagnosticError(
    Object.hasOwn(hints, body?.reason)
      ? body.reason
      : ((Object.hasOwn(byCode, body?.code) ? byCode[body.code] : undefined) ??
          byStatus[response.status] ??
          'internal_error'),
    /^[a-f0-9]{32}$/.test(body?.trace_id) ? body.trace_id : undefined,
    typeof body?.detail === 'string' && body.detail.trim()
      ? body.detail.trim()
      : undefined,
  );
}
export function resourceErrorMessage(error: unknown, english: boolean) {
  const reason =
    error instanceof ResourceDiagnosticError
      ? error.reason
      : 'platform_unreachable';
  const hint = (hints[reason] ?? hints.internal_error)[english ? 1 : 0];
  const detail =
    error instanceof ResourceDiagnosticError && error.detail
      ? (english ? ' Details: ' : ' 报错详情：') + error.detail
      : '';
  return (
    hint +
    detail +
    (error instanceof ResourceDiagnosticError && error.trace
      ? (english ? ' Trace ID: ' : ' 关联编号：') + error.trace
      : '')
  );
}

/** Card/status headlines: download / verify / install only (gzip budget). */
const HL = [
  ['下载失败', 'Download failed'],
  ['校验失败', 'Verification failed'],
  ['安装失败', 'Install failed'],
] as const;

/** Short card/status headline for a recorded plugin install failure. */
export function pluginFailureHeadline(
  failure: { reason: string; stage?: string },
  english: boolean,
): string {
  // Prefer reason over prepare-stage so e.g. signature_invalid stays verify
  // even without stage; unmatched reasons fall through to stage / install.
  const r = failure.reason;
  const s = failure.stage;
  // Distinctive reasons beat stage; internal_error defers to stage.
  const i =
    r === 'platform_unreachable'
      ? 0
      : r === 'signature_invalid' ||
          r === 'clock_skew' ||
          r === 'trust_root_kid_missing' ||
          r === 'release_expired' ||
          r === 'revocation_expired' ||
          r === 'artifact_revoked' ||
          r === 'rollback_detected' ||
          r === 'trust_roots_missing' ||
          r === 'trust_roots_invalid' ||
          r.startsWith('archive_')
        ? 1
        : r && r !== 'internal_error'
          ? 2
          : s === 'download'
            ? 0
            : s === 'verification' || s === 'trust_roots'
              ? 1
              : 2;
  return HL[i][english ? 1 : 0];
}

export type ResourceRepairAction =
  | 'reclaim_stale_lock'
  | 'clean_orphans'
  | 'refresh_trust_and_sync'
  | 'clear_stale_failures';

/** Recommend a controlled self-repair action for common local failure reasons. */
export function diagnosticRepairHint(
  reason: string,
): ResourceRepairAction | undefined {
  if (reason === 'host_busy' || reason === 'local_apply_timeout')
    return 'reclaim_stale_lock';
  if (
    reason === 'trust_roots_missing' ||
    reason === 'trust_roots_invalid' ||
    reason === 'trust_root_kid_missing' ||
    reason === 'revocation_expired' ||
    reason === 'release_expired' ||
    reason === 'guardian_lease_expired' ||
    reason === 'fresh_trust_required' ||
    reason === 'guardian_verification_failed' ||
    reason === 'identity_changed'
  )
    return 'refresh_trust_and_sync';
  if (reason === 'storage_unavailable' || reason === 'plugin_install_disk_full')
    return 'clean_orphans';
  if (reason === 'apply_failed' || reason === 'plugin_version_mismatch')
    return 'clear_stale_failures';
  return undefined;
}
