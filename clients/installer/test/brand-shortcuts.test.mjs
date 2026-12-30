import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { desktopIcons } from '../../../assets/brand/index.mjs';
import { install, recover, rollback } from '../runtime/core.mjs';
import { setWinHelperPath } from '../runtime/win-helper.mjs';
import { compileHelper } from '../scripts/make-exe.mjs';
import { buildPayload, tempBase } from './helpers.mjs';

test(
  'a committed Windows upgrade repairs the actual Start and desktop links without creating shortcuts or claiming another installation',
  { skip: process.platform !== 'win32' },
  (t) => {
    const base = tempBase(t);
    const root = join(base, 'Auriga Test');
    const bin = join(root, 'bin');
    const menu = join(base, 'Start Menu', '应用 Programs');
    const desktop = join(base, 'Desktop');
    for (const dir of [menu, desktop]) mkdirSync(dir, { recursive: true });
    for (const [key, value] of Object.entries({
      AURIGA_START_MENU_DIR: menu,
      AURIGA_DESKTOP_DIR: desktop,
    })) {
      const prior = process.env[key];
      process.env[key] = value;
      t.after(() => {
        if (prior === undefined) delete process.env[key];
        else process.env[key] = prior;
      });
    }
    t.after(() => setWinHelperPath(null));
    const helper = compileHelper(join(base, 'auriga-win-helper.exe'));
    setWinHelperPath(helper);
    const run = (...args) => {
      const result = spawnSync(helper, args, {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10000,
      });
      assert.equal(result.status, 0, result.stderr || String(result.error));
      return result.stdout.trim();
    };
    const dataHome = join(base, 'profile');
    const smoke = () => {};
    const icons = Object.fromEntries(
      desktopIcons.map(({ installedName, windows }) => [
        installedName + '.ico',
        readFileSync(windows),
      ]),
    );
    const put = (name, files) => {
      const { dir } = buildPayload(base, {
        name,
        launchers: { 'AurigaDesktop.exe': 'fixture', ...files },
      });
      return install({
        payload: dir,
        root,
        dataHome,
        smoke,
        movePayload: true,
      });
    };
    const cache = () => join(bin, run('shortcut-icon', root));
    // An older release supplied a single, different icon.
    const first = put('old', {
      'auriga.ico': Buffer.concat([icons['auriga.ico'], Buffer.from('old')]),
    });
    const old = cache();
    const exe = join(bin, 'AurigaDesktop.exe');
    const cmd = join(bin, 'auriga-desktop.cmd');
    const link = join(menu, 'Auriga DSH.lnk');
    const legacy = join(desktop, 'Auriga Desktop.lnk');
    const renamed = join(base, 'renamed.lnk');
    const foreign = join(desktop, 'Auriga DSH.lnk');
    const gone = join(desktop, 'deleted.lnk');
    const readIcon = (path) => run('shortcut-get-icon', path);
    const save = (path, target, icon) =>
      run('shortcut-save', path, target, root, 'Fixture', icon);
    save(link, exe, old);
    assert.equal(readIcon(link), old + ',0');
    save(legacy, cmd, old);
    save(renamed, exe, old);
    save(foreign, process.execPath, old);
    const foreignBefore = readFileSync(foreign);
    const shell = join(root, 'shell.json');
    // Partial registration: neither standard link is in the inventory.
    writeFileSync(
      shell,
      JSON.stringify({ shortcuts: [renamed, foreign, gone] }),
    );
    const second = put('new', icons);
    const expected = cache();
    assert.notEqual(old, expected);
    const hash = createHash('sha256')
      .update(readFileSync(expected))
      .digest('hex');
    assert.equal(expected, join(bin, `auriga-icon-${hash}.ico`));
    const assertIcons = (icon) => {
      for (const path of [link, legacy, renamed])
        assert.equal(readIcon(path), icon + ',0');
    };
    assertIcons(expected);
    assert.throws(
      () =>
        rollback({
          root,
          smoke,
          fault: (step) => {
            if (step === 'after-launchers') throw new Error('reject');
          },
        }),
      /reject/,
    );
    assertIcons(expected);
    assert.deepEqual(
      readFileSync(join(bin, 'auriga-white.ico')),
      icons['auriga-white.ico'],
    );
    rollback({ root, smoke });
    assert.equal(existsSync(join(bin, 'auriga-white.ico')), false);
    assertIcons(old);
    rollback({ root, smoke });
    assertIcons(expected);
    // Repeat the committed transition's finalization after a crash.
    save(link, exe, old);
    writeFileSync(
      join(root, 'txn.json'),
      JSON.stringify({
        phase: 'commit',
        from: { current: first.id },
        to: second.id,
      }),
    );
    assert.equal(recover(root), true);
    assertIcons(expected);
    assert.equal(run('shortcut-get', legacy), cmd);
    assert.equal(existsSync(gone), false);
    assert.deepEqual(readFileSync(foreign), foreignBefore);
    const lastWrite = statSync(link).mtimeMs;
    run('shortcut-refresh', root);
    assert.equal(statSync(link).mtimeMs, lastWrite);
    // Missing metadata and a still-valid, but obsolete, cached ICO.
    writeFileSync(shell, '{');
    save(link, exe, old);
    run('shortcut-refresh', root);
    assert.equal(readIcon(link), expected + ',0');
    assert.deepEqual(readFileSync(foreign), foreignBefore);
  },
);
