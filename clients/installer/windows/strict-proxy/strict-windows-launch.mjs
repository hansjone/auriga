import { randomBytes } from 'node:crypto';
import fs from 'node:fs';

export const device = '\\\\?\\GLOBALROOT\\Device\\AurigaStrictProxyV2\\';

export function unavailable() {
  return Object.assign(new Error('desktop.strict_proxy_unavailable'), {
    code: 'desktop.strict_proxy_unavailable',
  });
}

// The handle lives in the original launcher, not a process executable shared
// with unrelated Node applications. The driver consumes each ticket once.
export function windowsLaunch({ url, port }, dshPort) {
  if (
    !Number.isInteger(dshPort) ||
    dshPort < 1 ||
    dshPort > 65535 ||
    dshPort === port ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    url !== 'http://127.0.0.1:' + port
  )
    throw unavailable();
  let handle;
  let closed = false;
  function release() {
    if (handle !== undefined) {
      fs.closeSync(handle);
      handle = undefined;
    }
  }

  return {
    wrap(command, args, options) {
      if (
        closed ||
        options.shell ||
        options.windowsVerbatimArguments ||
        Object.keys(options.env ?? process.env).some((key) =>
          /^NODE_OPTIONS$/i.test(key),
        )
      )
        throw unavailable();
      release();
      const ticket =
        port.toString(16).padStart(4, '0') +
        '-' +
        dshPort.toString(16).padStart(4, '0') +
        '-' +
        randomBytes(16).toString('hex');
      const check = new URL('./strict-windows-bound.mjs', import.meta.url);
      check.searchParams.set('auriga', ticket);
      try {
        handle = fs.openSync(device + 'arm-' + ticket, 'r');
      } catch {
        throw unavailable();
      }
      return { command, args: ['--import=' + check.href, ...args], options };
    },
    close() {
      closed = true;
      release();
    },
  };
}
