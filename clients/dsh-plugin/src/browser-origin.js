import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';

/** @param {unknown} host */
function canonicalHost(host) {
  if (typeof host !== 'string') return false;
  if (isIP(host) === 4) return true;
  return (
    host.length <= 253 &&
    domainToASCII(host) === host &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(
      host,
    )
  );
}

/** Validate deployment Origin semantics without URL parser normalization.
 * @param {any} value */
export function validateBrowserOrigin(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(',') !== 'host,port,scheme' ||
    !['http', 'https'].includes(value.scheme) ||
    !canonicalHost(value.host) ||
    !Number.isInteger(value.port) ||
    value.port < 1 ||
    value.port > 65535
  )
    throw new Error(
      'auriga-dsh: config.browserOrigin requires canonical scheme, host and effective port',
    );
  return Object.freeze({
    scheme: value.scheme,
    host: value.host,
    port: value.port,
  });
}
