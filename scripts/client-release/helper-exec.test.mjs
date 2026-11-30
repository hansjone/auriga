import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import childProcess from 'node:child_process';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { spawnReleaseHelper } from './helper-exec.mjs';
import { readMandatoryLabels } from './windows-integrity.mjs';
import { assertPrivateKey } from './keys.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'auriga-helper-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function restore(t) {
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
}
function invoke(root, spawn, name = 'windows-integrity.ps1') {
  const options = {
    env: { AURIGA_CLIENT_EXEC_ROOT: root, marker: 'keep' },
    timeout: 1234,
    maxBuffer: 12345,
  };
  return spawnReleaseHelper(
    name,
    'powershell.exe',
    ['-NoProfile'],
    [],
    options,
    { spawn },
  );
}

test('stages exact bytes for both helpers in unique directories and preserves options', (t) => {
  const root = fixture(t),
    seen = new Set();
  for (const name of [
    'windows-integrity.ps1',
    'verify-private-path.ps1',
    'windows-integrity.ps1',
  ]) {
    invoke(
      root,
      (command, args, options) => {
        const staged = args.at(-1);
        assert.equal(command, 'powershell.exe');
        assert.deepEqual(args.slice(0, -1), ['-NoProfile', '-File']);
        assert.equal(dirname(dirname(staged)), root);
        assert.ok(!seen.has(dirname(staged)));
        seen.add(dirname(staged));
        assert.deepEqual(
          fs.readFileSync(staged),
          fs.readFileSync(new URL(`./${name}`, import.meta.url)),
        );
        assert.equal(options.env.marker, 'keep');
        assert.equal(options.timeout, 1234);
        assert.equal(options.maxBuffer, 12345);
        return { status: 0 };
      },
      name,
    );
    assert.deepEqual(fs.readdirSync(root), []);
  }
});
test('unset root keeps repository helper; unknown helpers and relative roots fail before spawn', () => {
  invoke(undefined, (_command, args) => {
    assert.equal(
      args.at(-1),
      resolve('scripts/client-release/windows-integrity.ps1'),
    );
    return { status: 0 };
  });
  assert.throws(
    () => invoke(undefined, assert.fail, '../verify-private-path.ps1'),
    /Unknown/,
  );
  assert.throws(() => invoke('relative', assert.fail), /absolute/);
});
test('failure and thrown spawn clean only own directory, never retry', (t) => {
  const root = fixture(t),
    sentinel = join(root, 'keep');
  fs.mkdirSync(sentinel);
  let calls = 0;
  assert.equal(
    invoke(root, () => {
      calls++;
      return { status: 1 };
    }).status,
    1,
  );
  assert.throws(
    () =>
      invoke(root, () => {
        calls++;
        throw new Error('refused');
      }),
    /refused/,
  );
  assert.equal(calls, 2);
  assert.deepEqual(fs.readdirSync(root), ['keep']);
});
test('rejects junction root, linked ancestor, files and missing roots without creation', (t) => {
  const base = fixture(t),
    real = join(base, 'real'),
    link = join(base, 'link');
  fs.mkdirSync(real);
  fs.mkdirSync(join(real, 'child'));
  fs.symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
  for (const root of [link, join(link, 'child')])
    assert.throws(() => invoke(root, assert.fail), /real directory/);
  const file = join(base, 'file');
  fs.writeFileSync(file, 'x');
  assert.throws(() => invoke(file, assert.fail), /real directory/);
  assert.throws(() => invoke(join(base, 'missing'), assert.fail), /ENOENT/);
});
test('existing random leaf is rejected and preserved, including a junction', (t) => {
  const root = fixture(t);
  restore(t);
  t.mock.method(crypto, 'randomUUID', () => 'collision');
  syncBuiltinESMExports();
  const leaf = join(root, 'auriga-helper-collision');
  fs.mkdirSync(leaf);
  fs.writeFileSync(join(leaf, 'keep'), 'keep');
  assert.throws(() => invoke(root, assert.fail), /EEXIST/);
  assert.equal(fs.readFileSync(join(leaf, 'keep'), 'utf8'), 'keep');
  fs.unlinkSync(join(leaf, 'keep'));
  fs.rmdirSync(leaf);
  const real = join(root, 'real');
  fs.mkdirSync(real);
  fs.symlinkSync(real, leaf, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => invoke(root, assert.fail), /EEXIST/);
  assert.ok(fs.lstatSync(leaf).isSymbolicLink());
});
test('copy SHA mismatch fails closed and cleans staged file', (t) => {
  const root = fixture(t);
  restore(t);
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (path, ...args) =>
    typeof path === 'string' && path.startsWith(root)
      ? Buffer.from('tampered')
      : read(path, ...args),
  );
  syncBuiltinESMExports();
  assert.throws(() => invoke(root, assert.fail), /SHA-256 mismatch/);
  assert.deepEqual(fs.readdirSync(root), []);
});
test('integrity wrapper stages and preserves environment and timeout', (t) => {
  const root = fixture(t);
  let calls = 0;
  assert.throws(
    () =>
      readMandatoryLabels(root, {
        env: {
          SystemRoot: 'C:\\Windows',
          AURIGA_CLIENT_EXEC_ROOT: root,
          TEMP: root,
        },
        spawn: (_command, args, options) => {
          calls++;
          assert.equal(dirname(dirname(args.at(-1))), root);
          assert.equal(options.timeout, 30000);
          assert.equal(options.env.TEMP, root);
          assert.equal(options.env.AURIGA_INTEGRITY_QUERY_PATH, root);
          return { status: 1, stderr: 'PSSecurityException' };
        },
      }),
    /unverified/,
  );
  assert.equal(calls, 1);
  assert.deepEqual(fs.readdirSync(root), []);
});
test(
  'keys wrapper stages verify only and redacts sensitive path on refusal',
  { skip: process.platform !== 'win32' },
  (t) => {
    const root = fixture(t),
      file = join(root, 'sensitive-private-name.pem');
    fs.writeFileSync(file, 'non-sensitive fixture');
    restore(t);
    const previous = process.env.AURIGA_CLIENT_EXEC_ROOT;
    process.env.AURIGA_CLIENT_EXEC_ROOT = root;
    t.after(() => {
      if (previous === undefined) delete process.env.AURIGA_CLIENT_EXEC_ROOT;
      else process.env.AURIGA_CLIENT_EXEC_ROOT = previous;
    });
    let calls = 0;
    t.mock.method(childProcess, 'spawnSync', (_command, args, options) => {
      if (!args.includes('-File')) return { status: 0 };
      calls++;
      assert.equal(dirname(dirname(args.at(-1))), root);
      assert.equal(options.env.AURIGA_RESOURCE_KEY_PATH, file);
      assert.ok(!args.includes(file));
      assert.ok(!args.includes('-Command'));
      assert.equal(options.env.PSModulePath, undefined);
      assert.equal(options.maxBuffer, 64 * 1024);
      return { status: 1, stderr: `PSSecurityException ${file}` };
    });
    syncBuiltinESMExports();
    assert.throws(
      () => assertPrivateKey(file),
      (error) => {
        assert.doesNotMatch(error.message, /sensitive-private-name/);
        assert.match(error.message, /执行策略/);
        return true;
      },
    );
    assert.equal(calls, 1);
    assert.deepEqual(fs.readdirSync(root), ['sensitive-private-name.pem']);
  },
);

test(
  'real Windows integrity helper via normal -File (explicit opt-in)',
  {
    skip:
      process.platform !== 'win32' ||
      process.env.AURIGA_HELPER_REAL_TEST !== '1',
  },
  () => {
    const root = process.env.AURIGA_CLIENT_EXEC_ROOT;
    assert.ok(root, 'explicit execution root required');
    const before = fs.readdirSync(root).sort();
    const labels = readMandatoryLabels(process.execPath);
    assert.ok(Array.isArray(labels));
    assert.deepEqual(fs.readdirSync(root).sort(), before);
  },
);
