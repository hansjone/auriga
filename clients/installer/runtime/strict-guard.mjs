// Platform code is loaded only when strict mode is explicitly requested.
// Keep normal launches independent of elevated helpers and OS capabilities.
function unavailable(code = 'desktop.strict_proxy_unavailable') {
  return Object.assign(new Error('系统网络隔离不可用，未启动受管进程'), {
    code,
  });
}

export async function checkStrictSupport(dir) {
  try {
    if (process.platform === 'linux') {
      const { probeLinuxGuard } = await import('./strict-linux.mjs');
      if (await probeLinuxGuard({ dir })) return;
    } else if (process.platform === 'win32') {
      const { probeWindowsGuard } = await import('./strict-windows.mjs');
      if (await probeWindowsGuard({ dir })) return;
    }
  } catch {
    // No helper output (which may include paths) crosses the settings API.
  }
  throw unavailable('strictProxyUnavailable');
}

export function strictLaunchPort(args) {
  let port;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg !== '--port' && !arg.startsWith('--port=')) continue;
    const raw = arg === '--port' ? args[++i] : arg.slice(7);
    if (
      port !== undefined ||
      !/^[1-9][0-9]{0,4}$/.test(raw) ||
      Number(raw) > 65535
    )
      throw unavailable('desktop.strict_proxy_port');
    port = Number(raw);
  }
  if (!port) throw unavailable('desktop.strict_proxy_port');
  return port;
}

export async function prepareStrictGuard({ dir, localProxy, args }) {
  const port = strictLaunchPort(args);
  if (port === localProxy.port) throw unavailable('desktop.strict_proxy_port');
  try {
    const prepare =
      process.platform === 'linux'
        ? (await import('./strict-linux.mjs')).prepareLinuxGuard
        : process.platform === 'win32'
          ? (await import('./strict-windows.mjs')).prepareWindowsGuard
          : undefined;
    const guard = await prepare?.({ dir, localProxy, port });
    if (typeof guard?.wrap === 'function' && typeof guard.close === 'function')
      return guard;
  } catch {
    // A failed setup is terminal. There is no unguarded launch retry.
  }
  throw unavailable();
}

export function guardedCommand(guard, localProxy, command, args, options) {
  const wrapped = guard.wrap(command, args, {
    ...options,
    env: { ...options.env, AURIGA_DESKTOP_STRICT_PROXY: localProxy.url },
  });
  if (
    !wrapped?.command ||
    !Array.isArray(wrapped.args) ||
    wrapped.options?.env?.AURIGA_DESKTOP_STRICT_PROXY !== localProxy.url
  )
    throw unavailable();
  return wrapped;
}
