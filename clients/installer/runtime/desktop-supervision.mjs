import { uptime } from 'node:os';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { classifyLaunchError } from './launch-log.mjs';

function requestStop(child) {
  if (!child.connected) return false;
  child.send({ aurigaDesktop: 'stop' }, () => {});
  return true;
}

function recordExit(
  finish,
  result,
  { forced, stopped, restartReason, spawnFailed } = {},
) {
  if (!finish) return;
  if (result.error) {
    finish(
      spawnFailed ? 'exit' : 'fail',
      classifyLaunchError(result.error, 'dsh_spawn'),
      result.at,
    );
    return;
  }
  const code = result.code ?? 1;
  const failure = forced || (code !== 0 && (!restartReason || stopped));
  const details = { exit_code: result.code, signal: result.signal };
  if (forced) details.reason = 'dsh_stop_timeout';
  else if (restartReason && !stopped) details.reason = restartReason;
  else if (result.signal) details.reason = 'dsh_signaled';
  else if (code !== 0) details.reason = 'dsh_nonzero_exit';
  else details.reason = stopped ? 'stop_requested' : 'dsh_exited';
  finish(failure && !spawnFailed ? 'fail' : 'exit', details, result.at);
}

// A clean DSH exit does not prove that its descendants have stopped. Keep
// cleanup separate in diagnostics and propagate any failure to the launcher.
async function stopOwnedTree(tree, log) {
  const finish = log?.start('dsh_cleanup');
  try {
    await tree.stopTree();
    finish?.('ok');
  } catch (error) {
    finish?.('fail', classifyLaunchError(error, 'dsh_cleanup'));
    throw error;
  }
}

// A supervisor-initiated stop is a restart within this same Desktop session,
// not an application exit. Wait for reconciliation to finish before deciding.
export async function superviseDsh({
  start,
  tree,
  supervisor,
  session,
  log,
  notify,
  attach = async () => {},
  stopSignal,
  poll = () =>
    stopSignal
      ? delay(1000, undefined, { signal: stopSignal }).catch(() => {})
      : delay(1000),
  now = () => Math.floor(uptime() * 1000),
  stopRequested = () => false,
  updatePending = () => false,
  onStopTimeout = () => {},
  graceMs,
}) {
  for (;;) {
    // An exit requested by the owner (tray) is a clean application exit.
    if (stopRequested()) return 0;
    const spawned = log?.start('dsh_spawn');
    let child;
    try {
      child = start();
    } catch (error) {
      spawned?.('fail', classifyLaunchError(error, 'dsh_spawn'));
      throw error;
    }
    const lifetime = log?.start('dsh_exit');
    let ended = false;
    const exited = new Promise((resolve) => {
      child.once('error', (error) => {
        ended = true;
        resolve({ error, at: performance.now() });
      });
      child.once('exit', (code, signal) => {
        ended = true;
        resolve({ code, signal, at: performance.now() });
      });
    });
    try {
      if (child.pid) {
        tree.attach(child.pid);
        session.child(child.pid);
        await attach(child);
        spawned?.('ok');
      }
    } catch (error) {
      spawned?.('fail', classifyLaunchError(error, 'dsh_spawn'));
      // A fast exit can beat the process identity check during attachment.
      if (lifetime)
        void exited.then((result) =>
          recordExit(lifetime, result, { spawnFailed: true }),
        );
      throw error;
    }
    let restartReason,
      refreshed = 0;
    while (!ended) {
      await poll();
      // Injected/event-based pollers may finish entirely in microtasks. Yield so
      // the child's exit event is delivered before another synchronous scan.
      await delay(0);
      if (ended) break;
      if (stopRequested()) break;
      if (now() - refreshed >= 15000) {
        tree.refresh();
        refreshed = now();
      }
      const outcome = await supervisor.reconcile();
      if (outcome?.restart || supervisor.restartPending) {
        restartReason =
          outcome?.privateOnly === true
            ? 'dsh_isolation_restart'
            : 'dsh_restart';
        supervisor.restartPending = false;
        break;
      }
    }
    let forced = false;
    if (!ended && stopRequested()) {
      tree.refresh();
      const windowMs = graceMs ?? (updatePending() ? 20000 : 5000);
      const started = performance.now();
      const sent = requestStop(child);
      // IPC can disconnect while the worker is already shutting down.
      await Promise.race([exited, delay(windowMs, undefined, { ref: false })]);
      const elapsed = Math.round(performance.now() - started);
      console.error(
        'DSH 停止请求 ipc=%s wait_ms=%d grace_ms=%d',
        sent,
        elapsed,
        windowMs,
      );
      if (!ended) {
        forced = true;
        onStopTimeout();
        console.error('DSH 未在正常停止窗口内退出，正在清理剩余进程。');
        await stopOwnedTree(tree, log);
        console.error('DSH 进程树清理完成。');
        try {
          await supervisor?.recoverLock?.();
        } catch (error) {
          console.error(
            'DSH 强制清理后回收 Guardian 锁失败：%s',
            error?.message ?? String(error),
          );
        }
      }
    }
    const result = await exited;
    recordExit(lifetime, result, {
      forced,
      stopped: lifetime && stopRequested(),
      restartReason,
      spawnFailed: Boolean(result.error && !child.pid),
    });
    if (result.error) {
      if (!child.pid)
        spawned?.(
          'fail',
          classifyLaunchError(result.error, 'dsh_spawn'),
          result.at,
        );
      throw result.error;
    }
    if (!child.pid) spawned?.('ok');
    const code = result.code ?? 1;
    if (!forced) {
      if (code !== 0 && !stopRequested() && !restartReason) {
        const hex = Number.isInteger(result.code)
          ? `0x${(result.code >>> 0).toString(16).toUpperCase().padStart(8, '0')}`
          : 'none';
        console.error(
          'DSH 异常退出 exit_code=%s hex=%s signal=%s',
          result.code ?? 'null',
          hex,
          result.signal ?? 'none',
        );
      }
      await stopOwnedTree(tree, log);
      if (code !== 0 || stopRequested()) {
        try {
          await supervisor?.recoverLock?.();
        } catch (error) {
          console.error(
            'DSH 退出后回收 Guardian 锁失败：%s',
            error?.message ?? String(error),
          );
        }
      }
    }
    if (stopRequested()) return forced ? 1 : code;
    if (!restartReason) return code;
    notify();
  }
}
