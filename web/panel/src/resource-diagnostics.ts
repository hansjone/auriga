const hints: Record<string, [string, string]> = {
  guardian_missing: [
    '当前宿主尚无可信 guardian，共享安装暂不可用。请用 Auriga 桌面启动器打开 DSH 后刷新。',
    'Shared install needs a trusted guardian. Open DSH via the Auriga desktop launcher, then refresh.',
  ],
  trust_roots_missing: [
    '签名信任根缺失或不可读。请更新 Auriga，或请管理员检查资源签名配置后刷新。',
    'Signature trust roots are missing or unreadable. Update Auriga, or ask an admin to check signing config.',
  ],
  trust_roots_invalid: [
    '签名信任根配置无效。请联系管理员检查格式、kid 与公钥，修复后刷新。',
    'Signature trust roots are invalid. Ask an admin to check format, key IDs and public keys, then refresh.',
  ],
  signature_invalid: [
    '资源签名、摘要、撤销或有效期校验失败。请检查本机时间，并联系管理员重新发布或续签。',
    'Signature, digest, revocation or expiry checks failed. Check your clock and ask an admin to publish or renew.',
  ],
  clock_skew: [
    '本机系统时钟偏差或发生回拨，导致资源签名时间窗校验失败。请校准系统时间后刷新。',
    'Local system clock skew or rollback caused signature window verification to fail. Sync your clock and refresh.',
  ],
  trust_root_kid_missing: [
    '未找到对应的资源签名公钥（kid）。请刷新信任根或更新 Auriga 客户端后重试。',
    'Matching signing public key (kid) was not found. Refresh trust roots or update Auriga and retry.',
  ],
  release_expired: [
    '该资源发布的签名有效期（或 24 小时租约）已过期。请刷新重试，仍失败请联系管理员续签。',
    'The resource release signature or 24h lease has expired. Refresh and retry, or ask an admin to renew.',
  ],
  revocation_expired: [
    '本地吊销列表已过期，无法确认资源安全状态。请刷新信任根与同步状态后重试。',
    'The revocation list has expired. Refresh trust roots and sync state, then retry.',
  ],
  artifact_revoked: [
    '该资源版本或签名密钥已被管理员吊销，无法安装或继续启用。请升级到新版本。',
    'This resource version or signing key has been revoked by an admin. Upgrade to a newer version.',
  ],
  rollback_detected: [
    '检测到版本回滚或高水位冲突，已拒绝降级。请刷新选择最新版本，或由管理员签发降级授权。',
    'Version rollback or high-watermark conflict detected. Refresh for the latest version or request downgrade authorization.',
  ],
  local_apply_timeout: [
    '本机应用资源超时，守护进程或安装器可能仍忙或已卡住。请打开“诊断”查看锁与队列状态，必要时一键修复。',
    'Local resource apply timed out; the guardian or installer may be busy or stuck. Open Diagnostics to inspect locks/queue or run self-repair.',
  ],
  platform_unreachable: [
    '平台不可达。请检查连接后刷新；安装结果以刷新后的本机状态为准。',
    'Cannot reach the platform. Check the connection, then refresh to confirm local state.',
  ],
  storage_unavailable: [
    '本机资源目录不可用。请确认可写且为真实本机路径，然后刷新。',
    'Local resource storage is unavailable. Check write access and a real local path, then refresh.',
  ],
  host_busy: [
    '客户端正在同步共享资源。完成后先确认状态再操作，请勿重复提交安装。',
    'The client is syncing shared resources. Confirm state after sync before acting; do not resubmit installs.',
  ],
  state_conflict: [
    '资源版本或安装状态已变化。请刷新并重新选择精确版本。',
    'The resource version or installation state changed. Refresh and select the exact version again.',
  ],
  runtime_unavailable: [
    '平台连接尚未就绪。请在设置登录或重连后刷新。',
    'Platform connection is not ready. Sign in or reconnect in Settings, then refresh.',
  ],
  installer_unavailable: [
    '本机安装组件尚未就绪。请更新客户端并重新打开 Auriga 后刷新。',
    'Local installer is not ready. Update the client, reopen Auriga, then refresh.',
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
    '资源数据或请求格式无效。请刷新；仍失败请联系管理员检查版本。',
    'Resource data or request is invalid. Refresh; if it persists, ask an admin to check versions.',
  ],
  not_found: [
    '此资源或版本已不可用，请刷新资源市场。',
    'This resource or version is no longer available. Refresh the market.',
  ],
  rate_limited: [
    '请求过于频繁，请稍后手动刷新。',
    'Too many requests. Wait, then refresh manually.',
  ],
  apply_failed: [
    '本机应用资源失败。请刷新确认状态，并检查客户端诊断日志。',
    'Could not apply the resource locally. Refresh its state and check client diagnostic logs.',
  ],
  plugin_install_network: [
    '依赖下载失败，请检查安装源和代理。',
    'Dependency download failed. Check the registry and proxy.',
  ],
  plugin_install_timeout: [
    '安装超时，请检查网络。',
    'Install timed out. Check your connection.',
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
    '该插件版本不支持目标系统。请查看对应平台的资源包。',
    'This plugin version does not support the target operating system. Check for a package for your system.',
  ],
  plugin_schema_invalid: [
    '插件自身配置 Schema 不兼容（如 additionalProperties 格式错误），包已写入但 DSH 激活失败。这不是平台故障，请联系插件作者修复后发布新版本。',
    'The plugin JSON schema is incompatible. The package was written, but DSH failed to activate it. Contact the plugin author to fix it.',
  ],
  plugin_activation_failed: [
    '插件包已写入本机，但 DSH 激活该版本失败（常见原因：插件自身配置或启动报错）。请查看「状态」页组件异常，或联系插件作者排查。',
    'The plugin package was written, but DSH failed to activate it. Check the Status tab for component errors or contact the plugin author.',
  ],
  plugin_version_mismatch: [
    '插件安装后的实际版本与目标版本不一致，升级未生效。请刷新确认本机版本后重试。',
    'The installed plugin version does not match the target version. Refresh to confirm the local version and retry.',
  ],
  guardian_lease_expired: [
    '本机守护器旧授权租约已过期，本次共享技能未取得激活许可。请点击「刷新在线授权并同步」或重启桌面端后重试。',
    'The local guardian lease expired so this shared skill could not activate. Refresh online trust and sync or restart Desktop.',
  ],
  fresh_trust_required: [
    '本机守护器需要本次启动后新签发的在线授权才能恢复共享技能。请点击「刷新在线授权并同步」后重试。',
    'The local guardian requires a freshly signed online trust envelope issued after this startup. Refresh online trust and sync, then retry.',
  ],
  guardian_verification_failed: [
    '本机守护器安全校验未通过，共享技能保持隔离状态。请打开诊断与自修复面板检查或刷新在线授权。',
    'Local guardian verification failed and shared skills remain isolated. Open Diagnostics & Self-Repair to inspect or refresh trust.',
  ],
  identity_changed: [
    '本机登录账号或主机身份与上次授权记录不一致，守护器已隔离共享技能。请重新登录并刷新同步。',
    'Local account or host identity differs from the previous authorization. Sign in again and refresh.',
  ],
  plugin_install_cancelled: ['安装已取消。', 'Install cancelled.'],
  plugin_not_active: [
    'DSH 未确认插件加载，请查看日志。',
    'DSH could not confirm plugin activation.',
  ],
  archive_invalid_format: [
    '插件包格式无效：需为标准 USTAR .tgz，且大小与压缩比不超限。',
    'Invalid plugin archive format: must be a strict USTAR .tgz within size and ratio limits.',
  ],
  archive_manifest_mismatch: [
    '插件包内 package.json 与发布版本不一致，或缺少 dsh.bundle.patch。',
    'Plugin package.json does not match release metadata or is missing dsh.bundle.patch.',
  ],
  archive_scripts_disallowed: [
    '插件包或其依赖的 package.json 包含禁止的 scripts 或构建钩子。',
    'Plugin package.json or a bundled dependency contains disallowed scripts or build hooks.',
  ],
  archive_unbundled_dependency: [
    '插件包存在未打包进 bundledDependencies / node_modules 的外部依赖。',
    'Plugin declares a dependency that is not bundled inside node_modules.',
  ],
  archive_peer_disallowed: [
    '插件包声明了不支持的 peerDependencies（仅允许 @deepseek-ai/dsh*）。',
    'Plugin declares an unsupported peerDependency (only @deepseek-ai/dsh* is allowed).',
  ],
  internal_error: [
    '操作未完成。请刷新确认状态；仍失败请将关联编号交给管理员查客户端日志。',
    'Operation did not complete. Refresh its state; if it persists, give the trace ID to an admin for client logs.',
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
