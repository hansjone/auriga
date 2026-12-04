import { diagnosticCode, diagnosticStatus } from '../local/diagnostic.js';
import {
  diagnosticId,
  handoffReasons,
  shellReasons,
  shellStates,
} from '../local/diagnostic-events.js';
import { mask } from './index.js';

const levels = new Set(['DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL']);
const categories = new Set(['broker', 'runtime', 'shell', 'team', 'uac']);
const events = new Set([
  'launcher_started',
  'launcher_exited',
  'launcher_error',
  'platform',
]);
const messages = new Set([
  'Cloud connection diagnostic',
  'AI generation failed',
  'Native model credential synchronization failed',
  'HTTP identity request started',
  'HTTP request started',
  'HTTP response received',
  'HTTP request failed',
  'Network registration accepted',
  'Network initial commit started',
  'Managed health response',
  'NATS SDK publish attempted',
  'NATS SDK publish accepted locally',
  'NATS SDK publish failed',
  'WSS connection started',
  'Managed mode started',
]);
const stages = new Set([
  'validate_args',
  'verify_package',
  'load_desktop_auth',
  'start_desktop_auth',
  'attach_ipc',
  'ipc_request',
  'ipc_connection',
  'ipc_business',
  'ipc_connect',
  'ipc_lease',
  'broker_ready',
  'link_health',
  'shell_state',
  'wake_grace',
  'proof_clear',
  'proof_renew',
  'proof_deliver',
  'team_poll',
  'handoff_followup',
  'provider_diagnostic',
  'shell_identity',
  'device_authorization',
  'device_poll',
  'session_revoke',
  'session_revalidate',
  'token_verify',
  'department_lookup',
  'sso_cookie_check',
  'challenge_start',
  'scan_status',
  'token_acquire',
  'diagnostic_export',
  'binding',
  'vault',
  'diagnostics',
  'broker',
  'initialize',
  'loopback',
  'business',
  'ipc',
  'verify-current',
  'verify-input',
  'queue',
  'staging',
  'cleanup',
  'extract',
  'verify-package',
  'switch-current',
]);
const phases = new Set([
  'start',
  'end',
  'startup',
  'shutdown',
  'ready',
  'retrying',
  'prepare-failed',
  'cleanup-failed',
  'installing',
  'failed',
  'awaiting-retry',
  'cleanup',
]);
const connectivity = new Set([
  'available',
  'unavailable',
  'healthy',
  'degraded',
  'unverified',
  'reachable',
  'unreachable',
  'connected',
  'disconnected',
  'reconnected',
  'connecting',
]);
const states = new Set([
  ...shellStates,
  ...connectivity,
  'checking',
  'recovered',
  'retrying',
]);
const reasons = new Set([
  ...shellReasons,
  ...handoffReasons,
  'unexpected',
  'package_invalid',
  'installation_missing',
  'permission_denied',
  'component_missing',
  'ipc_attach_failed',
  'ipc_disconnected',
  'server_error',
  'timeout',
  'connection',
  'tls',
  'dns',
  'cancelled',
  'busy',
  'platform_http',
  'platform',
  'native_step',
  'configuration',
  'lease_expired',
  'wake_detected',
  'wake_recovered',
  'provider_not_ready',
  'provider_http_error',
  'provider_invalid_response',
  'poll_recovered',
  'unreachable',
  'login_failed',
  'start_failed',
  'stop_timeout',
  'diagnostics_start_failed',
  'stderr',
]);
const updateCodes = new Set([
  'desktop.archive_invalid',
  'desktop.extract_failed',
  'desktop.in_use',
  'desktop.package_invalid',
  'desktop.pending_incomplete',
  'desktop.release_invalid',
  'desktop.release_replaced',
  'desktop.release_withdrawn',
  'desktop.python_runtime_modified',
  'updateFailed',
  'ENOTEMPTY',
]);
const actions = new Set([
  'unknown',
  'snapshot',
  'subscribe',
  'logout',
  'login',
  'open_login',
  'inline_login',
  'inline_advance',
  'cancel_login',
  'reconnect',
  'retry_local_uac',
  'local_uac',
  'profile_read',
  'provider_diagnostic',
  'network_open',
  'network_send',
  'network_submit',
  'upload_open',
  'upload_finish',
  'team_initialize',
  'team_list_tools',
  'team_ping',
  'team_list_endpoints',
  'team_open_thread',
  'team_reply_thread',
  'team_read_thread',
  'team_node_register',
  'team_node_bind',
  'team_node_pull',
  'team_node_ack',
  'team_node_revoke',
  'listResourcePackages',
  'createResourcePackage',
  'getResourcePackage',
  'patchResourcePackage',
  'listResourceVersions',
  'uploadResourceVersion',
  'getResourceVersion',
  'submitResourceVersion',
  'requestResourceDistribution',
  'getResourceDistribution',
  'downloadResourceContent',
  'getResourceRevocations',
  'createMemberResourceDownloadTicket',
  'consumeMemberResourceDownloadTicket',
  'listMemberResourceInstallations',
  'selectMemberResourceInstallation',
  'reportMemberResourceInstallation',
  'UnifiedListResourcePackages',
  'UnifiedCreateResourcePackage',
  'UnifiedGetResourcePackage',
  'UnifiedUpdateResourcePackage',
  'UnifiedListResourceVersions',
  'UnifiedUploadResourceVersion',
  'UnifiedGetResourceVersion',
  'UnifiedSubmitResourceVersion',
  'UnifiedDownloadResourceManifest',
  'UnifiedCreateDownloadTicket',
  'UnifiedDownloadArtifact',
  'UnifiedListInstallations',
  'UnifiedSelectInstallation',
  'UnifiedReportInstallation',
  'UnifiedRenewInstallation',
  'UnifiedDownloadVersionArtifact',
  'UnifiedSetPluginStar',
  'UnifiedCancelResourceSubmission',
  'listOwnAiUsage',
  'listAiModels',
  'createAiChatCompletion',
  'listNetworkSystems',
  'createAiChatCompletionStream',
  'getNetworkKeys',
  'getNetworkKeyAnnouncement',
  'getPublicNetworkControl',
  'confirmNetworkControl',
]);
const signals = new Set(['SIGINT', 'SIGTERM', 'SIGKILL', 'SIGBREAK', 'SIGHUP']);
const purposes = new Set(['login_info', 'login_sso', 'revalidate']);
const results = new Set([
  'success',
  'waiting',
  'scanned',
  'failure',
  'expired',
  'cancelled',
  'retry_pending',
  'retry_exhausted',
  'requested',
  'committed',
  'propagated',
]);

