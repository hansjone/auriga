import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'auriga-local-surface-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await mkdir(join(root, 'ui'));
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ type: 'module', version: '0.2.3' }),
    );
    await writeFile(
      join(root, 'src/local-ui.js'),
      await readFile(new URL('../src/local-ui.js', import.meta.url)),
    );
    await writeFile(
      join(root, 'src/protocol.js'),
      await readFile(new URL('../src/protocol.js', import.meta.url)),
    );
    const source = 'export const packaged = true;';
    const integrity =
      'sha384-' + createHash('sha384').update(source).digest('base64');
    await writeFile(join(root, 'ui/auriga-team-panel.js'), source);
    await writeFile(
      join(root, 'ui/metadata.json'),
      JSON.stringify({ version: '2.4.6', integrity }),
    );
    const { createLocalSurfaceHandler } = await import(
      pathToFileURL(join(root, 'src/local-ui.js'))
    );
    await run({ root, source, integrity, createLocalSurfaceHandler });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
function result() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers ?? {};
    },
    end(body = '') {
      this.body = String(body);
    },
  };
}
test('local packaged routes expose only unconfigured package metadata and fixed same-origin code', async () =>
  fixture(async ({ source, integrity, createLocalSurfaceHandler }) => {
    for (const mode of ['standalone', 'connect']) {
      const handler = createLocalSurfaceHandler({
        mode,
        auth: { requestRejection() {} },
      });
      const boot = result();
      handler({ method: 'GET', url: '/auriga/bootstrap' }, boot);
      const body = JSON.parse(boot.body);
      assert.equal(boot.status, 200);
      assert.equal(body.status, 'unconfigured');
      assert.equal(body.mode, mode);
      assert.equal(body.fetchBase, null);
      assert.equal(body.pluginVersion, '0.2.3');
      assert.equal(body.localPanel.version, '2.4.6');
      assert.equal(body.localPanel.source, 'package');
      assert.equal(body.localPanel.integrity, integrity);
      assert.deepEqual(Object.keys(body).sort(), [
        'fetchBase',
        'localPanel',
        'memberResourcesAvailable',
        'mode',
        'pluginVersion',
        'protocol',
        'status',
      ]);
      assert.equal(body.memberResourcesAvailable, false);
      assert.doesNotMatch(boot.body, /platformUrl|token|key|signature/i);
      const code = result();
      handler({ method: 'GET', url: '/auriga/local-panel.js' }, code);
      assert.equal(code.body, source);
      assert.equal(code.headers['x-content-type-options'], 'nosniff');
    }
  }));
test('only compresses verified static panel bytes for clients accepting gzip', async () =>
  fixture(async ({ root, createLocalSurfaceHandler }) => {
    let denied = false;
    const read = (encoding, url = '/auriga/local-panel.js') => {
      // plugin.js builds a handler per request to keep the live identity fresh.
      const handler = createLocalSurfaceHandler({
        mode: 'connect',
        auth: { requestRejection: () => (denied ? 403 : undefined) },
      });
      const res = result();
      res.end = (body) => {
        res.body = body;
      };
      handler(
        { method: 'GET', url, headers: { 'accept-encoding': encoding } },
        res,
      );
      return res;
    };
    const file = join(root, 'ui/auriga-team-panel.js');
    for (const title of ['测试资源', '新版清单']) {
      const source = Buffer.from(
        '/* ' + title.repeat(1800) + ' */\nexport const panel = true;',
      );
      const integrity =
        'sha384-' + createHash('sha384').update(source).digest('base64');
      await writeFile(file, source);
      await writeFile(
        join(root, 'ui/metadata.json'),
        JSON.stringify({ version: '2.4.6', integrity }),
      );
      const boot = read('gzip', '/auriga/bootstrap');
      assert.equal(boot.headers['content-encoding'], undefined);
      assert.equal(JSON.parse(boot.body).localPanel.integrity, integrity);
      let compressed;
      for (const encoding of [
        'gzip, deflate, br',
        'GZip ; q=0.75',
        'br, gzip;q=1.0',
        'gzip, identity;q=0',
        'identity;q=0, *;q=0.5',
        '*;q=0, gzip',
      ]) {
        const response = read(encoding);
        assert.equal(response.status, 200);
        assert.equal(response.headers['content-encoding'], 'gzip');
        assert.equal(response.headers.vary, 'Accept-Encoding');
        assert.equal(response.headers['cache-control'], 'no-store');
        assert.equal(response.headers['x-content-type-options'], 'nosniff');
        assert.ok(response.body.length < source.length);
        assert.deepEqual(gunzipSync(response.body), source);
        compressed ??= response.body;
        assert.equal(
          response.body,
          compressed,
          'same verified bytes are reused',
        );
      }
      denied = true;
      assert.equal(read('gzip').status, 403);
      denied = false;
      for (const encoding of [
        undefined,
        'br',
        'xgzip',
        'gzip;q=0',
        'gzip; q=0.000, br',
        'gzip; q=2',
        'gzip;q=oops',
        'gzip;q=0, gzip',
        'gzip;q=0.3, identity;q=1',
        '*;q=0, identity',
        'gzip;q=0, *;q=0.5',
      ]) {
        const response = read(encoding);
        assert.equal(response.headers['content-encoding'], undefined);
        assert.equal(response.headers.vary, 'Accept-Encoding');
        assert.deepEqual(response.body, source);
      }
      await writeFile(file, 'different');
      const bad = read('gzip');
      assert.equal(bad.status, 503);
      assert.equal(bad.headers['content-encoding'], undefined);
      assert.equal(JSON.parse(bad.body).code, 'common.unavailable');
    }
  }));
