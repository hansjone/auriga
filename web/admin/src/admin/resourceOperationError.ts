import { isApiError } from '@auriga/shared';

export function resourceOperationError(
  error: unknown,
  t: (key: string) => string,
  message?: string,
): string {
  if (!isApiError(error)) return message || t('failed');
  const { code, detail, errors, params, traceId } = error.problem;
  const key =
    error.status === 409 || error.status === 412
      ? 'conflict'
      : error.status === 403
        ? 'forbidden'
        : error.status === 503
          ? 'unavailable'
          : 'failed';
  const fields = Array.isArray(errors)
    ? errors
        .filter((item) => typeof item?.field === 'string')
        .map((item) => [item.field, item.message || item.code].join(' — '))
    : [];
  const reasons = [
    message,
    detail,
    params?.rule,
    params?.field,
    params?.path,
    params?.archiveFormat,
    ...(Array.isArray(params?.unsupportedExtensions)
      ? [
          params.unsupportedExtensions
            .filter((value) => typeof value === 'string')
            .join(', '),
        ]
      : []),
    ...fields,
  ].filter((value): value is string => typeof value === 'string' && !!value);
  const diagnostic = [`HTTP ${error.status}`, code, traceId].filter(Boolean);
  return [
    ...new Set(reasons.length ? reasons : [t(key)]),
    `(${diagnostic.join(' · ')})`,
  ].join(' · ');
}
