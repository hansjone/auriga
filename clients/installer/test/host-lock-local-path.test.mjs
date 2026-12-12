import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs, { mkdirSync, rmdirSync, symlinkSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { assertLocalPath } from '../runtime/host-lock.mjs';
import { assertNTFS } from '../runtime/process-tree.mjs';
import { tempBase } from './helpers.mjs';

test('assertLocalPath allows legitimate local ancestor junction/symlink redirection', (t) => {
  const base = tempBase(t);
  const realUsers = join(base, 'D-Users');
  const usersLink = join(base, 'C-Users');
  const appDir = join(realUsers, 'Alice', 'AppData', 'Local', 'AurigaDesktop');
  mkdirSync(appDir, { recursive: true });
  symlinkSync(
    realUsers,
    usersLink,
    process.platform === 'win32' ? 'junction' : 'dir',
  );

  const redirectedExisting = join(
    usersLink,
    'Alice',
    'AppData',
    'Local',
    'AurigaDesktop',
  );
  const redirectedMissing = join(
    usersLink,
    'Alice',
    'AppData',
    'Local',
    'AurigaDesktopNew',
  );
  assert.doesNotThrow(() => assertLocalPath(redirectedExisting));
  assert.doesNotThrow(() => assertLocalPath(redirectedMissing));
});

test('assertLocalPath rejects UNC network paths, relative paths, and a target that is itself a link', (t) => {
  const base = tempBase(t);
  const realTarget = join(base, 'real-app');
  const linkTarget = join(base, 'linked-app');
  mkdirSync(realTarget, { recursive: true });
  symlinkSync(
    realTarget,
    linkTarget,
    process.platform === 'win32' ? 'junction' : 'dir',
  );

  assert.throws(() => assertLocalPath('relative/path'), /local absolute path/);
  assert.throws(
    () => assertLocalPath('\\\\fileserver\\share\\auriga'),
    /local absolute path/,
  );
  assert.throws(
    () => assertLocalPath('//fileserver/share/auriga'),
    /local absolute path/,
  );
  assert.throws(() => assertLocalPath(linkTarget), /link|alias/);
});

test(
  'Windows assertNTFS allows legitimate local ancestor junction while rejecting target junction and UNC paths',
  { skip: process.platform !== 'win32' },
  (t) => {
    const base = tempBase(t);
    const realUsers = join(base, 'real-users');
    const usersJunction = join(base, 'users-junction');
    const dataHomeReal = join(realUsers, 'Alice', 'AurigaData');
    mkdirSync(dataHomeReal, { recursive: true });
    symlinkSync(realUsers, usersJunction, 'junction');

    const redirectedDataHome = join(usersJunction, 'Alice', 'AurigaData');
    assert.doesNotThrow(() => assertNTFS(redirectedDataHome));
    assert.doesNotThrow(() =>
      assertNTFS(join(usersJunction, 'Alice', 'AurigaDataFuture')),
    );

    // Target itself replaced with a junction must still be rejected.
    const linkedDataHome = join(base, 'linked-data-home');
    symlinkSync(dataHomeReal, linkedDataHome, 'junction');
    assert.throws(() => assertNTFS(linkedDataHome), /link|reparse/i);

    // UNC network share must be rejected.
    assert.throws(
      () => assertNTFS('\\\\fileserver\\share\\AurigaData'),
      /local absolute path/,
    );
  },
);

for (const name of ['alias', 'alias [b]']) {
  test(
    'Windows alias probe rechecks an absent lock and rejects replacements: ' +
      name,
    { skip: process.platform !== 'win32' },
    (t) => {
      const base = tempBase(t);
      const real = join(base, 'locks');
      const alias = join(base, name);
      mkdirSync(real);
      symlinkSync(real, alias, 'junction');
      const path = join(alias, 'worker.lock');
      mkdirSync(path);
      assert.doesNotThrow(() => assertLocalPath(path));
      // Force the PowerShell fallback even when the native helper is bundled.
      const exists = fs.existsSync;
      const helper = t.mock.method(fs, 'existsSync', (file) =>
        String(file).endsWith('auriga-win-helper.exe') ? false : exists(file),
      );
      const exec = childProcess.execFileSync;
      let mode = 'release';
      const probe = t.mock.method(
        childProcess,
        'execFileSync',
        (cmd, args, options) => {
          if (options?.env?.AURIGA_GUARDIAN_PATH !== path)
            return exec(cmd, args, options);
          if (mode === 'denied') throw new Error('access denied');
          rmdirSync(path);
          const result = exec(cmd, args, options);
          if (mode === 'replace') mkdirSync(path);
          return result;
        },
      );
      syncBuiltinESMExports();
      try {
        assert.doesNotThrow(() => assertLocalPath(path));
        assert.equal(exists(path), false);
        mkdirSync(path);
        mode = 'replace';
        assert.throws(() => assertLocalPath(path), /path changed/);
        mode = 'denied';
        assert.throws(() => assertLocalPath(path), /access denied/);
      } finally {
        probe.mock.restore();
        helper.mock.restore();
        syncBuiltinESMExports();
      }
    },
  );
}
