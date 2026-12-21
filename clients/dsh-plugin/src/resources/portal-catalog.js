import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { Readable } from 'node:stream';
import { uuid } from './trust.js';

// Cloud DSH workers (both the resident main worker and shared member workers)
// receive a market socket when launched under supervisor control. Native desktop
// sessions retain their own admission. This origin scopes local caches only.
const sockets = new WeakMap();

/** @param {NodeJS.ProcessEnv} [env] @param {string} [platform] */
export function portalCatalog(env = process.env, platform = process.platform) {
  if (
    platform !== 'linux' ||
    (env.AURIGA_CLOUD_MEMBER !== '1' && env.AURIGA_CLOUD_MEMBER !== '0') ||
    !env.AURIGA_CLOUD_MARKET
  )
    return;
  const {
    AURIGA_TENANT_ID: tenantId,
    AURIGA_INSTANCE_ID: instance,
    AURIGA_CLOUD_DEPLOYMENT_ID: deployment,
    AURIGA_CLOUD_OWNER: ownerId,
    AURIGA_CLOUD_CHANNEL: channel,
    AURIGA_CLOUD_MARKET: socket,
  } = env;
  if (
    !uuid(tenantId) ||
    !uuid(instance) ||
    !uuid(ownerId) ||
    !deployment ||
    !/^[a-f0-9]{64}$/.test(deployment) ||
    !channel ||
    !/^\/tmp\/auriga-[a-zA-Z0-9]{6}\/control\.sock$/.test(channel) ||
    socket !== channel.replace(/control\.sock$/, 'market.sock')
  )
    throw new Error('Invalid cloud catalog scope');
  const id = createHash('sha256')
    .update(
      ['auriga/catalog/v1', tenantId, instance, deployment, ownerId].join('/'),
    )
    .digest();
  id[6] = (id[6] & 15) | 0x80;
  id[8] = (id[8] & 63) | 0x80;
  const clientId = id
    .toString('hex', 0, 16)
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  const identity = Object.freeze({ tenantId, ownerId, clientId });
  const generation = randomBytes(32).toString('hex');
  const runtime = Object.freeze({
    config: Object.freeze({
      platformOrigin: 'https://' + tenantId + '.auriga.invalid',
    }),
    identity: () => identity,
    catalogGeneration: () => generation,
    resolve: () => identity,
    catalogSession: Object.freeze({ ownerId, generation }),
  });
  sockets.set(runtime, socket);
  return runtime;
}

/** @param {object} runtime */
export function hasPortalCatalog(runtime) {
  return sockets.has(runtime);
}

/** A single local, non-reusable request. Edge verifies the signed connection
 * and constrains the operation before adding its current portal credential.
 * @param {object} runtime @param {string} path @param {any} options
 * @returns {Promise<Response>} */
export async function portalCatalogRequest(runtime, path, options) {
  const socketPath = sockets.get(runtime);
  const { method = 'GET', body, signal } = options;
  if (
    !socketPath ||
    !path.startsWith('/api/resource/v1/catalog/') ||
    !['GET', 'POST'].includes(method) ||
    (method === 'POST' ? typeof body !== 'string' : body !== undefined)
  )
    throw Object.assign(new Error('Unsupported personal catalog operation'), {
      code: 'common.forbidden',
    });
  await options.assertCurrent?.();
  options.check?.();
  const headers = /** @type {Record<string,string>} */ ({});
  for (const name of [
    'accept',
    'content-type',
    'if-match',
    'idempotency-key',
  ]) {
    const value = options.headers?.[name];
    if (typeof value === 'string') headers[name] = value;
  }
  if (body !== undefined)
    headers['content-length'] = String(Buffer.byteLength(body));
  /** @type {Response} */
  const result = await new Promise((resolve, reject) => {
    const req = request(
      { socketPath, path, method, headers, signal, agent: false },
      (res) => {
        try {
          const status = res.statusCode ?? 503;
          const metadata = /** @type {Record<string,string>} */ ({});
          for (const name of ['content-type', 'etag']) {
            const value = res.headers[name];
            if (typeof value === 'string') metadata[name] = value;
          }
          const empty = status === 204 || status === 205 || status === 304;
          if (empty) res.resume();
          const stream = empty
            ? null
            : /** @type {any} */ (Readable.toWeb(res));
          resolve(new Response(stream, { status, headers: metadata }));
        } catch (error) {
          res.destroy();
          reject(error);
        }
      },
    );
    req.on('error', reject);
    req.end(body);
  });
  try {
    await options.assertCurrent?.();
    options.check?.();
    return result;
  } catch (error) {
    await result.body?.cancel();
    throw error;
  }
}
