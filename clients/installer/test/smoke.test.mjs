import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SMOKE_TIMEOUT_MS,
  DEFAULT_WINDOWS_SMOKE_TIMEOUT_MS,
  defaultSmoke,
  resolveSmokeTimeoutMs,
} from '../runtime/core.mjs';
import { buildPayload, tempBase } from './helpers.mjs';

const CLI_PATH = fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url));

function makeFakeReleaseDir(t, { isolated = true } = {}) {
  const base = tempBase(t, 'smoke-unit-');
  const dir = join(base, 'release');
  const dataHome = join(base, 'home');
  mkdirSync(join(dir, 'auriga', 'core'), { recursive: true });
  mkdirSync(join(dir, 'upstream', 'node'), { recursive: true });
  mkdirSync(dataHome, { recursive: true });
  if (isolated) {
    writeFileSync(
      join(dir, 'manifest.json'),
      JSON.stringify({ id: 'test', plugin: { scope: 'installation' } }),
    );
    writeFileSync(
      join(dir, 'auriga', 'core', 'package.json'),
      JSON.stringify({ name: 'auriga-core' }),
    );
  }
  return { dir, dataHome };
}

test('resolveSmokeTimeoutMs uses 300s on Windows, 120s elsewhere, and honors valid overrides', () => {
  assert.equal(
    resolveSmokeTimeoutMs({ platform: 'win32', env: {} }),
    DEFAULT_WINDOWS_SMOKE_TIMEOUT_MS,
  );
  assert.equal(DEFAULT_WINDOWS_SMOKE_TIMEOUT_MS, 300_000);
  assert.equal(
    resolveSmokeTimeoutMs({ platform: 'linux', env: {} }),
    DEFAULT_SMOKE_TIMEOUT_MS,
  );
  assert.equal(DEFAULT_SMOKE_TIMEOUT_MS, 120_000);
  assert.equal(
    resolveSmokeTimeoutMs({
      platform: 'win32',
      env: { AURIGA_SMOKE_TIMEOUT_MS: ' 450000 ' },
    }),
    450_000,
  );
  assert.equal(
    resolveSmokeTimeoutMs({
      platform: 'win32',
      timeoutMs: 45_000,
      env: { AURIGA_SMOKE_TIMEOUT_MS: '450000' },
    }),
    45_000,
  );
  for (const bad of ['', 'abc', '0', '-10', '999', '1800001', '12.5']) {
    assert.equal(
      resolveSmokeTimeoutMs({
        platform: 'win32',
        env: { AURIGA_SMOKE_TIMEOUT_MS: bad },
      }),
      DEFAULT_WINDOWS_SMOKE_TIMEOUT_MS,
      `invalid AURIGA_SMOKE_TIMEOUT_MS=${bad} should fall back`,
    );
  }
});

test('defaultSmoke records separate execMs and cleanupMs on success', (t) => {
  const { dir, dataHome } = makeFakeReleaseDir(t, { isolated: true });
  let clock = 1000;
  let passedTimeout = null;
  const logs = [];
  defaultSmoke(dir, dataHome, {
    platform: 'win32',
    env: { ...process.env, AURIGA_SMOKE_TIMEOUT_MS: '240000' },
    now: () => clock,
    spawn(_bin, _args, opts) {
      passedTimeout = opts.timeout;
      clock += 1850;
      return {
        status: 0,
        signal: null,
        stdout: 'auriga-core-active\n',
        stderr: '',
      };
    },
    rm(target, opts) {
      clock += 42;
      rmSync(target, opts);
    },
    onSmoke(detail) {
      logs.push(detail);
    },
  });
  assert.equal(passedTimeout, 240_000);
  assert.deepEqual(logs, [
    {
      outcome: 'succeeded',
      isolated: true,
      status: 0,
      execMs: 1850,
      cleanupMs: 42,
      timeoutMs: 240_000,
    },
  ]);
});

