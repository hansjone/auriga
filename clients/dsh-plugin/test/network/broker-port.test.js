import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { nativeContexts } from '../host-context-fixture.js';
import { createBrokerNetworkPort } from '../../src/network/broker-port.js';

async function fixture(t, change = (body) => body) {
  const f = await nativeContexts(t),
    original = f.connection.ipc.call.bind(f.connection.ipc),
    streamId = randomUUID(),
    calls = [],
    commands = [];
  let listener;
  f.connection.ipc.call = async (message) => {
    if (!message.call) return original(message);
    f.connection.validate('ShellAuthBusinessCall', message);
    calls.push(message.call);
    return {
      requestId: message.requestId,
      operation: message.call.operation,
      output: {
        statusCode: 200,
        body:
          message.call.operation === 'network_open'
            ? change({
                streamId,
                registration: {
                  tenant: f.connection.identity.tenantId,
                  device: f.connection.identity.deviceId,
                  realm: '2',
                  node: '64',
                  systemAddress: 'aur1:2.40.0',
                  created: true,
                },
                binding: {
                  shellEpoch: message.shellEpoch,
                  revision: message.expectedRevision,
                },
              })
            : message.call.operation === 'network_send'
              ? { sequence: 0 }
              : { resultWire: Buffer.from('{}').toString('base64') },
      },
    };
  };
  f.connection.ipc.subscribeStream = async (_command, receive) => {
    listener = receive;
  };
  f.connection.ipc.streamCommand = async (command) => {
    commands.push(command);
  };
  const port = createBrokerNetworkPort({
    broker: f.broker,
    contexts: f.contexts,
  });
  t.after(() => port.close());
  return {
    ...f,
    port,
    calls,
    commands,
    streamId,
    finish(extra) {
      const { shellEpoch, revision } = f.connection.snapshot();
      listener({
        streamId,
        shellEpoch,
        revision,
        sequence: 0,
        type: 'closed',
        ...extra,
      });
    },
    emit(sequence, data) {
      const s = f.connection.snapshot();
      listener({
        streamId,
        shellEpoch: s.shellEpoch,
        revision: s.revision,
        sequence,
        type: 'data',
        data: Buffer.from(data).toString('base64'),
      });
    },
  };
}
test('network bridge opens without a native session, grants bounded credit and sends fixed wire operations', async (t) => {
  const f = await fixture(t),
    received = [];
  const connection = await f.port.open((bytes) =>
    received.push(bytes.toString()),
  );
  assert.equal(
    f.connection.contexts.size,
    0,
    'opening the device connection does not register a conversation',
  );
  assert.deepEqual(
    f.calls.map((call) => call.operation),
    ['network_open'],
  );
  f.emit(0, '{}');
  assert.deepEqual(received, ['{}']);
  await connection.send(Buffer.from('{}'));
  assert.equal(f.calls.at(-1).operation, 'network_send');
  assert.equal(
    f.calls.at(-1).input.frameWire,
    Buffer.from('{}').toString('base64'),
  );
  assert.ok(
    f.commands
      .filter((c) => c.action === 'credit')
      .every((c) => c.creditBytes <= 65536),
  );
});
test('source requests require a live native session without closing the device connection', async (t) => {
  const f = await fixture(t);
  const connection = await f.port.open(() => {});
  await assert.rejects(connection.send(Buffer.from('{}'), 'forged-session'), {
    code: 'common.forbidden',
  });
  assert.equal(f.calls.length, 1);
  await connection.send(Buffer.from('{}'), f.session.id);
  assert.equal(f.calls.at(-1).operation, 'network_send');
  assert.equal(f.connection.contexts.size, 1);
  assert.ok(f.calls.at(-1).input.executionContextId);
});
test('registration creation authority is consumed once and copies cannot alter it', async (t) => {
  const f = await fixture(t);
  const connection = await f.port.open(() => {});
  const first = connection.takeRegistration();
  assert.equal(first.created, true);
  first.created = true;
  first.node = '99';
  assert.equal(connection.takeRegistration().created, false);
  assert.equal(connection.takeRegistration().node, '64');
  await connection.close();
  assert.throws(() => connection.takeRegistration());
});
test('opening does not wait for credit response before upstream READY can be sent', async (t) => {
  const f = await fixture(t);
  const credit = Promise.withResolvers();
  f.connection.ipc.streamCommand = async (command) => {
    if (command.action === 'credit') return credit.promise;
    credit.resolve();
  };
  const connection = await f.port.open(() => {});
  await connection.send(Buffer.from('{}'));
  assert.equal(f.calls.at(-1).operation, 'network_send');
  await connection.close();
});
test('a burst of downstream frames never issues concurrent stream credit', async (t) => {
  const f = await fixture(t);
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const granted = [];
  f.connection.ipc.streamCommand = async (command) => {
    if (command.action !== 'credit') return;
    granted.push(command.creditBytes);
    if (granted.length === 1) return first.promise;
    if (granted.length === 2) second.resolve();
    else assert.fail('unexpected concurrent grant');
  };
  const frames = [];
  const connection = await f.port.open((bytes) =>
    frames.push(bytes.toString()),
  );
  f.emit(0, '{}');
  f.emit(1, '{"a":1}');
  assert.deepEqual(granted, [65536]);
  first.resolve();
  await second.promise;
  assert.deepEqual(frames, ['{}', '{"a":1}']);
  assert.deepEqual(granted, [65536, 9]);
  await connection.send(Buffer.from('{}'));
});
for (const field of ['shellEpoch', 'revision']) {
  test(`registration rejects mismatched ${field} and cancels the stream`, async (t) => {
    const f = await fixture(t, (body) => ({
      ...body,
      binding: {
        ...body.binding,
        [field]:
          field === 'revision' ? body.binding.revision + 1 : randomUUID(),
      },
    }));
    await assert.rejects(
      f.port.open(() => assert.fail('unbound stream')),
      { code: 'network.unauthorized' },
    );
    assert.ok(f.commands.some((c) => c.action === 'cancel'));
    assert.equal(
      f.commands.some((c) => c.action === 'credit'),
      false,
    );
  });
}
test('closed stream notifies every consumer and cancels despite a failing consumer', async (t) => {
  const f = await fixture(t);
  const connection = await f.port.open(() => {});
  let retired = false;
  connection.onClosed(() => {
    throw new Error('consumer closed');
  });
  connection.onClosed(() => {
    retired = true;
  });
  await connection.close();
  assert.equal(retired, true);
  assert.equal(f.commands.filter((c) => c.action === 'cancel').length, 1);
});
for (const type of ['error', 'closed', 'end']) {
  test(
    'a retired broker stream (' +
      type +
      ') does not poison pause after reconnect',
    async (t) => {
      const next = randomUUID();
      let first = true;
      const f = await fixture(t, (body) => {
        if (!first) return { ...body, streamId: next };
        first = false;
        return body;
      });
      const cancelled = [];
      f.connection.ipc.streamCommand = async (command) => {
        if (command.action !== 'cancel') return;
        cancelled.push(command.streamId);
        if (command.streamId !== next) throw new Error('common.forbidden');
      };
      const previous = await f.port.open(() => {});
      let retired = 0;
      previous.onClosed(() => retired++);
      // On renewal the shell has already removed the stream. A terminal
      // error can also skip the queued frames discarded by Streams.end.
      const code = 'common.unavailable';
      f.finish(
        type === 'error'
          ? { type, sequence: 3, code, error: { code, retryable: true } }
          : { type },
      );
      assert.equal(retired, 1);
      assert.notEqual(await f.port.open(() => {}), previous);
      await f.port.setPaused(true);
      await f.port.setPaused(true);
      assert.deepEqual(cancelled, [next]);
    },
  );
}

