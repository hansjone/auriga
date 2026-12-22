import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { createSettingsStore, probe } from './store.js';
import { networkSettingsForm } from './network-options.js';
import { createNetworkPreferences } from './network-preferences.js';
import { validateBrowserOrigin } from '../browser-origin.js';
import { createPrivateSkills } from '../resources/private-skills.js';
import {
  createDiagnosticBundle,
  diagnosticDirectories,
  desktopManifestVersions,
} from '../observability/bundle.js';
import { diagnosticVersion } from '../observability/bundle-record.js';
import { mask } from '../observability/index.js';
import { handoffReasons } from '../local/diagnostic-events.js';
const pkg = createRequire(import.meta.url)('../../package.json');

/** @typedef {Awaited<ReturnType<typeof import('../local/runtime.js').createConnectRuntime>>} ConnectRuntime */
/** @typedef {Pick<ConnectRuntime, 'diagnostics'|'reportHandoff'> & Partial<Pick<ConnectRuntime, 'probeProvider'>>} DiagnosticRuntime */

/** Only installation/renderer configuration may supply this value, never a request
 * header or saved platform preference. Reject normalization and non-origin URLs.
 * @param {string|undefined} value */
function trustedOrigin(value) {
  if (value === undefined) return undefined;
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== value)
    throw new Error(
      'auriga-dsh: trusted UI origin must be a canonical HTTP(S) origin',
    );
  return url.origin;
}

/** Whitelist proxy probe results; never forward raw exception text.
 * @param {any} result */
function sanitizeProxyTestResult(result) {
  if (!result || typeof result !== 'object') return { reachable: false };
  /** @type {Record<string, unknown>} */
  const out = {};
  if (typeof result.url === 'string') out.url = result.url;
  if (result.action === 'proxy' || result.action === 'direct')
    out.action = result.action;
  if (typeof result.proxy === 'string') out.proxy = result.proxy;
  if (typeof result.matchedBy === 'string') out.matchedBy = result.matchedBy;
  if (typeof result.reachable === 'boolean') out.reachable = result.reachable;
  if (typeof result.status === 'number') out.status = result.status;
  if (typeof result.reason === 'string' && /^[a-z_]{1,64}$/.test(result.reason))
    out.reason = result.reason;
  if (
    typeof result.errorCode === 'string' &&
    /^[A-Z0-9_]{1,64}$/i.test(result.errorCode)
  )
    out.errorCode = result.errorCode;
  if (typeof result.latencyMs === 'number' && Number.isFinite(result.latencyMs))
    out.latencyMs = result.latencyMs;
  return out;
}

/** Keep the route alive when individual catalog services come and go. Each
 * activation gets a distinct identity even if Cordis reuses its context.
 * @param {any} scope */
function watchCatalogs(scope) {
  const active = new Map();
  for (const name of ['agentPresets', 'workspaceRegistry', 'modelController']) {
    scope.inject([name], (/** @type {any} */ child) => {
      const entry = { [name]: child[name] };
      active.set(name, entry);
      child.effect(
        () => () => {
          if (active.get(name) === entry) active.delete(name);
        },
        'auriga-dsh: settings ' + name,
      );
    });
  }
  return (/** @type {string} */ name) => active.get(name);
}

/** Public host service adapter. Business preferences do not modify loader config
 * or reuse credentials when an origin changes.
 * @param {any} ctx @param {any} config
 * @param {{uiOrigin?:string,activeOrigin?:()=>string,desktop?:()=>any,proxy?:()=>any,networkControl?:()=>any,broker?:()=>any,nativeAuth?:{requestRejection:(req:any)=>number|undefined},diagnosticRuntime?:()=>DiagnosticRuntime|undefined}} [installation] Trusted process configuration. */