/** @param {unknown} value */
export function diagnosticVersion(value) {
  return typeof value === 'string' &&
    /^v?\d{1,5}(?:\.\d{1,5}){1,3}(?:-(?:alpha|beta|rc|dev|preview|nightly)(?:[.-]?\d{1,8})?)?$/i.test(
      value,
    )
    ? value
    : undefined;
}

/** @param {unknown} value */
function timestamp(value) {
  return typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})| \d{2}:\d{2}:\d{2})$/.test(
      value,
    ) &&
    Number.isFinite(Date.parse(value))
    ? value
    : undefined;
}

/** @param {Set<string>} allowed */
const oneOf = (allowed) => (/** @type {unknown} */ value) =>
  typeof value === 'string' && allowed.has(value) ? value : undefined;
/** @param {unknown} value */
const counter = (value) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
/** @param {unknown} value */
const exitCode = (value) =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= -2147483648 &&
  value <= 0xffffffff
    ? value
    : undefined;

const fields = {
  '@timestamp': timestamp,
  ts: timestamp,
  timestamp,
  at: timestamp,
  level: oneOf(levels),
  category: oneOf(categories),
  event: oneOf(events),
  message: oneOf(messages),
  stage: oneOf(stages),
  phase: oneOf(phases),
  state: oneOf(states),
  from_state: oneOf(states),
  to_state: oneOf(states),
  connectivity: oneOf(connectivity),
  from_connectivity: oneOf(connectivity),
  auth_state: oneOf(shellStates),
  reason: oneOf(reasons),
  code: (/** @type {unknown} */ value) =>
    diagnosticCode(value) ?? oneOf(updateCodes)(value),
  status: diagnosticStatus,
  http_status: diagnosticStatus,
  httpStatus: diagnosticStatus,
  action: oneOf(actions),
  duration_ms: counter,
  durationMs: counter,
  retryable: (/** @type {unknown} */ value) =>
    typeof value === 'boolean' ? value : undefined,
  backoff_ms: counter,
  exit_code: exitCode,
  signal: oneOf(signals),
  trace_id: diagnosticId,
  correlation_id: diagnosticId,
  correlationId: diagnosticId,
  parentCorrelationId: diagnosticId,
  launch_id: diagnosticId,
  request_id: diagnosticId,
  requestId: diagnosticId,
  purpose: oneOf(purposes),
  result: oneOf(results),
  version: diagnosticVersion,
  clientVersion: diagnosticVersion,
  dropped: counter,
  dropped_logs: counter,
  attempt: counter,
};