test('a mismatched terminal event cannot confirm a rejected cancellation', async (t) => {
  const f = await fixture(t);
  f.connection.ipc.streamCommand = async ({ action }) => {
    if (action === 'cancel') throw new Error('common.forbidden');
  };
  await f.port.open(() => {});
  f.finish({ streamId: randomUUID() });
  await assert.rejects(f.port.setPaused(true), /stop unconfirmed/);
  await assert.rejects(f.port.setPaused(true), /stop unconfirmed/);
});

test('a matching terminal reply can confirm a racing failed cancellation', async (t) => {
  const f = await fixture(t);
  f.connection.ipc.streamCommand = async ({ action }) => {
    if (action === 'cancel') throw new Error('common.forbidden');
  };
  await f.port.open(() => {});
  await assert.rejects(f.port.setPaused(true), /stop unconfirmed/);
  f.finish({});
  await f.port.setPaused(true);
});

test('network bridge rejects stream reordering and cancels before releasing any payload', async (t) => {
  const f = await fixture(t),
    received = [];
  const connection = await f.port.open((bytes) => received.push(bytes));
  f.emit(1, '{}');
  assert.equal(received.length, 0);
  assert.ok(f.commands.some((c) => c.action === 'cancel'));
  await assert.rejects(connection.send(Buffer.from('{}')), {
    code: 'network.unauthorized',
  });
});
test('network submit uses the native session context', async (t) => {
  const f = await fixture(t);
  await f.port.submit(f.session.id, Buffer.from('{}'));
  assert.equal(f.calls.at(-1).operation, 'network_submit');
  assert.equal(f.connection.contexts.size, 1);
  assert.equal(JSON.stringify(f.calls).includes('authorization'), false);
  await assert.rejects(f.port.submit(f.session.id, Buffer.alloc(65537)), {
    code: 'network.unauthorized',
  });
});

