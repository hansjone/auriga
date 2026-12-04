import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync } from 'node:fs';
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
