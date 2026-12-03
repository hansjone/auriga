import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { Broker } from './broker.mjs';
import { createPlatform, trustedConfig } from './platform.mjs';
import { Vault, safePath, privateDirectory } from './vault.mjs';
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
    const originFile = safePath(join(root, 'desktop-origin.json'));
    if (!existsSync(originFile)) return undefined;
    const installation = JSON.parse(readFileSync(originFile, 'utf8'));
    const origin = installation.origin;
    const helper = shellHelperPath();
    stage = 'vault';
    const vault = new Vault(join(dataHome, 'auriga', 'shell-auth'), helper);
    stage = 'diagnostics';
    const log = createLog(join(dataHome, 'auriga', 'logs'), helper, () => {
      const identity = broker?.projection?.identity;
      return identity
        ? { tenantId: identity.tenantId, providerId: identity.providerId }
        : {};
    });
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
      log,
    });
    stage = 'initialize';
    await broker.initialize();
    stage = 'loopback';
    loopback = await createLoopback({ broker, validate: valid, onSkipLogin });
    stage = 'business';
    business = new BusinessProxy(
      broker,
      fetcher,
      privateDirectory(
        join(dataHome, 'auriga', 'shell-auth', 'uploads'),
        helper,
      ),
      {
        networkDirectory: privateDirectory(
          join(dataHome, 'auriga', 'shell-auth', 'network'),
          helper,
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
    const timer = setInterval(() => {
      const nowWall = Date.now();
      const wakeJump = Math.abs(nowWall - lastWall) > 30000;
      lastWall = nowWall;
      const steadyKeepalive =
        !wakeJump &&
        broker.state === 'authenticated' &&
        broker.transientFailures === 0 &&
        broker.lastHealthSuccessMono !== undefined &&
        broker.mono() - broker.lastHealthSuccessMono < 30000 &&
        Number.isFinite(broker.tokenUntil) &&
        Number.isFinite(broker.tokenMonoUntil) &&
        broker.tokenUntil - nowWall > 120000 &&
        broker.tokenMonoUntil - broker.mono() > 120000;
      if (steadyKeepalive) return;
      broker.check(wakeJump).catch(() => {});
    }, 15000);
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
