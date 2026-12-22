import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { modelRelay, ensureModel } from './cloud/model.mjs';

test('cloud default is below user selection and only the product provider is rebound', async () => {
  const patch = readFileSync(
    new URL('./cloud/model-default/cordis.patch.yml', import.meta.url),
    'utf8',
  );
  assert.match(
    patch,
    /agent-default-model\s+config:\s+provider: auriga\s+model: auriga/,
  );
  for (const prior of [
    undefined,
    {
      displayName: 'Team',
      models: [{ id: 'custom' }],
      baseURL: 'https://example.com',
    },
  ]) {
    const value = { providers: { personal: { api: 'own' }, auriga: prior } };
    let attempts = 0;
    await ensureModel(
      {
        describe: () => [{ ns: 'llm-pi-ai', revision: attempts, value }],
        mutate(ns, ops, rev) {
          assert.equal(ns, 'llm-pi-ai');
          assert.equal(rev, attempts);
          if (!attempts++)
            throw Object.assign(new Error(), { name: 'SettingsConflictError' });
          assert.equal(ops.length, 1);
          assert.deepEqual(ops[0].path, ['providers', 'auriga']);
          value.providers.auriga = ops[0].value;
        },
      },
      12345,
    );
    assert.deepEqual(value.providers.personal, { api: 'own' });
    assert.equal(
      value.providers.auriga.baseURL,
      'http://127.0.0.1:12345/ai/v1',
    );
    assert.deepEqual(value.providers.auriga.models, [
      { id: 'auriga' },
      ...(prior?.models ?? []),
    ]);
    assert.equal(value.providers.auriga.apiKeyEnv, 'AURIGA_CLOUD_MODEL_KEY');
  }
});

test('model relay isolates workers, strips credentials and streams without buffering', async (t) => {
  const id = randomUUID();
  const path =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\' + id
      : join(tmpdir(), id + '.sock');
  const done = Promise.withResolvers();
  let calls = 0;
  const backend = createServer(async (req, res) => {
    calls++;
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers['x-another'], undefined);
    if (req.url === '/ai/v1/models') return res.end('{"data":[]}');
    assert.equal(req.url, '/ai/v1/chat/completions');
    let body = '';
    for await (const part of req) body += part;
    assert.equal(body, '{}');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: first\n\n');
    await done.promise;
    res.end('data: [DONE]\n\n');
  });
  backend.listen(path);
  await once(backend, 'listening');
  const a = await modelRelay(path),
    b = await modelRelay(path);
  t.after(() => {
    done.resolve();
    a.close();
    b.close();
    backend.close();
    backend.closeAllConnections();
  });
  const get = (uri, token = a.key, method = 'GET') =>
    fetch('http://127.0.0.1:' + a.port + uri, {
      method,
      headers: {
        authorization: 'Bearer ' + token,
        'x-another': 'blocked',
        'content-type': 'application/json',
      },
      body: method === 'POST' ? '{}' : undefined,
      signal: AbortSignal.timeout(5000),
    });
  assert.equal((await get('/ai/v1/models', b.key)).status, 403);
  assert.equal((await get('/ai/v1/models?x=1')).status, 404);
  assert.equal((await get('/ai/v1/models', a.key, 'POST')).status, 404);
  assert.equal((await get('/api/iam/v1/me')).status, 404);
  assert.equal(calls, 0);
  assert.equal((await get('/ai/v1/models')).status, 200);
  const res = await get('/ai/v1/chat/completions', a.key, 'POST');
  const reader = res.body.getReader();
  assert.equal(
    new TextDecoder().decode((await reader.read()).value),
    'data: first\n\n',
  );
  done.resolve();
  assert.equal(
    new TextDecoder().decode((await reader.read()).value),
    'data: [DONE]\n\n',
  );
  assert.equal(calls, 2);
});
