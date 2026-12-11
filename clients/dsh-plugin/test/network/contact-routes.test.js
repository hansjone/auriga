import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createContactRoutes } from '../../src/network/durable/contact.js';

test('首联不提交问题正文，续聊复用已核验的接收会话', async () => {
  const submissions = {};
  const sent = [];
  const address = { version: 1, realm: '1', node: '4', local: '0', type: 'system' };
  const request = {
    kind: 'first_contact',
    contact_scope: 'conversation',
    to: address,
    source: { source_binding: 'binding' },
    body: { subtype: 'text', text: '实际问题' },
  };
  let differentTarget = false;
  const routes = createContactRoutes({
    ledger: { peek: () => ({ durable: { submissions } }) },
    bootId: 'boot',
    current() {},
    client: {
      frame: (type, fields) => ({ type, ...fields }),
      async request(frame) {
        assert.equal(frame.type, 'contact_route');
        assert.equal(frame.source_binding, 'binding');
        return {
          contact_id: frame.contact_id,
          thread_id: 'thread-' + frame.contact_id,
          assigned_address: { ...address, type: 'session', local: '5', node: differentTarget ? '8' : '4' },
        };
      },
    },
  });
  const send = async (control) => {
    sent.push(control);
    const id = String(sent.length);
    const result = { status: 'contact_pending', message_id: id, thread_id: 'thread-' + id };
    submissions[id] = { bindingId: 'local', request: control, result: JSON.stringify(result) };
    return result;
  };
  assert.deepEqual(await routes.resolve(request, 'local', false, undefined, send), {
    target: 'aur1:1.4.5', thread: 'thread-1',
  });
  assert.equal(sent[0].body.text, '');
  assert.equal(request.body.text, '实际问题');
  assert.equal((await routes.resolve(request, 'local', false, undefined, send)).thread, 'thread-1');
  assert.equal(sent.length, 1);
  assert.equal((await routes.resolve(request, 'local', true, undefined, send)).thread, 'thread-2');
  differentTarget = true;
  await assert.rejects(routes.resolve(request, 'local', false, undefined, send), /invalid address/);
});