test('defaultSmoke classifies timeout with error.code, signal, timings and actionable hint', (t) => {
  const { dir, dataHome } = makeFakeReleaseDir(t, { isolated: true });
  let clock = 0;
  const logs = [];
  assert.throws(
    () =>
      defaultSmoke(dir, dataHome, {
        platform: 'win32',
        timeoutMs: 120_000,
        now: () => clock,
        spawn() {
          clock += 120_035;
          return {
            status: null,
            signal: 'SIGTERM',
            error: Object.assign(new Error('spawnSync ETIMEDOUT'), {
              code: 'ETIMEDOUT',
            }),
            stdout: '',
            stderr: '',
          };
        },
        rm(target, opts) {
          clock += 26_100;
          rmSync(target, opts);
        },
        onSmoke: (detail) => logs.push(detail),
      }),
    (error) => {
      assert.equal(error.code, 'desktop.smoke_failed');
      assert.match(error.message, /exit null/);
      assert.match(error.message, /signal SIGTERM/);
      assert.match(error.message, /error ETIMEDOUT/);
      assert.match(error.message, /exec 120035ms\/120000ms/);
      assert.match(error.message, /cleanup 26100ms/);
      assert.match(error.message, /启动自检超时/);
      assert.match(error.message, /AURIGA_SMOKE_TIMEOUT_MS/);
      assert.equal(error.smokeDetail.outcome, 'timeout');
      return true;
    },
  );
  assert.deepEqual(logs, [
    {
      outcome: 'timeout',
      isolated: true,
      status: null,
      signal: 'SIGTERM',
      errorCode: 'ETIMEDOUT',
      execMs: 120_035,
      cleanupMs: 26_100,
      timeoutMs: 120_000,
    },
  ]);
});

test('defaultSmoke preserves timeout error even when smokeHome cleanup fails with EPERM', (t) => {
  const { dir, dataHome } = makeFakeReleaseDir(t, { isolated: true });
  let clock = 0;
  let capturedHome = null;
  const logs = [];
  try {
    assert.throws(
      () =>
        defaultSmoke(dir, dataHome, {
          timeoutMs: 30_000,
          now: () => clock,
          spawn(_bin, _args, opts) {
            capturedHome = opts.cwd;
            clock += 30_010;
            return {
              status: null,
              signal: 'SIGTERM',
              error: Object.assign(new Error('ETIMEDOUT'), {
                code: 'ETIMEDOUT',
              }),
              stdout: '',
              stderr: '',
            };
          },
          rm() {
            clock += 2000;
            throw Object.assign(new Error('locked by AV'), { code: 'EPERM' });
          },
          onSmoke: (detail) => logs.push(detail),
        }),
      (error) => {
        assert.equal(error.code, 'desktop.smoke_failed');
        assert.match(error.message, /error ETIMEDOUT/);
        assert.match(error.message, /cleanup 2000ms \(EPERM\)/);
        return true;
      },
    );
    assert.equal(logs[0].cleanupErrorCode, 'EPERM');
    assert.equal(logs[0].outcome, 'timeout');
  } finally {
    if (capturedHome) rmSync(capturedHome, { recursive: true, force: true });
  }
});

