import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildHelper } from '../windows/build.mjs';
import { Vault, privateDirectory, resolvePrivateDirectory } from '../vault.mjs';

test(
  'Windows discards rejected ciphertext only with working DPAPI',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'auriga-recovery-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const vault = new Vault(
      join(dir, 'private'),
      buildHelper(join(dir, 'helper.exe')),
    );
    const bad = Buffer.from('not a DPAPI blob');
    assert.equal(await vault.load(), null);
    writeFileSync(vault.file, bad);
    const recovered = { revocations: [], manualLoginRequired: true };
    assert.deepEqual(await vault.load(), recovered);
    const reopened = new Vault(vault.directory, vault.helper);
    assert.deepEqual(await reopened.load(), recovered);
    const fresh = { revocations: [], manualLoginRequired: false };
    await vault.save(fresh);
    assert.deepEqual(await vault.load(), fresh);
    writeFileSync(vault.file, bad);
    const crypt = vault.crypt.bind(vault);
    vault.crypt = (mode, data) => {
      if (mode === 'protect') throw new Error('probe failed');
      return crypt(mode, data);
    };
    await assert.rejects(vault.load(), /probe failed/);
    assert.deepEqual(readFileSync(vault.file), bad);
    vault.helper = join(dir, 'missing.exe');
    await assert.rejects(vault.load());
    assert.deepEqual(readFileSync(vault.file), bad);
  },
);

test(
  'Windows secure is idempotent and resolvePrivateDirectory quarantines broken dirs without leaving fresh shells',
  { skip: process.platform !== 'win32', timeout: 20000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'auriga-acl-recover-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const helper = buildHelper(join(dir, 'helper.exe'));
    const data = join(dir, 'private');
    assert.equal(privateDirectory(data, helper), data);
    // Repeated secure calls on an already-hardened directory stay idempotent.
    const second = JSON.parse(
      execFileSync(helper, ['secure', data], { encoding: 'utf8' }),
    );
    assert.equal(second.protectedAcl, true);

    // Broken existing directory: quarantine to .broken-* and recreate cleanly.
    const badPrimary = join(dir, 'primary');
    mkdirSync(badPrimary);
    writeFileSync(join(badPrimary, 'stale.txt'), 'old');
    const csc = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'Microsoft.NET/Framework64/v4.0.30319/csc.exe',
    );
    const compileStub = (name, body) => {
      const src = join(dir, `${name}.cs`);
      const out = join(dir, `${name}.exe`);
      writeFileSync(src, body);
      execFileSync(csc, ['/nologo', '/target:exe', `/out:${out}`, src], {
        windowsHide: true,
        stdio: 'pipe',
      });
      return out;
    };
    const marker = join(dir, 'once.flag');
    const fakeHelper = compileStub(
      'fake-helper',
      `using System;using System.Diagnostics;using System.IO;class F{static int Main(string[] a){var m=${JSON.stringify(marker)};if(!File.Exists(m)){File.WriteAllText(m,"1");Console.Error.WriteLine("secure:access_denied");return 1;}var p=Process.Start(new ProcessStartInfo(${JSON.stringify(helper)},a[0]+" \\""+a[1]+"\\""){UseShellExecute=false});p.WaitForExit();return p.ExitCode;}}`,
    );
    const resolved = resolvePrivateDirectory(badPrimary, fakeHelper, [
      join(dir, 'fallback'),
    ]);
    assert.equal(resolved, badPrimary);
    assert.ok(existsSync(badPrimary));
    const broken = readdirSync(dir).filter((name) =>
      name.startsWith('.broken-primary-'),
    );
    assert.equal(broken.length, 1);
    assert.equal(readFileSync(join(dir, broken[0], 'stale.txt'), 'utf8'), 'old');

    // Failed fresh directory must not stay behind on disk.
    const fresh = join(dir, 'fresh-fail');
    const alwaysFail = compileStub(
      'fail-helper',
      'using System;class F{static int Main(){Console.Error.WriteLine("secure:access_denied");return 1;}}',
    );
    assert.throws(
      () => privateDirectory(fresh, alwaysFail),
      /secure failed \(secure:access_denied\)/,
    );
    assert.equal(existsSync(fresh), false);

    // Transient helper crash ("shell helper unavailable") must NEVER quarantine
    // an existing healthy directory containing credentials.
    const healthy = join(dir, 'healthy');
    assert.equal(privateDirectory(healthy, helper), healthy);
    writeFileSync(join(healthy, 'credentials.dpapi'), 'keep-me');
    const transientFail = compileStub(
      'transient-fail',
      'using System;class F{static int Main(){Console.Error.WriteLine("shell helper unavailable");return 1;}}',
    );
    assert.throws(() => resolvePrivateDirectory(healthy, transientFail, []));
    assert.equal(readFileSync(join(healthy, 'credentials.dpapi'), 'utf8'), 'keep-me');
    assert.equal(
      readdirSync(dir).filter((name) => name.startsWith('.broken-healthy-')).length,
      0,
    );
  },
);
