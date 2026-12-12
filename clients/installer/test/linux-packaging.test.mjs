import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  lstatSync,
  statSync,
  writeFileSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { materializeSymlinks } from '../scripts/lib/materialize-links.mjs';
import { slim } from '../scripts/build.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { clientPlatform } from '../../../scripts/client-release/platform.mjs';
import { packagedPythonBin } from '../scripts/python-runtime.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const linux = join(here, '../linux');

function read(rel) {
  return readFileSync(join(linux, rel), 'utf8');
}

test('linux install shell and launchers keep XDG defaults and payload layout', () => {
  const install = read('install.sh');
  assert.match(install, /^#!\/usr\/bin\/env bash/m);
  assert.match(install, /XDG_DATA_HOME/);
  assert.match(install, /XDG_OPT_HOME|\$HOME\/\.local\/opt/);
  assert.match(install, /auriga-desktop/);
  assert.match(install, /payload/);

  const launcher = read('launcher/auriga-desktop');
  assert.match(launcher, /^#!\/usr\/bin\/env bash/m);
  assert.match(launcher, /upstream\/node\/bin\/node/);

  for (const rel of [
    'launcher/uninstall.sh',
    'launcher/rollback.sh',
    'launcher/shell-integration.sh',
    'tray/auriga-desktop-tray',
  ]) {
    assert.ok(existsSync(join(linux, rel)), rel);
    assert.match(read(rel), /^#!/m);
  }
});

test('linux-x64 platform recipe matches installer package naming', () => {
  const platform = clientPlatform('linux-x64');
  assert.equal(platform.packageMedia, 'tar.gz');
  assert.equal(
    platform.setupName('1.2.3'),
    'auriga-desktop-1.2.3-linux-x64.tar.gz',
  );
  assert.equal(platform.nodeBin, 'bin/node');
  assert.equal(
    packagedPythonBin('/runtime/python', 'linux-x64-cp312'),
    join('/runtime/python', 'bin', 'python3'),
  );
  assert.equal(
    packagedPythonBin('/runtime/python', 'win-x64-cp312'),
    join('/runtime/python', 'python.exe'),
  );
});

test(
  'linux personal python paths use bin and lib/python3.12',
  { skip: process.platform !== 'linux' },
  async () => {
    const { pythonUserPaths } = await import('../runtime/python-user.mjs');
    const paths = pythonUserPaths('/tmp/auriga-data');
    assert.match(paths.bin, /[/\\]bin$/);
    assert.match(paths.site, /lib\/python3\.12\/site-packages$/);
    assert.equal(paths.config.endsWith('pip.conf'), true);
  },
);

for (const target of ['win-x64', 'linux-x64']) {
  test(
    'package slimming retains the importable message ledger on ' + target,
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'desktop-slim-network-'));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const network = join(dir, 'src/network');
      cpSync(join(here, '../../dsh-plugin/src'), join(dir, 'src'), {
        recursive: true,
      });
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ type: 'module' }),
      );
      const docs = ['README', 'CHANGELOG.md', 'History.txt', 'history.zh.md'];
      for (const name of docs) writeFileSync(join(dir, name), 'notes');
      slim(dir, { files: 0 }, clientPlatform(target));
      for (const name of docs) assert.ok(!existsSync(join(dir, name)), name);
      const ledger = await import(
        pathToFileURL(join(network, 'host/ledger.js')).href
      );
      assert.equal(typeof ledger.openLedger, 'function');
    },
  );
}

test('package slimming retains native prebuilds for the requested operating system', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-slim-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'pkg/prebuilds');
  for (const arch of [
    'linux-x64',
    'linux-x64-gnu',
    'linux-arm64',
    'win32-x64',
  ]) {
    mkdirSync(join(root, arch), { recursive: true });
    writeFileSync(join(root, arch, 'binding.node'), arch);
  }
  slim(dir, { files: 0 }, clientPlatform('linux-x64'));
  assert.ok(existsSync(join(root, 'linux-x64/binding.node')));
  assert.ok(existsSync(join(root, 'linux-x64-gnu/binding.node')));
  assert.equal(existsSync(join(root, 'win32-x64')), false);
  assert.equal(existsSync(join(root, 'linux-arm64')), false);
});

test(
  'Linux runtime aliases survive relocation as executable regular files',
  { skip: process.platform !== 'linux' },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'desktop-links-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const root = join(dir, 'input');
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(join(root, 'bin/python3.12'), '#!/bin/sh\n', { mode: 0o755 });
    symlinkSync('python3.12', join(root, 'bin/python3'));
    symlinkSync('python3', join(root, 'bin/python'));
    symlinkSync('bin', join(root, 'aliases'));
    materializeSymlinks(root);
    assert.ok(lstatSync(join(root, 'aliases/python')).isFile());
    assert.ok(statSync(join(root, 'bin/python')).mode & 0o100);
    symlinkSync('../', join(root, 'outside'));
    assert.throws(() => materializeSymlinks(root), /outside input/);
  },
);
