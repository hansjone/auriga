import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  prepareWindowsGuard,
  probeWindowsGuard,
} from '../runtime/strict-windows.mjs';
import { windowsLaunch } from '../windows/strict-proxy/strict-windows-launch.mjs';
import {
  probeWindowsCandidate,
  compileWindowsGuard,
} from '../windows/strict-proxy/build.mjs';

const dir = fileURLToPath(new URL('..', import.meta.url));
const localProxy = { port: 9000, url: 'http://127.0.0.1:9000' };
const dshPort = 9001;
const stdio = ['ignore', 'inherit', 'ignore', 'ignore', 'ipc'];
const options = { stdio, env: { HTTP_PROXY: localProxy.url } };

test('Windows guard fails closed on missing or unverified protection', async () => {
  assert.equal(probeWindowsGuard({ dir }), false);
  await assert.rejects(
    async () => prepareWindowsGuard({ dir, localProxy, port: dshPort }),
    {
      code: 'desktop.strict_proxy_unavailable',
    },
  );
});

test('production Windows guard is disabled before consulting any host, flag or candidate', () => {
  const input = {
    get dir() {
      throw new Error('production must not probe the V2 companion');
    },
    localProxy,
    port: dshPort,
    argv: ['--isolated-vm'],
  };
  assert.equal(probeWindowsGuard(input), false);
  assert.throws(() => prepareWindowsGuard(input), {
    code: 'desktop.strict_proxy_unavailable',
  });
});

test('Windows guard requires an exact loopback endpoint, refuses preload overrides and shell spawning', () => {
  for (const port of [-1, 0, 0.5, '9000', 65536]) {
    assert.throws(() => windowsLaunch({ ...localProxy, port }, dshPort));
  }
  for (const port of [undefined, 0, -1, 65536, 0.5, '9001', localProxy.port]) {
    assert.throws(() => windowsLaunch(localProxy, port), {
      code: 'desktop.strict_proxy_unavailable',
    });
  }
  for (const url of [
    'http://localhost:9000',
    'http://127.0.0.1:9001',
    'https://127.0.0.1:9000',
    'http://example.test:9000',
  ]) {
    assert.throws(() => windowsLaunch({ ...localProxy, url }, dshPort));
  }
  const guard = windowsLaunch(localProxy, dshPort);
  for (const extra of [
    { shell: true },
    { env: { Node_Options: '--inspect' } },
    { windowsVerbatimArguments: true },
  ]) {
    assert.throws(() => guard.wrap('node.exe', [], { ...options, ...extra }));
  }
});

test('each Windows launch arms a fresh kernel ticket, preserves IPC and revokes the ticket on close', (t) => {
  const armed = [],
    closed = [];
  t.mock.method(fs, 'openSync', (name, flags) => {
    assert.equal(flags, 'r');
    assert.ok(
      name.startsWith(
        '\\\\?\\GLOBALROOT\\Device\\AurigaStrictProxyV2\\arm-2328-2329-',
      ),
    );
    armed.push(name.slice(-32));
    return 10 + armed.length;
  });
  t.mock.method(fs, 'closeSync', (fd) => closed.push(fd));
  const guard = windowsLaunch(localProxy, dshPort);
  const args = ['--use-system-ca', 'desktop-dsh.mjs'];
  for (let i = 0; i < 2; ++i) {
    const plan = guard.wrap('node.exe', args, options);
    assert.equal(plan.command, 'node.exe');
    assert.equal(plan.options, options);
    assert.equal(plan.options.stdio, stdio);
    assert.deepEqual(plan.args.slice(1), args);
    assert.match(
      plan.args[0],
      /^--import=file:.*\/strict-windows-bound\.mjs\?auriga=2328-2329-[a-f0-9]{32}$/,
    );
    assert.ok(plan.args[0].endsWith(armed[i]));
  }
  assert.notEqual(armed[0], armed[1]);
  guard.close();
  guard.close();
  assert.deepEqual(closed, [11, 12]);
  assert.throws(() => guard.wrap('node.exe', args, options));
});

test('Windows kernel errors cannot fall through to an unguarded launch', (t) => {
  t.mock.method(fs, 'openSync', () => {
    throw new Error('device unavailable');
  });
  const guard = windowsLaunch(localProxy, dshPort);
  assert.throws(() => guard.wrap('node.exe', [], options), {
    code: 'desktop.strict_proxy_unavailable',
  });
  guard.close();
});

test('an unbound process cannot enter the DSH entry point', () => {
  const url = new URL(
    '../windows/strict-proxy/strict-windows-bound.mjs?auriga=2328-2329-00000000000000000000000000000000',
    import.meta.url,
  );
  const run = spawnSync(
    process.execPath,
    ['--import=' + url.href, '-e', 'console.log("UNGUARDED")'],
    { windowsHide: true, encoding: 'utf8', timeout: 5000 },
  );
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /strict_proxy_unavailable/);
  assert.doesNotMatch(run.stdout, /UNGUARDED/);
});

test(
  'Windows probe compiles and rejects unexpected command lines without activating a policy',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const root = fs.mkdtempSync(join(tmpdir(), 'auriga-win-probe-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const path = compileWindowsGuard(
      join(root, 'auriga/runtime/auriga-strict-guard.exe'),
    );
    for (const name of ['probe-v1', 'unknown']) {
      const run = spawnSync(path, [name], {
        windowsHide: true,
        timeout: 5000,
      });
      assert.equal(run.status, 2);
    }
    assert.equal(typeof probeWindowsCandidate({ dir: root }), 'boolean');
    // The packaged entry must stand alone even with a probe beside it.
    const entry = join(root, 'auriga/runtime/strict-windows.mjs');
    fs.copyFileSync(join(dir, 'runtime/strict-windows.mjs'), entry);
    const standalone = await import(pathToFileURL(entry));
    assert.equal(standalone.probeWindowsGuard({ dir: root }), false);
    assert.throws(
      () =>
        standalone.prepareWindowsGuard({
          dir: root,
          localProxy,
          port: dshPort,
        }),
      { code: 'desktop.strict_proxy_unavailable' },
    );
  },
);
