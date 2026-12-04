import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { renameWithRetry } from '../runtime/core.mjs';
import {
  copyProfileSnapshotTree,
  PROFILE_SNAPSHOT_MANIFEST,
} from '../runtime/profile-snapshot-tree.mjs';
import {
  formatProfileBackupDiagnostic,
  getProfileBackupDiagnostic,
  restoreProfileBackup,
  snapshotProfileBackup,
} from '../runtime/profile-backup.mjs';

const stages = [
  'prepare_directory',
  'write_owner_marker',
  'remove_partial',
  'copy_profile',
  'write_complete_marker',
  'remove_final',
  'publish_snapshot',
];
const options = {
  profile: join(tmpdir(), 'private-user', 'profile'),
  base: join(tmpdir(), 'private-user', 'backups'),
  label: 'v1',
};
const secret =
  'Bearer SECRET_PASSWORD=https://user:password@example.test?token=hidden';

for (const [failedIndex, stage] of stages.entries()) {
  test(`fails closed without retry at ${stage}`, () => {
    const calls = [];
    const ops = Object.fromEntries(
      ['mkdir', 'write', 'rm', 'cp', 'rename'].map((op) => [
        op,
        (...args) => {
          calls.push([op, ...args]);
          if (calls.length === failedIndex + 1) {
            const error = new Error(secret);
            Object.assign(error, {
              code: 'EIO',
              syscall: op === 'cp' ? 'symlink' : op,
              path: join(
                options.base,
                'v1.partial/profile/node_modules/@local',
              ),
              dest: join(
                options.base,
                'v1.partial/profile/node_modules/@local/tool',
              ),
              env: { PASSWORD: secret },
              details: secret,
            });
            error.stack = `Error: ${secret}\n    at leaked (${secret}:1:2)`;
            throw error;
          }
        },
      ]),
    );
    let caught;
    assert.throws(
      () => snapshotProfileBackup(options, ops),
      (error) => {
        caught = error;
        assert.equal(error.code, 'desktop.profile_backup_failed');
        assert.match(error.message, new RegExp(`profile_backup\\.${stage}`));
        const d = getProfileBackupDiagnostic(error);
        assert.equal(d, error.profileBackupDiagnostic);
        assert.equal(d.stage, stage);
        assert.equal(d.code, 'EIO');
        assert.equal(
          d.syscall,
          failedIndex === 3 ? 'symlink' : calls.at(-1)[0],
        );
        assert.equal(
          d.path,
          '<backups>/v1.partial/profile/node_modules/@local',
        );
        assert.equal(
          d.dest,
          '<backups>/v1.partial/profile/node_modules/@local/tool',
        );
        assert.match(d.stack, /^ {4}at profileBackup\./);
        assert.equal(error.cause, undefined);
        assert.ok(Object.isFrozen(d));
        for (const output of [
          error.message,
          error.stack,
          JSON.stringify(error),
          formatProfileBackupDiagnostic(error),
        ]) {
          assert.ok(!output.includes(secret));
          assert.ok(!output.includes('private-user'));
        }
        return true;
      },
    );
    assert.equal(calls.length, failedIndex + 1);
    if (failedIndex >= 3) {
      const [op, from, to, opts] = calls[3];
      assert.deepEqual(
        [op, from, to],
        ['cp', options.profile, join(options.base, 'v1.partial', 'profile')],
      );
      assert.deepEqual(
        opts,
        process.platform === 'win32'
          ? {}
          : { recursive: true, verbatimSymlinks: true },
      );
    }
    assert.equal(
      getProfileBackupDiagnostic({
        profileBackupDiagnostic: caught.profileBackupDiagnostic,
      }),
      null,
    );
  });
}

test('arbitrary thrown values, getters, fields and forged diagnostics do not leak', () => {
  const hostile = {};
  for (const key of ['message', 'stack', 'code', 'syscall', 'path', 'dest'])
    Object.defineProperty(hostile, key, {
      get() {
        throw new Error(secret);
      },
    });
  for (const original of [
    secret,
    null,
    hostile,
    new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw secret;
        },
      },
    ),
    Object.assign(new Error(secret), {
      code: secret,
      syscall: secret,
      path: `${options.profile}\n${secret}`,
      dest: 'https://user:password@example.test',
    }),
  ]) {
    assert.throws(
      () =>
        snapshotProfileBackup(options, {
          mkdir() {
            throw original;
          },
        }),
      (error) => {
        const d = getProfileBackupDiagnostic(error);
        assert.equal(d.code, 'UNKNOWN');
        assert.equal(d.syscall, 'mkdir');
        assert.equal(d.path, '<backups>');
        assert.equal(d.dest, null);
        assert.ok(!formatProfileBackupDiagnostic(error).includes(secret));
        return true;
      },
    );
  }
  assert.equal(
    formatProfileBackupDiagnostic({
      profileBackupDiagnostic: { password: secret },
    }),
    null,
  );
  assert.equal(formatProfileBackupDiagnostic(null), null);
});

