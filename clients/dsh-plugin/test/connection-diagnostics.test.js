import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createBroker } from '../src/local/broker.js';
import { createConnectionDiagnostics } from '../src/local/diagnostic-events.js';
import { createShellState } from '../src/local/shell-state.js';
import { bindLocalUacProof } from '../src/local/uac/platform-proof.js';
import {
  installObservability,
  logDirectory,
} from '../src/observability/index.js';

function snapshots(now = Date.now) {
  const identity = Object.fromEntries(
    ['tenantId', 'memberId', 'deviceId', 'providerId'].map((key) => [
      key,
      randomUUID(),
    ]),
  );
  const shellEpoch = randomUUID();
  return (state = 'authenticated', revision = 1) => ({
    protocolVersion: 1,
    shellEpoch,
    revision,
    state,
    ...(state === 'authenticated' ? { identity } : {}),
    expiresAt: new Date(now() + 30000).toISOString(),
  });
}

test('broker emits IPC lifecycle, transition, timeouts and server failures without raw payloads', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'auriga-connect-diag-'));
  const env = process.platform === 'win32' ? 'LOCALAPPDATA' : 'XDG_STATE_HOME';
  const before = process.env[env];
  process.env[env] = root;
  let closeLog;
  installObservability({
    effect(setup) {
      closeLog = setup();
    },
  });
  t.after(async () => {
    await closeLog();
    if (before === undefined) delete process.env[env];
    else process.env[env] = before;
    await rm(root, { recursive: true, force: true });
  });
  const diagnostics = createConnectionDiagnostics();
  const snapshot = snapshots();
  const correlation = randomUUID();
  const trace = 'cafe'.repeat(8);
  const secret = 'fixture-private-value';
  let reply = snapshot(),
    listener,
    subscribeId,
    timeout = false;
  const broker = await createBroker({
    diagnostics,
    operations: [{ operation: 'provider_diagnostic' }],
    validate() {},
    ipc: {
      async call(command) {
        if (command.action === 'snapshot')
          return {
            requestId: command.requestId,
            type: 'snapshot',
            snapshot: reply,
          };
        if (timeout)
          throw Object.assign(new Error(secret), { code: 'ETIMEDOUT' });
        return {
          requestId: command.requestId,
          operation: command.call.operation,
          error: {
            code: 'common.unavailable',
            retryable: true,
            upstreamStatus: 503,
            trace_id: trace,
            correlation_id: correlation,
            body: secret,
          },
        };
      },
      subscribe(command, fn) {
        subscribeId = command.requestId;
        listener = fn;
        fn({ requestId: subscribeId, type: 'snapshot', snapshot: reply });
      },
      close() {},
    },
  });
  t.after(() => broker.close());
  for (let i = 0; i < 3; i++)
    await assert.rejects(
      broker.call('provider_diagnostic', { token: secret }),
      { code: 'common.unavailable' },
    );
  timeout = true;
  await assert.rejects(broker.call(secret, {}), { code: 'ETIMEDOUT' });
  timeout = false;
  reply = {
    ...snapshot('unreachable', 2),
    reason: 'offline',
    loginError: { code: secret, correlationId: correlation },
  };
  for (let i = 0; i < 3; i++)
    listener({ requestId: subscribeId, type: 'changed', snapshot: reply });
  listener(null);
  reply = snapshot('authenticated', 3);
  await broker.state.connect();

  const { recentEvents } = diagnostics.snapshot();
  assert.deepEqual(
    recentEvents
      .filter((event) => event.stage === 'ipc_connection')
      .map((event) => event.state),
    ['reconnected', 'disconnected', 'connected'],
  );
  assert.equal(
    recentEvents.filter(
      (event) => event.stage === 'shell_state' && event.state === 'unreachable',
    ).length,
    1,
  );
  assert.equal(
    recentEvents.find((event) => event.state === 'unreachable').correlation_id,
    correlation,
  );
  assert.equal(
    recentEvents.find((event) => event.state === 'unreachable').code,
    undefined,
  );
  assert.ok(!JSON.stringify(recentEvents).includes(secret));
  await closeLog();
  const log = await readFile(
    join(logDirectory(), 'auriga-dsh-0.jsonl'),
    'utf8',
  );
  assert.ok(!log.includes(secret));
  const records = log.trim().split('\n').map(JSON.parse);
  const errors = records.filter((event) => event.stage === 'ipc_business');
  assert.equal(errors.length, 1);
  assert.deepEqual(
    [
      errors[0].action,
      errors[0].status,
      errors[0].retryable,
      errors[0].trace_id,
    ],
    ['provider_diagnostic', 503, true, trace],
  );
  assert.ok(Number.isInteger(errors[0].duration_ms));
  assert.ok(
    records.some(
      (event) =>
        event.stage === 'ipc_request' &&
        event.reason === 'timeout' &&
        event.action === 'unknown',
    ),
  );
  assert.ok(
    records.some(
      (event) =>
        event.from_state === 'authenticated' &&
        event.to_state === 'unreachable' &&
        event.connectivity === 'unreachable',
    ),
  );
});

