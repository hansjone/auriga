/* global AbortSignal */
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { normalizeOrigin } from '../settings/store.js';

// Local UI discriminator only. It is stable for this process, never persisted,
// and carries no machine, user or session data. A manual approval resets the
// failure counter even when the next launch fails at exactly the same step.
const desktopRunId = randomUUID();

/** @param {string | null} [currentVersion] */
function confirmationError(currentVersion = null) {
  return Object.assign(
    new Error('Reinstall Desktop with explicit IP address confirmation'),
    {
      code: 'desktop.origin_confirmation_required',
      currentVersion,
    },
  );
}

/** Keep a binding failure visible without blocking the rest of the client.
 * @param {any} error */
export function desktopStartupFailure(error) {
  if (error?.code !== 'desktop.origin_confirmation_required') return undefined;
  const reject = () => {
    throw error;
  };
  return {
    status: () => ({
      enabled: false,
      currentVersion: error.currentVersion ?? null,
      available: null,
      restartRequired: false,
      confirmationRequired: true,
    }),
    configure: reject,
    check: reject,
    update: reject,
    beginUpdate: reject,
    close() {},
  };
}

/** Each received chunk renews the idle deadline, regardless of total transfer time.
 * @param {string} url
 * @param {RequestInit} init
 * @param {AbortSignal} lifetime
 * @param {number} idleMs
 */
export async function idleFetch(url, init, lifetime, idleMs = 60_000) {
  const controller = new AbortController();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const reset = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => controller.abort(new Error('desktop transfer idle timeout')),
      idleMs,
    );
  };
  reset();
  try {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.any([
        lifetime,
        controller.signal,
        ...(init.signal ? [init.signal] : []),
      ]),
    });
    // Error responses have no body consumed by the updater.
    if (!response.ok) {
      clearTimeout(timer);
      await response.body?.cancel();
      return response;
    }
    clearTimeout(timer);
    return {
      ok: response.ok,
      status: response.status,
      headers: response.headers,
      async cancel() {
        clearTimeout(timer);
        controller.abort();
        await response.body?.cancel().catch(() => {});
      },
      body: (async function* () {
        reset();
        const reader = response.body?.getReader();
        try {
          if (reader)
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              reset();
              yield value;
            }
        } finally {
          clearTimeout(timer);
          await reader?.cancel().catch(() => {});
          reader?.releaseLock();
        }
      })(),
    };
  } catch (error) {
    clearTimeout(timer);
    throw error;
  }
}

/** Shell-owned proxy runtime capability. Absent in managed/plugin-only DSH. */
export async function desktopProxyController() {
  const root = process.env.AURIGA_DESKTOP_ROOT;
  const runtimePath = process.env.AURIGA_DESKTOP_PROXY_RUNTIME;
  if (!root || !runtimePath) return undefined;
  const state = JSON.parse(await readFile(join(root, 'install.json'), 'utf8'));
  if (!state?.current || !state?.dataHome) return undefined;
  const expectedPath = resolve(
    root,
    'versions',
    state.current,
    'auriga/runtime/network-proxy.mjs',
  );
  if (expectedPath !== resolve(runtimePath)) return undefined;
  const mod = await import(pathToFileURL(expectedPath).href);
  return mod.createProxyRuntime({
    root,
    dataHome: state.dataHome,
    defaultsFile: join(root, 'versions', state.current, 'auriga/defaults.json'),
  });
}

/** Installer-owned capability. An ordinary/plugin-only DSH has no updater.
 * @param {{origin:string,proxyController?:{createFetch:()=>typeof fetch}}} options */
export async function desktopUpdater({ origin, proxyController }) {
  const root = process.env.AURIGA_DESKTOP_ROOT;
  if (!root || !process.env.AURIGA_DESKTOP_RUNTIME) return undefined;
  const state = JSON.parse(await readFile(join(root, 'install.json'), 'utf8'));
  if (typeof state?.current !== 'string' || !state.current) return undefined;
  const versionDir = resolve(root, 'versions', state.current);
  const modulePath = join(versionDir, 'auriga/runtime/update.mjs');
  if (modulePath !== resolve(process.env.AURIGA_DESKTOP_RUNTIME))
    return undefined;

  // Read the manifest next to the updater that launched this DSH process,
  // never the npm plugin version or the pending update's version.
  const manifest = await readFile(join(versionDir, 'manifest.json'), 'utf8')
    .then(JSON.parse)
    .catch(() => null);
  const currentVersion =
    typeof manifest?.bundleVersion === 'string' && manifest.bundleVersion.trim()
      ? manifest.bundleVersion
      : null;

  if (origin) {
    try {
      origin = normalizeOrigin(origin);
    } catch {
      return undefined;
    }
  }
  const bindingFile = join(root, 'desktop-origin.json');
  let bound;
  try {
    bound = JSON.parse(await readFile(bindingFile, 'utf8'));
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT')
      throw error;
    if (!origin) return undefined;
    if (!origin.startsWith('https:')) throw confirmationError(currentVersion);
    try {
      await writeFile(bindingFile, JSON.stringify({ origin }), {
        flag: 'wx',
        mode: 0o600,
      });
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST')
        throw error;
    }
    bound = JSON.parse(await readFile(bindingFile, 'utf8'));
  }
  origin = normalizeOrigin(origin || bound?.origin);
  if (bound?.origin !== origin) return undefined;
  if (
    origin.startsWith('http:') &&
    (bound.accessMode !== 'ip' || bound.confirmedOrigin !== origin)
  )
    throw confirmationError(currentVersion);
  const module = await import(pathToFileURL(modulePath).href);
  module.platformUrl(origin, 'latest', bound);
  const lifetime = new AbortController();
  const shellRequest =
    proxyController && typeof module.idleRequest === 'function'
      ? module.idleRequest(origin, {
          fetcher: proxyController.createFetch(),
        })
      : undefined;
  const updater = module.createUpdater({
    root,
    origin,
    request: async (/** @type {string} */ url, /** @type {any} */ init) => {
      if (new URL(url).origin !== origin)
        throw new Error('untrusted desktop download');
      if (shellRequest) {
        return shellRequest(url, {
          ...init,
          signal: init.signal
            ? AbortSignal.any([lifetime.signal, init.signal])
            : lifetime.signal,
        });
      }
      return idleFetch(
        url,
        {
          ...init,
          credentials: 'omit',
          redirect: 'error',
          headers: { Accept: 'application/json', ...init.headers },
        },
        lifetime.signal,
      );
    },
  });
  const stop = updater.start();
  const canRestart =
    process.env.AURIGA_DESKTOP_TRAY_UPDATE === '1' &&
    process.connected &&
    typeof process.send === 'function';
  return {
    ...updater,
    status: () => ({
      ...updater.status(),
      currentVersion,
      desktopRunId,
      ...(canRestart ? { canRestart: true } : {}),
    }),
    ...(canRestart
      ? {
          async restart() {
            const status = updater.status();
            if (!status.pendingVersion || status.busy || status.transferActive)
              return false;
            return new Promise((resolve) => {
              process.send?.(
                { aurigaDesktop: 'update-restart' },
                undefined,
                undefined,
                (error) => resolve(!error),
              );
            });
          },
        }
      : {}),
    close() {
      stop();
      lifetime.abort();
    },
  };
}
