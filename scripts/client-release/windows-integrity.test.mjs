import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import {
  assertSafeMandatoryLabels,
  readMandatoryLabels,
  nearestExistingDirectory,
  checkWindowsBuildIntegrity,
} from './windows-integrity.mjs';

for (const flags of [0, 16, 1, 2, 3, 17, 19]) {
  test(`final EXE rejects Low explicit/inherited flags=${flags}`, () => {
    assert.throws(
      () => assertSafeMandatoryLabels([{ rid: 4096, flags }], 'setup.exe'),
      /Low/,
    );
  });
}
test('preflight only rejects propagating Low, including inherit-only labels', () => {
  for (const flags of [1, 2, 3, 9, 10, 19])
    assert.throws(
      () =>
        assertSafeMandatoryLabels([{ rid: 4096, flags }], 'out', {
          directory: true,
        }),
      /inheritable/,
    );
  for (const flags of [0, 8, 16])
    assertSafeMandatoryLabels([{ rid: 4096, flags }], 'out', {
      directory: true,
    });
  for (const rid of [8192, 12288, 16384])
    assertSafeMandatoryLabels([{ rid, flags: 3 }], 'out', { directory: true });
  assertSafeMandatoryLabels([], 'setup.exe');
  assert.throws(
    () => assertSafeMandatoryLabels([{ rid: 0, flags: 0 }], 'setup.exe'),
    /Untrusted/,
  );
});
test('nearest existing parent is read-only and access errors fail closed', () => {
  const parent = resolve('parent');
  const calls = [];
  assert.equal(
    nearestExistingDirectory(resolve('parent/new/out'), (p) => {
      calls.push(p);
      if (p !== parent)
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return { isDirectory: () => true };
    }),
    parent,
  );
  assert.equal(calls.length, 3);
  assert.throws(
    () =>
      nearestExistingDirectory('out', () => {
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      }),
    /denied/,
  );
  assert.throws(
    () => nearestExistingDirectory('out', () => ({ isDirectory: () => false })),
    /not a directory/,
  );
});
test('query uses fixed File helper and data-only path without shell interpolation', () => {
  const path = resolve("out space';$(evil)&.exe");
  const labels = readMandatoryLabels(path, {
    env: { SystemRoot: 'C:\\Windows' },
    spawn: (command, args, options) => {
      assert.match(command, /powershell\.exe$/);
      assert.equal(args.includes('-Command'), false);
      assert.equal(args.includes('-ExecutionPolicy'), false);
      assert.match(args.at(-1), /windows-integrity\.ps1$/);
      assert.equal(args.includes(path), false);
      assert.equal(options.env.AURIGA_INTEGRITY_QUERY_PATH, path);
      assert.equal(options.shell, false);
      assert.equal(options.timeout, 30000);
      return {
        status: 0,
        stdout: '{"schema":1,"labels":[{"rid":8192,"flags":0}]}',
      };
    },
  });
  assert.deepEqual(labels, [{ rid: 8192, flags: 0 }]);
});
test('query failures and malformed responses cannot pass', () => {
  for (const result of [
    { status: 1, stderr: 'denied' },
    { status: null },
    { status: 0, error: new Error('failed') },
    { status: 0, stdout: '' },
    { status: 0, stdout: '{}' },
    { status: 0, stdout: '{"schema":1,"labels":[{"rid":"4096","flags":0}]}' },
    { status: 0, stdout: '{"schema":1,"labels":[{"rid":4096,"flags":256}]}' },
  ])
    assert.throws(
      () =>
        readMandatoryLabels('out', {
          env: { SystemRoot: 'C:\\Windows' },
          spawn: () => result,
        }),
      /integrity/,
    );
});
test('query refusal reports unverified rather than diagnosing a Low label', () => {
  assert.throws(
    () =>
      readMandatoryLabels('out', {
        env: { SystemRoot: 'C:\\Windows' },
        spawn: () => ({ status: 1, stderr: '' }),
      }),
    (error) => {
      assert.match(error.message, /exit=1/);
      assert.match(error.message, /Integrity is unverified; build refused/);
      assert.match(error.message, /no policy or ACL was changed/);
      assert.doesNotMatch(error.message, /Unsafe Low/);
      return true;
    },
  );
});
test('Linux target skips Windows API; Windows target cannot silently skip on Linux', () => {
  checkWindowsBuildIntegrity('out', {
    target: 'linux-x64',
    platform: 'linux',
    readLabels: () => assert.fail(),
  });
  assert.throws(
    () =>
      checkWindowsBuildIntegrity('out', {
        target: 'win-x64',
        platform: 'linux',
      }),
    /Windows host/,
  );
});
test('final and preflight invoke the query on the correct object', () => {
  const path = resolve('out/setup.exe');
  checkWindowsBuildIntegrity(path, {
    platform: 'win32',
    stat: () => ({ isFile: () => true }),
    readLabels: (p) => {
      assert.equal(p, path);
      return [];
    },
  });
  assert.throws(
    () =>
      checkWindowsBuildIntegrity(path, {
        platform: 'win32',
        stat: () => ({ isFile: () => true }),
        readLabels: () => [{ rid: 4096, flags: 16 }],
      }),
    /Low/,
  );
  checkWindowsBuildIntegrity(path, {
    platform: 'win32',
    directory: true,
    stat: (p) => {
      if (p === path)
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return { isDirectory: () => true };
    },
    readLabels: (p) => {
      assert.equal(p, dirname(path));
      return [];
    },
  });
});
test('native query requests LABEL only and build gate precedes release records', () => {
  const ps = readFileSync(
    new URL('./windows-integrity.ps1', import.meta.url),
    'utf8',
  );
  assert.match(ps, /GetNamedSecurityInfo\(path, 1, 0x10,/);
  assert.doesNotMatch(ps, /SetNamedSecurityInfo|icacls|Set-Acl/);
  const build = readFileSync(new URL('./build.mjs', import.meta.url), 'utf8');
  assert.ok(
    build.indexOf('checkWindowsBuildIntegrity(o.out') <
      build.indexOf('parseVersion(o.version)'),
  );
  assert.ok(
    build.indexOf('checkWindowsBuildIntegrity(result.exe') <
      build.indexOf('const record = makeRelease('),
  );
});
