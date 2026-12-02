import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  rmSync,
  existsSync,
  writeFileSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildHelper } from '../windows/build.mjs';
import { Vault } from '../vault.mjs';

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
    writeFileSync(vault.file, bad);
    assert.equal(await vault.load(), null);
    assert.equal(existsSync(vault.file), false);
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
