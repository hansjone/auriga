import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { Broker } from './broker.mjs';
import { createPlatform, trustedConfig } from './platform.mjs';
import { Vault, safePath, resolvePrivateDirectory } from './vault.mjs';
import { valid } from './schema.mjs';
import { createLoopback } from './loopback.mjs';
import { startIpc } from './ipc.mjs';
import { BusinessProxy } from './business.mjs';
import { createLog } from './diagnostics.mjs';

export async function openSystemBrowser(url) {
  const parsed = new URL(url);
  if (!['https:', 'http:'].includes(parsed.protocol))
    throw new Error('invalid browser target');
  // argv boundary documented by design: only launch ticket, never platform token.
  await new Promise((resolve, reject) => {
    let child;
    if (process.platform === 'win32') {
      child = spawn(
        join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/rundll32.exe'),
        ['url.dll,FileProtocolHandler', parsed.href],
        { windowsHide: true, stdio: 'ignore' },
      );
    } else if (process.platform === 'linux') {
      child = spawn('xdg-open', [parsed.href], {
        stdio: 'ignore',
        detached: true,
      });
      child.unref?.();
    } else {
      reject(new Error('supported system browser launcher unavailable'));
      return;
    }
    child.once('error', () => reject(new Error('browser launch failed')));
    // xdg-open often exits immediately after handing off; treat spawn success as OK.
    if (process.platform === 'linux') {
      child.once('spawn', () => resolve(undefined));
      return;
    }
    child.once('exit', (code) =>
      code === 0
        ? resolve(undefined)
        : reject(new Error('browser launch failed')),
    );
  });
}

function shellHelperPath() {
  if (process.platform !== 'win32') return null;
  return fileURLToPath(new URL('./windows/shell-helper.exe', import.meta.url));
}

