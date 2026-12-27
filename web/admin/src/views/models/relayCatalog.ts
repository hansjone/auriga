import { isApiError } from '@auriga/shared';

// Keep both catalog entry points on the same small vocabulary. Never display
// an arbitrary problem title, detail or upstream response as a message.
export function catalogErrorKey(error: unknown) {
  if (!isApiError(error)) return 'catalog_failed';
  if (error.status === 401 || error.status === 403) return 'forbidden';
  if (error.status === 429) return 'limited';
  const reason = error.problem.params?.reason;
  return typeof reason === 'string' &&
    [
      'credential_missing',
      'provider_disabled',
      'unsupported',
      'upstream_unauthorized', // Older gateways combine both denials.
      'upstream_auth_rejected',
      'upstream_forbidden',
      'upstream_rate_limited',
      'upstream_timeout',
      'upstream_dns',
      'upstream_tls',
      'upstream_connect',
      'upstream_unavailable',
      'upstream_invalid_response',
      'catalog_too_large',
    ].includes(reason)
    ? 'catalog_' + reason
    : 'catalog_failed';
}