test('a delayed wake probe reports recovery within the existing monotonic lease', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let elapsed = 0;
  const now = () => 1780000000000 + elapsed;
  const snapshot = snapshots(now);
  const diagnostics = createConnectionDiagnostics({
    now,
    monotonic: () => elapsed,
  });
  const state = createShellState({
    now,
    monotonic: () => elapsed,
    diagnostics,
    transport: {
      send: async (command) => ({
        requestId: command.requestId,
        type: 'snapshot',
        snapshot: snapshot(),
      }),
      subscribe: () => () => {},
    },
  });
  t.after(() => state.close());
  await state.connect();
  const initial = state.current();
  elapsed = 27500;
  t.mock.timers.tick(25000);
  await nextTurn();
  assert.deepEqual(
    diagnostics
      .snapshot()
      .recentEvents.filter((event) => event.stage === 'wake_grace')
      .map((event) => event.reason),
    ['wake_recovered', 'wake_detected'],
  );
  assert.equal(state.current().state, 'authenticated');
  assert.ok(
    Date.parse(state.current().expiresAt) > Date.parse(initial.expiresAt),
  );
});

test('UAC proof failure changes resume logging and repeated renewal failures are throttled', async () => {
  let time = 0,
    code,
    tick;
  const diagnostics = createConnectionDiagnostics({ monotonic: () => time });
  const credential = {
    generation: randomUUID(),
    empNo: '000001',
    token: 'hidden-proof-value',
  };
  const stop = bindLocalUacProof({
    diagnostics,
    monotonic: () => time,
    identity: { proofCredentials: () => credential, subscribe: () => () => {} },
    broker: {
      async localUac(value) {
        if (value && code)
          throw Object.assign(new Error('hidden-proof-value'), { code });
      },
    },
    setTimer(fn) {
      tick = fn;
      return { unref() {} };
    },
    clearTimer() {},
  });
  await stop.flush();
  code = 'EPIPE';
  for (time of [20000, 30000, 40000]) {
    tick();
    await nextTurn();
  }
  code = 'EPERM';
  time = 50000;
  tick();
  await nextTurn();
  const { recentEvents } = diagnostics.snapshot();
  assert.deepEqual(
    recentEvents.map((event) => [event.stage, event.code, event.reason]),
    [
      ['proof_renew', 'EPERM', 'permission_denied'],
      ['proof_renew', 'EPIPE', 'connection'],
    ],
  );
  assert.doesNotMatch(
    JSON.stringify(recentEvents),
    /hidden-proof-value|000001/,
  );
  stop();
});

test('connection snapshots retain twenty independent records and the last failure', () => {
  const diagnostics = createConnectionDiagnostics();
  diagnostics.record('WARN', 'broker', 'attach_ipc', {
    reason: 'ipc_attach_failed',
    trace_id: 'not-a-trace-or-UUID',
  });
  for (let i = 0; i < 25; i++)
    diagnostics.record('INFO', 'broker', 'ipc_connection', {
      state: 'connected',
      duration_ms: i,
    });
  const first = diagnostics.snapshot();
  assert.equal(first.recentEvents.length, 20);
  assert.equal(first.recentEvents[0].duration_ms, 24);
  assert.equal(first.lastFailure.stage, 'attach_ipc');
  assert.equal(first.lastFailure.trace_id, undefined);
  assert.match(first.lastFailure.correlation_id, /^[a-f0-9-]{36}$/);
  first.recentEvents[0].state = 'tampered';
  assert.equal(diagnostics.snapshot().recentEvents[0].state, 'connected');
});
