// @ts-nocheck
import { lstatSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createManagedNetwork } from '../network/managed-device.js';
import { installResourceChannel } from '../resources/channel.js';
import { installManagedSessionGuard } from '../managed/session.js';
import { installManagedSettingsOwnership } from '../managed/settings.js';
import { openManagedModelCredentialWrites } from '../managed/settings-policy.js';
import { MODEL_KEY_REF } from '../ai/native-credentials.js';
import { createConsentRoutes } from '../local/consent-routes.js';
import { createMessagingRoutes } from '../local/messaging-routes.js';
import {
  installHostAuthentication,
  validateBrowserOrigin,
  browserFenceOk,
} from '../managed/host-auth.js';
import { createIdentityKeyCache } from '../managed/keys.js';
import { createDoorLock, createReplayCache } from '../managed/door.js';
import { createNodeResourceObservation } from '../managed/node-resource-observation.js';
import {
  DEFAULT_WORKSPACE_ROOT,
  installManagedGuards,
  installNativePluginHttpGuard,
  guardPluginManager,
  guardWorkspaceRegistry,
} from '../managed/guards.js';
import {
  createActivityProbe,
  installActivityBridge,
  refreshActivityFromHost,
} from '../managed/activity.js';
import { registerHealthRoute, buildHealthBody } from '../managed/health.js';
import { createHeartbeatClient } from '../managed/heartbeat.js';
import {
  createAurigaRouteHandler,
  fetchVerifiedManifest,
  ROUTE_PREFIX,
} from '../managed/panel.js';
import { provideAurigaSdk, createAurigaSdk } from '../managed/sdk.js';
import {
  PROTOCOL_VERSION,
  protocolInfo,
  userAgent,
} from '../managed/protocol.js';

// Only the first file-backed device on this server can observe during startup
// without device verification. Replacing the managed entry must not reset it.
const serversWithDeviceMaterial = new WeakSet();

function readPkgVersion() {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    );
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/**
 * Treat a missing device credential file (`ENOENT`) as unconfigured so older
 * agents that unconditionally exported AURIGA_DEVICE_CREDENTIAL_FILE remain
 * compatible. Any other error (such as `EACCES` or `ENOTDIR`) fails closed.
 * @param {string | undefined} file
 */
