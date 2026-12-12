import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  prepareWindowsGuard,
  probeWindowsGuard,
} from '../runtime/strict-windows.mjs';
import { windowsLaunch } from '../runtime/strict-windows-launch.mjs';
import { compileWindowsGuard } from '../windows/strict-proxy/build.mjs';

const dir = fileURLToPath(new URL('..', import.meta.url));
const localProxy = { port: 9000, url: 'http://127.0.0.1:9000' };
const stdio = ['ignore', 'inherit', 'ignore', 'ignore', 'ipc'];
const options = { stdio, env: { HTTP_PROXY: localProxy.url } };

test('Windows guard fails closed on missing or unverified protection', async () => {
  assert.equal(probeWindowsGuard({ dir }), false);
  await assert.rejects(async () => prepareWindowsGuard({ dir, localProxy }), {
    code: 'desktop.strict_proxy_unavailable',
  });
});

test('Windows guard requires an exact loopback endpoint, refuses preload overrides and shell spawning', () => {
  for (const port of [-1, 0, 0.5, '9000', 65536]) {
    assert.throws(() => windowsLaunch({ ...localProxy, port }));
  }
  for (const url of [
    'http://localhost:9000',
    'http://127.0.0.1:9001',
    'https://127.0.0.1:9000',
    'http://example.test:9000',
  ]) {
    assert.throws(() => windowsLaunch({ ...localProxy, url }));
  }
  const guard = windowsLaunch(localProxy);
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
        '\\\\?\\GLOBALROOT\\Device\\AurigaStrictProxyV1\\arm-2328-',
      ),
    );
    armed.push(name.slice(-32));
    return 10 + armed.length;
  });
  t.mock.method(fs, 'closeSync', (fd) => closed.push(fd));
  const guard = windowsLaunch(localProxy);
  const args = ['--use-system-ca', 'desktop-dsh.mjs'];
  for (let i = 0; i < 2; ++i) {
    const plan = guard.wrap('node.exe', args, options);
    assert.equal(plan.command, 'node.exe');
    assert.equal(plan.options, options);
    assert.equal(plan.options.stdio, stdio);
    assert.deepEqual(plan.args.slice(1), args);
    assert.match(
      plan.args[0],
      /^--import=file:.*\/strict-windows-bound\.mjs\?auriga=2328-[a-f0-9]{32}$/,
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
  const guard = windowsLaunch(localProxy);
  assert.throws(() => guard.wrap('node.exe', [], options), {
    code: 'desktop.strict_proxy_unavailable',
  });
  guard.close();
});

test('an unbound process cannot enter the DSH entry point', () => {
  const url = new URL(
    '../runtime/strict-windows-bound.mjs?auriga=2328-00000000000000000000000000000000',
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
  (t) => {
    const root = fs.mkdtempSync(join(tmpdir(), 'auriga-win-probe-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const path = compileWindowsGuard(
      join(root, 'auriga/runtime/auriga-strict-guard.exe'),
    );
    const run = spawnSync(path, ['unknown'], {
      windowsHide: true,
      timeout: 5000,
    });
    assert.equal(run.status, 2);
    assert.equal(typeof probeWindowsGuard({ dir: root }), 'boolean');
  },
);
