import { buildProxyAuthHeader, resolveProxy } from './network-proxy.mjs';
import { siteCaFor } from './platform-site-trust.mjs';

/** Preserve the native SDK's Fetch streams, timeouts and request semantics.
 * Only this site's API receives a dispatcher with the release's private CA. */
export function createDesktopSiteFetch({ trust, getProxyConfig, undici }) {
  const fetch = globalThis.fetch;
  const tls = { ca: trust.ca, rejectUnauthorized: true };
  const direct = new undici.Agent({ connect: tls, proxyEnv: {} });
  let proxied;
  return async (input, init) => {
    const url = URL.parse(
      input instanceof globalThis.Request ? input.url : input,
    );
    if (!url || url.protocol !== 'https:' || !siteCaFor(url, trust))
      return fetch(input, init);
    const decision = resolveProxy(
      url.hostname.replace(/^\[|\]$/g, ''),
      Number(url.port || 443),
      getProxyConfig(),
      { protocol: url.protocol },
    );
    let dispatcher = direct;
    if (decision.action === 'proxy') {
      if (proxied?.uri !== decision.proxy) {
        const proxy = new URL(decision.proxy);
        const token = buildProxyAuthHeader(proxy);
        proxy.username = '';
        proxy.password = '';
        if (proxied) void proxied.agent.close().catch(() => {});
        proxied = {
          uri: decision.proxy,
          agent: new undici.ProxyAgent({
            uri: proxy.href,
            ...(token ? { token } : {}),
            requestTls: tls,
          }),
        };
      }
      dispatcher = proxied.agent;
    }
    // An SDK redirect must not carry the site trust or credentials elsewhere.
    return fetch(input, {
      ...init,
      dispatcher,
      redirect: init?.redirect === 'manual' ? 'manual' : 'error',
    });
  };
}
