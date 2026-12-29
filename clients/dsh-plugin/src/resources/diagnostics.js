import { logEvent, newTraceparent } from '../observability/index.js';
import { nativeVersionDetail } from './native-plugin-manager.js';
import { instant } from './trust.js';

const statuses = {
  'common.unauthenticated': 401,
  'common.forbidden': 403,
  'common.validation_failed': 400,
  'common.not_found': 404,
  'common.conflict': 409,
  'common.precondition_failed': 409,
  'common.rate_limited': 429,
  'common.unavailable': 503,
  'resource.signature_invalid': 422,
  'resource.digest_mismatch': 422,
  'resource.platform_incompatible': 400,
  'resource.level_locked': 403,
  'resource.state_conflict': 409,
  'resource.storage_unavailable': 503,
  'resource.apply_failed': 503,
};
const reasons = new Set([
  'guardian_missing',
  'trust_roots_missing',
  'trust_roots_invalid',
  'signature_invalid',
  'clock_skew',
  'trust_root_kid_missing',
  'release_expired',
  'revocation_expired',
  'artifact_revoked',
  'rollback_detected',
  'local_apply_timeout',
  'platform_unreachable',
  'storage_unavailable',
  'host_busy',
  'state_conflict',
  'runtime_unavailable',
  'installer_unavailable',
  'unauthenticated',
  'forbidden',
  'validation_failed',
  'not_found',
  'rate_limited',
  'apply_failed',
  'plugin_install_network',
  'plugin_install_timeout',
  'plugin_install_dependency',
  'plugin_install_offline_metadata',
  'plugin_install_offline_archive',
  'plugin_install_disk_full',
  'plugin_install_permission',
  'plugin_install_build_blocked',
  'plugin_install_incompatible',
  'plugin_platform_incompatible',
  'plugin_schema_invalid',
  'plugin_activation_failed',
  'plugin_version_mismatch',
  'fresh_trust_required',
  'guardian_lease_expired',
  'guardian_verification_failed',
  'identity_changed',
  'plugin_install_cancelled',
  'plugin_not_active',
  'archive_invalid_format',
  'archive_manifest_mismatch',
  'archive_scripts_disallowed',
  'archive_unbundled_dependency',
  'archive_peer_disallowed',
  'internal_error',
]);
const nativeInstallReasons = new Map([
  ['network', 'plugin_install_network'],
  ['timeout', 'plugin_install_timeout'],
  ['not-found', 'plugin_install_dependency'],
  ['no-matching-version', 'plugin_install_dependency'],
  ['disk-full', 'plugin_install_disk_full'],
  ['permission', 'plugin_install_permission'],
  ['build-blocked', 'plugin_install_build_blocked'],
  ['integrity', 'signature_invalid'],
  ['pnpm-missing', 'installer_unavailable'],
]);

/** Format raw error details from DSH install/runtime outcomes for direct diagnostics.
 * @param {any} outcome @param {any} [thrown] */
