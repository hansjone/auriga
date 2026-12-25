import { PlatformError } from './platform-error.js';

const tlsCodes = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
  'ERR_SSL_WRONG_VERSION_NUMBER',
  'ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE',
]);
const networkCodes = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT',
]);
const platformCodes = new Set([
  'common.forbidden',
  'common.unauthenticated',
  'common.not_found',
  'common.conflict',
  'common.precondition_failed',
  'common.rate_limited',
  'common.validation_failed',
  'common.internal',
  'common.unavailable',
  'resource.digest_mismatch',
  'resource.signature_invalid',
  'resource.storage_unavailable',
  'invalid_client',
  'invalid_request',
  'unauthorized_client',
  'invalid_config',
  'invalid_provider',
  'invalid_scope',
  'not_found',
]);
const filesystemCodes = new Map([
  ['EACCES', 'permission_denied'],
  ['EPERM', 'permission_denied'],
  ['ENOENT', 'installation_missing'],
  ['ERR_MODULE_NOT_FOUND', 'component_missing'],
  ['EPIPE', 'connection'],
  ['ERR_IPC_CHANNEL_CLOSED', 'connection'],
  ['EBUSY', 'busy'],
]);
const loginCodes = new Set([
  'unsupported_grant_type',
  'access_denied',
  'invalid_grant',
  'expired_token',
  'invalid_token',
  'clock_skew',
  'login_tx_expired',
  'iam.login_tx_expired',
  'device_expired',
  'iam.uac_proof_subject_required',
  'iam.uac_proof_rejected',
  'iam.uac_proof_provider_required',
  'iam.uac_proof_unavailable',
  'iam.provider_disabled',
  'iam.rate_limited',
]);

/** @param {unknown} value */
export const diagnosticCode = (value) =>
  typeof value === 'string' &&
  (platformCodes.has(value) ||
    loginCodes.has(value) ||
    filesystemCodes.has(value) ||
    networkCodes.has(value) ||
    tlsCodes.has(value) ||
    [
      ...nativeMessages.values(),
      'attempt_busy',
      'team_provider_unavailable',
    ].includes(value))
    ? value
    : undefined;

/** @param {unknown} value */
export const diagnosticStatus = (value) =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 100 &&
  value < 600
    ? value
    : undefined;
const nativeMessages = new Map([
  ['native login response incomplete', 'native_response_incomplete'],
  ['native login not complete', 'native_not_complete'],
  ['login attempt superseded', 'attempt_superseded'],
  ['invalid login input', 'invalid_input'],
  ['invalid device token response', 'invalid_device_token_response'],
  ['native device grant expired', 'native_grant_expired'],
]);

// Whitelist classifications only. Error message/stack, URL, headers, request
// body and arbitrary upstream codes may contain credentials and never leave.
/** @param {unknown} error @param {number} [level]
 * @returns {{category:string,code?:string,status?:number}} */
export function localFailureDiagnostic(error, level = 0) {
  if (level > 8) return { category: 'unexpected' };
  if (error instanceof AggregateError) {
    if (!error.errors.length || error.errors.length > 16)
      return { category: 'unexpected' };
    const diagnoses = error.errors.map((value) =>
      localFailureDiagnostic(value, level + 1),
    );
    return diagnoses.every((value) =>
      ['dns', 'connection', 'tls', 'timeout'].includes(value.category),
    )
      ? diagnoses[0]
      : { category: 'unexpected' };
  }
  if (error instanceof Error && error.message === 'login attempt busy')
    return { category: 'busy', code: 'attempt_busy' };
  if (
    error instanceof Error &&
    error.message === 'team account login unavailable'
  )
    return { category: 'configuration', code: 'team_provider_unavailable' };
  if (error instanceof PlatformError)
    return {
      category: 'platform_http',
      ...(Number.isInteger(error.status) &&
      error.status >= 400 &&
      error.status <= 599
        ? { status: error.status }
        : {}),
      ...(diagnosticCode(error.code) ? { code: error.code } : {}),
    };
  let current = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    if (current instanceof AggregateError)
      return localFailureDiagnostic(current, level + depth + 1);
    const value =
      /** @type {Error & {code?:string,cause?:unknown,status?:number}} */ (
        current
      );
    if (typeof value.code === 'string' && tlsCodes.has(value.code))
      return { category: 'tls', code: value.code };
    if (typeof value.code === 'string' && networkCodes.has(value.code))
      return {
        category: ['ENOTFOUND', 'EAI_AGAIN'].includes(value.code)
          ? 'dns'
          : [
                'ETIMEDOUT',
                'UND_ERR_CONNECT_TIMEOUT',
                'UND_ERR_HEADERS_TIMEOUT',
              ].includes(value.code)
            ? 'timeout'
            : 'connection',
        code: value.code,
      };
    if (value.name === 'TimeoutError') return { category: 'timeout' };
    if (value.message === 'shell IPC timeout') return { category: 'timeout' };
    if (
      ['shell IPC unavailable', 'shell IPC disconnected'].includes(
        value.message,
      )
    )
      return { category: 'connection' };
    if (value.name === 'AbortError') return { category: 'cancelled' };
    if (value.code && filesystemCodes.has(value.code))
      return {
        category: filesystemCodes.get(value.code) ?? 'unexpected',
        code: value.code,
      };
    if (value.code && platformCodes.has(value.code))
      return {
        category: 'platform',
        code: value.code,
        status: diagnosticStatus(value.status),
      };
    current = value.cause;
  }
  if (error instanceof Error && nativeMessages.has(error.message))
    return { category: 'native_step', code: nativeMessages.get(error.message) };
  return { category: 'unexpected' };
}

const startupStages = new Set([
  'validate_args',
  'verify_package',
  'load_desktop_auth',
  'start_desktop_auth',
  'attach_ipc',
]);
const startupReasons = new Set([
  'package_invalid',
  'installation_missing',
  'permission_denied',
  'component_missing',
  'ipc_attach_failed',
  'timeout',
  'unexpected',
]);

export class BrokerStartupError extends Error {
  /** @param {unknown} stage @param {unknown} reason */
  constructor(stage, reason) {
    super('broker startup unavailable');
    this.stage =
      typeof stage === 'string' && startupStages.has(stage)
        ? stage
        : 'attach_ipc';
    this.reason =
      typeof reason === 'string' && startupReasons.has(reason)
        ? reason
        : 'unexpected';
  }
  /** @param {string} stage @param {unknown} error */
  static classify(stage, error) {
    if (error instanceof BrokerStartupError) return error;
    const { category } = localFailureDiagnostic(error);
    return new BrokerStartupError(
      stage,
      category !== 'unexpected' && startupReasons.has(category)
        ? category
        : stage === 'verify_package'
          ? 'package_invalid'
          : stage === 'attach_ipc'
            ? 'ipc_attach_failed'
            : 'unexpected',
    );
  }
}
