import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

/**
 * Fixed, secret-free reason codes for the tray status. Raw exception text can
 * contain configuration, so only our own well-known messages are classified.
 */
export function shellAuthFailureReason(error) {
  const message = String(error?.message ?? '');
  if (/trusted HTTPS platform origin required|invalid issuer/.test(message))
    return 'origin_rejected';
  if (/Windows shell helper required/.test(message)) return 'helper_missing';
  if (/\bsecure\b/.test(message) || error?.cmd?.includes?.(' secure '))
    return 'acl_failed';
  if (/reparse path rejected/.test(message)) return 'reparse_rejected';
  if (error?.code === 'ERR_MODULE_NOT_FOUND') return 'component_missing';
  return 'unavailable';
}

/** Authentication failure preserves local DSH and leaves a safe diagnosis. */
export async function startShellAuth({
  root,
  dataHome,
  dir,
  fetcher,
  resolveWsAgent,
  onFailure = () => {},
}) {
  const directory = join(dir, 'auriga', 'shell-auth');
  try {
    const { startDesktopAuth } = await import(
      pathToFileURL(join(directory, 'desktop.mjs')).href
    );
    const auth = await startDesktopAuth({
      root,
      dataHome,
      ...(fetcher ? { fetcher } : {}),
      ...(resolveWsAgent ? { resolveWsAgent } : {}),
    });
    if (!auth) onFailure('not_configured');
    return auth;
  } catch (error) {
    onFailure(shellAuthFailureReason(error));
    const event = {
      stage: 'shell_identity',
      phase: 'end',
      result: 'failure',
      state: 'unreachable',
      reason: 'shell_restarted',
      correlationId: randomUUID(),
    };
    try {
      const { createLog } = await import(
        pathToFileURL(join(directory, 'diagnostics.mjs')).href
      );
      createLog(
        join(dataHome, 'auriga', 'logs'),
        process.platform === 'win32'
          ? join(directory, 'windows', 'shell-helper.exe')
          : null,
      )(event);
    } catch {
      // Missing helper/sink must not create an unprotected fallback file or
      // expose the original exception (which can contain configuration secrets).
      console.error(
        JSON.stringify({
          ...event,
          service: 'shell-auth',
          level: 'WARN',
          timestamp: new Date().toISOString(),
        }),
      );
    }
    console.error('Auriga 平台认证暂不可用，继续使用本地 DSH。');
    return undefined;
  }
}

/** Only the trusted tray control channel can request browser recovery. */
export function registerFallbackLogin(control, getAuth, report) {
  control.on?.('login-fallback', async () => {
    let opened = false;
    try {
      const auth = getAuth();
      if (typeof auth?.openLoginFallback === 'function') {
        await auth.openLoginFallback();
        opened = true;
      }
    } catch {
      /* Report a fixed outcome without upstream details or URLs. */
    }
    report({ event: 'fallback-login', opened });
  });
}

/** Secret-free failure classification for launcher -> DSH channel attachment. */
export function shellAttachFailureReason(error) {
  const message = String(error?.message ?? '');
  if (/registration timeout/i.test(message)) return 'registration_timeout';
  if (/registration failed/i.test(message)) return 'registration_failed';
  if (/shell IPC unavailable/i.test(message)) return 'ipc_unavailable';
  if (/private inherited shell channel required/i.test(message))
    return 'channel_missing';
  if (/write timeout/i.test(message)) return 'channel_write_timeout';
  if (/closed before write/i.test(message)) return 'channel_closed';
  if (/write failed|EPIPE|ERR_STREAM/i.test(message) || error?.code === 'EPIPE')
    return 'channel_write_failed';
  return 'attach_failed';
}

const sleep = (ms) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });

/**
 * Allow the controlled DSH child to renegotiate a shell-auth descriptor over
 * its private Node control IPC channel if the one-shot fd3 handoff failed or
 * the plugin reloaded within the same process.
 */
export function bindControlDescriptorRenegotiation(
  shellAuth,
  child,
  { log = console.error } = {},
) {
  if (
    !shellAuth ||
    typeof shellAuth.issueDescriptor !== 'function' ||
    !child ||
    typeof child.on !== 'function' ||
    typeof child.send !== 'function'
  )
    return () => {};
  let disposed = false;
  const onMessage = async (message) => {
    if (
      disposed ||
      !message ||
      message.aurigaDesktop !== 'shell-descriptor-request' ||
      typeof message.requestId !== 'string' ||
      !message.requestId ||
      message.requestId.length > 128
    )
      return;
    const reply = (payload) => {
      if (disposed || !child.connected) return;
      try {
        child.send(
          {
            aurigaDesktop: 'shell-descriptor',
            requestId: message.requestId,
            ...payload,
          },
          () => {},
        );
      } catch {
        /* Child IPC closed before reply. */
      }
    };
    if (child.exitCode !== null || child.signalCode !== null) return;
    let lastError;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const descriptor = await shellAuth.issueDescriptor(child);
        reply({ descriptor });
        return;
      } catch (error) {
        lastError = error;
        if (
          attempt < 2 &&
          !disposed &&
          child.exitCode === null &&
          child.signalCode === null &&
          child.connected
        )
          await sleep(250);
      }
    }
    const reason = shellAttachFailureReason(lastError);
    log(`Auriga 控制通道重协商平台描述符失败（reason=${reason}）。`);
    reply({ error: reason });
  };
  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    child.off?.('message', onMessage);
    child.off?.('exit', cleanup);
    child.off?.('close', cleanup);
  };
  child.on('message', onMessage);
  child.once?.('exit', cleanup);
  child.once?.('close', cleanup);
  return cleanup;
}

/**
 * Attach the controlled DSH child to shell-auth with bounded retries, safe
 * diagnostic logging, and control-IPC renegotiation fallback.
 */
export async function attachShellAuth(
  shellAuth,
  child,
  {
    maxAttempts = 3,
    retryDelayMs = 250,
    wait = sleep,
    log = console.error,
    preferControlIpc = process.platform === 'win32',
  } = {},
) {
  if (!shellAuth || !child) return false;
  bindControlDescriptorRenegotiation(shellAuth, child, { log });
  // On Windows, prefer on-demand descriptor negotiation over the already-open
  // Node control IPC channel instead of blocking on one-shot fd3 pipe writes.
  if (
    preferControlIpc &&
    child.connected &&
    typeof shellAuth.issueDescriptor === 'function'
  ) {
    child.stdio?.[3]?.destroy?.();
    return true;
  }
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (child.exitCode !== null || child.signalCode !== null) break;
    try {
      await shellAuth.attach(child);
      return true;
    } catch (error) {
      lastError = error;
      const reason = shellAttachFailureReason(error);
      log(
        `Auriga 平台通道交接失败（attempt=${attempt}/${maxAttempts}, reason=${reason}）。`,
      );
      const channel = child.stdio?.[3];
      const canRetry =
        attempt < maxAttempts &&
        child.exitCode === null &&
        child.signalCode === null &&
        channel &&
        !channel.destroyed &&
        !channel.writableEnded &&
        reason !== 'ipc_unavailable' &&
        reason !== 'channel_missing';
      if (!canRetry) break;
      await wait(retryDelayMs * attempt);
    }
  }
  child.stdio?.[3]?.destroy?.();
  const reason = shellAttachFailureReason(lastError);
  const hint =
    child.connected && typeof shellAuth.issueDescriptor === 'function'
      ? '将依赖控制通道按需重协商。'
      : '本地 DSH 继续运行。';
  log(`Auriga 平台通道初始交接不可用（reason=${reason}），${hint}`);
  return false;
}
