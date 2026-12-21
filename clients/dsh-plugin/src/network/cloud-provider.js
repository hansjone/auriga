import { createHash } from 'node:crypto';
import { Agent, request } from 'node:http';
import { uuid } from '../resources/trust.js';
import { parseStrictJson } from './trust/jcs.js';
import { networkInstallation } from './installation.js';

/**
 * Derive the 1+N cloud message network device ID matching Edge's cloudNetworkDevice.
 * - Main resident worker (admin / exclusive): scope = 'default'
 * - Shared multi-user member worker: scope = memberAccountId
 *
 * @param {{tenantId:string,instanceId:string,deploymentId:string,scope:string}} input
 */
export function cloudNetworkDeviceId({
  tenantId,
  instanceId,
  deploymentId,
  scope,
}) {
  const sum = createHash('sha256')
    .update(
      ['auriga/network/v1', tenantId, instanceId, deploymentId, scope].join(
        '/',
      ),
    )
    .digest();
  sum[6] = (sum[6] & 15) | 0x80;
  sum[8] = (sum[8] & 63) | 0x80;
  return sum
    .toString('hex', 0, 16)
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

/**
 * Discover cloud message network configuration from container env (ADR 0026).
 * Returns undefined outside Linux cloud workers or when Edge does not expose network.sock.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [platform]
 */
export function cloudNetworkScope(
  env = process.env,
  platform = process.platform,
) {
  if (
    platform !== 'linux' ||
    (env.AURIGA_CLOUD_MEMBER !== '0' && env.AURIGA_CLOUD_MEMBER !== '1') ||
    !env.AURIGA_CLOUD_NETWORK
  )
    return undefined;
  const {
    AURIGA_TENANT_ID: tenantId,
    AURIGA_INSTANCE_ID: instanceId,
    AURIGA_CLOUD_DEPLOYMENT_ID: deploymentId,
    AURIGA_CLOUD_CHANNEL: channel,
    AURIGA_CLOUD_NETWORK: socketPath,
    AURIGA_CLOUD_NETWORK_DEVICE: deviceId,
    AURIGA_CLOUD_MEMBER: memberFlag,
    AURIGA_CLOUD_OWNER: ownerId,
  } = env;
  if (
    !uuid(tenantId) ||
    !uuid(instanceId) ||
    !uuid(deviceId) ||
    !deploymentId ||
    !/^[a-f0-9]{64}$/.test(deploymentId) ||
    !channel ||
    !/^\/tmp\/auriga-[a-zA-Z0-9]{6}\/control\.sock$/.test(channel) ||
    socketPath !== channel.replace(/control\.sock$/, 'network.sock')
  )
    throw new Error('Invalid cloud network scope');
  const scope = memberFlag === '1' ? ownerId : 'default';
  if (memberFlag === '1' && !uuid(scope))
    throw new Error('Invalid cloud network member scope');
  const expectedDeviceId = cloudNetworkDeviceId({
    tenantId,
    instanceId,
    deploymentId,
    scope: /** @type {string} */ (scope),
  });
  if (deviceId !== expectedDeviceId)
    throw new Error('Cloud network device identity mismatch');
  return Object.freeze({
    tenantId,
    instanceId,
    deploymentId,
    deviceId,
    scope: /** @type {string} */ (scope),
    shared: env.AURIGA_CLOUD_SHARED === '1',
    socketPath,
  });
}

/**
 * Send a single HTTP JSON request over the private Edge network.sock relay.
 *
 * @param {string} socketPath
 * @param {{method:'GET'|'POST',path:string,body?:unknown,signal?:AbortSignal}} req
 * @returns {Promise<{status:number,raw:Buffer,json:any}>}
 */
export function cloudNetworkHttp(socketPath, { method, path, body, signal }) {
  const payload =
    body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
  /** @type {Record<string,string>} */
  const headers = { accept: 'application/json' };
  if (payload !== undefined) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(payload.length);
  }
  return new Promise((resolve, reject) => {
    const out = request(
      { socketPath, method, path, headers, signal, agent: false },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > 4 * 1024 * 1024) {
            out.destroy(new Error('cloud network response too large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          let parsed;
          if (raw.length > 0) {
            try {
              parsed = parseStrictJson(raw);
            } catch {
              parsed = undefined;
            }
          }
          resolve({ status: res.statusCode ?? 503, raw, json: parsed });
        });
        res.on('error', reject);
      },
    );
    out.on('error', reject);
    if (payload !== undefined) out.write(payload);
    out.end();
  });
}

/**
 * Build a cloud 1+N message network client bound to the worker's Edge network.sock.
 *
 * @param {ReturnType<typeof cloudNetworkScope>} scope
 */
export function createCloudNetworkClient(scope) {
  if (!scope) return undefined;
  const { socketPath, deviceId, tenantId } = scope;
  const callJson = async (
    /** @type {'GET'|'POST'} */ method,
    /** @type {string} */ path,
    /** @type {unknown} */ body,
    /** @type {AbortSignal|undefined} */ signal,
  ) => {
    const res = await cloudNetworkHttp(socketPath, {
      method,
      path,
      body,
      signal,
    });
    if (res.status < 200 || res.status >= 300 || res.json === undefined) {
      throw Object.assign(
        new Error(`cloud network ${method} ${path} failed: HTTP ${res.status}`),
        {
          status: res.status,
          code:
            res.status === 401 || res.status === 403
              ? 'network.unauthorized'
              : 'common.unavailable',
        },
      );
    }
    return res.json;
  };
  return Object.freeze({
    scope,
    async getConfiguration(signal) {
      const cfg = await callJson(
        'GET',
        '/api/iam/v1/network/config',
        undefined,
        signal,
      );
      return networkInstallation(cfg.network ?? cfg);
    },
    async register(signal) {
      return callJson(
        'POST',
        '/api/iam/v1/network/register',
        { deviceId },
        signal,
      );
    },
    async getTicket(signal) {
      const ticket = await callJson(
        'POST',
        '/api/iam/v1/network/tickets',
        { deviceId },
        signal,
      );
      return { ...ticket, tenant: ticket.tenant ?? tenantId, device: deviceId };
    },
    async refreshTrust(trust, signal) {
      const [control, keys, announcement] = await Promise.all([
        callJson(
          'GET',
          '/api/collab/v2/network/bootstrap/controls',
          undefined,
          signal,
        ),
        callJson('GET', '/api/collab/v2/network/keys', undefined, signal),
        callJson(
          'GET',
          '/api/collab/v2/network/keys/announcement',
          undefined,
          signal,
        ),
      ]);
      await trust.installControl(control);
      await trust.update(keys);
      await trust.announce(announcement);
      trust.assertUsable();
    },
    async listSystems(cursor, signal) {
      const q = cursor
        ? `?limit=100&cursor=${encodeURIComponent(cursor)}`
        : '?limit=100';
      return callJson(
        'GET',
        '/api/iam/v1/network/systems' + q,
        undefined,
        signal,
      );
    },
    async submit(payload, signal) {
      return callJson('POST', '/api/ai/v1/network/submit', payload, signal);
    },
    wsAgent() {
      return new Agent({ socketPath, keepAlive: false });
    },
    wsUrl: 'ws://127.0.0.1/net/v1/ws',
  });
}
