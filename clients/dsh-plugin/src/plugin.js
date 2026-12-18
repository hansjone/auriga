// @ts-nocheck
import { installBaseToolsHost } from './network/base-tools-host.js';
/**
 * Cordis / DSH host entry: managed runtime or authenticated local UI.
 * Local pages are unconfigured; identity library sessions are not mounted here.
 */
import { createManaged } from './modes/managed.js';
import { selectMode } from './index.js';
import { createLocalSurfaceHandler } from './local-ui.js';
import { createConnectRuntime } from './local/runtime.js';
import { savedPlatformConfig } from './local/config.js';
import { installNativeLoginRPC } from './local/native-rpc.js';
import { installLocalAdmission } from './local/host.js';
import {
  createConnectRoutes,
  createUnconfiguredLoginRoutes,
} from './local/routes.js';
import { join } from 'node:path';
import { installSettings } from './settings/host.js';
import { installShellUi } from './shell/host.js';
import { installNetworkDiagnosticSink } from './network/diagnostics.js';
import { installObservability, logEvent } from './observability/index.js';
import { installResourceChannel } from './resources/channel.js';
import { portalCatalog } from './resources/portal-catalog.js';
import { installBundledSkill } from './resources/bundled-skill.js';
import { createMemberRoutes } from './resources/member-routes.js';
import { createLocalUacIdentity } from './local/uac/session.js';
import { createUacRoutes } from './local/uac/routes.js';
import {
  desktopProxyController,
  desktopStartupFailure,
  desktopUpdater,
} from './local/desktop.js';
import { apply as installAppearanceHost } from './appearance/host.js';

export const name = 'auriga-dsh';
// Connection.admit reads its credential registry in the caller's Cordis scope.
export const inject = ['webServer', 'connection', 'connection.authentication'];

/**
 * @param {object} ctx
 * @param {import('./generated/managed-config.js').ManagedConfig} [config] Loader row config
 */
