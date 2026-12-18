import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { spawnSync } from 'node:child_process';
import { prepareHome } from '../../deploy/compose/real-dsh/cloud/launch.mjs';
import {
  checkLogin,
  clearStaleSocket,
} from '../../deploy/compose/real-dsh/cloud/readiness.mjs';

function client(t) {
  const root = mkdtempSync(join(tmpdir(), 'auriga-client-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'maintenance');
  const profile = join(home, '.dsh', 'profiles', 'web');
  const manifest = join(profile, 'package.json');
  const installation = join(root, 'image-plugin');
  const link = join(profile, 'node_modules', 'auriga-dsh');
  const read = () => JSON.parse(readFileSync(manifest, 'utf8'));
  const start = () =>
    prepareHome(home, installation, {
      initProfile(dir, bundles) {
        assert.equal(dir, profile);
        if (!existsSync(manifest))
          writeFileSync(
            manifest,
            JSON.stringify({
              private: true,
              dependencies: {},
              dsh: { profile: { bundles } },
            }),
          );
      },
    });
  return { root, home, manifest, installation, link, read, start };
}

const unix = { skip: process.platform === 'win32' };
test('an independent client has to serve the native page after login', async () => {
  const launch = 'http://127.0.0.1:7860/?token=fixture';
  const headers = { 'set-cookie': 'dsh-auth-client=fixture; Path=/; HttpOnly' };
  const success = () => new Response(null, { status: 303, headers });
  const requests = [];
  await checkLogin(launch, async (url, options) => {
    requests.push(String(url));
    assert.equal(options.redirect, 'manual');
    if (String(url) === launch) return success();
    assert.equal(options.headers.cookie, 'dsh-auth-client=fixture');
    return new Response(
      '<html><script type="module">__DSH_BOOT__</script></html>',
      {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      },
    );
  });
  assert.deepEqual(requests, [launch, 'http://127.0.0.1:7860/']);
  for (const invalid of [
    launch.replace('127.0.0.1', 'example.invalid'),
    launch.replace('7860', '8000'),
    launch.replace('?', 'custom?'),
    launch.split('?')[0],
  ]) {
    await assert.rejects(
      checkLogin(invalid, assert.fail),
      /Invalid native login/,
    );
  }
  await assert.rejects(
    checkLogin(launch, async () => new Response(null, { status: 303 })),
    /login failed/,
  );
  for (const content of [
    null,
    '',
    '<html>login</html>',
    '<html>platform</html>',
    '<html>__DSH_BOOT__</html>',
    '<html><script type="module"></script></html>',
    '<html><script type="module">__DSH_BOOT__</script></html>' +
      'x'.repeat(2 ** 20),
  ]) {
    await assert.rejects(
      checkLogin(launch, async (url) =>
        String(url) === launch
          ? success()
          : new Response(content, { headers: { 'content-type': 'text/html' } }),
      ),
      /unavailable/,
    );
  }
  await assert.rejects(
    checkLogin(launch, async (url) =>
      String(url) === launch
        ? success()
        : new Response('error', { status: 503 }),
    ),
    /unavailable/,
  );
});

test('startup removes only a stale private socket', unix, async (t) => {
  const { root } = client(t);
  const path = join(root, 'entry.sock');
  await clearStaleSocket(path);
  writeFileSync(path, 'keep');
  await assert.rejects(clearStaleSocket(path), /Invalid entry path/);
  assert.equal(readFileSync(path, 'utf8'), 'keep');
  rmSync(path);
  const server = createServer((s) => s.end());
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(path, resolve),
  );
  try {
    await assert.rejects(clearStaleSocket(path), /busy/);
    assert(lstatSync(path).isSocket());
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  const child = spawnSync(process.execPath, [
    '-e',
    "require('node:net').createServer().listen(process.argv[1],()=>process.exit(0))",
    path,
  ]);
  assert.equal(child.status, 0);
  assert(lstatSync(path).isSocket());
  await clearStaleSocket(path);
  assert.equal(existsSync(path), false);
});
test(
  'independent Linux home preserves personal bundles, settings and workspace files',
  unix,
  (t) => {
    const { start, home, read, manifest, link, installation } = client(t);
    const { dsh, workspace } = start();
    assert.equal(dsh, join(home, '.dsh'));
    assert.equal(readlinkSync(link), installation);
    const pkg = read();
    assert.deepEqual(pkg.dsh.profile.bundles, [
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-web-app',
      'auriga-dsh',
    ]);
    assert.equal(pkg.dependencies['auriga-dsh'], 'link:' + installation);
    pkg.dsh.profile.bundles.push('personal');
    pkg.dependencies.personal = '1.2.3';
    const raw = JSON.stringify(pkg);
    writeFileSync(manifest, raw);
    const data = join(workspace, 'project.txt');
    writeFileSync(data, 'draft');
    const patch = join(dsh, 'profiles', 'web', 'cordis.patch.yml');
    writeFileSync(patch, '[]');
    rmSync(link);
    start();
    start();
    assert.equal(readlinkSync(link), installation);
    assert.equal(readFileSync(manifest, 'utf8'), raw);
    assert.equal(readFileSync(patch, 'utf8'), '[]');
    assert.equal(readFileSync(data, 'utf8'), 'draft');
  },
);

test(
  'cloud activation rejects redirected data, corrupted profiles and substituted bundles',
  unix,
  (t) => {
    const { start, home, root, manifest, link } = client(t);
    symlinkSync(root, home, 'dir');
    assert.throws(start, /Invalid client directory/);
    rmSync(home);
    start();
    rmSync(link);
    symlinkSync(root, link, 'dir');
    assert.throws(start, /Conflicting Auriga/);
    assert.equal(readlinkSync(link), root);
    writeFileSync(manifest, '{}');
    assert.throws(start, /Not a DSH web profile/);
    assert.equal(readFileSync(manifest, 'utf8'), '{}');
    rmSync(manifest);
    const outside = join(root, 'outside');
    writeFileSync(outside, 'untouched');
    symlinkSync(outside, manifest);
    assert.throws(start, /Invalid client profile/);
    assert(lstatSync(manifest).isSymbolicLink());
    assert.equal(readFileSync(outside, 'utf8'), 'untouched');
  },
);