const trayErrors = [
  ['launcher start failed: ', 'start_failed'],
  ['launcher did not stop in time; ending its process tree', 'stop_timeout'],
  ['Startup diagnostics could not start', 'diagnostics_start_failed'],
  ['[stderr] ', 'stderr'],
];

/** Project the tray's local-time prefix and literal event markers without copying its output.
 * @param {string} line */
function trayRecord(line) {
  const ts = timestamp(line.slice(0, 19));
  if (!ts || line[19] !== ' ') return undefined;
  const text = line.slice(20).trimEnd();
  const exit = /^launcher exited (-?\d{1,10})$/.exec(text);
  if (exit && exitCode(Number(exit[1])) !== undefined) {
    const code = Number(exit[1]);
    return {
      ts,
      event: 'launcher_exited',
      level: code === 0 ? 'INFO' : 'WARN',
      exit_code: code,
    };
  }
  for (const [marker, reason] of trayErrors)
    if (text.startsWith(marker))
      return { ts, event: 'launcher_error', level: 'WARN', reason };
  if (text.startsWith('platform ')) {
    const [, state, reason] = text.split(' ', 3);
    if (shellStates.has(state))
      return {
        ts,
        event: 'platform',
        state,
        reason: oneOf(shellReasons)(reason),
      };
  }
  // The tray also treats the token-bearing loopback URL as its ready signal.
  // Classify that signal without retaining any portion of the URL.
  const ready =
    /\bhttps?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}\/[^\s]{0,2048}[?&]token=[a-z\d_-]/i.test(
      text,
    );
  if (text === 'launcher started' || ready)
    return { ts, event: 'launcher_started', level: 'INFO' };
  return undefined;
}

/** @param {string} line @param {boolean} tray */
export function redactBundleRecord(line, tray) {
  if (line.length > 65536) return undefined;
  try {
    const input = tray ? trayRecord(line) : JSON.parse(line);
    if (!input || typeof input !== 'object' || Array.isArray(input))
      return undefined;
    const record = Object.fromEntries(
      Object.entries(fields).flatMap(([key, filter]) => {
        if (!Object.hasOwn(input, key)) return [];
        const value = filter(input[key]);
        return value === undefined
          ? []
          : [
              [
                key,
                typeof value === 'string' ? mask(value.slice(0, 96)) : value,
              ],
            ];
      }),
    );
    return Object.keys(record).length ? JSON.stringify(record) : undefined;
  } catch {
    return undefined;
  }
}
