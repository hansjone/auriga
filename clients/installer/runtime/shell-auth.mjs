import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { classifyLaunchError } from './launch-log.mjs';

function isTransientShellAuthError(error) {
  const message = String(error?.message ?? '');
  if (/reparse path rejected|secure:reparse/.test(message)) return false;
  const code = String(error?.code ?? error?.cause?.code ?? '');
  if (['EBUSY', 'EACCES', 'EPERM', 'ETIMEDOUT'].includes(code)) return true;
  return (
    /\bsecure\b/.test(message) || Boolean(error?.cmd?.includes?.(' secure '))
  );
}

/**
 * Fixed, secret-free reason codes for the tray status. Raw exception text can
 * contain configuration, so only our own well-known messages are classified.
 */
/** Secret-free fine-grained sub-reason for field troubleshooting logs. */
export function shellAuthDetailReason(error) {
  const message = String(error?.message ?? '');
  const secureMatch = /\b(secure:[a-z_]+)\b/.exec(message);
  if (secureMatch) return secureMatch[1];
  if (/runtime directory owner mismatch/.test(message))
    return 'runtime_dir_owner_mismatch';
  if (/wrong directory owner/.test(message)) return 'dir_owner_mismatch';
  if (/vault key permissions/.test(message)) return 'vault_key_permissions';
  if (/peer credentials unavailable/.test(message))
    return 'peercred_unavailable';
  const code = String(error?.code ?? error?.cause?.code ?? '');
  if (
    [
      'CERT_HAS_EXPIRED',
      'DEPTH_ZERO_SELF_SIGNED_CERT',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'ERR_TLS_CERT_ALTNAME_INVALID',
    ].includes(code)
  )
    return 'tls_certificate_error';
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(code)) return 'dns_error';
  if (code === 'ECONNREFUSED') return 'connection_refused';
  if (code === 'ETIMEDOUT') return 'timeout';
  if (['EACCES', 'EPERM'].includes(code)) return code.toLowerCase();
  return undefined;
}

export function shellAuthFailureReason(error) {
  const message = String(error?.message ?? '');
  if (/trusted HTTPS platform origin required|invalid issuer/.test(message))
    return 'origin_rejected';
  if (
    /Windows shell helper required/.test(message) ||
    (error?.code === 'ENOENT' && /shell-helper\.exe/i.test(error?.path ?? ''))
  )
    return 'helper_missing';
  if (/reparse path rejected|secure:reparse/.test(message))
    return 'reparse_rejected';
  if (/\bsecure\b/.test(message) || error?.cmd?.includes?.(' secure '))
    return 'acl_failed';
  if (
    /wrong directory owner|vault key permissions/.test(message) ||
    ['EACCES', 'EPERM'].includes(error?.code)
  )
    return 'acl_failed';
  if (/invalid sealed credentials|invalid vault key|vault limit/.test(message))
    return 'vault_invalid';
  if (
    /invalid client id|distinct native client id required/.test(message) ||
    (error?.aurigaStartupStage === 'binding' &&
      (error instanceof SyntaxError || error instanceof TypeError)) ||
    (['binding', 'broker'].includes(error?.aurigaStartupStage) &&
      error?.code === 'ERR_INVALID_URL')
  )
    return 'origin_rejected';
  if (
    /OS peer verifier unavailable|protected credential storage unavailable on this OS/.test(
      message,
    ) ||
    error?.code === 'ERR_MODULE_NOT_FOUND'
  )
    return 'component_missing';
  return 'unavailable';
}

/** Authentication failure preserves local DSH and leaves a safe diagnosis. */
export async function startShellAuth({
  root,
  dataHome,
  dir,
  fetcher,
  resolveWsAgent,
  log,
  onFailure = () => {},
  retryDelays = [400, 1200],
  startDesktopAuthImpl,
}) {
  const directory = join(dir, 'auriga', 'shell-auth');
  const finish = log?.start('shell_auth_start');
  try {
    const startDesktopAuth =
      startDesktopAuthImpl ??
      (await import(pathToFileURL(join(directory, 'desktop.mjs')).href))
        .startDesktopAuth;
    let auth;
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        auth = await startDesktopAuth({
          root,
          dataHome,
          ...(fetcher ? { fetcher } : {}),
          ...(resolveWsAgent ? { resolveWsAgent } : {}),
        });
        break;
      } catch (error) {
        if (attempt >= retryDelays.length || !isTransientShellAuthError(error))
          throw error;
        if (retryDelays[attempt] > 0) await delay(retryDelays[attempt]);
      }
    }
    if (!auth) onFailure('not_configured');
    finish?.('ok', auth ? undefined : { reason: 'broker_not_configured' });
    return auth;
  } catch (error) {
    const failure = shellAuthFailureReason(error);
    const startupStage = [
      'binding',
      'vault',
      'diagnostics',
      'broker',
      'initialize',
      'loopback',
      'business',
      'ipc',
    ].includes(error?.aurigaStartupStage)
      ? error.aurigaStartupStage
      : undefined;
    const detail = shellAuthDetailReason(error);
    const fallbackDetail = error?.fallbackError
      ? shellAuthDetailReason(error.fallbackError)
      : undefined;
    const detailSuffix =
      detail && fallbackDetail && fallbackDetail !== detail
        ? `${detail}|fallback:${fallbackDetail}`
        : (detail ??
          (fallbackDetail ? `fallback:${fallbackDetail}` : undefined));
    finish?.('fail', {
      ...classifyLaunchError(error, 'shell_auth_start'),
      ...(startupStage && { startup_stage: startupStage }),
      ...(failure && { auth_failure: failure }),
      ...(detailSuffix && { detail: detailSuffix }),
    });
    onFailure(failure);
    const event = {
      ...(startupStage && { startupStage }),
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
    console.error(
      `Auriga 平台认证暂不可用，继续使用本地 DSH。[${startupStage ?? 'unknown'}/${failure}${detailSuffix ? '/' + detailSuffix : ''}]`,
    );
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
  {
    log = console.error,
    active = () => true,
    onUnavailable = () => {},
    requestRetry,
  } = {},
) {
  const getAuth = typeof shellAuth === 'function' ? shellAuth : () => shellAuth;
  if (
    !shellAuth ||
    !child ||
    typeof child.on !== 'function' ||
    typeof child.send !== 'function'
  )
    return () => {};
  let disposed = false;
  const live = () =>
    !disposed &&
    active() &&
    child.connected &&
    child.exitCode === null &&
    child.signalCode === null;
  const onMessage = async (message) => {
    if (
      !live() ||
      !message ||
      message.aurigaDesktop !== 'shell-descriptor-request' ||
      typeof message.requestId !== 'string' ||
      !message.requestId ||
      message.requestId.length > 128
    )
      return;
    const reply = (payload) => {
      if (!live()) return;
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
    if (message.manualRetry === true && !getAuth()) await requestRetry?.();
    if (!live()) return;
    const auth = getAuth();
    if (!auth?.issueDescriptor) return reply({ error: 'ipc_unavailable' });
    let lastError;
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (!live() || auth !== getAuth()) return;
      try {
        const descriptor = await auth.issueDescriptor(child);
        if (auth === getAuth()) reply({ descriptor });
        return;
      } catch (error) {
        lastError = error;
        if (shellAttachFailureReason(error) === 'ipc_unavailable') {
          if (live() && auth === getAuth()) onUnavailable(auth);
          break;
        }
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
    child.off?.('disconnect', cleanup);
    child.off?.('exit', cleanup);
    child.off?.('close', cleanup);
  };
  child.on('message', onMessage);
  child.once?.('disconnect', cleanup);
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
