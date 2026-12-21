import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, statSync, rmdirSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Duplex, PassThrough } from 'node:stream';
import { catalogRelay } from './cloud/catalog.mjs';
import { workerPatch } from './cloud/worker.mjs';

test('the market skill provider watches only the current member activation root', () => {
  const base = '/home/dsh/maintenance';
  const a = '/home/dsh/members/019c8000-0000-7000-8000-000000000001';
  const b = '/home/dsh/members/019c8000-0000-7000-8000-000000000002';
  const admin = workerPatch(base, 7860);
  assert.ok(admin.includes(base + '/workspace'));
  assert.equal(admin.match(/providerName: auriga-shared/g)?.length, 1);
  assert.ok(admin.includes(base + '/.dsh/auriga/skills-active/current'));
  for (const [me, other] of [
    [a, b],
    [b, a],
  ]) {
    const patch = workerPatch(me, 23456);
    assert.match(patch, /port: 23456/);
    assert.equal(patch.match(/providerName: auriga-shared/g)?.length, 1);
    assert.equal(
      patch.match(/providerName: auriga-instance-shared/g)?.length,
      1,
    );
    assert.match(patch, /includeDefaultRoots: false/);
    assert.match(patch, /watch: true/);
    assert.ok(patch.includes(me + '/.dsh/auriga/skills-active/current'));
    assert.ok(patch.includes(base + '/.dsh/auriga/skills-active/current'));
    assert.ok(!patch.includes(other));
  }
  assert.throws(() => workerPatch(a + '/../other', 7860));
});

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mr-'));
  const path = join(dir, 'market.sock');
  const socket = new PassThrough();
  const grant = {
    socket,
    active: true,
    ready: true,
    catalog: true,
    catalogStreams: new Set(),
  };
  const worker = { member: 'one', grant };
  const relay = catalogRelay(worker, path, (err) => assert.fail(err));
  await relay.listen();
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const clients = new Set();
  t.after(() => {
    relay.close();
    for (const client of clients) client.destroy();
    socket.destroy();
    rmdirSync(dir);
  });
  function open() {
    const client = connect(path);
    client.on('error', () => client.destroy());
    clients.add(client);
    return client;
  }
  async function accepted() {
    const message = once(socket, 'data');
    const client = open();
    const [row] = await message;
    const { catalog } = JSON.parse(row);
    assert.match(catalog, /^[0-9a-f]{64}$/);
    return { client, nonce: catalog };
  }
  return { worker, grant, relay, open, accepted };
}

test(
  'member market uses one fresh reverse stream per request and checks grant identity',
  { skip: process.platform !== 'linux', timeout: 5000 },
  async (t) => {
    const { worker, grant, relay, accepted } = await setup(t);
    const { client, nonce } = await accepted();
    const received = [];
    const upstream = new Duplex({
      read() {},
      write(chunk, _enc, done) {
        received.push(chunk.toString());
        done();
      },
    });
    t.after(() => upstream.destroy());
    assert.throws(() => relay.attach(nonce, { ...grant }, upstream));
    worker.grant = { ...grant };
    assert.throws(() => relay.attach(nonce, grant, upstream));
    worker.grant = grant;
    grant.ready = false;
    assert.throws(() => relay.attach(nonce, grant, upstream));
    grant.ready = true;
    relay.attach(nonce, grant, upstream);
    assert.throws(() => relay.attach(nonce, grant, upstream));
    assert.deepEqual(JSON.parse(received.shift()), { ready: true });
    client.write('GET /test HTTP/1.1\r\n\r\n');
    for (let i = 0; i < 100 && !received.length; i++)
      await new Promise((r) => setTimeout(r, 5));
    assert.equal(received.join(''), 'GET /test HTTP/1.1\r\n\r\n');
    const reply = once(client, 'data');
    upstream.push(Buffer.from('response'));
    assert.equal((await reply)[0].toString(), 'response');
    const closed = once(client, 'close');
    upstream.destroy();
    await closed;
    assert.equal(grant.catalogStreams.size, 0);
  },
);

test(
  'catalog relay rejects inactive, unready and excess clients without queuing more requests',
  { skip: process.platform !== 'linux', timeout: 5000 },
  async (t) => {
    const { grant, worker, open, accepted, relay } = await setup(t);
    for (const [obj, k, v] of [
      [grant, 'ready', false],
      [grant, 'active', false],
      [worker, 'member', null],
    ]) {
      const old = obj[k];
      obj[k] = v;
      await once(open(), 'close');
      obj[k] = old;
    }
    const requests = [];
    for (let i = 0; i < 8; i++) requests.push(await accepted());
    assert.equal(new Set(requests.map((r) => r.nonce)).size, 8);
    await once(open(), 'close');
    assert.equal(grant.catalogStreams.size, 8);
    // Client-side close can run one event-loop turn before the server's
    // close listeners release their slots. Observe both sides.
    const closing = [
      ...requests.map((r) => once(r.client, 'close')),
      ...Array.from(grant.catalogStreams, (socket) => once(socket, 'close')),
    ];
    relay.close();
    await Promise.all(closing);
    assert.equal(grant.catalogStreams.size, 0);
  },
);