export async function startDesktopAuth({
  root,
  dataHome,
  openBrowser = openSystemBrowser,
  onSkipLogin,
  fetcher = globalThis.fetch,
  resolveWsAgent,
}) {
  let broker, ipc, loopback, business;
  let stage = 'binding';
  try {
    const canonicalBase = (dir) => {
      if (process.platform !== 'linux') return dir;
      try {
        return existsSync(dir) ? realpathSync(dir) : dir;
      } catch {
        return dir;
      }
    };
    const effectiveRoot = canonicalBase(root);
    const effectiveDataHome = canonicalBase(dataHome);
    const originFile = safePath(join(effectiveRoot, 'desktop-origin.json'));
    if (!existsSync(originFile)) return undefined;
    const installation = JSON.parse(readFileSync(originFile, 'utf8'));
    const origin = installation.origin;
    const dir = fileURLToPath(new URL('../..', import.meta.url));
    let platformMigration;
    if (installation.httpsMigration) {
      const { completedPlatformMigration } = await import(
        new URL('../runtime/platform-https-migration.mjs', import.meta.url).href
      );
      platformMigration = completedPlatformMigration(
        effectiveRoot,
        dir,
        effectiveDataHome,
        installation,
      );
    }
    // On the first restart after an online update, the launcher can still be
    // the old release. The newly loaded shell owns its site TLS transport.
    const siteFile = new URL(
      '../runtime/platform-site-trust.json',
      import.meta.url,
    );
    let siteTrust;
    if (existsSync(siteFile)) {
      const { boundSiteTrust, siteCaFor } = await import(
        new URL('../runtime/platform-site-trust.mjs', import.meta.url).href
      );
      siteTrust = boundSiteTrust(effectiveRoot, dir);
      if (siteTrust) {
        const {
          bundledDefaultsPath,
          createControlledFetch,
          createProxyConfigStore,
          sessionProxyConfig,
          resolveWsProxyAgent,
        } = await import(
          new URL('../runtime/network-proxy.mjs', import.meta.url).href
        );
        const proxy = createProxyConfigStore({
          dataHome: effectiveDataHome,
          defaultsFile: bundledDefaultsPath(dir),
        });
        const getProxyConfig = sessionProxyConfig(proxy);
        fetcher = createControlledFetch(getProxyConfig, {}, siteTrust);
        resolveWsAgent = (url, options) =>
          resolveWsProxyAgent(url, getProxyConfig, {
            ...options,
            ca: siteCaFor(new URL(url), siteTrust) ?? options?.ca,
            rejectUnauthorized: true,
          });
      }
    }
    const helper = shellHelperPath();
    const installHash = createHash('sha256')
      .update(resolve(effectiveRoot))
      .digest('hex')
      .slice(0, 16);
    const fallbackBases = [];
    if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
      fallbackBases.push(
        join(
          process.env.LOCALAPPDATA,
          'Auriga DSH',
          'shell-auth-local',
          installHash,
        ),
      );
    } else if (process.platform === 'linux') {
      const stateHome =
        process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
      fallbackBases.push(
        join(canonicalBase(stateHome), 'auriga-shell-auth', installHash),
      );
      if (process.env.XDG_RUNTIME_DIR) {
        fallbackBases.push(
          join(
            canonicalBase(process.env.XDG_RUNTIME_DIR),
            `auriga-shell-auth-${process.getuid()}`,
            installHash,
          ),
        );
      }
    }
    stage = 'vault';
    const vaultDir = resolvePrivateDirectory(
      join(effectiveDataHome, 'auriga', 'shell-auth'),
      helper,
      fallbackBases.map((base) => join(base, 'vault')),
    );
    const vault = new Vault(vaultDir, helper, { alreadySecured: true });
    stage = 'diagnostics';
    const logsDir = resolvePrivateDirectory(
      join(effectiveDataHome, 'auriga', 'logs'),
      helper,
      fallbackBases.map((base) => join(base, 'logs')),
    );
    const log = createLog(
      logsDir,
      helper,
      () => {
        const identity = broker?.projection?.identity;
        return identity
          ? { tenantId: identity.tenantId, providerId: identity.providerId }
          : {};
      },
      { alreadySecured: true },
    );
    stage = 'broker';
    broker = new Broker({
      platform: createPlatform(
        trustedConfig({
          platformOrigin: origin,
          accessMode: installation.accessMode,
          confirmedOrigin: installation.confirmedOrigin,
          issuer: installation.issuer,
          clientId: installation.clientId,
          nativeClientId: installation.nativeClientId,
          network: installation.network,
        }),
        fetcher,
      ),
      vault,
      openBrowser,
      platformMigration,
      siteLoginOnly: Boolean(siteTrust),
      log,
    });
    stage = 'initialize';
    await broker.initialize();
    stage = 'loopback';
    loopback = await createLoopback({
      broker,
      validate: valid,
      onSkipLogin,
      siteLoginOnly: Boolean(siteTrust),
    });
    stage = 'business';
    business = new BusinessProxy(
      broker,
      fetcher,
      resolvePrivateDirectory(join(vaultDir, 'uploads'), helper, []),
      {
        networkDirectory: resolvePrivateDirectory(
          join(vaultDir, 'network'),
          helper,
          [],
        ),
        readConfig: () =>
          JSON.parse(readFileSync(safePath(originFile), 'utf8')),
        ...(resolveWsAgent ? { resolveWsAgent } : {}),
      },
    );
    stage = 'ipc';
    ipc = await startIpc({
      helper,
      broker,
      business,
      onReject: (handshakeReject) => {
        log({
          stage: 'shell_identity',
          phase: 'end',
          result: 'failure',
          state: 'unreachable',
          reason: 'shell_restarted',
          handshakeReject,
        });
      },
    });
    let lastWall = Date.now();
    // Per-shell phase drift avoids a shared 15-second retry wave after mass
    // startup. Keep the maximum interval within the existing probe cadence.
    const timer = setInterval(
      () => {
        const nowWall = Date.now();
        const wakeJump = Math.abs(nowWall - lastWall) > 30000;
        lastWall = nowWall;
        broker.pollHealth(wakeJump).catch(() => {});
      },
      12000 + Math.floor(Math.random() * 3001),
    );
    timer.unref();
    return {
      broker,
      snapshot: () => broker.snapshot(),
      // Explicit recovery only; startup and tray use the DSH modal.
      openLoginFallback: () => openBrowser(loopback.issue()),
      attach: (child) => ipc.attach(child),
      issueDescriptor: (child) => ipc.issueDescriptor(child),
      async close() {
        clearInterval(timer);
        await ipc.close();
        await loopback.close();
        business.close();
        await broker.close();
      },
    };
  } catch (error) {
    // Do not lose the failing stage (or leave later resources open) when a
    // partially initialized component also fails its close. Never log raw errors.
    for (const resource of [ipc, loopback, business, broker]) {
      try {
        await resource?.close();
      } catch {
        // Preserve the startup failure for the owning launcher.
      }
    }
    const failure =
      error instanceof Error ? error : new Error('shell startup failed');
    failure.aurigaStartupStage = stage;
    throw failure;
  }
}