function extractNativeErrorDetail(outcome, thrown) {
  /** @type {string[]} */
  const parts = [];
  const err = outcome?.error ?? thrown;
  const versionDetail = nativeVersionDetail(err);
  if (versionDetail) return versionDetail;
  if (typeof err === 'string' && err.trim()) {
    parts.push(err.trim());
  } else if (err && typeof err === 'object') {
    const header = [err.name, err.code]
      .filter((v) => typeof v === 'string' && v)
      .join(' ');
    const msg = typeof err.message === 'string' ? err.message.trim() : '';
    if (header && msg && !msg.includes(header)) parts.push(`${header}: ${msg}`);
    else if (msg) parts.push(msg);
    else if (header) parts.push(header);
  }
  /** @param {any} value */
  const pushUnique = (value) => {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (trimmed && !parts.some((existing) => existing.includes(trimmed))) {
      parts.push(trimmed);
    }
  };
  const pkg = outcome?.packageResult;
  if (pkg && typeof pkg === 'object') {
    for (const p of [
      typeof pkg.kind === 'string' && pkg.kind
        ? `packageResult.kind=${pkg.kind}`
        : '',
      typeof pkg.message === 'string' ? pkg.message : '',
      typeof pkg.stderr === 'string' ? pkg.stderr : '',
      typeof pkg.error === 'string' ? pkg.error : '',
    ]) {
      pushUnique(p);
    }
  }
  if (outcome && typeof outcome === 'object') {
    for (const field of ['message', 'reason', 'stderr']) {
      pushUnique(outcome[field]);
    }
    if (Array.isArray(outcome.errors)) {
      for (const item of outcome.errors) {
        if (typeof item === 'string') pushUnique(item);
        else if (item && typeof item === 'object') {
          const text = [item.message, item.error, item.code].find(
            (v) => typeof v === 'string' && v.trim(),
          );
          if (text) pushUnique(text);
        }
      }
    }
  }
  if (!parts.length && outcome && typeof outcome === 'object') {
    const summary = [
      outcome.target ? `target=${outcome.target}` : '',
      outcome.application ? `application=${outcome.application}` : '',
      outcome.version ? `version=${outcome.version}` : '',
    ]
      .filter(Boolean)
      .join(', ');
    if (summary) parts.push(summary);
  }
  const joined = parts.join('\n').trim();
  return joined ? joined.slice(0, 4000) : undefined;
}

/** A failed Desktop market install may have no DSH classification. Never
 * forward the package manager transcript (paths, URLs and registry output).
 * @param {any} outcome */
function offlineInstallCode(outcome) {
  const pkg = outcome?.packageResult;
  if (
    outcome?.application !== 'failed' ||
    pkg?.kind !== 'unknown' ||
    pkg.ok === true ||
    !Number.isInteger(pkg.exitCode) ||
    pkg.exitCode <= 0 ||
    typeof pkg.output !== 'string' ||
    !/^Auriga Desktop pnpm diagnostic: mode=market-offline(?: |$)/m.test(
      pkg.output,
    )
  )
    return;
  return /^[ \t]*\[(ERR_PNPM_NO_OFFLINE_(?:META|TARBALL))\](?=\s|$)/m.exec(
    pkg.output,
  )?.[1];
}

/** Classify the public DSH result and retain native error details for diagnostics.
 * @param {any} outcome @param {string} phase @param {string} [requestId] @param {any} [thrown] */
export function nativePluginFailure(outcome, phase, requestId, thrown) {
  const err = outcome?.error ?? thrown;
  const errName = typeof err?.name === 'string' ? err.name : '';
  const errCode = typeof err?.code === 'string' ? err.code : '';
  const errMsg = typeof err?.message === 'string' ? err.message : '';
  const schemaInvalid =
    errName === 'JsonSchemaError' ||
    errCode === 'schema-invalid' ||
    /JsonSchemaError|unsupported JSON schema|additionalProperties/i.test(
      errMsg,
    );
  const activationFailed =
    errCode === 'activation-failed' ||
    /did not activate|activation failed/i.test(errMsg) ||
    (outcome?.application === 'failed' && outcome?.packageResult?.ok === true);
  const permissionError = ['EBUSY', 'EPERM', 'EACCES'].includes(errCode);
  const reason =
    outcome?.application === 'cancelled'
      ? 'plugin_install_cancelled'
      : schemaInvalid
        ? 'plugin_schema_invalid'
        : errCode === 'incompatible-version'
          ? 'plugin_install_incompatible'
          : (nativeInstallReasons.get(outcome?.packageResult?.kind) ??
            (outcome?.versionMismatch
              ? 'plugin_version_mismatch'
              : activationFailed
                ? 'plugin_activation_failed'
                : permissionError
                  ? 'plugin_install_permission'
                  : 'apply_failed'));
  const offline =
    phase === 'install' &&
    reason === 'apply_failed' &&
    (!errCode || errCode === 'operation-error')
      ? offlineInstallCode(outcome)
      : undefined;
  const detail = offline ?? extractNativeErrorDetail(outcome, thrown);
  const rawStack =
    !offline && typeof err?.stack === 'string' && err.stack.trim()
      ? err.stack.trim().slice(0, 4000)
      : undefined;
  return Object.assign(
    resourceFailure(
      'resource.apply_failed',
      offline === 'ERR_PNPM_NO_OFFLINE_META'
        ? 'plugin_install_offline_metadata'
        : offline === 'ERR_PNPM_NO_OFFLINE_TARBALL'
          ? 'plugin_install_offline_archive'
          : reason,
      'plugin',
    ),
    {
      nativePluginOperation: true,
      phase,
      traceId: requestId?.replaceAll('-', ''),
      ...(detail ? { detail } : {}),
      ...(rawStack ? { rawStack } : {}),
    },
  );
}

