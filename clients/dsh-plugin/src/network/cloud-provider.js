import { bindCloudProbe } from './cloud-initialization.js';
import { createHash } from 'node:crypto';
import { Agent, request } from 'node:http';
import { createConnection } from 'node:net';
import WebSocket from 'ws';
import { NatsTransport } from './transport/index.js';
import { partition } from './host/partitions.js';
import { networkInstallation } from './installation.js';
import { parseStrictJson } from './trust/jcs.js';
import { clockToleranceMs } from './clock.js';
import { ticketCredentials } from './runtime.js';
import { DeviceControlUnavailable } from './device-provider.js';
import { uuid } from '../resources/trust.js';
import { newTraceparent } from '../observability/index.js';

const MAX_RESPONSE_BYTES = 33554432;
const ALLOWED_GET = new Set([
  '/api/iam/v1/network/config',
  '/api/iam/v1/network/systems',
  '/api/collab/v2/network/keys',
  '/api/collab/v2/network/keys/announcement',
  '/api/collab/v2/network/bootstrap/controls',
]);
const ALLOWED_POST = new Set([
  '/api/iam/v1/network/register',
  '/api/iam/v1/network/tickets',
  '/api/collab/v2/network/controls/receipts',
  '/api/ai/v1/network/submit',
]);

/**
 * @param {string} tenantId
 * @param {string} instanceId
 * @param {string} deploymentId
 * @param {string} scope
 */
function deriveCloudNetworkDevice(tenantId, instanceId, deploymentId, scope) {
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
 * Detect and strictly validate the supervisor-injected Linux cloud 1+N message
 * network socket scope (ADR 0026). Returns undefined outside cloud containers
 * or on legacy images that do not expose AURIGA_CLOUD_NETWORK.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [platform]
 */
export function cloudNetworkConfig(
  env = process.env,
  platform = process.platform,
) {
  if (
    platform !== 'linux' ||
    (env.AURIGA_CLOUD_MEMBER !== '1' && env.AURIGA_CLOUD_MEMBER !== '0') ||
    !env.AURIGA_CLOUD_NETWORK
  )
    return undefined;
  const {
    AURIGA_TENANT_ID: tenantId,
    AURIGA_INSTANCE_ID: instanceId,
    AURIGA_CLOUD_DEPLOYMENT_ID: deploymentId,
    AURIGA_CLOUD_OWNER: ownerId,
    AURIGA_CLOUD_CHANNEL: channel,
    AURIGA_CLOUD_NETWORK: socketPath,
    AURIGA_CLOUD_NETWORK_DEVICE: deviceId,
    AURIGA_CLOUD_MEMBER: memberFlag,
    AURIGA_CLOUD_SHARED: sharedFlag,
  } = env;
  if (
    !tenantId ||
    !instanceId ||
    !ownerId ||
    !deviceId ||
    !uuid(tenantId) ||
    !uuid(instanceId) ||
    !uuid(ownerId) ||
    !uuid(deviceId) ||
    !deploymentId ||
    !/^[a-f0-9]{64}$/.test(deploymentId) ||
    !channel ||
    !/^\/tmp\/auriga-[a-zA-Z0-9]{6}\/control\.sock$/.test(channel) ||
    socketPath !== channel.replace(/control\.sock$/, 'network.sock')
  )
    throw new Error('Invalid cloud network scope');
  const scope = memberFlag === '1' && sharedFlag === '1' ? ownerId : 'default';
  const expectedDevice = deriveCloudNetworkDevice(
    tenantId,
    instanceId,
    deploymentId,
    scope,
  );
  if (deviceId !== expectedDevice)
    throw new Error('Cloud network device identity mismatch');
  return Object.freeze({
    socketPath,
    tenantId,
    instanceId,
    deploymentId,
    ownerId,
    deviceId,
    scope,
  });
}

/**
 * @param {string} socketPath
 * @param {string} method
 * @param {string} path
 * @param {unknown} body
 * @param {AbortSignal} [signal]
 * @returns {Promise<{status: number, body: Buffer}>}
 */
function socketRequest(socketPath, method, path, body, signal) {
  const pathname = path.split('?')[0];
  if (
    (method === 'GET' && !ALLOWED_GET.has(pathname)) ||
    (method === 'POST' && (!ALLOWED_POST.has(pathname) || pathname !== path)) ||
    (method !== 'GET' && method !== 'POST')
  )
    throw Object.assign(new Error('Unsupported cloud network operation'), {
      code: 'common.forbidden',
      status: 403,
    });
  const payload = body === undefined ? undefined : JSON.stringify(body);
  /** @type {Record<string, string>} */
  const headers = { accept: 'application/json' };
  if (payload !== undefined) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(Buffer.byteLength(payload));
  }
  return new Promise((resolve, reject) => {
    const req = request(
      { socketPath, path, method, headers, signal, agent: false },
      (res) => {
        const status = res.statusCode ?? 503;
        /** @type {Buffer[]} */
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.length;
          if (total > MAX_RESPONSE_BYTES) {
            res.destroy(new Error('Cloud network response too large'));
            return;
          }
          chunks.push(buf);
        });
        res.on('end', () => {
          resolve({ status, body: Buffer.concat(chunks) });
        });
        res.on('error', reject);
      },
    );
    req.on('error', (error) => {
      reject(new DeviceControlUnavailable(error.message));
    });
    req.end(payload);
  });
}