test('SystemError info and Node fs stack locations survive without arbitrary text', () => {
  const original = Object.assign(new Error(secret), {
    code: 'ERR_SYSTEM_ERROR',
    info: {
      code: 'EIO',
      syscall: 'symlink',
      path: join(options.profile, 'node_modules/@local'),
      dest: join(options.base, 'v1.partial/profile/node_modules/@local'),
      message: secret,
    },
  });
  Object.defineProperty(original, 'stack', {
    value: `Error: ${secret}\n    at ${secret} (node:fs:123:45)\n    at onLink (node:internal/fs/cp/cp-sync:88:9)\n    at SECRET (C:/secret.js:1:2)\n    at node:fs:234:56`,
  });
  assert.throws(
    () =>
      snapshotProfileBackup(options, {
        mkdir() {
          throw original;
        },
      }),
    (error) => {
      const d = getProfileBackupDiagnostic(error);
      assert.equal(d.code, 'EIO');
      assert.equal(d.syscall, 'symlink');
      assert.equal(d.path, '<profile>/node_modules/@local');
      assert.equal(d.dest, '<backups>/v1.partial/profile/node_modules/@local');
      assert.match(d.stack, /at node:fs:123:45/);
      assert.match(d.stack, /at node:internal\/fs\/cp\/cp-sync:88:9/);
      assert.match(d.stack, /at node:fs:234:56/);
      assert.ok(!formatProfileBackupDiagnostic(error).includes('SECRET'));
      return true;
    },
  );
});

test(
  'Windows extended-length error path retains failing child',
  { skip: process.platform !== 'win32' },
  () => {
    assert.throws(
      () =>
        snapshotProfileBackup(options, {
          mkdir() {
            throw Object.assign(new Error('denied'), {
              code: 'EIO',
              syscall: 'scandir',
              path:
                '\\\\?\\' +
                join(
                  options.base,
                  'v1.partial',
                  'profile',
                  'node_modules',
                  '@local',
                ),
            });
          },
        }),
      (error) => {
        assert.equal(
          getProfileBackupDiagnostic(error).path,
          '<backups>/v1.partial/profile/node_modules/@local',
        );
        return true;
      },
    );
  },
);

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'auriga-backup-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const profile = join(root, 'profile');
  const base = join(root, 'backups');
  mkdirSync(profile);
  writeFileSync(join(profile, 'config.json'), secret);
  return { profile, base, label: 'v1' };
}

test('real snapshot preserves two valid pnpm directory links and all profile content', (t) => {
  const input = fixture(t);
  mkdirSync(join(input.profile, '空目录'));
  writeFileSync(join(input.profile, '.hidden'), 'keep hidden');
  writeFileSync(join(input.profile, '配置.json'), 'keep unicode');
  const modules = join(input.profile, 'node_modules');
  mkdirSync(join(modules, '@local'), { recursive: true });
  for (const name of ['alpha', 'beta']) {
    const target = join(modules, '.pnpm', name, 'node_modules', name);
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'index.js'), `export default '${name}';`);
    const link = join(modules, '@local', name);
    try {
      symlinkSync(`../.pnpm/${name}/node_modules/${name}`, link, 'dir');
    } catch (error) {
      if (
        process.platform === 'win32' &&
        ['EPERM', 'EACCES'].includes(error.code)
      ) {
        t.skip(
          'Windows directory symlink privilege unavailable; no junction substitution',
        );
        return;
      }
      throw error;
    }
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.equal(existsSync(join(link, 'index.js')), true);
  }
  snapshotProfileBackup(input, { rename: renameWithRetry });
  const final = join(input.base, input.label);
  assert.equal(readFileSync(join(final, '.complete'), 'utf8'), input.label);
  assert.equal(
    readFileSync(join(input.base, '.auriga-desktop'), 'utf8'),
    'Auriga Desktop backups\n',
  );
  assert.equal(
    readFileSync(join(final, 'profile/config.json'), 'utf8'),
    secret,
  );
  assert.equal(existsSync(`${final}.partial`), false);
  assert.equal(lstatSync(join(final, 'profile/空目录')).isDirectory(), true);
  assert.equal(
    readFileSync(join(final, 'profile/.hidden'), 'utf8'),
    'keep hidden',
  );
  assert.equal(
    readFileSync(join(final, 'profile/配置.json'), 'utf8'),
    'keep unicode',
  );
  if (process.platform === 'win32') {
    assert.equal(existsSync(join(final, PROFILE_SNAPSHOT_MANIFEST)), true);
    for (const name of ['alpha', 'beta'])
      assert.equal(
        existsSync(join(final, 'profile/node_modules/@local', name)),
        false,
      );
    // The published snapshot must survive destruction of the source tree.
    rmSync(input.profile, { recursive: true });
    const restored = join(input.base, 'restored-profile');
    restoreProfileBackup(final, restored);
    for (const name of ['alpha', 'beta']) {
      const link = join(restored, 'node_modules/@local', name);
      assert.equal(lstatSync(link).isSymbolicLink(), true);
      assert.equal(
        readFileSync(join(link, 'index.js'), 'utf8'),
        `export default '${name}';`,
      );
      assert.ok(readlinkSync(link).includes('restored-profile'));
      assert.ok(!readlinkSync(link).includes('.partial'));
    }
  } else {
    for (const name of ['alpha', 'beta']) {
      const from = join(modules, '@local', name);
      const to = join(final, 'profile/node_modules/@local', name);
      assert.equal(lstatSync(to).isSymbolicLink(), true);
      assert.equal(readlinkSync(to), readlinkSync(from));
      assert.equal(
        readFileSync(join(to, 'index.js'), 'utf8'),
        `export default '${name}';`,
      );
    }
  }
});

