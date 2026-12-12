// The shell starts a fresh managed process for each policy transition.
// Never substitute an ambient HTTP(S)_PROXY or re-read a mutated environment.
const endpoint = process.env.AURIGA_DESKTOP_STRICT_PROXY;

/** @returns {number|undefined} */
export function strictProxyPort() {
  if (endpoint === undefined) return undefined;
  const port = Number(
    /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(endpoint)?.[1],
  );
  if (!port || port > 65535)
    throw Object.assign(new Error('Invalid desktop routing endpoint'), {
      code: 'strict_proxy_invalid',
    });
  return port;
}

/**
 * The verified desktop launcher binds its transport before any plugin runs.
 * Only the launcher opens a CONNECT socket. Callers cannot select a relay.
 * @typedef {(url: URL, pinned: string|undefined, signal: AbortSignal) => Promise<import('node:tls').TLSSocket>} Tunnel
 */
/** @type {Tunnel | undefined} */
let tunnel;

function unavailable() {
  return Object.assign(new Error('Desktop enterprise transport unavailable'), {
    code: 'strict_proxy_invalid',
  });
}

/** @param {(port: number, ...args: Parameters<Tunnel>) => ReturnType<Tunnel>} open */
export function bindEnterpriseTunnel(open) {
  const port = strictProxyPort();
  if (!port || tunnel || typeof open !== 'function') throw unavailable();
  tunnel = open.bind(null, port);
}

/** @type {Tunnel} */
export async function enterpriseTunnel(url, pinned, signal) {
  if (!tunnel) throw unavailable();
  return tunnel(url, pinned, signal);
}