/**
 * @param {number} status
 * @param {Buffer} body
 */
function httpFailure(status, body) {
  let code = 'common.unavailable';
  if (status === 401) code = 'common.unauthenticated';
  else if (status === 403) code = 'common.forbidden';
  else if (status === 404) code = 'common.not_found';
  else if (status === 400) code = 'common.validation_failed';
  try {
    const parsed = JSON.parse(body.toString('utf8'));
    if (typeof parsed?.code === 'string' && parsed.code) code = parsed.code;
  } catch {
    /* keep mapped status code */
  }
  const error =
    status === 429 || status >= 500
      ? new DeviceControlUnavailable(`Cloud network HTTP ${status}`)
      : new Error(`Cloud network HTTP ${status}`);
  return Object.assign(error, { status, code });
}

/** @param {string} socketPath */
function createCloudWsSocketFactory(socketPath) {
  return (/** @type {string} */ url) => {
    const parsed = new URL(url);
    if (
      parsed.protocol !== 'wss:' ||
      parsed.pathname !== '/net/v1/ws' ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    )
      throw new Error('Invalid cloud WSS endpoint');
    const agent = new Agent({ keepAlive: false });
    agent.createConnection = () => createConnection(socketPath);
    let destroyed = false;
    const cleanup = () => {
      if (destroyed) return;
      destroyed = true;
      agent.destroy();
    };
    const ws = new WebSocket('ws://127.0.0.1/net/v1/ws', {
      agent,
      headers: { traceparent: newTraceparent() },
    });
    ws.once('close', cleanup);
    ws.once('error', cleanup);
    return ws;
  };
}

/**
 * Cloud 1+N DeviceNetworkProvider backed by the worker's private network.sock.
 * Edge owns the platform origin, IAM cloud node/ticket RPCs, and live session
 * credentials; no browser/device token enters the container.
 *
 * @param {{
 *   socketPath: string,
 *   tenantId: string,
 *   deviceId: string,
 *   ownerId?: string,
 *   loadInstallation?: (scope: any, installation: import('./runtime-types.js').NetworkInstallation) => Promise<any>,
 * }} config
 */