export function installSettings(
  ctx,
  config,
  {
    uiOrigin = process.env.AURIGA_SETTINGS_UI_ORIGIN,
    activeOrigin,
    desktop,
    proxy,
    networkControl,
    broker,
    nativeAuth,
    diagnosticRuntime,
  } = {},
) {
  /** @type {Map<string,ReturnType<typeof createSettingsStore>>} */
  const stores = new Map();
  const getStore = (/** @type {string} */ dir) => {
    if (!stores.has(dir))
      stores.set(
        dir,
        createSettingsStore(
          join(dir, 'auriga-settings'),
          config?.connect?.platformOrigin,
        ),
      );
    return /** @type {ReturnType<typeof createSettingsStore>} */ (
      stores.get(dir)
    );
  };
  if (typeof ctx.inject !== 'function') return { getStore };
  // The client may pin the browser origin in trusted startup configuration.
  // A local reverse proxy can instead pin its external origin at process start.
  const browser =
    config?.browserOrigin && validateBrowserOrigin(config.browserOrigin);
  const expectedOrigin = browser
    ? new URL(`${browser.scheme}://${browser.host}:${browser.port}`).origin
    : trustedOrigin(uiOrigin);
  ctx.inject(['profileContext'], async (/** @type {any} */ scoped) => {
    if (!scoped.profileContext?.dir) return;
    const store = await getStore(scoped.profileContext.dir);
    scoped.effect(
      () =>
        scoped.webServer.register({
          kind: 'prefix',
          path: '/auriga/settings',
          handler: createSettingsHandler({
            store,
            networkPreferences: networkSettingsForm(
              createNetworkPreferences(
                join(scoped.profileContext.dir, 'auriga-settings'),
                () => networkControl?.()?.remoteAgentOwner,
                !!desktop,
              ),
              watchCatalogs(scoped),
            ),
            desktop,
            proxy,
            networkControl,
            broker,
            diagnosticRuntime,
            privateSkills: createPrivateSkills({
              home: process.env.DSH_HOME || join(homedir(), '.dsh'),
            }),
            onPrivateSkillsChanged: () =>
              ctx.emit?.('auriga/private-skills/changed'),
            auth: nativeAuth ?? scoped.connection,
            uiOrigin: expectedOrigin,
            activeOrigin:
              activeOrigin ?? (() => store.snapshot().platformOrigin),
            deviceName: config?.connect
              ? (config.connect.deviceName ?? null)
              : null,
          }),
        }),
      'auriga-dsh: settings',
    );
  });
  return { getStore };
}