const stages = new Set([
  'catalog',
  'policy_cache',
  'plugin',
  'guardian',
  'storage',
  'trust_roots',
  'download',
  'verification',
  'platform',
  'runtime',
  'apply',
]);
/** @param {any} value */
export function isResourceStage(value) {
  return stages.has(value);
}
/** @param {any} value */
export function validPluginDiagnostic(value) {
  return (
    !!value &&
    reasons.has(value.reason) &&
    /^[a-f0-9]{32}$/.test(value.trace_id ?? '') &&
    (value.stage === undefined || stages.has(value.stage)) &&
    (value.detail === undefined ||
      (typeof value.detail === 'string' && value.detail.length <= 4000))
  );
}
/** Local diagnostic reasons supplement existing contract error codes.
 * @param {string} code @param {string} reason @param {string} stage @param {string} [detail] */
export function resourceFailure(code, reason, stage, detail) {
  return Object.assign(new Error(code), {
    code,
    reason,
    stage,
    ...(typeof detail === 'string' && detail.trim()
      ? { detail: detail.trim() }
      : {}),
  });
}
const verificationRuleReasons = new Map([
  ['release_expired', 'release_expired'],
  ['revocation_expired', 'revocation_expired'],
  ['revoked', 'artifact_revoked'],
  ['rollback', 'rollback_detected'],
  ['watermark_alias', 'rollback_detected'],
  ['clock_rollback', 'clock_skew'],
  ['clock_reverify', 'clock_skew'],
  ['lease_expired', 'release_expired'],
  ['renewal_cutoff', 'release_expired'],
  ['downgrade_expired', 'release_expired'],
]);

/** @param {unknown} value */
function tryInstant(value) {
  if (typeof value !== 'string') return undefined;
  try {
    return instant(value);
  } catch {
    return undefined;
  }
}

const MAX_RELEASE_WINDOW_NS = 86400000n * 1000000n;
const MAX_REVOCATION_WINDOW_NS = 86400000n * 1000000n;
const MAX_DOWNGRADE_WINDOW_NS = 600000n * 1000000n;

/** Reclassify not-yet-valid verification window errors as clock_skew and attach
 * sanitized timing fields for direct troubleshooting without server log correlation.
 * @param {any} error
 * @param {{release?:any,list?:any,downgrade?:any,packageName?:string}} context
 * @returns {never} */
