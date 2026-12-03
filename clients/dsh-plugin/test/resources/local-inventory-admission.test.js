import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createResourceHandler } from '../../src/resources/channel.js';

const get = async (handler, req = {}) => {
  let status, body;
  await handler(
    {
      method: 'GET',
      url: '/auriga/resources/catalog/local-inventory',
      headers: {},
      ...req,
    },
    {
      writeHead(value) {
        status = value;
      },
      end(json) {
        body = JSON.parse(json);
      },
    },
  );
  return { status, body };
};

test('local inventory without cloud login is still gated by native request admission on every read, including cache hits', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'auriga-inventory-admission-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
  });
  let reject = 403,
    scans = 0;
  const handler = createResourceHandler({
    auth: { requestRejection: () => reject },
    current: () => undefined,
    ctx: {
      pluginManager: { listBundles: async () => [] },
      skills: {
        list: async () => {
          scans++;
          return [
            {
              name: 'admitted-skill',
              source: 'user-dsh',
              path: '/fixture/private',
              content: 'fixture-content',
            },
          ];
        },
      },
    },
  });
  assert.deepEqual(await get(handler), { status: 403, body: {} });
  assert.equal(scans, 0);
  reject = undefined;
  const read = await get(handler);
  assert.equal(read.status, 200);
  assert.ok(
    read.body.localResources.some(
      (item) => item.kind === 'skill' && item.name === 'admitted-skill',
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(read.body),
    /fixture-content|fixture\/private/,
  );
  assert.deepEqual((await get(handler)).body, read.body);
  assert.equal(scans, 1, 'complete local snapshot was cached');
  assert.equal((await get(handler, { method: 'POST' })).status, 401);
  for (const path of ['packages', 'actions']) {
    const reply = await get(handler, {
      method: path === 'actions' ? 'POST' : 'GET',
      url: '/auriga/resources/catalog/' + path,
    });
    assert.equal(reply.status, 401);
  }
  reject = 401;
  assert.deepEqual(await get(handler), { status: 401, body: {} });
  assert.equal(scans, 1);
});

test('managed installation cannot expose host inventory on the desktop-only route or via the offline installations fallback', async () => {
  let runtime,
    scans = 0;
  const handler = createResourceHandler({
    managed: true,
    auth: { requestRejection: () => undefined },
    current: () => runtime,
    ctx: {
      skills: {
        list: async () => {
          scans++;
          return [];
        },
      },
    },
  });
  for (runtime of [
    undefined,
    { resourceIdentity: { instanceId: 'managed' }, resolve: () => null },
  ]) {
    for (const path of ['local-inventory', 'installations']) {
      const read = await get(handler, {
        url: '/auriga/resources/catalog/' + path,
      });
      assert.ok(
        [401, 403, 404].includes(read.status),
        path + ': ' + read.status,
      );
      assert.equal(read.body.localResources, undefined);
    }
  }
  runtime = {
    resourceIdentity: { instanceId: 'managed' },
    resolve: () => ({ memberId: 'authorized-member' }),
  };
  const read = await get(handler);
  assert.ok(
    [403, 404].includes(read.status),
    'desktop route is not a managed API',
  );
  assert.equal(scans, 0);
});
