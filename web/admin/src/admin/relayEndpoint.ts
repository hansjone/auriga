import type { SecurityEntries } from './securityApi';

// Only accept the exact OpenAI-compatible base path supplied by the platform.
// Never derive a portal by editing the host displayed in the browser.
export function relayEndpoint(value?: string, adminOrigin?: string) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      value !== url.origin + '/ai/v1' ||
      url.origin === globalThis.location.origin ||
      (adminOrigin && url.origin === new URL(adminOrigin).origin)
    )
      return;
    if (globalThis.location.protocol === 'https:' && url.protocol === 'http:')
      return { url: '', requiresHttps: true };
    return { url: value, requiresHttps: false };
  } catch {
    return;
  }
}

export function gatewayBase(entries: SecurityEntries) {
  if (entries.relayPublicUrl !== undefined)
    return relayEndpoint(entries.relayPublicUrl, entries.adminOrigin);
  // Older platforms may supply only a registered member portal. Keep this
  // fallback for direct access, never for a different presentation domain.
  try {
    if (
      entries.adminOrigin &&
      new URL(entries.adminOrigin).origin !== globalThis.location.origin
    )
      return;
    const portal = new URL(entries.portalOrigin);
    if (
      entries.portalOrigin !== portal.origin &&
      entries.portalOrigin !== portal.origin + '/'
    )
      return;
    return relayEndpoint(portal.origin + '/ai/v1', entries.adminOrigin);
  } catch {
    return;
  }
}