export function createCloudNetworkProvider(config) {
  const { socketPath, tenantId, deviceId, loadInstallation } = config;
  return {
    kind: /** @type {const} */ ('device-connection'),
    async prepare(
      /** @type {Parameters<import('./runtime-types.js').DeviceNetworkProvider['prepare']>[0]} */
      { signal, diagnostics },
    ) {
      const cfgRes = await socketRequest(
        socketPath,
        'GET',
        '/api/iam/v1/network/config',
        undefined,
        signal,
      );
      if (cfgRes.status !== 200) {
        const error = httpFailure(cfgRes.status, cfgRes.body);
        if (error.status === 503 && error.code === 'cloud.grant_pending')
          Object.assign(error, { grantPending: true });
        throw error;
      }
      const body = parseStrictJson(cfgRes.body);
      if (
        body?.schemaVersion !== 1 ||
        typeof body?.platformOrigin !== 'string' ||
        body.tenant !== tenantId ||
        body.device !== deviceId
      )
        throw new Error('cloud network configuration identity mismatch');
      const origin = body.platformOrigin;
      const installation = networkInstallation(body.network);
      const installed = await loadInstallation?.(
        {
          tenant_id: tenantId,
          target_id: deviceId,
          realm: installation.realm,
        },
        installation,
      );
      signal.throwIfAborted();
      let registeredNode = '';
      // Attach a fixed stage to the original error. The connection runtime
      // owns cancellation and decides whether the failure is still current.
      /** @param {string} stage @param {string} path @param {AbortSignal} sig
       * @param {(wire:any)=>Promise<unknown>} install */
      const readSignedWire = async (stage, path, sig, install) => {
        const read = async () => {
          const res = await socketRequest(
            socketPath,
            'GET',
            path,
            undefined,
            sig,
          );
          if (res.status !== 200) throw httpFailure(res.status, res.body);
          return res.body;
        };
        const bytes = diagnostics
          ? await diagnostics.scope(stage + '_http').deferred(read)
          : await read();
        const validate = () => install(parseStrictJson(bytes));
        if (diagnostics)
          await diagnostics.scope(stage + '_validate').deferred(validate);
        else await validate();
      };
      return {
        kind: /** @type {const} */ ('device-connection'),
        storageKey: partition(origin, tenantId, deviceId),
        url: installation.wssUrl,
        origin,
        roots: installation.roots,
        ...installed,
        async listSystems(/** @type {string|undefined} */ cursor) {
          const query = new URLSearchParams({ limit: '100' });
          if (cursor) query.set('cursor', cursor);
          const res = await socketRequest(
            socketPath,
            'GET',
            '/api/iam/v1/network/systems?' + query.toString(),
            undefined,
            signal,
          );
          if (res.status !== 200) throw httpFailure(res.status, res.body);
          return parseStrictJson(res.body);
        },
        async register(/** @type {AbortSignal} */ sig) {
          const res = await socketRequest(
            socketPath,
            'POST',
            '/api/iam/v1/network/register',
            {},
            sig,
          );
          if (res.status !== 200 && res.status !== 201)
            throw httpFailure(res.status, res.body);
          const reg = parseStrictJson(res.body);
          if (
            reg?.realm !== installation.realm ||
            typeof reg?.node !== 'string' ||
            typeof reg?.systemAddress !== 'string'
          )
            throw new Error('cloud network registration mismatch');
          registeredNode = reg.node;
          const registration = Object.freeze({
            tenant: tenantId,
            realm: reg.realm,
            node: reg.node,
            device: deviceId,
            systemAddress: reg.systemAddress,
            created: reg.created === true,
          });
          if (reg.created === false && res.status === 200)
            bindCloudProbe(registration);
          return registration;
        },
        async getTicket(/** @type {AbortSignal} */ sig) {
          if (!registeredNode)
            throw new Error('cloud network node not registered');
          const res = await socketRequest(
            socketPath,
            'POST',
            '/api/iam/v1/network/tickets',
            { node: registeredNode },
            sig,
          );
          if (res.status !== 200) throw httpFailure(res.status, res.body);
          const data = parseStrictJson(res.body);
          // Only the initial NATS CONNECT uses the one-time ticket. Rotate
          // the established link against the IAM connection deadline.
          const expires = Date.parse(data?.expiresAt);
          const connectionExpires = Date.parse(data?.connectionExpiresAt);
          const now = Date.now();
          if (
            data?.node !== registeredNode ||
            data.realm !== installation.realm ||
            typeof data.ticket !== 'string' ||
            !Number.isFinite(expires) ||
            expires <= now ||
            expires > now + 30000 + clockToleranceMs ||
            !Number.isFinite(connectionExpires) ||
            connectionExpires < expires ||
            connectionExpires > now + 3600000 + clockToleranceMs
          )
            throw new Error('Invalid cloud network ticket');
          return ticketCredentials({
            tenant: tenantId,
            node: registeredNode,
            device: deviceId,
            ticket: data.ticket,
            expiresAtMs: connectionExpires,
          });
        },
        async refresh(
          /** @type {any} */ trust,
          /** @type {AbortSignal} */ sig,
        ) {
          await readSignedWire(
            'bootstrap_controls',
            '/api/collab/v2/network/bootstrap/controls',
            sig,
            (wire) => trust.installControl(wire),
          );
          await readSignedWire(
            'keys',
            '/api/collab/v2/network/keys',
            sig,
            (wire) => trust.update(wire),
          );
          await readSignedWire(
            'keys_announcement',
            '/api/collab/v2/network/keys/announcement',
            sig,
            (wire) => trust.announce(wire),
          );
          trust.assertUsable();
        },
        async confirmControlReceipt(
          /** @type {any} */ receipt,
          /** @type {AbortSignal} */ sig,
        ) {
          const res = await socketRequest(
            socketPath,
            'POST',
            '/api/collab/v2/network/controls/receipts',
            receipt,
            sig,
          );
          if (res.status < 200 || res.status >= 300)
            throw httpFailure(res.status, res.body);
        },
        async submit(
          /** @type {any} */ submitReq,
          /** @type {AbortSignal} */ active,
        ) {
          const res = await socketRequest(
            socketPath,
            'POST',
            '/api/ai/v1/network/submit',
            submitReq,
            active,
          );
          if (res.status !== 200) throw httpFailure(res.status, res.body);
          return res.body;
        },
        transportFactory(/** @type {any} */ opts) {
          return new NatsTransport({
            ...opts,
            createSocket: createCloudWsSocketFactory(socketPath),
          });
        },
      };
    },
  };
}
