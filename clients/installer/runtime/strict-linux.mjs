import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { forwardBridge, listenBridge } from './strict-linux-relay.mjs';

const unavailable = () =>
  Object.assign(new Error('Linux 网络隔离不可用，已阻止启动'), {
    code: 'strict_linux_unavailable',
  });

function helper(dir) {
  return {
    command: join(dir, 'runtime/python/bin/python3'),
    args: ['-I', '-S', '-B', join(dir, 'auriga/runtime/strict-linux-guard.py')],
  };
}

/** The probe runs the same isolation steps as the actual exec, in a child. */
export function probeLinuxGuard({ dir }) {
  if (
    process.platform !== 'linux' ||
    typeof dir !== 'string' ||
    !isAbsolute(dir)
  )
    return false;
  const { command, args } = helper(dir);
  const result = spawnSync(command, [...args, '--probe'], {
    env: {},
    timeout: 5000,
    killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 128,
    encoding: 'utf8',
  });
  return (
    !result.error &&
    result.status === 0 &&
    result.stdout === 'auriga_linux_netns_ready\n'
  );
}

function validPort(port) {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

function removeSocket(path) {
  if (!path) return;
  try {
    unlinkSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

/**
 * The host handles the browser-facing port. Only the two fixed bridges cross
 * the network namespace: browser -> DSH and DSH -> the existing proxy parser.
 * There is no virtual NIC, default route, host resolver or broad localhost
 * forwarding. No install-wide or system service is required.
 */
export async function prepareLinuxGuard({ dir, localProxy, port = 12721 }) {
  if (
    !validPort(port) ||
    !validPort(localProxy?.port) ||
    port === localProxy.port ||
    typeof localProxy.acceptSocket !== 'function' ||
    typeof localProxy.env !== 'function' ||
    !probeLinuxGuard({ dir })
  )
    throw unavailable();

  // Use a short private pathname within the AF_UNIX limit even with long
  // profile paths. Abstract sockets are private to each network namespace.
  const root = mkdtempSync('/tmp/auriga-net-');
  const outbound = join(root, 'proxy');
  const bridges = [];
  let inbound;
  let generation = 0;
  let closing;
  const browser = (socket) => {
    if (!inbound || closing) socket.destroy();
    else forwardBridge(socket, { path: inbound });
  };
  const close = () => {
    closing ??= Promise.all(bridges.map((bridge) => bridge.close())).then(
      () => {
        removeSocket(inbound);
        rmdirSync(root);
      },
    );
    return closing;
  };
  try {
    bridges.push(
      await listenBridge({ path: outbound }, (socket) => {
        try {
          localProxy.acceptSocket(socket);
        } catch {
          socket.destroy();
        }
      }),
    );
    bridges.push(await listenBridge({ host: '127.0.0.1', port }, browser));
    try {
      bridges.push(
        await listenBridge({ host: '::1', port, ipv6Only: true }, browser),
      );
    } catch (error) {
      if (!['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(error.code)) throw error;
    }
  } catch {
    await close();
    throw unavailable();
  }

  return {
    wrap(command, args, options) {
      if (closing || !isAbsolute(command) || !options?.env) throw unavailable();
      for (const bridge of bridges) bridge.disconnect();
      removeSocket(inbound);
      inbound = join(root, 'ui-' + ++generation);
      const bootstrap = helper(dir);
      const env = {
        ...options.env,
        ...localProxy.env(),
        AURIGA_LINUX_BRIDGE: JSON.stringify({
          proxy: localProxy.port,
          port,
          inbound,
          outbound,
        }),
      };
      for (const key of Object.keys(env)) {
        if (/^(LD_|NODE_OPTIONS$|DBUS_)/.test(key)) delete env[key];
      }
      return {
        command: bootstrap.command,
        args: [
          ...bootstrap.args,
          command,
          '--import',
          new URL('./strict-linux-inner.mjs', import.meta.url).href,
          ...args,
        ],
        options: { ...options, env },
      };
    },
    close,
  };
}