export async function apply(ctx, config) {
  installNetworkDiagnosticSink(ctx);
  installObservability(ctx);
  const mode = selectMode();
  const market = mode === 'managed' ? undefined : portalCatalog();
  let binding, profileOwner, memberResources, managedRuntime, localUac, desktop;
  const proxyController =
    mode === 'managed'
      ? undefined
      : await desktopProxyController().catch(() => undefined);
  installBaseToolsHost(ctx, () =>
    mode === 'managed' ? managedRuntime?.baseTools : binding?.runtime.baseTools,
  );
  // Preferences select Auriga surfaces; DSH owns local admission independently.
  let configured = true;
  let admission;
  const localNativeAuth = {
    requestRejection: (/** @type {any} */ req) =>
      admission
        ? admission.nativeAuth.requestRejection(req)
        : managedRuntime
          ? managedRuntime.requestRejection(req)
          : 503,
  };
  installShellUi(ctx, config, { nativeAuth: localNativeAuth });
  if (mode !== 'managed' && process.env.AURIGA_MEMWIKI_HOME) {
    try {
      const { installMemory } = await import('../memwiki/lib/host.js');
      await installMemory(ctx);
    } catch (error) {
      logEvent('WARN', 'desktop memory host install failed', {}, error);
    }
  }
  try {
    // If the user still has the standalone dream-skin plugin installed, skip
    // our host routes so the two persistence APIs / cleanups do not fight.
    const { createRequire } = await import('node:module');
    const { fileURLToPath } = await import('node:url');
    let standaloneDreamSkin = false;
    try {
      createRequire(fileURLToPath(import.meta.url)).resolve('dsh-dream-skin');
      standaloneDreamSkin = true;
    } catch {
      /* standalone package absent — Auriga owns appearance. */
    }
    if (!standaloneDreamSkin) {
      installAppearanceHost(ctx, { nativeAuth: localNativeAuth });
    } else {
      logEvent(
        'INFO',
        'appearance host skipped: standalone dsh-dream-skin present',
        {
          phase: 'host_install',
          result: 'skipped',
        },
      );
    }
  } catch (error) {
    logEvent(
      'WARN',
      'appearance host install failed',
      {
        phase: 'host_install',
        result: 'failed',
      },
      error,
    );
  }
  const settings = installSettings(
    ctx,
    config,
    mode === 'managed'
      ? {
          mode: 'managed',
          nativeAuth: localNativeAuth,
          networkControl: () => managedRuntime?.networkControl,
        }
      : {
          activeOrigin: () => binding?.runtime.config.platformOrigin ?? '',
          desktop: () => desktop,
          proxy: () => proxyController,
          broker: () => binding?.runtime.broker,
          diagnosticRuntime: () => binding?.runtime,
          networkControl: () => binding?.runtime.networkControl,
          nativeAuth: localNativeAuth,
        },
  );
  if (mode !== 'managed') {
    if (!ctx.webServer?.register || !ctx.connection?.admit)
      throw new Error(
        'auriga-dsh: local UI requires native host authentication',
      );
    {
      // The parent keeps local owner admission alive while platform services load.
      const current = () => {
        if (!binding) return undefined;
        try {
          if (
            !binding.ctx.tools?.register ||
            !binding.ctx.sessions?.get ||
            !binding.ctx.sessionController?.prompt
          )
            return undefined;
          return binding;
        } catch {
          return undefined;
        }
      };
      const gate = {
        bindNativeRequest: (peer, req) =>
          current()?.runtime.bindNativeRequest(peer, req) ?? null,
        status: (req) =>
          current()?.runtime.status(req) ?? {
            connected: false,
            connection: null,
          },
      };
      admission = installLocalAdmission(ctx.connection, gate, {
        protocol: ctx.webServer.protocol,
      });
      installNativeLoginRPC(ctx, () => current()?.runtime);
      ctx.effect(
        () =>
          ctx.webServer.register({
            kind: 'prefix',
            path: '/dsh-team',
            // Task processes have no browser cookie. The bridge independently
            // requires loopback, active per-session capability and owner proof.
            auth: 'anonymous',
            handler(req, res) {
              const runtime = current()?.runtime;
              if (runtime?.enterprise)
                return runtime.enterprise.handle(req, res);
              res.writeHead(503, { 'cache-control': 'no-store' });
              res.end();
            },
          }),
        'auriga: enterprise skill compatibility',
      );
      installBundledSkill(ctx, 'skill-creator');
      installBundledSkill(ctx, 'auriga-messaging');
      installBundledSkill(ctx, 'auriga-mail');
      installResourceChannel(ctx, {
        desktopSubmission: !market,
        auth: admission.nativeAuth,
        current: () => market ?? current()?.runtime,
        memberHandler: (runtime, req, res) =>
          memberResources
            ? memberResources.handle(runtime, req, res)
            : Promise.resolve(res.writeHead(503).end()),
      });
      ctx.effect(
        () => () => admission?.dispose(),
        'auriga-dsh: persistent local door',
      );
      ctx.effect(
        () =>
          ctx.webServer.register({
            kind: 'prefix',
            path: '/auriga/shell',
            handler(req, res) {
              const active = current();
              if (active) return active.handler(req, res);
              if (!configured)
                return createUnconfiguredLoginRoutes(
                  admission?.nativeAuth ?? ctx.connection,
                )(req, res);
              const rejected = admission.nativeAuth.requestRejection(req);
              res.writeHead(rejected ?? 503, { 'cache-control': 'no-store' });
              res.end();
            },
          }),
        'auriga-dsh: persistent login route',
      );
      const uacRoutes = createUacRoutes({
        auth: admission.nativeAuth,
        sameOrigin: (req, write) => admission.sameOrigin(req, write),
        identity: () => localUac,
        platformEmployee: () => current()?.runtime.platformEmployee?.(),
        platformIdentity: () => current()?.runtime.platformIdentity?.(),
      });
      ctx.effect(
        () =>
          ctx.webServer.register({
            kind: 'prefix',
            path: '/auriga/uac',
            handler: uacRoutes,
          }),
        'auriga-dsh: local UAC identity',
      );
      ctx.effect(
        () =>
          ctx.webServer.register({
            kind: 'prefix',
            path: '/auriga',
            handler(req, res) {
              return createLocalSurfaceHandler({
                mode: configured || market ? 'connect' : 'standalone',
                portalCatalog: market?.catalogSession,
                // Capability is registered before profile initialization; readiness is reported by its route.
                memberResourcesAvailable: configured && !market,
                auth: admission?.nativeAuth ?? ctx.connection,
                ...(configured ? { runtime: gate } : {}),
              })(req, res);
            },
          }),
        'auriga-dsh: connect surfaces',
      );
      ctx.inject(['profileContext'], async (profileCtx) => {
        const owner = {};
        profileOwner = owner;
        desktop?.close();
        desktop = undefined;
        configured = true;
        binding = undefined;
        profileCtx.effect(
          () => () => {
            if (profileOwner !== owner) return;
            profileOwner = undefined;
            desktop?.close();
            desktop = undefined;
            configured = true;
            binding = undefined;
          },
          'auriga-dsh: profile admission',
        );
        const profile = profileCtx.profileContext;
        if (!profile?.dir)
          throw new Error(
            'auriga-dsh: host profile directory required for persistent state',
          );
        // Client-owned UAC identity: independent of platform configuration and reachability.
        const uac = createLocalUacIdentity({
          directory: join(profile.dir, 'auriga-connect'),
          log: (level, message, fields) => logEvent(level, message, fields),
        });
        localUac = uac;
        profileCtx.effect(
          () => () => {
            if (localUac === uac) localUac = undefined;
            return uac.close();
          },
          'auriga-dsh: local UAC lifetime',
        );
        let refreshLocalEnv, runtimeEnvOwner;
        const takeLocalUacEnvironment = () => {
          const claim = {};
          runtimeEnvOwner = claim;
          refreshLocalEnv?.();
          return () => {
            if (runtimeEnvOwner !== claim) return;
            runtimeEnvOwner = undefined;
            refreshLocalEnv?.();
          };
        };
        profileCtx.inject(['shellEnv'], (envCtx) => {
          if (
            process.platform === 'linux' &&
            process.env.AURIGA_CLOUD_MEMBER === '1'
          )
            return;
          if (typeof envCtx.shellEnv?.register !== 'function') return;
          let detachStandaloneUacEnv;
          const contributor = {
            name: 'auriga-local-uac',
            variables: {
              DSH_AURIGA_ID: {
                description: 'Current local UAC employee ID for this task.',
              },
              DSH_AURIGA_TOKEN: {
                description: 'Current local UAC token; never print or persist.',
              },
            },
            resolve(execution) {
              if (execution?.signal?.aborted || profileOwner !== owner)
                return { DSH_AURIGA_ID: '', DSH_AURIGA_TOKEN: '' };
              const cred = uac.credentials();
              if (
                cred &&
                typeof cred.empNo === 'string' &&
                cred.empNo &&
                !cred.empNo.includes('\0') &&
                typeof cred.token === 'string' &&
                cred.token &&
                !cred.token.includes('\0')
              ) {
                return {
                  DSH_AURIGA_ID: cred.empNo,
                  DSH_AURIGA_TOKEN: cred.token,
                };
              }
              return { DSH_AURIGA_ID: '', DSH_AURIGA_TOKEN: '' };
            },
          };
          const unregisterStandalone = () => {
            detachStandaloneUacEnv?.();
            detachStandaloneUacEnv = undefined;
          };
          const refresh = () => {
            if (runtimeEnvOwner) unregisterStandalone();
            else if (!detachStandaloneUacEnv && profileOwner === owner)
              detachStandaloneUacEnv = envCtx.shellEnv.register(contributor);
          };
          refreshLocalEnv = refresh;
          refresh();
          envCtx.effect(
            () => () => {
              if (refreshLocalEnv === refresh) refreshLocalEnv = undefined;
              unregisterStandalone();
            },
            'auriga-dsh: standalone local UAC env',
          );
        });
        const resources = createMemberRoutes({
          directory: profile.dir,
          ctx: profileCtx,
          trustFile: process.env.AURIGA_RESOURCE_TRUST_FILE,
          current: () => binding?.runtime,
          sameOrigin: (req, write) => admission.sameOrigin(req, write),
        });
        memberResources = resources;
        profileCtx.effect(
          () => () => {
            if (memberResources === resources) memberResources = undefined;
            return resources.close();
          },
          'auriga-dsh: member resource lifetime',
        );
        let desktopOrigin,
          desktopGeneration = 0,
          desktopStarting = false;
        const refreshDesktop = async (origin) => {
          if (profileOwner !== owner || origin === desktopOrigin) return;
          desktopOrigin = origin;
          const generation = ++desktopGeneration;
          desktopStarting = true;
          desktop?.close();
          desktop = undefined;
          const updater = await desktopUpdater({
            origin,
            proxyController,
          }).catch((error) => {
            logEvent('WARN', 'Desktop updater startup failed', {}, error);
            return desktopStartupFailure(error);
          });
          if (profileOwner === owner && generation === desktopGeneration) {
            desktop = updater;
            desktopStarting = false;
          } else updater?.close();
        };
        const attachResources = (runtime) => {
          void resources.attach(runtime).catch((error) => {
            logEvent(
              'WARN',
              'Local member resource attachment failed',
              {
                stage: 'attach_resources',
              },
              error,
            );
          });
        };
        const loading = settings.getStore(profile.dir).then(
          (store) => {
            if (profileOwner !== owner) return null;
            const origin = store.snapshot().platformOrigin;
            configured = !!origin;
            void refreshDesktop(origin);
            const unwatchAdmission = store.subscribe(
              async (next) => {
                if (profileOwner !== owner) return;
                configured = !!next.platformOrigin;
                void refreshDesktop(next.platformOrigin);
              },
              async (next) => {
                if (
                  profileOwner === owner &&
                  next.platformOrigin !== store.snapshot().platformOrigin
                )
                  configured = true;
              },
            );
            profileCtx.effect(
              () => unwatchAdmission,
              'auriga-dsh: saved platform admission',
            );
            return store;
          },
          (error) => {
            void refreshDesktop('');
            throw error;
          },
        );
        profileCtx.inject(
          ['tools', 'sessions', 'sessionController'],
          async (connectCtx) => {
            let owned, networkProvider, modelProvider;
            let detachNetwork, detachModels;
            let disposed = false;
            let unsubscribe, retryTimer, attemptedOrigin;
            let retryDelay = 1000;
            let configuring = Promise.resolve();
            const active = () => !disposed && profileOwner === owner;
            const cancelRetry = () => {
              clearTimeout(retryTimer);
              retryTimer = undefined;
            };
            connectCtx.effect(
              () => () => {
                disposed = true;
                cancelRetry();
                unsubscribe?.();
                if (binding === owned) binding = undefined;
                if (owned) resources.detach(owned.runtime);
                return owned?.runtime.close();
              },
              'auriga-dsh: injected local runtime',
            );
            const store = await loading;
            if (!store || !active()) return;
            const invalidate = async (origin) => {
              if (!active() || owned?.runtime.config.platformOrigin === origin)
                return;
              const previous = owned;
              if (binding === previous) binding = undefined;
              owned = undefined;
              detachNetwork = undefined;
              detachModels = undefined;
              if (previous) {
                try {
                  resources.detach(previous.runtime);
                  await previous.runtime.resetAuthentication();
                } finally {
                  await previous.runtime.close();
                }
              }
            };
            const configure = (origin) => {
              cancelRetry();
              const operation = configuring.then(async () => {
                if (!active() || origin !== store.snapshot().platformOrigin)
                  return;
                if (owned?.runtime.config.platformOrigin === origin) return;
                if (attemptedOrigin !== origin) {
                  attemptedOrigin = origin;
                  retryDelay = 1000;
                }
                let stage = 'invalidate_runtime';
                let runtime;
                try {
                  await invalidate(origin);
                  if (!active()) return;
                  if (!origin) {
                    attachResources(undefined);
                    retryDelay = 1000;
                    return;
                  }
                  stage = 'read_platform_config';
                  const effective = await savedPlatformConfig(
                    config?.connect,
                    origin,
                    { saved: store.hasSavedSettings },
                  );
                  if (!active()) return;
                  stage = 'create_runtime';
                  runtime = await createConnectRuntime({
                    config: effective,
                    directory: join(profile.dir, 'auriga-connect'),
                    ctx: connectCtx,
                    localUac: uac,
                    takeLocalUacEnvironment,
                    desktop: () => desktop,
                    desktopStarting: () => desktopStarting,
                  });
                  if (!active()) return;
                  stage = 'attach_network';
                  if (networkProvider)
                    detachNetwork = runtime.attachNetwork(networkProvider);
                  stage = 'attach_models';
                  if (modelProvider)
                    detachModels = await runtime.attachModels(modelProvider);
                  if (!active()) return;
                  stage = 'publish_routes';
                  owned = {
                    ctx: connectCtx,
                    runtime,
                    handler: createConnectRoutes({ runtime, admission }),
                  };
                  binding = owned;
                  retryDelay = 1000;
                  attachResources(runtime);
                } catch (error) {
                  const delay = active() ? retryDelay : undefined;
                  logEvent(
                    'ERROR',
                    'Local platform runtime configuration failed',
                    {
                      stage,
                      retry_delay_ms: delay,
                    },
                    error,
                  );
                  if (delay !== undefined) {
                    retryDelay = Math.min(delay * 2, 30000);
                    const timer = setTimeout(() => {
                      // A saved origin change must settle before retrying the old one.
                      void store
                        .whenIdle()
                        .then(() => {
                          if (retryTimer === timer && active())
                            return configure(store.snapshot().platformOrigin);
                        })
                        .catch(() => {});
                    }, delay);
                    retryTimer = timer;
                    timer.unref();
                  }
                  throw error;
                } finally {
                  if (runtime && owned?.runtime !== runtime) {
                    detachNetwork = undefined;
                    detachModels = undefined;
                    resources.detach(runtime);
                    await runtime.close();
                  }
                }
              });
              configuring = operation.catch(() => {});
              return operation;
            };
            unsubscribe = store.subscribe(
              (next) => configure(next.platformOrigin),
              async (next) => {
                await configuring;
                await invalidate(next.platformOrigin);
              },
            );
            connectCtx.inject(['aurigaNetwork'], (networkCtx) => {
              networkProvider = networkCtx.aurigaNetwork;
              detachNetwork = owned?.runtime.attachNetwork(networkProvider);
              networkCtx.effect(
                () => () => {
                  networkProvider = undefined;
                  detachNetwork?.();
                  detachNetwork = undefined;
                },
                'auriga-dsh: network provider',
              );
            });
            connectCtx.inject(['credentials'], async (llmCtx) => {
              modelProvider = llmCtx.credentials;
              detachModels = await owned?.runtime.attachModels(modelProvider);
              llmCtx.effect(
                () => () => {
                  modelProvider = undefined;
                  detachModels?.();
                  detachModels = undefined;
                },
                'auriga-dsh: native model credentials',
              );
            });
            // Keep settings/retry ownership alive even when the platform is down.
            // Only platform status is unavailable when its runtime cannot load.
            await configure(store.snapshot().platformOrigin).catch(() => {});
          },
        );
        await loading;
      });
      return;
    }
  }
  const runtime = await createManaged({
    env: process.env,
    deviceCredentialFile: process.env.AURIGA_DEVICE_CREDENTIAL_FILE,
    config: config ?? {},
    startHeartbeat: false,
  });
  managedRuntime = runtime;
  let dispose;
  try {
    dispose = runtime.apply(ctx);
  } catch (error) {
    runtime.close();
    throw error;
  }
  runtime.heartbeat.start();
  ctx.effect?.(
    () => () => {
      dispose?.();
      runtime.close();
    },
    'auriga-dsh: dispose',
  );
  logEvent('INFO', 'Managed mode started', { instance_id: runtime.instanceId });
}