test('defaultSmoke distinguishes spawn_denied, spawn_error, signal, exit_error, permission_denied, and marker_missing', (t) => {
  const { dir, dataHome } = makeFakeReleaseDir(t, { isolated: true });
  const cases = [
    {
      name: 'spawn_denied',
      result: {
        status: null,
        signal: null,
        error: Object.assign(new Error('EPERM'), { code: 'EPERM' }),
        stdout: '',
        stderr: '',
      },
      outcome: 'spawn_denied',
      pattern: /error EPERM.*启动自检被系统或安全软件拒绝/,
    },
    {
      name: 'spawn_error',
      result: {
        status: null,
        signal: null,
        error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
        stdout: '',
        stderr: '',
      },
      outcome: 'spawn_error',
      pattern: /error ENOENT.*无法启动内置运行环境/,
    },
    {
      name: 'signal',
      result: {
        status: null,
        signal: 'SIGKILL',
        stdout: '',
        stderr: '',
      },
      outcome: 'signal',
      pattern: /signal SIGKILL.*启动自检进程被外部信号终止/,
    },
    {
      name: 'permission_denied',
      result: {
        status: 1,
        signal: null,
        stdout: '',
        stderr: 'Error: EACCES: permission denied token=secret_abc_123',
      },
      outcome: 'permission_denied',
      pattern: /exit 1.*文件写入被拒绝.*token=REDACTED/,
    },
    {
      name: 'exit_error',
      result: {
        status: 134,
        signal: null,
        stdout: '',
        stderr: 'fatal javascript heap out of memory',
      },
      outcome: 'exit_error',
      pattern: /exit 134.*启动自检进程异常退出.*heap out of memory/,
    },
    {
      name: 'marker_missing',
      result: {
        status: 0,
        signal: null,
        stdout: 'unexpected output without marker',
        stderr: '',
      },
      outcome: 'marker_missing',
      pattern: /核心组件加载失败.*auriga-core-active.*startup marker missing/,
    },
  ];

  for (const item of cases) {
    const logs = [];
    assert.throws(
      () =>
        defaultSmoke(dir, dataHome, {
          spawn: () => item.result,
          onSmoke: (detail) => logs.push(detail),
        }),
      (error) => {
        assert.equal(error.code, 'desktop.smoke_failed', item.name);
        assert.match(error.message, item.pattern, item.name);
        assert.doesNotMatch(error.message, /secret_abc_123/, item.name);
        return true;
      },
    );
    assert.equal(logs.length, 1, item.name);
    assert.equal(logs[0].outcome, item.outcome, item.name);
  }
});

test('defaultSmoke ignores errors thrown by onSmoke callback', (t) => {
  const { dir, dataHome } = makeFakeReleaseDir(t, { isolated: true });
  defaultSmoke(dir, dataHome, {
    spawn: () => ({
      status: 0,
      signal: null,
      stdout: 'auriga-core-active\n',
      stderr: '',
    }),
    onSmoke() {
      throw new Error('log sink failed');
    },
  });
});

test('cli install emits @@smoke diagnostic JSON without paths and surfaces structured failure details', (t) => {
  const base = tempBase(t, 'smoke-cli-');
  const { dir: payload } = buildPayload(base, {
    name: '1.0.0',
    isolated: true,
  });
  const root = join(base, 'install');
  const dataHome = join(base, 'home');
  const run = spawnSync(
    process.execPath,
    [
      CLI_PATH,
      'install',
      '--payload',
      payload,
      '--root',
      root,
      '--data-home',
      dataHome,
      '--progress',
    ],
    {
      env: { ...process.env, AURIGA_SMOKE_TIMEOUT_MS: '180000' },
      encoding: 'utf8',
    },
  );
  assert.equal(run.status, 1, run.stdout);
  const smokeLine = run.stdout
    .split(/\r?\n/)
    .find((line) => line.startsWith('@@smoke '));
  assert.ok(smokeLine, `missing @@smoke line in stdout:\n${run.stdout}`);
  assert.doesNotMatch(smokeLine, /\\|\/|smoke-cli-/);
  const detail = JSON.parse(smokeLine.slice('@@smoke '.length));
  assert.equal(detail.isolated, true);
  assert.equal(detail.timeoutMs, 180_000);
  assert.equal(typeof detail.execMs, 'number');
  assert.equal(typeof detail.cleanupMs, 'number');
  assert.notEqual(detail.outcome, 'succeeded');
  assert.match(run.stderr, /desktop\.smoke_failed/);
  assert.match(run.stderr, /exec \d+ms\/180000ms/);
});