export function rethrowVerificationWindowError(error, context) {
  const rule = typeof error?.message === 'string' ? error.message : '';
  let kind;
  let clientNow;
  let issuedAt;
  let endAt;
  let endKey;
  let maxWindowNs;
  let revision;
  if (rule === 'release_expired' && context?.release?.envelope) {
    kind = 'release';
    clientNow = context.release.now;
    issuedAt = context.release.envelope.statement?.issuedAt;
    endAt = context.release.envelope.notAfter;
    endKey = 'notAfter';
    maxWindowNs = MAX_RELEASE_WINDOW_NS;
  } else if (rule === 'revocation_expired' && context?.list) {
    kind = 'revocation';
    clientNow = context?.release?.now;
    issuedAt = context.list.issuedAt;
    endAt = context.list.expiresAt;
    endKey = 'expiresAt';
    maxWindowNs = MAX_REVOCATION_WINDOW_NS;
    revision = context.list.revision;
  } else if (
    rule === 'downgrade_expired' &&
    context?.downgrade?.authorization
  ) {
    kind = 'downgrade';
    clientNow = context.downgrade.now;
    issuedAt = context.downgrade.authorization.issuedAt;
    endAt = context.downgrade.authorization.expiresAt;
    endKey = 'expiresAt';
    maxWindowNs = MAX_DOWNGRADE_WINDOW_NS;
  }
  if (!kind || typeof clientNow !== 'string' || maxWindowNs === undefined)
    throw error;
  const nowNs = tryInstant(clientNow);
  const startNs = tryInstant(issuedAt);
  const endNs = tryInstant(endAt);
  const base = {
    ...(context.packageName ? { packageName: context.packageName } : {}),
    ...(Number.isSafeInteger(revision) ? { revision } : {}),
    ...(typeof issuedAt === 'string' ? { issuedAt } : {}),
    ...(typeof endAt === 'string' && endKey ? { [endKey]: endAt } : {}),
    clientNow,
  };
  const validBounds =
    nowNs !== undefined &&
    startNs !== undefined &&
    endNs !== undefined &&
    endNs > startNs &&
    endNs - startNs <= maxWindowNs;
  if (validBounds && nowNs < startNs) {
    const remainingUntilValidMs = Math.max(
      1,
      Math.ceil(Number(startNs - nowNs) / 1000000),
    );
    throw resourceFailure(
      'resource.signature_invalid',
      'clock_skew',
      'verification',
      JSON.stringify({
        detail: `${kind}_not_yet_valid`,
        ...base,
        remainingUntilValidMs,
      }),
    );
  }
  const mappedReason = verificationRuleReasons.get(rule) ?? 'signature_invalid';
  if (validBounds && nowNs >= endNs) {
    const expiredByMs = Math.max(
      0,
      Math.floor(Number(nowNs - endNs) / 1000000),
    );
    throw resourceFailure(
      'resource.signature_invalid',
      mappedReason,
      'verification',
      JSON.stringify({
        detail: `${kind}_expired`,
        ...base,
        expiredByMs,
      }),
    );
  }
  throw resourceFailure(
    'resource.signature_invalid',
    mappedReason,
    'verification',
    JSON.stringify({
      detail: `${kind}_invalid_window`,
      ...base,
    }),
  );
}

const MAX_RESOURCE_AUDITS = 100;
/** @type {Array<{at:string,operation:string,kind?:string,packageId?:string,versionId?:string,stage:string,status:'ok'|'error',reason?:string,detail?:string,traceId?:string,durationMs?:number}>} */
const resourceAudits = [];

/** Record bounded resource operation audit entries including native failure details.
 * @param {{operation:string,kind?:string,packageId?:string,versionId?:string,stage:string,status:'ok'|'error',reason?:string,detail?:string,traceId?:string,durationMs?:number}} entry */
export function recordResourceAudit(entry) {
  const item = {
    at: new Date().toISOString(),
    operation: String(entry.operation || 'unknown').slice(0, 48),
    ...(entry.kind === 'plugin' || entry.kind === 'skill'
      ? { kind: entry.kind }
      : {}),
    ...(typeof entry.packageId === 'string' && entry.packageId.length <= 64
      ? { packageId: entry.packageId }
      : {}),
    ...(typeof entry.versionId === 'string' && entry.versionId.length <= 64
      ? { versionId: entry.versionId }
      : {}),
    stage: stages.has(entry.stage) ? entry.stage : 'catalog',
    status:
      entry.status === 'ok'
        ? /** @type {const} */ ('ok')
        : /** @type {const} */ ('error'),
    ...(entry.reason && reasons.has(entry.reason)
      ? { reason: entry.reason }
      : {}),
    ...(typeof entry.detail === 'string' && entry.detail.trim()
      ? { detail: entry.detail.trim().slice(0, 4000) }
      : {}),
    ...(typeof entry.traceId === 'string' &&
    /^[a-f0-9]{32}$/.test(entry.traceId)
      ? { traceId: entry.traceId }
      : {}),
    ...(typeof entry.durationMs === 'number' &&
    Number.isFinite(entry.durationMs)
      ? { durationMs: Math.max(0, Math.round(entry.durationMs)) }
      : {}),
  };
  resourceAudits.push(item);
  if (resourceAudits.length > MAX_RESOURCE_AUDITS)
    resourceAudits.splice(0, resourceAudits.length - MAX_RESOURCE_AUDITS);
}

