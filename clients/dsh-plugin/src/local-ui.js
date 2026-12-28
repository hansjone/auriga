import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { PROTOCOL_VERSION } from './protocol.js';

/**
 * Prefer an explicit gzip offer. A wildcard alone need not force compression.
 * @param {string | undefined} value
 */
function panelEncoding(value) {
  const weights = new Map();
  for (const part of (value ?? '').toLowerCase().split(',')) {
    const [name, ...params] = part.split(';').map((v) => v.trim());
    if (name !== 'gzip' && name !== 'identity' && name !== '*') continue;
    const weight = params.length
      ? /^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.exec(params.join(';'))?.[1]
      : '1';
    weights.set(name, !weight || weights.has(name) ? 0 : Number(weight));
  }
  const wildcard = weights.get('*');
  const identity = weights.get('identity');
  const raw = identity === undefined ? wildcard !== 0 : identity > 0;
  const gzip = weights.get('gzip') ?? (raw ? 0 : (wildcard ?? 0));
  if (gzip > 0 && gzip >= (identity ?? 0)) return 'gzip';
  return raw ? 'identity' : undefined;
}

// The plugin creates a handler per request. Retain at most one verified
// static asset across handlers, never their identity or connection state.
/** @type {{ integrity: string, data: Buffer } | undefined} */
let compressed;

/**
 * Local packaged UI only. It grants no Auriga identity, resource transport or session.
 * @param {{ mode: 'standalone' | 'connect', memberResourcesAvailable?:boolean, portalCatalog?:{ownerId?:string,generation:string}, auth: { requestRejection(req: object): number | undefined }, runtime?: {status(req: object): {connected: boolean, connection?:object}} }} options
 */
export function createLocalSurfaceHandler({
  mode,
  portalCatalog,
  auth,
  runtime,
  memberResourcesAvailable = false,
}) {
  /** @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res */
  return function handle(req, res) {
    const rejection = auth.requestRejection(req);
    if (rejection !== undefined) {
      res.writeHead(rejection);
      res.end();
      return;
    }
    const path = (req.url ?? '').split('?')[0];
    if (!['/auriga/bootstrap', '/auriga/local-panel.js'].includes(path)) {
      res.writeHead(404);
      res.end();
      return;
    }
    if (req.method !== 'GET') {
      res.writeHead(405);
      res.end();
      return;
    }
    try {
      const source = readFileSync(
        new URL('../ui/auriga-team-panel.js', import.meta.url),
      );
      const metadata = JSON.parse(
        readFileSync(new URL('../ui/metadata.json', import.meta.url), 'utf8'),
      );
      const integrity =
        'sha384-' + createHash('sha384').update(source).digest('base64');
      if (metadata.integrity !== integrity)
        throw new Error('Packaged UI integrity mismatch');
      if (path === '/auriga/local-panel.js') {
        // Recheck the installed bytes above on every read. Only the static
        // module is encoded, never the per-request bootstrap or errors.
        const encoding = panelEncoding(req.headers?.['accept-encoding']);
        const headers = {
          'cache-control': 'no-store',
          vary: 'Accept-Encoding',
        };
        if (!encoding) {
          res.writeHead(406, headers);
          res.end();
          return;
        }
        /** @type {Buffer} */
        let body = source;
        if (encoding === 'gzip') {
          if (compressed?.integrity !== integrity)
            compressed = { integrity, data: gzipSync(source) };
          body = compressed.data;
        }
        res.writeHead(200, {
          ...headers,
          'content-type': 'text/javascript; charset=utf-8',
          'x-content-type-options': 'nosniff',
          ...(encoding === 'gzip' && { 'content-encoding': encoding }),
        });
        res.end(body);
        return;
      }
      const pkg = JSON.parse(
        readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
      );
      const status = runtime?.status(req);
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(
        JSON.stringify({
          mode,
          protocol: PROTOCOL_VERSION,
          pluginVersion: pkg.version,
          ...(process.platform === 'linux' && process.env.AURIGA_CLOUD_CHANNEL
            ? {
                cloudEntry:
                  process.env.AURIGA_CLOUD_MEMBER === '1' ? 'portal' : 'admin',
                ...(process.env.AURIGA_CLOUD_MEMBER === '1' &&
                process.env.AURIGA_CLOUD_NETWORK_PAUSED === '1'
                  ? { cloudMessagingPaused: true }
                  : {}),
                ...(portalCatalog ? { portalCatalog } : {}),
              }
            : {}),
          status: status
            ? status.connected
              ? 'connected'
              : 'disconnected'
            : 'unconfigured',
          ...(status
            ? {
                connection: {
                  connected: status.connected,
                  ...status.connection,
                },
              }
            : {}),
          memberResourcesAvailable:
            mode === 'connect' && memberResourcesAvailable,
          localPanel: {
            source: 'package',
            version: metadata.version,
            entry: 'auriga/local-panel.js',
            integrity,
          },
          fetchBase: null,
        }),
      );
    } catch {
      res.writeHead(503, {
        'content-type': 'application/problem+json',
        'cache-control': 'no-store',
      });
      res.end(
        JSON.stringify({
          type: 'about:blank',
          status: 503,
          code: 'common.unavailable',
          detail: 'packaged UI unavailable',
        }),
      );
    }
  };
}
