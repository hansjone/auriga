import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture, login, OWNER } from './fixtures.mjs';
import { BusinessProxy } from '../business.mjs';
import { valid } from '../schema.mjs';

test('network mailbox fixed operations bind route, parameters, request origin and receipts', async (t) => {
  const f = fixture();
  await login(f);
  const { broker } = f;
  let body;
  const seen = [];
  const proxy = new BusinessProxy(broker, async (url, init) => {
    seen.push({
      url: new URL(url),
      method: init.method,
      body: init.body && JSON.parse(init.body),
    });
    return Response.json(body);
  });
  t.after(async () => {
    proxy.close();
    await broker.close();
  });
  const envelope = (operation, input) => ({
    protocolVersion: 1,
    requestId: randomUUID(),
    shellEpoch: broker.epoch,
    expectedRevision: broker.revision,
    expiresAt: new Date(Date.now() + 25000).toISOString(),
    call: { operation, input },
  });
  const call = async (operation, input, result) => {
    body = result;
    const command = envelope(operation, input);
    assert.ok(valid('ShellAuthBusinessCall', command));
    const response = await proxy.call(command, OWNER);
    assert.deepEqual(response.output?.body, result);
    return seen.at(-1);
  };
  const id = randomUUID(),
    recipientId = randomUUID(),
    createdAt = new Date().toISOString();
  const summary = {
    id,
    senderId: f.identity.memberId,
    recipientId,
    senderName: 'Alex',
    recipientName: 'Drew',
    subject: '你好',
    createdAt,
    viaAgent: false,
    autoReply: false,
  };
  const contacts = await call(
    'listMailContacts',
    { query: '甲 & 乙', limit: 20, cursor: 'abc' },
    { items: [{ memberId: recipientId, displayName: 'Drew' }] },
  );
  assert.equal(contacts.url.pathname, '/api/collab/v2/network/mail/contacts');
  assert.equal(contacts.url.searchParams.get('query'), '甲 & 乙');
  assert.equal(contacts.url.searchParams.get('limit'), '20');
  const page = await call('listMail', { folder: 'sent' }, { items: [summary] });
  assert.equal(page.url.pathname, '/api/collab/v2/network/mail');
  assert.equal(page.url.searchParams.get('folder'), 'sent');
  const read = await call(
    'readMail',
    { body: { id, markRead: false } },
    { ...summary, text: '你好' },
  );
  assert.equal(read.url.pathname, '/api/collab/v2/network/mail/read');
  assert.deepEqual(read.body, { id, markRead: false });
  const draft = {
    requestId: randomUUID(),
    recipientId,
    subject: 'Hi',
    text: 'How are you?',
  };
  const sent = await call('sendMail', { body: draft }, { id, createdAt });
  assert.equal(sent.url.pathname, page.url.pathname);
  assert.deepEqual(sent.body, draft);
  assert.equal(sent.method, 'POST');
  assert.ok(
    valid(
      'ShellAuthBusinessCall',
      envelope('sendMail', {
        body: { ...draft, replyTo: id, viaAgent: true, autoReply: true },
      }),
    ),
  );
  for (const patch of [
    { senderId: id },
    { subject: '   ' },
    { text: '文'.repeat(8001) },
    { autoReply: true },
    { autoReply: true, viaAgent: true },
    { autoReply: true, viaAgent: false, replyTo: id },
  ])
    assert.equal(
      valid(
        'ShellAuthBusinessCall',
        envelope('sendMail', { body: { ...draft, ...patch } }),
      ),
      false,
    );
});