/** Return the newest sanitized resource audit records.
 * @param {number} [limit] */
export function recentResourceAudits(limit = 30) {
  const capped = Math.max(
    1,
    Math.min(MAX_RESOURCE_AUDITS, Number(limit) || 30),
  );
  return resourceAudits.slice(-capped).reverse();
}

/** @template T @param {string} stage @param {()=>Promise<T>} work */
export async function resourceStage(stage, work) {
  try {
    return await work();
  } catch (error) {
    const e = /** @type {any} */ (
      error instanceof Error ? error : new Error('resource operation failed')
    );
    if (!e.stage) e.stage = stage;
    // The strict verifier deliberately throws fixed rule names rather than HTTP errors.
    if (stage === 'verification') {
      if (!e.code) e.code = 'resource.signature_invalid';
      if (!e.reason && typeof e.message === 'string') {
        const mapped = verificationRuleReasons.get(e.message);
        if (mapped) e.reason = mapped;
      }
    }
    throw e;
  }
}
/** @param {any} error @param {string} stage @param {typeof logEvent} [log] */
export function diagnoseResource(error, stage, log = logEvent) {
  const hostBusy = error?.hostLockOccupied === true;
  stage = stages.has(error?.stage)
    ? error.stage
    : stages.has(stage)
      ? stage
      : 'catalog';
  const code = hostBusy
    ? 'common.conflict'
    : stage === 'policy_cache'
      ? 'resource.storage_unavailable'
      : Object.hasOwn(statuses, error?.code)
        ? error.code
        : 'common.unavailable';
  const suppliedReason = hostBusy ? 'host_busy' : error?.reason;
  const reason = reasons.has(suppliedReason)
    ? suppliedReason
    : stage === 'trust_roots'
      ? 'trust_roots_missing'
      : ['resource.signature_invalid', 'resource.digest_mismatch'].includes(
            code,
          )
        ? 'signature_invalid'
        : [
              'common.conflict',
              'common.precondition_failed',
              'resource.state_conflict',
            ].includes(code)
          ? 'state_conflict'
          : code === 'resource.storage_unavailable'
            ? 'storage_unavailable'
            : code === 'resource.apply_failed'
              ? 'apply_failed'
              : code === 'resource.level_locked'
                ? 'forbidden'
                : code !== 'common.unavailable'
                  ? code.slice('common.'.length)
                  : ['platform', 'download'].includes(stage)
                    ? 'platform_unreachable'
                    : 'internal_error';
  const trace_id = /^[a-f0-9]{32}$/.test(error?.traceId ?? '')
    ? error.traceId
    : newTraceparent().slice(3, 35);
  const rawDetail =
    typeof error?.detail === 'string' && error.detail.trim()
      ? error.detail.trim().slice(0, 4000)
      : typeof error?.message === 'string' &&
          error.message.trim() &&
          error.message.trim() !== code
        ? error.message.trim().slice(0, 4000)
        : undefined;
  const rawStack =
    typeof error?.rawStack === 'string' && error.rawStack.trim()
      ? error.rawStack.trim().slice(0, 4000)
      : typeof error?.stack === 'string' && error.stack.trim()
        ? error.stack.trim().slice(0, 4000)
        : undefined;
  const body = {
    code,
    reason,
    stage,
    trace_id,
    ...(rawDetail ? { detail: rawDetail } : {}),
  };
  log('WARN', 'Resource operation failed', {
    ...body,
    ...(typeof error?.name === 'string' && error.name
      ? { error_type: error.name }
      : {}),
    ...(typeof error?.code === 'string' && error.code
      ? { error_code: error.code }
      : {}),
    ...(rawDetail ? { error_message: rawDetail } : {}),
    ...(rawStack ? { error_stack: rawStack } : {}),
  });
  recordResourceAudit({
    operation: 'failure',
    stage: body.stage,
    status: 'error',
    reason: body.reason,
    ...(rawDetail ? { detail: rawDetail } : {}),
    traceId: body.trace_id,
  });
  return {
    status: statuses[/** @type {keyof typeof statuses} */ (code)],
    body,
  };
}