test('parallel opens for one client share a stream and each receiver', async (t) => {
  const f = await fixture(t),
    a = [],
    b = [];
  const [first, second] = await Promise.all([
    f.port.open((bytes) => a.push(bytes.toString())),
    f.port.open((bytes) => b.push(bytes.toString())),
  ]);
  assert.equal(first, second);
  assert.equal(f.calls.filter((c) => c.operation === 'network_open').length, 1);
  f.emit(0, '{}');
  assert.deepEqual(a, ['{}']);
  assert.deepEqual(b, ['{}']);
  await first.close();
  assert.equal(f.commands.filter((c) => c.action === 'cancel').length, 1);
});
test('closing while open is pending cancels the late stream and cannot revive it', async (t) => {
  const f = await fixture(t),
    entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  const call = f.connection.ipc.call;
  f.connection.ipc.call = async (message) => {
    if (message.call?.operation === 'network_open') {
      entered.resolve();
      await release.promise;
    }
    return call(message);
  };
  const pending = f.port.open(() => assert.fail('closed receiver'));
  const rejected = assert.rejects(pending, { code: 'network.unauthorized' });
  await entered.promise;
  f.port.close();
  release.resolve();
  await rejected;
  assert.ok(f.commands.some((c) => c.action === 'cancel'));
});
test('sign out closes the client connection', async (t) => {
  const f = await fixture(t);
  const connection = await f.port.open(() => assert.fail('retired source'));
  f.connection.logout();
  f.emit(0, '{}');
  await assert.rejects(connection.send(Buffer.from('{}')), {
    code: 'common.unauthenticated',
  });
  assert.equal(f.commands.filter((c) => c.action === 'cancel').length, 1);
});

for (const stage of ['session', 'authentication'])
  test('cancel before submit during ' + stage, async (t) => {
    const f = await fixture(t),
      abort = new AbortController();
    const target = stage === 'session' ? f.contexts : f.broker,
      name = stage === 'session' ? 'session' : 'call',
      original = target[name].bind(target);
    const port = createBrokerNetworkPort({
      broker:
        stage === 'session'
          ? f.broker
          : {
              ...f.broker,
              call(...args) {
                const result = original(...args);
                abort.abort();
                return result;
              },
            },
      contexts:
        stage === 'authentication'
          ? f.contexts
          : {
              ...f.contexts,
              async session(...args) {
                const result = await original(...args);
                abort.abort();
                return result;
              },
            },
    });
    t.after(() => port.close());
    await assert.rejects(
      port.submit(f.session.id, Buffer.from('{}'), abort.signal),
      { name: 'AbortError' },
    );
    assert.equal(
      f.calls.filter((c) => c.operation === 'network_submit').length,
      0,
    );
  });
