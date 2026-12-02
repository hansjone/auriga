import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const trayJs = join(here, '../linux/tray/auriga-desktop-tray.mjs');
const traySh = join(here, '../linux/tray/auriga-desktop-tray');

test('linux tray supervisor sources exist and pin the desktop port', () => {
  const source = readFileSync(trayJs, 'utf8');
  assert.match(source, /12721/);
  assert.match(source, /stdin-control/);
  assert.match(source, /xdg-open/);
  assert.match(source, /notify-send/);
  const wrapper = readFileSync(traySh, 'utf8');
  assert.match(wrapper, /auriga-desktop-tray\.mjs/);
  assert.match(wrapper, /upstream\/node\/bin\/node/);
});

async function waitFor(check, description) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (check()) return;
    await delay(25);
  }
  assert.fail(description);
}

for (const scenario of ['first-login', 'authenticated', 'no-browser']) {
  test(
    'Linux 桌面快捷方式授权交接 ' + scenario,
    { skip: process.platform !== 'linux', timeout: 25000 },
    async (t) => {
      const base = mkdtempSync(join(tmpdir(), 'auriga-tray-'));
      t.after(() => rmSync(base, { recursive: true, force: true }));
      const version = join(base, 'versions', 'test');
      const runtime = join(version, 'auriga', 'runtime');
      const bin = join(version, 'upstream', 'node', 'bin');
      mkdirSync(runtime, { recursive: true });
      mkdirSync(bin, { recursive: true });
      symlinkSync(process.execPath, join(bin, 'node'));
      writeFileSync(join(base, 'current.txt'), 'test');
      writeFileSync(join(base, 'install.json'), '{}');
      const gate = join(base, 'continue');
      const journal = join(base, 'events');
      writeFileSync(journal, '');
      const events = () => readFileSync(journal, 'utf8');
      const first = scenario === 'first-login';
      const url =
        'http://' +
        (first ? '127.0.0.1' : '[::1]') +
        ':12721/?token=synthetic-test';
      const state = first ? 'signed_out' : 'authenticated';
      const platform =
        '@@auriga ' + JSON.stringify({ event: 'platform', state });
      writeFileSync(
        join(runtime, 'cli.mjs'),
        `
      import {appendFileSync,existsSync} from 'node:fs';
      import {setTimeout as delay} from 'node:timers/promises';
      const log = (s) => appendFileSync(process.env.JOURNAL, s+'\\n');
      log('launch');
      console.log('@@auriga {"event":"ready"}');
      console.log('http://127.0.0.1:12722/?token=synthetic-wrong-port');
      console.log('http://example.invalid:12721/?token=synthetic-nonlocal');
      console.log('http://127.0.0.1:12721/');
      process.stderr.write('diagnostic token=syn');
      await delay(10);
      process.stderr.write('thetic-test\\n');
      console.log(${JSON.stringify(first ? platform : url)});
      log('waiting');
      while (!existsSync(process.env.GATE)) await delay(20);
      const second = ${JSON.stringify(first ? url : platform)};
      process.stdout.write(second.slice(0, 10));
      await delay(10);
      console.log(second.slice(10));
      console.log(second);
      process.stdin.on('data', (s) => {if (s.toString().includes('stop')) process.exit(0);});
    `,
      );
      const expected = url + (first ? '#auriga=platform-login' : '');
      function installOpener(name) {
        writeFileSync(
          join(bin, name),
          '#!' +
            process.execPath +
            '\n' +
            `const fs=require('node:fs');
          const correct=JSON.stringify(process.argv.slice(2)) === ${JSON.stringify(JSON.stringify(name === 'gio' ? ['open', expected] : [expected]))};
          fs.appendFileSync(process.env.JOURNAL, correct ? 'opened\\n' : 'wrong\\n');
          console.error(process.argv.at(-1));`,
          { mode: 0o755 },
        );
      }
      if (first) installOpener('xdg-open');
      if (scenario === 'authenticated') installOpener('gio');
      const env = {
        ...process.env,
        PATH: bin,
        XDG_RUNTIME_DIR: base,
        JOURNAL: journal,
        GATE: gate,
      };
      const start = () =>
        spawn(process.execPath, [trayJs, '--root', base], { env });
      const tray = start();
      const closed = once(tray, 'close');
      t.after(async () => {
        if (tray.exitCode === null) tray.kill('SIGTERM');
        await closed;
      });
      let output = '';
      tray.stdout.on('data', (s) => {
        output += s;
      });
      tray.stderr.on('data', (s) => {
        output += s;
      });
      await waitFor(
        () => events().includes('waiting'),
        'launcher did not start',
      );
      if (first) await delay(2700);
      assert.equal(events(), 'launch\nwaiting\n');
      writeFileSync(gate, '');
      if (scenario === 'no-browser') {
        await waitFor(
          () => output.includes('配置桌面默认浏览器'),
          'missing browser diagnostic',
        );
        installOpener('xdg-open');
        assert.deepEqual(await once(start(), 'close'), [0, null]);
      }
      await waitFor(
        () => events().includes('opened'),
        'authorized URL did not reach browser',
      );
      assert.deepEqual(await once(start(), 'close'), [0, null]);
      await waitFor(
        () => events().endsWith('opened\nopened\n'),
        'second desktop click did not reopen',
      );
      assert.equal(events(), 'launch\nwaiting\nopened\nopened\n');
      tray.kill('SIGTERM');
      assert.deepEqual(await closed, [0, null]);
      assert.match(output, /diagnostic/);
      assert.doesNotMatch(output, /synthetic/);
    },
  );
}