for (const syscall of ['opendir', 'readdir']) {
  test(`directory operation ${syscall} is preserved in diagnostics`, (t) => {
    const input = fixture(t);
    assert.throws(
      () =>
        snapshotProfileBackup(input, {
          cp() {
            throw Object.assign(new Error(secret), {
              code: 'EACCES',
              syscall,
              path: input.profile,
            });
          },
        }),
      (error) => {
        assert.equal(getProfileBackupDiagnostic(error).syscall, syscall);
        return true;
      },
    );
  });
}

test(
  'link manifest write failure cannot publish a completed Windows snapshot',
  {
    skip: process.platform !== 'win32',
  },
  (t) => {
    const input = fixture(t);
    snapshotProfileBackup(input, { rename: renameWithRetry });
    writeFileSync(join(input.profile, 'config.json'), 'changed');
    assert.throws(
      () =>
        snapshotProfileBackup(input, {
          cp(from, to) {
            mkdirSync(join(input.base, `${input.label}.partial`));
            copyProfileSnapshotTree(from, to, {
              fs: {
                writeFileSync(path, ...args) {
                  if (String(path).endsWith(PROFILE_SNAPSHOT_MANIFEST))
                    throw Object.assign(new Error('denied'), {
                      code: 'EACCES',
                      syscall: 'write',
                      path,
                    });
                  return writeFileSync(path, ...args);
                },
              },
            });
          },
        }),
      (error) => {
        assert.equal(getProfileBackupDiagnostic(error).code, 'EACCES');
        assert.equal(getProfileBackupDiagnostic(error).stage, 'copy_profile');
        return true;
      },
    );
    assert.equal(
      readFileSync(
        join(input.base, input.label, 'profile/config.json'),
        'utf8',
      ),
      secret,
    );
    assert.equal(
      existsSync(join(input.base, `${input.label}.partial`, '.complete')),
      false,
    );
  },
);

test(
  'published restore refuses partial and invalid completion markers before writing',
  {
    skip: process.platform !== 'win32',
  },
  (t) => {
    const input = fixture(t);
    const partial = join(input.base, `${input.label}.partial`);
    mkdirSync(partial, { recursive: true });
    copyProfileSnapshotTree(input.profile, join(partial, 'profile'));
    const destination = join(input.base, 'restore');
    assert.throws(() => restoreProfileBackup(partial, destination));
    writeFileSync(join(partial, '.complete'), `${input.label}.partial`);
    assert.throws(() => restoreProfileBackup(partial, destination), {
      code: 'ERR_PROFILE_SNAPSHOT_TREE',
    });
    assert.equal(existsSync(destination), false);
    snapshotProfileBackup(input, { rename: renameWithRetry });
    const final = join(input.base, input.label);
    writeFileSync(join(final, '.complete'), 'wrong-label');
    assert.throws(() => restoreProfileBackup(final, destination), {
      code: 'ERR_PROFILE_SNAPSHOT_TREE',
    });
    assert.equal(existsSync(destination), false);
  },
);

test('copy failure leaves previous complete backup intact and partial incomplete', (t) => {
  const input = fixture(t);
  snapshotProfileBackup(input, { rename: renameWithRetry });
  writeFileSync(join(input.profile, 'config.json'), 'changed');
  assert.throws(
    () =>
      snapshotProfileBackup(input, {
        cp(from, to, opts) {
          mkdirSync(to, { recursive: true });
          cpSync(join(from, 'config.json'), join(to, 'config.json'), opts);
          throw Object.assign(new Error(secret), {
            code: 'EIO',
            syscall: 'copyfile',
            path: from,
            dest: to,
          });
        },
      }),
    { code: 'desktop.profile_backup_failed' },
  );
  const final = join(input.base, input.label);
  assert.equal(
    readFileSync(join(final, 'profile/config.json'), 'utf8'),
    secret,
  );
  assert.equal(existsSync(join(`${final}.partial`, '.complete')), false);
  assert.equal(
    readFileSync(join(input.profile, 'config.json'), 'utf8'),
    'changed',
  );
});