test('a browser ruling out all supported panel codings gets no script', async () =>
  fixture(async ({ createLocalSurfaceHandler }) => {
    const handler = createLocalSurfaceHandler({
      mode: 'connect',
      auth: { requestRejection() {} },
    });
    for (const accept of [
      'gzip;q=0, identity;q=0',
      'br, identity;q=0',
      '*;q=0',
    ]) {
      const res = result();
      handler(
        {
          method: 'GET',
          url: '/auriga/local-panel.js',
          headers: { 'accept-encoding': accept },
        },
        res,
      );
      assert.equal(res.status, 406);
      assert.equal(res.body, '');
      assert.equal(res.headers.vary, 'Accept-Encoding');
      assert.equal(res.headers['cache-control'], 'no-store');
    }
  }));
test('bootstrap reads one fresh connection snapshot per request', async () =>
  fixture(async ({ createLocalSurfaceHandler }) => {
    let reads = 0;
    const handler = createLocalSurfaceHandler({
      mode: 'connect',
      auth: { requestRejection() {} },
      runtime: { status: () => ({ connected: ++reads === 1 }) },
    });
    for (const connected of [true, false]) {
      const res = result();
      handler({ method: 'GET', url: '/auriga/bootstrap' }, res);
      const body = JSON.parse(res.body);
      assert.equal(body.connection.connected, connected);
      assert.equal(body.status, connected ? 'connected' : 'disconnected');
    }
    assert.equal(reads, 2);
  }));
test('local routes preserve native authentication, exact paths and read-only methods', async () =>
  fixture(async ({ createLocalSurfaceHandler }) => {
    for (const status of [401, 403]) {
      const handler = createLocalSurfaceHandler({
        mode: 'standalone',
        auth: { requestRejection: () => status },
      });
      const res = result();
      handler({ method: 'GET', url: '/auriga/bootstrap' }, res);
      assert.equal(res.status, status);
      assert.equal(res.body, '');
      const panel = result();
      handler(
        {
          method: 'GET',
          url: '/auriga/local-panel.js',
          headers: { 'accept-encoding': 'gzip' },
        },
        panel,
      );
      assert.equal(panel.status, status);
      assert.equal(panel.body, '');
      assert.equal(panel.headers['content-encoding'], undefined);
    }
    const handler = createLocalSurfaceHandler({
      mode: 'standalone',
      auth: { requestRejection() {} },
    });
    for (const [url, method, status] of [
      ['/auriga/bootstrap', 'POST', 405],
      ['/auriga/local-panel.js', 'PUT', 405],
      ['/auriga/../local-panel.js', 'GET', 404],
      ['/auriga/%2e%2e/package.json', 'GET', 404],
      ['/auriga/local-panel.js/', 'GET', 404],
    ]) {
      const res = result();
      handler({ method, url }, res);
      assert.equal(res.status, status);
      assert.equal(res.body, '');
    }
  }));
test('tampered and missing package UI fail closed without private filesystem detail', async () =>
  fixture(async ({ root, createLocalSurfaceHandler }) => {
    const handler = createLocalSurfaceHandler({
      mode: 'standalone',
      auth: { requestRejection() {} },
    });
    await writeFile(join(root, 'ui/auriga-team-panel.js'), 'tampered');
    const bad = result();
    handler({ method: 'GET', url: '/auriga/bootstrap' }, bad);
    assert.equal(bad.status, 503);
    assert.equal(JSON.parse(bad.body).code, 'common.unavailable');
    assert.doesNotMatch(bad.body, /tampered|auriga-local-surface/);
    await rm(join(root, 'ui/metadata.json'));
    const missing = result();
    handler({ method: 'GET', url: '/auriga/local-panel.js' }, missing);
    assert.equal(missing.status, 503);
    assert.doesNotMatch(missing.body, /ENOENT|auriga-local-surface/);
  }));