function hasDeviceCredentialFile(file) {
  if (!file) return false;
  try {
    lstatSync(file);
    return true;
  } catch (err) {
    return err?.code !== 'ENOENT';
  }
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {string} [inline]
 */
async function resolveInstanceToken(env, inline) {
  if (inline) return inline;
  const file = env.AURIGA_INSTANCE_TOKEN_FILE;
  if (file) return readFileSync(file, 'utf8').trim();
  if (env.AURIGA_INSTANCE_TOKEN) return env.AURIGA_INSTANCE_TOKEN;
  throw new Error('missing instance token (AURIGA_INSTANCE_TOKEN_FILE)');
}

/**
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   now?: () => number,
 *   fetchImpl?: typeof fetch,
 *   identityKeys?: { keys: object[] },
 *   panelKeys?: { keys: object[] },
 *   instanceToken?: string,
 *   pluginVersion?: string,
 *   dshVersion?: string,
 *   workspaceRoot?: string,
 *   watchKeys?: boolean,
 *   startHeartbeat?: boolean,
 *   config?: import('../generated/managed-config.js').ManagedConfig,
 *   connection?: any,
 *   deviceCredentialFile?: string,
 * }} [options]
 */
export async function createManaged(options = {}) {
  const env = options.env ?? process.env;
  // Loader row config rendered by the node agent (cordis.patch.yml).
  const rowConfig = options.config ?? {};
  if (rowConfig.imBots !== undefined && rowConfig.imBots !== 'none') {
    throw new Error("auriga-dsh: config.imBots must be 'none' when set");
  }
  const imBots = rowConfig.imBots;
  if (
    rowConfig.terminalSources !== undefined &&
    rowConfig.terminalSources !== 'browser-only'
  ) {
    throw new Error(
      "auriga-dsh: config.terminalSources must be 'browser-only' when set",
    );
  }
  const terminalSources = rowConfig.terminalSources;
  if (
    !rowConfig ||
    typeof rowConfig !== 'object' ||
    Array.isArray(rowConfig) ||
    Object.keys(rowConfig).some(
      (key) => !['imBots', 'terminalSources', 'browserOrigin'].includes(key),
    )
  )
    throw new Error('auriga-dsh: unknown managed config field');
  const browserOrigin = validateBrowserOrigin(rowConfig.browserOrigin);
  if ((env.AURIGA_MODE ?? 'managed') !== 'managed') {
    throw new Error('createManaged requires AURIGA_MODE=managed');
  }

  const instanceId = env.AURIGA_INSTANCE_ID;
  const ownerId = env.AURIGA_OWNER_ID;
  const tenantId = env.AURIGA_TENANT_ID;
  const platformUrl = env.AURIGA_PLATFORM_URL;
  if (!instanceId || !ownerId) {
    throw new Error('AURIGA_INSTANCE_ID and AURIGA_OWNER_ID are required');
  }
  if (!platformUrl) throw new Error('AURIGA_PLATFORM_URL is required');

  if (!options.identityKeys && !env.AURIGA_IDENTITY_KEYS_FILE) {
    throw new Error(
      'auriga-dsh: AURIGA_IDENTITY_KEYS_FILE is required in managed mode',
    );
  }

  const pluginVersion = options.pluginVersion ?? readPkgVersion();
  const dshVersion =
    options.dshVersion ??
    env.DSH_CLIENT_VERSION ??
    env.DSH_VERSION ??
    'unknown';
  const workspaceRoot =
    options.workspaceRoot ??
    env.AURIGA_WORKSPACE_ROOT ??
    DEFAULT_WORKSPACE_ROOT;

  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const keyCache = createIdentityKeyCache({
    file: options.identityKeys ? undefined : env.AURIGA_IDENTITY_KEYS_FILE,
    keySet: options.identityKeys,
    watch: options.watchKeys !== false,
    now,
  });

  /** @type {ReturnType<typeof createIdentityKeyCache> | undefined} */
  let panelKeyCache;
  if (options.panelKeys) {
    panelKeyCache = createIdentityKeyCache({
      keySet: options.panelKeys,
      watch: false,
      now,
    });
  } else if (env.AURIGA_PANEL_KEYS_FILE) {
    panelKeyCache = createIdentityKeyCache({
      file: env.AURIGA_PANEL_KEYS_FILE,
      watch: options.watchKeys !== false,
      now,
    });
  } else if (env.AURIGA_PANEL_KEYS) {
    panelKeyCache = createIdentityKeyCache({
      keySet: JSON.parse(env.AURIGA_PANEL_KEYS),
      watch: false,
      now,
    });
  }

  const replay = createReplayCache({ now });
  const activity = createActivityProbe({
    now: () => new Date(now() * 1000),
  });
  activity.markAllUnknown();

  const door = createDoorLock({
    instanceId,
    ownerId,
    getPublicKey: (kid) => keyCache.getPublicKey(kid),
    replay,
    now,
    // Any identity-gated HTTP request or WS upgrade (not /_auriga/health)
    // moves lastInteractionAt; frames inside an open WS do not.
    onAuthenticated: () => activity.touchInteraction(),
  });

  /** @type {{ ctx: object | null, getBrowsers?: () => number }} */
  const host = { ctx: null };
  /** Browser WebSocket upgrades (oclaw hub-member pattern). */
  const browserSockets = new Set();

  let lastManifestVersion = '';
  const getManifest = async () => {
    if (!panelKeyCache) {
      throw new Error(
        'auriga-dsh: panel keys required (AURIGA_PANEL_KEYS_FILE)',
      );
    }
    const manifest = await fetchVerifiedManifest({
      platformUrl,
      keys: () => panelKeyCache.snapshot(),
      pluginVersion,
      fetchImpl: options.fetchImpl,
      now: now(),
    });
    if (
      lastManifestVersion &&
      compareSemver(manifest.version, lastManifestVersion) < 0
    ) {
      const { PanelError } = await import('../managed/panel.js');
      throw new PanelError(
        'common.precondition_failed',
        'panel version rollback rejected',
      );
    }
    lastManifestVersion = manifest.version;
    return manifest;
  };

  const heartbeat = createHeartbeatClient({
    platformUrl,
    getInstanceToken: () => resolveInstanceToken(env, options.instanceToken),
    pluginVersion,
    dshVersion,
    activity,
    fetchImpl: options.fetchImpl,
    healthOk: () => host.ctx?.webServer?.server?.listening === true,
    refreshActivity: async () => {
      if (!host.ctx) return;
      await refreshActivityFromHost(host.ctx, activity, {
        browsers: host.getBrowsers?.(),
        imBots,
        terminalSources,
      });
    },
    onUnknownActivity: (fields) =>
      host.ctx?.logger?.warn?.(
        fields.length
          ? `[auriga-dsh] activity unknown (${fields.join(', ')})`
          : '[auriga-dsh] activity observations recovered',
      ),
  });

  if (options.startHeartbeat) heartbeat.start();

  const sdk = createAurigaSdk({
    getIdentity: () => ({
      uid: ownerId,
      displayName: network?.account?.displayName ?? ownerId,
      role: 'owner',
    }),
  });

  const requestRejection = (req) => {
    const connection = host.ctx?.connection;
    if (!connection?.admit || !door.isAuthenticated(req)) return 401;
    // The host wrapper checks both browser origin and the live owner Peer.
    return connection.admit(req).rejection;
  };

  let disposeEntry;
  let network;
  const closeBase = () => {
    heartbeat.stop();
    host.ctx = null;
    host.getBrowsers = undefined;
    keyCache.close();
    panelKeyCache?.close();
  };

  return {
    mode: /** @type {const} */ ('managed'),
    get baseTools() {
      return network?.baseTools;
    },
    get networkControl() {
      return network?.networkControl;
    },
    protocol: PROTOCOL_VERSION,
    protocolInfo: protocolInfo(),
    instanceId,
    ownerId,
    tenantId,
    pluginVersion,
    userAgent: userAgent(pluginVersion, dshVersion),
    door,
    requestRejection,
    activity,
    heartbeat,
    sdk,
    keyCache,
    panelKeyCache,
    workspaceRoot,
    get ready() {
      return network?.ready ?? Promise.resolve();
    },
    get networkStatus() {
      return (
        network?.status ?? {
          available: false,
          connected: false,
          state: 'unconfigured',
        }
      );
    },
    healthBody: () => buildHealthBody({ pluginVersion, ready: true }),
    /**
     * @param {object} ctx
     */
    apply(ctx) {
      const server = ctx.webServer?.server;
      if (!server) {
        throw new Error(
          'auriga-dsh: managed mode requires ctx.webServer.server to install the identity door; refusing to start without a door lock',
        );
      }

      let active = true;
      let profileScope = {};
      let observerNetwork, observerNetworkScope;
      let disposeActivity, disposeHostAuth, disposeDoor, disposeHttpGuard;
      let disposeSession, disposeSettingsOwnership, stopping;
      // Count browser transports via upgrade. The door gates the event first.
      const onUpgrade = (_req, socket) => {
        browserSockets.add(socket);
        socket.once('close', () => browserSockets.delete(socket));
      };
      const dispose = () => {
        if (!active) return stopping;
        active = false;
        const owned = observerNetwork;
        if (network === owned) network = undefined;
        stopping = owned?.close();
        disposeActivity?.();
        disposeDoor?.();
        disposeSettingsOwnership?.();
        disposeSession?.();
        disposeHttpGuard?.();
        disposeHostAuth?.();
        server.off('upgrade', onUpgrade);
        browserSockets.clear();
        closeBase();
        return stopping;
      };
      disposeEntry = dispose;

      host.ctx = ctx;
      disposeHostAuth = installHostAuthentication(ctx.connection, door, {
        ctx,
        browserOrigin,
      });
      const resourceAuthorized = (req) =>
        door.isAuthenticated(req) && browserFenceOk(req, browserOrigin);
      let resourceSource, resourceRuntime;
      installResourceChannel(ctx, {
        managed: true,
        auth: {
          requestRejection: (req) =>
            resourceAuthorized(req) ? undefined : 401,
        },
        current() {
          const source = network?.resourceSession;
          if (!source || !network?.sessionAvailable) return undefined;
          if (source !== resourceSource) {
            resourceSource = source;
            resourceRuntime = {
              ...source,
              resourceIdentity: { instanceId, ownerId, tenantId },
              resolve: (req) =>
                resourceAuthorized(req) && network?.sessionAvailable
                  ? source
                  : null,
              checkCsrf: (req) =>
                resourceAuthorized(req) &&
                typeof req.headers.origin === 'string',
            };
          }
          return resourceRuntime;
        },
      });
      host.getBrowsers = () => browserSockets.size;
      installManagedGuards(ctx, { workspaceRoot });
      provideAurigaSdk(ctx, {
        getIdentity: () => ({
          uid: ownerId,
          displayName: network?.account?.displayName ?? ownerId,
          role: 'owner',
        }),
      });
      const deviceCredentialFile =
        options.deviceCredentialFile ?? env.AURIGA_DEVICE_CREDENTIAL_FILE;
      const managedNetworkConfigured = () =>
        Boolean(options.connection || options.networkConnection) ||
        hasDeviceCredentialFile(deviceCredentialFile);
      const sessionAvailable = () =>
        managedNetworkConfigured()
          ? network?.sessionAvailable === true
          : active && !stopping && network?.sessionRevoked !== true;
      registerHealthRoute(ctx, {
        pluginVersion,
        instanceId,
        ready: sessionAvailable,
      });

      // Same public host services, provider and network lifecycle as connect mode.
      // Profile storage is only durable partitioning; it is not an isolation claim.
      if (typeof ctx.inject === 'function') {
        ctx.inject(['profileContext'], (profileCtx) => {
          if (!active) return;
          const directory = profileCtx.profileContext?.dir;
          if (!directory)
            throw new Error(
              'managed network requires a host profile directory',
            );
          const scope = {};
          profileScope = scope;
          profileCtx.effect(
            () => () => {
              if (profileScope === scope) profileScope = undefined;
            },
            'auriga-dsh: node observation profile lifetime',
          );
          profileCtx.inject(
            ['tools', 'sessions', 'sessionController'],
            (networkCtx) => {
              if (!active || profileScope !== scope) return;
              let ownsColdObservation = false;
              const owned = createManagedNetwork({
                allowColdObservation(fileLoaded) {
                  if (ownsColdObservation) return true;
                  if (serversWithDeviceMaterial.has(server)) return false;
                  if (fileLoaded) {
                    serversWithDeviceMaterial.add(server);
                    ownsColdObservation = true;
                  }
                  return true;
                },
                file: deviceCredentialFile,
                modelFile: deviceCredentialFile
                  ? join(dirname(deviceCredentialFile), 'model-credential.json')
                  : undefined,
                platformOrigin: platformUrl,
                directory: join(directory, 'auriga-managed'),
                tenantId,
                ownerId,
                instanceId,
                ctx: networkCtx,
                connection: options.connection,
                authorizeLocal: async (req) =>
                  door.isAuthenticated(req) &&
                  browserFenceOk(req, browserOrigin),
              });
              observerNetwork = owned;
              observerNetworkScope = scope;
              network = owned;
              void owned.start().catch(() => {});
              networkCtx.inject(['credentials'], (modelCtx) => {
                let releaseModels;
                let writesOpen = true;
                const writer = openManagedModelCredentialWrites(
                  modelCtx.credentials,
                );
                // Lifecycle-only facade: generic credentials.set/unset still
                // refuse AURIGA_MODEL_API_KEY on the shared service.
                const modelCredentials = {
                  ...(typeof modelCtx.credentials.resolve === 'function'
                    ? { resolve: (ref) => modelCtx.credentials.resolve(ref) }
                    : {}),
                  set: async (ref, value) => {
                    if (ref === MODEL_KEY_REF) {
                      // Compatibility callers may still signal invalidation.
                      // Only an actual new key may replace the durable value.
                      if (
                        typeof value !== 'string' ||
                        value.length === 0 ||
                        value.length > 16384 ||
                        !/^[\x21-\x7e]+$/.test(value)
                      )
                        return;
                      return writer.write(value);
                    }
                    return modelCtx.credentials.set(ref, value);
                  },
                  unset: async (ref) => {
                    if (ref === MODEL_KEY_REF) return;
                    return modelCtx.credentials.unset(ref);
                  },
                };
                const attaching = owned
                  .attachModels(modelCredentials)
                  .then((release) => {
                    releaseModels = release;
                    return release;
                  });
                const shutdown = () => {
                  // Wait for attach and lifecycle cleanup before closing the
                  // dedicated writer; cleanup preserves the durable model key.
                  void attaching
                    .catch(() => {})
                    .then((release) => {
                      const done = releaseModels ?? release;
                      releaseModels = undefined;
                      return Promise.resolve(done?.()).catch(() => {});
                    })
                    .finally(() => {
                      if (writesOpen) {
                        writesOpen = false;
                        writer.close();
                      }
                    });
                };
                modelCtx.effect(
                  () => shutdown,
                  'auriga: managed broker models',
                );
              });
              networkCtx.effect(
                () => () => {
                  if (network === owned) network = undefined;
                  return owned.close();
                },
                'auriga-dsh: managed network lifetime',
              );
              networkCtx.inject(['aurigaNetwork'], (providerCtx) => {
                const detach = owned.attach(providerCtx.aurigaNetwork);
                providerCtx.effect(
                  () => detach,
                  'auriga-dsh: managed network provider',
                );
              });
            },
          );
        });
        const authorized = (req) =>
          door.isAuthenticated(req) && browserFenceOk(req, browserOrigin);
        const facade = {
          get consentAvailable() {
            return network?.consentAvailable === true;
          },
          resolve: authorized,
          checkCsrf: (req) =>
            authorized(req) && typeof req.headers.origin === 'string',
          consentUI: (req) => network.consentUI(req),
          messagingUI: (req) => network.messagingUI(req),
        };
        const consent = createConsentRoutes(facade),
          messaging = createMessagingRoutes(facade);
        ctx.effect(
          () =>
            ctx.webServer.register({
              kind: 'prefix',
              path: '/auriga/shell',
              async handler(req, res) {
                if (!authorized(req)) {
                  res.writeHead(401, { 'cache-control': 'no-store' });
                  res.end();
                  return;
                }
                const path = (req.url ?? '').split('?')[0];
                if (path.startsWith('/auriga/shell/consent/'))
                  return consent(req, res);
                if (path.startsWith('/auriga/shell/messaging/'))
                  return messaging(req, res);
                if (req.method === 'GET' && path === '/auriga/shell/status') {
                  res.writeHead(200, {
                    'content-type': 'application/json',
                    'cache-control': 'no-store',
                  });
                  res.end(
                    JSON.stringify({
                      authenticated: true,
                      mode: 'managed',
                      loggedIn: true,
                      session: {
                        available: network?.sessionAvailable === true,
                      },
                      connected: network?.status?.connected === true,
                      account: network?.account ?? { subject: ownerId },
                      capabilities: {
                        consent: network?.consentAvailable === true,
                      },
                      network: network?.status ?? {
                        connected: false,
                        state: 'unavailable',
                      },
                    }),
                  );
                  return;
                }
                if (
                  req.method === 'POST' &&
                  path === '/auriga/shell/command' &&
                  facade.checkCsrf(req)
                ) {
                  let size = 0;
                  const chunks = [];
                  for await (const chunk of req) {
                    if ((size += chunk.length) > 1024) {
                      res.writeHead(400);
                      res.end();
                      return;
                    }
                    chunks.push(chunk);
                  }
                  let input;
                  try {
                    input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                  } catch {
                    res.writeHead(400);
                    res.end();
                    return;
                  }
                  if (
                    !input ||
                    Object.keys(input).join(',') !== 'action' ||
                    input.action !== 'logout'
                  ) {
                    res.writeHead(400);
                    res.end();
                    return;
                  }
                  await network?.logout();
                  res.writeHead(200, {
                    'content-type': 'application/json',
                    'cache-control': 'no-store',
                  });
                  res.end(JSON.stringify({ ok: true }));
                  return;
                }
                res.writeHead(404, { 'cache-control': 'no-store' });
                res.end();
              },
            }),
          'auriga-dsh: managed network controls',
        );
      }

      server.on('upgrade', onUpgrade);

      disposeActivity = installActivityBridge(ctx, activity, {
        getBrowsers: () => browserSockets.size,
        imBots,
        terminalSources,
      });

      const handler = createAurigaRouteHandler({
        mode: 'managed',
        auth: { requestRejection },
        getManifest,
        pluginVersion,
        panelBase: env.AURIGA_PANEL_BASE,
        resourceFetchBase: '/auriga/resources/',
        resourceIdentity: tenantId
          ? { instanceId, tenantId, ownerId }
          : undefined,
      });
      ctx.effect?.(
        () =>
          ctx.webServer?.register?.({
            kind: 'prefix',
            path: ROUTE_PREFIX,
            handler,
          }),
        'auriga-dsh: /auriga routes',
      );

      // Door is outermost: even forbidden native writes must authenticate first.
      const revoked = () => network?.sessionRevoked === true;
      disposeHttpGuard = installNativePluginHttpGuard(server);
      disposeSession = installManagedSessionGuard(
        server,
        sessionAvailable,
        revoked,
      );
      // Observation is needed before browser session readiness, but a proven
      // revocation still closes it. No ordinary managed route sees this Bearer.
      disposeDoor = door.install(
        server,
        createNodeResourceObservation(server, {
          tokenFile: env.AURIGA_INSTANCE_TOKEN_FILE,
          observationScope() {
            if (!active || !profileScope) return undefined;
            if (!observerNetwork)
              return serversWithDeviceMaterial.has(server)
                ? undefined
                : profileScope;
            if (observerNetworkScope !== profileScope) return undefined;
            return observerNetwork.observationScope();
          },
        }),
      );
      disposeSettingsOwnership = installManagedSettingsOwnership(ctx);

      if (options.startHeartbeat !== false) heartbeat.start();

      return dispose;
    },
    guardPluginManager,
    guardWorkspaceRegistry: (registry) =>
      guardWorkspaceRegistry(registry, workspaceRoot),
    getManifest,
    close() {
      return disposeEntry ? disposeEntry() : closeBase();
    },
  };
}

/** @param {string} a @param {string} b */
function compareSemver(a, b) {
  const pa = String(a)
    .split('-')[0]
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b)
    .split('-')[0]
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function managed() {
  return {
    mode: 'managed',
    /**
     * @param {Parameters<typeof createManaged>[0]} [options]
     */
    create: (options) => createManaged(options),
  };
}
