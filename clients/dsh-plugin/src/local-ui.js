import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { PROTOCOL_VERSION } from './protocol.js';

/**
 * Use gzip only on an explicit, unambiguous offer.
 * @param {string | undefined} value
 */
function acceptsPanelGzip(value) {
  const weights = new Map();
  for (const part of (value ?? '').toLowerCase().split(',')) {
    const [name, ...params] = part.split(';').map((v) => v.trim());
    if (name !== 'gzip' && name !== 'identity') continue;
    const weight = params.length
      ? /^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.exec(params.join(';'))?.[1]
      : '1';
    if (!weight || weights.has(name)) return false;
    weights.set(name, Number(weight));
  }
  const gzip = weights.get('gzip') ?? 0;
  return gzip > 0 && gzip >= (weights.get('identity') ?? 0);
}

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
  /** @type {{ integrity: string, data: Buffer } | undefined} */
  let compressed;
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
        /** @type {Buffer} */
        let body = source;
        if (acceptsPanelGzip(req.headers?.['accept-encoding'])) {
          if (compressed?.integrity !== integrity)
            compressed = { integrity, data: gzipSync(source) };
          body = compressed.data;
        }
        res.writeHead(200, {
          'content-type': 'text/javascript; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          vary: 'Accept-Encoding',
          ...(body !== source && { 'content-encoding': 'gzip' }),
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
