import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  compileHelper,
  compileStub,
  compileTray,
} from '../scripts/make-exe.mjs';
import { tempBase } from './helpers.mjs';

// AnyCPU and x86 are both PE32/I386. Follow the CLR directory RVA and
// distinguish 32BITREQUIRED from 32BITPREFERRED instead of trusting Machine.
function architecture(file) {
  const b = readFileSync(file);
  const pe = b.readUInt32LE(0x3c);
  assert.equal(b.readUInt32LE(pe), 0x4550);
  assert.equal(b.readUInt16LE(pe + 4), 0x014c);
  const opt = pe + 24;
  assert.equal(b.readUInt16LE(opt), 0x010b);
  const clr = b.readUInt32LE(opt + 96 + 14 * 8);
  const sections = opt + b.readUInt16LE(pe + 20);
  for (let i = 0; i < b.readUInt16LE(pe + 6); i++) {
    const s = sections + 40 * i;
    const offset = clr - b.readUInt32LE(s + 12);
    if (offset < 0 || offset + 20 > b.readUInt32LE(s + 16)) continue;
    return b.readUInt32LE(b.readUInt32LE(s + 20) + offset + 16) & 0x20003;
  }
  assert.fail('missing CLR header');
}

const windowsOnly = { skip: process.platform !== 'win32' };
test(
  'stub and tray require x86, not AnyCPU or prefer-32-bit',
  windowsOnly,
  (t) => {
    const dir = tempBase(t);
    const stub = join(dir, 'setup.exe');
    const tray = join(dir, 'tray.exe');
    compileStub(stub);
    compileTray(tray);
    assert.equal(architecture(stub), 3);
    assert.equal(architecture(tray), 3);
  },
);

test(
  'comparison command adds only an x86 helper; normal helper stays AnyCPU',
  windowsOnly,
  (t) => {
    const dir = tempBase(t);
    const helper = compileHelper(join(dir, 'auriga-win-helper.exe'));
    const original = readFileSync(helper);
    assert.equal(architecture(helper), 1);
    const script = fileURLToPath(
      new URL('../scripts/make-exe.mjs', import.meta.url),
    );
    execFileSync(process.execPath, [script, '--helper-x86', dir]);
    assert.deepEqual(readdirSync(dir).sort(), [
      'auriga-win-helper-x86.exe',
      'auriga-win-helper.exe',
    ]);
    assert.equal(architecture(join(dir, 'auriga-win-helper-x86.exe')), 3);
    assert.deepEqual(readFileSync(helper), original);
  },
);