/** @param {{store:Awaited<ReturnType<typeof createSettingsStore>>,networkPreferences?:ReturnType<typeof networkSettingsForm>,auth:any,activeOrigin:string|(()=>string),deviceName?:string|null,desktop?:()=>any,proxy?:()=>any,networkControl?:()=>any,broker?:()=>any,uiOrigin?:string,privateSkills?:ReturnType<typeof createPrivateSkills>,onPrivateSkillsChanged?:()=>void,diagnosticRuntime?:()=>DiagnosticRuntime|undefined,diagnosticPaths?:Parameters<typeof diagnosticDirectories>[0]}} options */
export function createSettingsHandler({
  store,
  networkPreferences,
  desktop,
  proxy,
  auth,
  activeOrigin,
  deviceName = null,
  uiOrigin,
  privateSkills,
  onPrivateSkillsChanged,
  networkControl,
  broker,
  diagnosticRuntime,
  diagnosticPaths,
}) {
  const expectedOrigin = trustedOrigin(uiOrigin);
  const directories = diagnosticDirectories(diagnosticPaths);
  /** @type {Promise<string|undefined>|undefined} */
  let runningDesktopVersion;
  const logDirectory = {
    plugin: mask(directories.plugin),
    desktop: mask(directories.desktop),
  };
  const liveDiagnostics = () =>
    diagnosticRuntime?.()?.diagnostics() ?? {
      authState: 'unavailable',
      linkHealth: 'unavailable',
      recentEvents: [],
      lastFailure: null,
    };
  /** @param {ReturnType<DiagnosticRuntime['diagnostics']>['recentEvents'][number]} event */
  const summary = ({
    ts,
    category,
    stage,
    state,
    reason,
    code,
    trace_id,
    correlation_id,
    duration_ms,
  }) => ({
    ts,
    category,
    stage,
    state,
    reason,
    code,
    traceId: trace_id ?? correlation_id,
    durationMs: duration_ms,
  });
  const snapshot = () => {
    const { linkHealth, recentEvents, lastFailure } = liveDiagnostics();
    const cloud =
      process.platform === 'linux' && !!process.env.AURIGA_CLOUD_CHANNEL
        ? {
            managed: true,
            member: process.env.AURIGA_CLOUD_MEMBER === '1',
            shared: process.env.AURIGA_CLOUD_SHARED === '1',
            networkPaused:
              (!process.env.AURIGA_CLOUD_NETWORK &&
                process.env.AURIGA_CLOUD_SHARED === '1') ||
              process.env.AURIGA_CLOUD_NETWORK_PAUSED === '1',
          }
        : undefined;
    return {
      ...store.snapshot(),
      ...(desktop?.() ? { desktop: desktop().status() } : {}),
      ...(proxy?.() ? { proxy: proxy().snapshot() } : {}),
      ...(cloud ? { cloud } : {}),
      mode: 'connect',
      activeOrigin:
        typeof activeOrigin === 'function' ? activeOrigin() : activeOrigin,
      deviceName,
      logDirectory,
      linkHealth,
      recentEvents: recentEvents.slice(0, 10).map(summary),
      lastFailure: lastFailure ? summary(lastFailure) : null,
      exportAvailable: true,
      ...(networkControl
        ? {
            networkControl: { available: networkControl()?.available === true },
          }
        : {}),
    };
  };
  /** @type {{key:string, bundle:ReturnType<typeof createDiagnosticBundle>}|undefined} */ let exportFlight;
  return async (
    /** @type {import('node:http').IncomingMessage} */ req,
    /** @type {import('node:http').ServerResponse} */ res,
  ) => {
    const json = (/** @type {number} */ code, /** @type {unknown} */ body) => {
      res.writeHead(code, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(JSON.stringify(body));
    };
    if (typeof auth?.requestRejection !== 'function')
      return json(503, { reason: 'unavailable' });
    const rejected = auth.requestRejection(req);
    if (rejected !== undefined) return json(rejected, { reason: 'auth' });
    const write = req.method === 'POST';
    const count = (/** @type {string} */ key) =>
      req.rawHeaders.filter(
        (_, i) => i % 2 === 0 && req.rawHeaders[i].toLowerCase() === key,
      ).length;
    let sameOrigin = false;
    try {
      // DSH's public webServer is node:http. Native auth still owns Host trust;
      // only a trusted external origin can override direct HTTP semantics.
      const direct = new URL('http://' + req.headers.host);
      sameOrigin =
        count('host') === 1 &&
        count('origin') === 1 &&
        !direct.username &&
        !direct.password &&
        !direct.search &&
        !direct.hash &&
        direct.pathname === '/' &&
        req.headers.origin === (expectedOrigin ?? direct.origin);
    } catch {
      /* invalid host rejected */
    }
    if (
      // Origin-less desktop forwarding relies on owner admission AND the
      // custom JSON header requiring a browser CORS preflight (not permitted
      // by DSH cross-origin). A self-claimed header alone is never authority.
      (req.headers['sec-fetch-site'] &&
        !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) ||
      ((write || req.headers.origin) &&
        !sameOrigin &&
        !(
          write &&
          req.headers.origin === undefined &&
          req.headers['x-auriga-settings'] === '1' &&
          req.headers['content-type']?.split(';')[0].trim() ===
            'application/json'
        ))
    )
      return json(403, { reason: 'forbidden' });
    const path = req.url?.split('?')[0];
    try {
      if (req.method === 'GET' && path === '/auriga/settings/view.js') {
        res.writeHead(200, {
          'content-type': 'text/javascript; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        res.end(await readFile(new URL('./view.js', import.meta.url)));
        return;
      }
      if (req.method === 'GET' && path === '/auriga/settings/ui.js') {
        res.writeHead(200, {
          'content-type': 'text/javascript; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        res.end(await readFile(new URL('./ui.js', import.meta.url)));
        return;
      }
      if (req.method === 'GET' && path === '/auriga/settings/icons.js') {
        res.writeHead(200, {
          'content-type': 'text/javascript; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        res.end(await readFile(new URL('./icons.js', import.meta.url)));
        return;
      }
      if (req.method === 'GET' && path === '/auriga/settings/state')
        return json(200, snapshot());
      if (
        path === '/auriga/settings/network-preferences' &&
        networkPreferences
      ) {
        if (req.method === 'GET')
          return json(200, await networkPreferences.load());
        if (!write) return json(405, { reason: 'invalidSettings' });
        if (
          count('x-auriga-settings') !== 1 ||
          req.headers['x-auriga-settings'] !== '1' ||
          count('content-type') !== 1 ||
          req.headers['content-type']?.split(';')[0].trim() !==
            'application/json'
        )
          return json(403, { reason: 'forbidden' });
        const parts = [];
        let length = 0;
        for await (const part of req) {
          length += part.length;
          if (length > 8192) return json(413, { reason: 'invalidSettings' });
          parts.push(part);
        }
        let input;
        try {
          input = JSON.parse(Buffer.concat(parts).toString('utf8'));
        } catch {
          return json(400, { reason: 'invalidSettings' });
        }
        return json(200, await networkPreferences.save(input));
      }
      const handoff = path?.startsWith('/auriga/settings/handoff/')
        ? path.slice('/auriga/settings/handoff/'.length)
        : undefined;
      if (
        write &&
        (path === '/auriga/settings/diagnostics/export' ||
          handoff !== undefined)
      ) {
        if (
          count('x-auriga-settings') !== 1 ||
          req.headers['x-auriga-settings'] !== '1' ||
          count('content-type') !== 1 ||
          req.headers['content-type']?.split(';')[0].trim() !==
            'application/json'
        )
          return json(403, { reason: 'forbidden' });
        if (handoff !== undefined) {
          if (!handoffReasons.has(handoff))
            return json(404, { reason: 'missing' });
          diagnosticRuntime?.()?.reportHandoff(handoff);
          return json(200, {});
        }
        // Keep one archive build in flight. A probe that changed the snapshot
        // must not reuse a download that was already being assembled.
        const current = liveDiagnostics();
        const key = JSON.stringify(current);
        while (exportFlight && exportFlight.key !== key)
          await exportFlight.bundle.catch(() => {});
        exportFlight ??= {
          key,
          bundle: desktopManifestVersions(directories)
            .then((installed) =>
              createDiagnosticBundle({
                directories,
                snapshot: {
                  ...current,
                  versions: {
                    plugin: pkg.version,
                    client:
                      diagnosticVersion(process.env.DSH_VERSION) ??
                      diagnosticVersion(process.env.DSH_CLIENT_VERSION) ??
                      diagnosticVersion(installed.client) ??
                      null,
                    desktop:
                      diagnosticVersion(installed.desktop) ??
                      diagnosticVersion(desktop?.()?.status().currentVersion) ??
                      null,
                    node: process.version,
                  },
                  platform: process.platform,
                  arch: process.arch,
                  mode: 'connect',
                },
              }),
            )
            .finally(() => {
              exportFlight = undefined;
            }),
        };
        const { zip, bundleId, filename } = await exportFlight.bundle;
        res.writeHead(200, {
          'content-type': 'application/zip',
          'content-disposition': `attachment; filename="${filename}"`,
          'content-length': zip.length,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'cross-origin-resource-policy': 'same-origin',
          'x-auriga-bundle-id': bundleId,
        });
        return res.end(zip);
      }
      if (req.method === 'GET' && path === '/auriga/settings/desktop') {
        const updateStatus = desktop?.()?.status() ?? null;
        // The running desktop has a bundle version even with no platform or updater.
        runningDesktopVersion ??= desktopManifestVersions(directories).then(
          ({ desktop }) => desktop,
        );
        const desktopVersion = await runningDesktopVersion;
        return json(200, {
          desktop: updateStatus,
          ...(desktopVersion ? { desktopVersion } : {}),
        });
      }
      if (write && path === '/auriga/settings/network-control') {
        if (
          req.headers['content-type']?.split(';')[0].trim() !==
            'application/json' ||
          req.headers['x-auriga-settings'] !== '1'
        )
          return json(403, { reason: 'forbidden' });
        const control = networkControl?.();
        if (!control?.available) return json(503, { reason: 'unavailable' });
        const bodyLimit = 64 * 1024 * 1024;
        const declared = req.headers['content-length'];
        if (
          declared &&
          (!/^\d+$/.test(declared) || Number(declared) > bodyLimit)
        )
          return json(413, { reason: 'invalidSettings' });
        const parts = [];
        let size = 0;
        for await (const part of req) {
          size += part.length;
          if (size > bodyLimit) return json(413, { reason: 'invalidSettings' });
          parts.push(part);
        }
        let input;
        try {
          input = JSON.parse(Buffer.concat(parts).toString('utf8'));
        } catch {
          return json(400, { reason: 'invalidSettings' });
        }
        if (
          !input ||
          Object.keys(input).join(',') !== 'packageJson' ||
          typeof input.packageJson !== 'string' ||
          Buffer.byteLength(input.packageJson) > 32 * 1024 * 1024
        )
          return json(400, { reason: 'invalidSettings' });
        try {
          return json(200, {
            receipt: await control.importPackage(input.packageJson),
          });
        } catch {
          return json(422, { reason: 'invalidSettings' });
        }
      }
      if (req.method === 'GET' && path === '/auriga/settings/skills')
        return privateSkills
          ? json(200, {
              items: await privateSkills.list(),
              ...((await privateSkills.writeLock?.())
                ? { writeLock: await privateSkills.writeLock() }
                : {}),
            })
          : json(503, { reason: 'unavailable' });
      if (write && path === '/auriga/settings/skills') {
        if (!privateSkills) return json(503, { reason: 'unavailable' });
        if (
          req.headers['content-type']?.split(';')[0].trim() !==
            'application/json' ||
          req.headers['x-auriga-settings'] !== '1'
        )
          return json(403, { reason: 'forbidden' });
        const chunks = [];
        let length = 0;
        for await (const chunk of req) {
          length += chunk.length;
          if (length > 1048576) return json(413, { reason: 'invalidSettings' });
          chunks.push(chunk);
        }
        let input;
        try {
          input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          return json(400, { reason: 'invalidSettings' });
        }
        if (!input || typeof input !== 'object' || Array.isArray(input))
          return json(400, { reason: 'invalidSettings' });
        const keys = Object.keys(input).sort().join(',');
        try {
          if (input.action === 'create' && keys === 'action,source') {
            const result = await privateSkills.create(input.source);
            onPrivateSkillsChanged?.();
            return json(200, result);
          }
          if (input.action === 'preview' && keys === 'action,snapshotId')
            return json(200, await privateSkills.frozen(input.snapshotId));
          if (
            input.action === 'read' &&
            keys === 'action,enabled,name' &&
            typeof input.enabled === 'boolean'
          )
            return json(
              200,
              await privateSkills.read(input.name, input.enabled),
            );
          if (
            (input.action === 'edit' &&
              keys === 'action,enabled,name,revision,source') ||
            (['enable', 'disable', 'remove', 'freeze'].includes(input.action) &&
              keys === 'action,enabled,name,revision') ||
            (input.action === 'freeze' &&
              keys === 'action,enabled,manifest,name,revision' &&
              typeof input.manifest === 'string')
          ) {
            const result = await privateSkills.change(input);
            if (input.action !== 'freeze') onPrivateSkillsChanged?.();
            return json(200, result);
          }
          return json(400, { reason: 'invalidSettings' });
        } catch (error) {
          return json(
            /** @type {any} */ (error).code === 'common.conflict' ||
              /** @type {any} */ (error).code === 'EEXIST'
              ? 409
              : 422,
            { reason: 'invalidSettings' },
          );
        }
      }
      const proxyPath = [
        '/auriga/settings/proxy',
        '/auriga/settings/proxy/reset',
        '/auriga/settings/proxy/test',
      ].includes(path ?? '');
      if (
        !write ||
        (!proxyPath &&
          ![
            '/auriga/settings/save',
            '/auriga/settings/test',
            '/auriga/settings/desktop',
          ].includes(path ?? ''))
      )
        return json(404, { reason: 'missing' });
      if (
        req.headers['content-type']?.split(';')[0].trim() !==
          'application/json' ||
        req.headers['x-auriga-settings'] !== '1'
      )
        return json(403, { reason: 'forbidden' });
      const maxBodyBytes = proxyPath ? 32768 : 4096;
      const parts = [];
      let length = 0;
      for await (const part of req) {
        length += part.length;
        if (length > maxBodyBytes)
          return json(413, { reason: 'invalidSettings' });
        parts.push(part);
      }
      let input;
      try {
        input = JSON.parse(Buffer.concat(parts).toString('utf8'));
      } catch {
        return json(400, { reason: 'invalidSettings' });
      }
      if (proxyPath) {
        const controller = proxy?.();
        if (!controller) return json(503, { reason: 'unavailable' });
        if (path === '/auriga/settings/proxy/reset') {
          controller.reset();
          return json(200, snapshot());
        }
        if (path === '/auriga/settings/proxy/test') {
          if (
            !input ||
            typeof input !== 'object' ||
            typeof input.url !== 'string'
          )
            return json(400, { reason: 'invalidTarget' });
          return json(
            200,
            sanitizeProxyTestResult(await controller.test(input.url)),
          );
        }
        await controller.save(input);
        return json(200, snapshot());
      }
      if (path === '/auriga/settings/desktop') {
        const updater = desktop?.();
        if (!updater) return json(503, { reason: 'unavailable' });
        if (
          Object.keys(input ?? {}).join(',') === 'enabled' &&
          typeof input.enabled === 'boolean'
        )
          return json(200, updater.configure(input.enabled));
        if (
          Object.keys(input ?? {}).join(',') === 'autoDownload' &&
          typeof input.autoDownload === 'boolean' &&
          typeof updater.setAutoDownload === 'function'
        )
          return json(200, updater.setAutoDownload(input.autoDownload));
        if (Object.keys(input ?? {}).join(',') === 'channel')
          return json(200, updater.setChannel(input.channel));
        if (Object.keys(input ?? {}).join(',') !== 'action')
          return json(400, { reason: 'invalidSettings' });
        if (input.action === 'check') return json(200, await updater.check());
        if (input.action === 'update') return json(202, updater.beginUpdate());
        if (input.action === 'cancel') return json(200, updater.cancel());
        if (input.action === 'restart' && updater.restart) {
          if (!(await updater.restart()))
            return json(409, { reason: 'unavailable' });
          return json(202, updater.status());
        }
        return json(400, { reason: 'invalidSettings' });
      }
      if (path === '/auriga/settings/test') {
        if (!input || Object.keys(input).join(',') !== 'platformOrigin')
          return json(400, { reason: 'invalidSettings' });
        return json(
          200,
          await probe(input.platformOrigin, {
            origin:
              typeof activeOrigin === 'function'
                ? activeOrigin()
                : activeOrigin,
            broker: broker?.(),
            probeProvider: diagnosticRuntime?.()?.probeProvider,
          }),
        );
      }
      await store.save(input);
      return json(200, snapshot());
    } catch (error) {
      const code =
        /** @type {{code?:string}} */ (error)?.code ??
        (error instanceof Error ? error.message : '');
      if (code === 'networkPreferencesConflict')
        return json(409, { reason: code });
      const clientCodes = [
        'invalidOrigin',
        'httpsRequired',
        'invalidSettings',
        'invalidProxyUrl',
        'strictProxyAddress',
        'strictProxyUnavailable',
        'strictProxyRestart',
        'invalidPattern',
        'invalidTarget',
        'proxy_loop',
      ];
      return json(clientCodes.includes(code) ? 400 : 503, {
        reason: clientCodes.includes(code) ? code : 'unavailable',
      });
    }
  };
}
