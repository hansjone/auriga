/* global AbortSignal */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createContactRoutes } from '../../src/network/durable/contact.js';
import { MailboxError } from '../../src/network/durable/client.js';
import { createDurableOutbox } from '../../src/network/durable/outbox.js';

test('首联不提交问题正文，续聊复用已核验的接收会话', async () => {
  const submissions = {};
  const sent = [];
  const now = Date.parse('2026-12-11T08:00:00.500Z');
  const address = {
    version: 1,
    realm: '1',
    node: '4',
    local: '0',
    type: 'system',
  };
  const request = {
    kind: 'first_contact',
    contact_scope: 'conversation',
    to: address,
    source: { source_binding: 'binding' },
    idempotency: { producer_epoch: '1', key: 'original' },
    body: { subtype: 'text', text: '实际问题' },
  };
  submissions.expired = {
    bindingId: 'local',
    request: {
      ...request,
      idempotency: { producer_epoch: '1', key: 'no-commit' },
      body: { subtype: 'text', text: '' },
      ttl: 30,
      response_deadline: '2026-12-11T07:59:59Z',
    },
    expiresAt: 1,
    result: null,
  };
  let differentTarget = false;
  let originalPending = true;
  let deniedContact;
  const routes = createContactRoutes({
    ledger: { peek: () => ({ durable: { submissions } }) },
    bootId: 'boot',
    current() {},
    now: () => now,
    client: {
      frame: (type, fields) => ({ type, ...fields }),
      async request(frame) {
        assert.equal(frame.type, 'contact_route');
        assert.equal(frame.source_binding, 'binding');
        if (frame.producer_key === 'no-commit') {
          assert.equal(frame.response_deadline, '2026-12-11T07:59:59Z');
          throw new MailboxError(
            {
              code: originalPending
                ? 'network.conflict'
                : 'network.contact_denied',
            },
            1,
          );
        }
        if (frame.producer_key === 'lost-response')
          return {
            contact_id: 'committed-contact',
            thread_id: 'committed-thread',
            assigned_address: { ...address, type: 'session', local: '6' },
          };
        if (frame.contact_id === deniedContact)
          throw new MailboxError({ code: 'network.contact_denied' }, 1);
        return {
          contact_id: frame.contact_id,
          thread_id: 'thread-' + frame.contact_id,
          assigned_address: {
            ...address,
            type: 'session',
            local: '5',
            node: differentTarget ? '8' : '4',
          },
        };
      },
    },
  });
  const send = async (control) => {
    sent.push(control);
    const id = String(sent.length);
    const result = {
      status: 'contact_pending',
      message_id: id,
      thread_id: 'thread-' + id,
    };
    submissions['control-' + id] = {
      bindingId: 'local',
      request: control,
      result: JSON.stringify(result),
    };
    return result;
  };
  await assert.rejects(
    routes.resolve(request, 'local', false, undefined, send),
    {
      code: 'network.conflict',
    },
  );
  assert.equal(sent.length, 0);
  originalPending = false;
  assert.deepEqual(
    await routes.resolve(request, 'local', false, undefined, send),
    {
      target: 'aur1:1.4.5',
      thread: 'thread-1',
    },
  );
  assert.equal(sent[0].body.text, '');
  assert.equal(sent[0].response_deadline, '2026-12-11T08:00:30Z');
  assert.notEqual(sent[0], submissions.expired.request);
  assert.equal(request.body.text, '实际问题');
  assert.equal(
    (await routes.resolve(request, 'local', false, undefined, send)).thread,
    'thread-1',
  );
  assert.equal(sent.length, 1);
  assert.equal(
    (await routes.resolve(request, 'local', true, undefined, send)).thread,
    'thread-2',
  );
  deniedContact = '2';
  assert.equal(
    (await routes.resolve(request, 'local', false, undefined, send)).thread,
    'thread-3',
  );
  assert.equal(sent.length, 3);
  differentTarget = true;
  await assert.rejects(
    routes.resolve(request, 'local', false, undefined, send),
    /invalid address/,
  );
  assert.equal(sent.length, 3);
  submissions.recovered = {
    ...submissions.expired,
    request: {
      ...submissions.expired.request,
      idempotency: { producer_epoch: '1', key: 'lost-response' },
    },
  };
  assert.deepEqual(
    await routes.resolve(request, 'local', false, undefined, send),
    {
      target: 'aur1:1.4.6',
      thread: 'committed-thread',
    },
  );
  assert.equal(sent.length, 3);
});

test('重连不会重放正文尚未提交的首联控制帧', async () => {
  let submissions = 0;
  const outbox = createDurableOutbox({
    async submit() {
      submissions++;
      throw new Error('unexpected submission');
    },
    assertCurrent() {},
    ledger: {
      assertAvailable() {},
      peek: () => ({
        bindings: {},
        durable: {
          producerEpoch: '1',
          submissions: {
            '["binding","1","contact"]': {
              request: {
                kind: 'first_contact',
                source: { source_binding: 'binding' },
                idempotency: { producer_epoch: '1', key: 'contact' },
              },
              bindingId: 'local',
              expiresAt: Date.now() + 30000,
              result: null,
            },
          },
        },
      }),
    },
  });
  await outbox.recover();
  assert.equal(submissions, 0);
});

test('首联等待超时会明确返回正文未提交且可重试', async (t) => {
  t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort());
  const routes = createContactRoutes({
    ledger: { peek: () => ({ durable: { submissions: {} } }) },
    client: {
      frame: (type, fields) => ({ type, ...fields }),
      async request(_frame, _expected, signal) {
        signal.throwIfAborted();
        assert.fail('route deadline was ignored');
      },
    },
    bootId: 'boot',
    current() {},
  });
  const sent = [];
  await assert.rejects(
    routes.resolve(
      {
        kind: 'first_contact',
        to: { realm: '1', node: '4', local: '0', type: 'system' },
        body: { subtype: 'text', text: '不后台补发的正文' },
        source: { source_binding: 'binding' },
      },
      'local',
      false,
      undefined,
      async (control) => {
        sent.push(control);
        return {
          status: 'contact_pending',
          message_id: 'contact-1',
          thread_id: 'thread-1',
        };
      },
    ),
    { code: 'network.contact_pending', retryable: true },
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.text, '');
});
