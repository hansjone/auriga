import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  existsSync,
  lstatSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { tmpdir, userInfo } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { setAutostartEnabled } from '../linux/tray/auriga-desktop-tray.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const trayJs = join(here, '../linux/tray/auriga-desktop-tray.mjs');
const traySh = join(here, '../linux/tray/auriga-desktop-tray');

test(
  'E2.1 follows GTK changes and desktop registration uses a matching transparent icon',
  { skip: process.platform !== 'linux' },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'auriga icon '));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    for (const suffix of ['', '-white']) {
      copyFileSync(
        join(here, `../../../assets/brand/auriga-dsh${suffix}.png`),
        join(dir, `auriga${suffix}.png`),
      );
    }
    const testIcon = spawnSync(
      'python3',
      [
        '-I',
        '-B',
        '-c',
        `
import runpy, sys
from pathlib import Path
from types import SimpleNamespace

m = runpy.run_path(sys.argv[1])
black = str(Path(sys.argv[2]) / 'auriga.png')
white = str(Path(sys.argv[2]) / 'auriga-white.png')
callbacks, shown = {}, []
class Theme:
    shade = 1.0
    def connect(self, event, fn):
        callbacks[event] = fn
    def get_style_context(self):
        return self
    def lookup_color(self, name):
        return True, SimpleNamespace(red=self.shade, green=self.shade, blue=self.shade)

theme = Theme()
gtk = SimpleNamespace(Label=lambda:theme, Settings=SimpleNamespace(get_default=lambda:theme))
refresh = m['bind_gtk_icon'](gtk, black, shown.append)
theme.shade = 0.1
callbacks['notify::gtk-theme-name']()
refresh(black)
theme.shade = 1.0
callbacks['notify::gtk-application-prefer-dark-theme']()
assert shown == [black, white, white, black]
assert m['themed_icon']('custom.png', True) == 'custom.png'
`,
        join(here, '../linux/tray/auriga-tray-indicator.py'),
        dir,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(testIcon.status, 0, testIcon.stderr);
    const entryIcon = (theme) => {
      const res = spawnSync(
        'bash',
        [
          '-c',
          'source "$1" && desktop_icon "$2"',
          'auriga',
          join(here, '../linux/launcher/shell-integration.sh'),
          dir,
        ],
        { env: { ...process.env, GTK_THEME: theme }, encoding: 'utf8' },
      );
      assert.equal(res.status, 0, res.stderr);
      return res.stdout.trim();
    };
    assert.equal(entryIcon('Adwaita:dark'), join(dir, 'auriga-white.png'));
    assert.equal(entryIcon('Adwaita'), join(dir, 'auriga.png'));
    rmSync(join(dir, 'auriga-white.png'));
    assert.equal(entryIcon('Adwaita:dark'), join(dir, 'auriga.png'));
  },
);

test(
  'E2.1 tray recreates autostart entries with the installer theme and fallback',
  { skip: process.platform !== 'linux' },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), 'Auriga icon test '));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const bin = join(root, 'bin');
    const config = join(root, 'config');
    const id = createHash('sha256').update(root).digest('hex').slice(0, 16);
    const entry = join(config, 'autostart', `auriga-desktop-${id}.desktop`);
    mkdirSync(bin);
    for (const suffix of ['', '-white']) {
      copyFileSync(
        join(here, `../../../assets/brand/auriga-dsh${suffix}.png`),
        join(bin, `auriga${suffix}.png`),
      );
    }
    const env = process.env;
    try {
      process.env = { ...env, XDG_CONFIG_HOME: config };
      for (const [theme, icon] of [
        ['Adwaita:dark', 'auriga-white.png'],
        ['Adwaita', 'auriga.png'],
        ['Adwaita:dark', 'auriga-white.png'],
        ['Adwaita:dark', 'auriga.png'],
      ]) {
        process.env.GTK_THEME = theme;
        if (theme.endsWith(':dark') && icon === 'auriga.png')
          rmSync(join(bin, 'auriga-white.png'));
        assert.equal(setAutostartEnabled(root, true), true);
        const lines = readFileSync(entry, 'utf8').split('\n');
        assert.ok(lines.includes(`Icon=${join(bin, icon)}`));
        assert.ok(lines.includes(`Exec="${join(bin, 'auriga-desktop')}"`));
        assert.equal(setAutostartEnabled(root, false), false);
        assert.equal(existsSync(entry), false);
      }
    } finally {
      process.env = env;
    }
  },
);

test('linux tray supervisor sources exist and pin the desktop port', () => {
  const source = readFileSync(trayJs, 'utf8');
  assert.match(source, /12721/);
  assert.match(source, /stdin-control/);
  assert.match(source, /x-scheme-handler\/http/);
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

function installation(t) {
  const base = mkdtempSync(join(tmpdir(), 'auriga-tray-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const version = join(base, 'versions', 'test');
  const runtime = join(version, 'auriga', 'runtime');
  const bin = join(version, 'upstream', 'node', 'bin');
  mkdirSync(runtime, { recursive: true });
  mkdirSync(bin, { recursive: true });
  symlinkSync(process.execPath, join(bin, 'node'));
  writeFileSync(join(base, 'current.txt'), 'test');
  const dataHome = join(base, 'data-home-' + 'a'.repeat(100));
  const fallbackHome = join(base, 'User Home');
  mkdirSync(dataHome, { mode: 0o700 });
  mkdirSync(fallbackHome, { mode: 0o700 });
  writeFileSync(join(base, 'install.json'), JSON.stringify({ dataHome }));
  const digest = createHash('sha256').update(base).digest('hex').slice(0, 24);
  const accountHome = userInfo().homedir;
  const accountStat = lstatSync(accountHome, { throwIfNoEntry: false });
  const home =
    accountStat?.isDirectory() &&
    accountStat.uid === process.getuid() &&
    !(accountStat.mode & 0o022)
      ? accountHome
      : accountStat?.isDirectory()
        ? join('/run/user', String(process.getuid()))
        : fallbackHome;
  const browserDir = join(home, 'Auriga DSH Login-' + digest);
  t.after(() => rmSync(browserDir, { recursive: true, force: true }));
  const sessionDir = join(dataHome, '.auriga-tray-' + digest);
  return {
    base,
    runtime,
    bin,
    sessionDir,
    browserDir,
    home,
    fallbackHome,
    dataHome,
  };
}

test(
  'Linux tray reports enforced proxy startup failures without silently retrying',
  { skip: process.platform !== 'linux', timeout: 15000 },
  (t) => {
    const { base, runtime, bin, fallbackHome } = installation(t);
    writeFileSync(
      join(runtime, 'cli.mjs'),
      `
    console.error('Auriga DSH 启动失败。[desktop.strict_proxy_unavailable]');
    process.exitCode = 1;
  `,
    );
    const result = spawnSync(process.execPath, [trayJs, '--root', base], {
      encoding: 'utf8',
      timeout: 10000,
      env: {
        ...process.env,
        PATH: bin,
        HOME: fallbackHome,
        XDG_RUNTIME_DIR: base,
      },
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(
      result.stderr,
      /系统网络隔离不可用，已阻止启动|System network isolation is unavailable; startup blocked/,
    );
    assert.equal(
      result.stderr.match(/desktop\.strict_proxy_unavailable/g)?.length,
      1,
    );
  },
);

function packageUninstaller(base) {
  const trayDir = join(base, 'versions', 'test', 'auriga', 'tray');
  const installBin = join(base, 'bin');
  mkdirSync(trayDir, { recursive: true });
  mkdirSync(installBin);
  copyFileSync(traySh, join(trayDir, 'auriga-desktop-tray'));
  chmodSync(join(trayDir, 'auriga-desktop-tray'), 0o755);
  symlinkSync(trayJs, join(trayDir, 'auriga-desktop-tray.mjs'));
  const uninstall = join(installBin, 'uninstall.sh');
  copyFileSync(join(here, '../linux/launcher/uninstall.sh'), uninstall);

  return uninstall;
}

for (const scenario of [
  'first-login',
  'authenticated',
  'no-browser',
  'group-native',
  'group-snap',
]) {
  test(
    'Linux 桌面快捷方式授权交接 ' + scenario,
    { skip: process.platform !== 'linux', timeout: 25000 },
    async (t) => {
      const group = scenario.startsWith('group-');
      const snap = scenario === 'group-snap';
      if (
        (scenario === 'authenticated' || group) &&
        !existsSync('/usr/bin/gio')
      )
        return t.skip('GIO unavailable');
      const { base, runtime, bin, browserDir, home, fallbackHome, dataHome } =
        installation(t);
      let allowedParent = home;
      if (group) {
        const accountStat = lstatSync(userInfo().homedir, {
          throwIfNoEntry: false,
        });
        if (accountStat?.isDirectory() && (accountStat.mode & 0o777) !== 0o775)
          return t.skip('needs group-writable login home');
        const userRuntime = join('/run/user', String(process.getuid()));
        const stat = lstatSync(userRuntime, { throwIfNoEntry: false });
        if (
          !stat?.isDirectory() ||
          stat.uid !== process.getuid() ||
          (stat.mode & 0o777) !== 0o700
        )
          return t.skip('needs private login runtime');
        chmodSync(fallbackHome, 0o775);
        if (snap) chmodSync(dataHome, 0o775);
        allowedParent = snap ? join(userRuntime, 'snap.firefox') : userRuntime;
        if (snap)
          t.after(() =>
            rmSync(
              join(
                userRuntime,
                '.auriga-tray-' +
                  createHash('sha256').update(base).digest('hex').slice(0, 24),
              ),
              { recursive: true, force: true },
            ),
          );
      }
      const gate = join(base, 'continue');
      const journal = join(base, 'events');
      writeFileSync(journal, '');
      const events = () => readFileSync(journal, 'utf8');
      const first = scenario === 'first-login';
      const url =
        'http://' +
        (first
          ? '127.0.0.1'
          : scenario === 'no-browser'
            ? 'localhost'
            : '[::1]') +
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
      if (process.argv[2]==='uninstall') {
        const {openVersionSession}=await import('${new URL('../runtime/core.mjs', import.meta.url).href}');
        openVersionSession(process.argv[process.argv.indexOf('--root')+1]).close();
        log('uninstall');
        process.exit(0);
      }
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
      const env = {
        ...process.env,
        PATH: bin,
        HOME: fallbackHome,
        TEST_LOGIN_HOME: allowedParent,
        XDG_RUNTIME_DIR: base,
        JOURNAL: journal,
        GATE: gate,
        XDG_CONFIG_HOME: join(base, 'config'),
        XDG_DATA_HOME: join(base, 'share'),
        XDG_DATA_DIRS: join(base, 'system-share'),
      };
      function executable(name, body) {
        const file = join(bin, name);
        writeFileSync(file, '#!' + process.execPath + '\n' + body, {
          mode: 0o755,
        });
        return file;
      }
      function installBrowser(resolver) {
        const apps = join(env.XDG_DATA_HOME, 'applications');
        mkdirSync(apps, { recursive: true });
        mkdirSync(env.XDG_CONFIG_HOME, { recursive: true });
        writeFileSync(
          join(env.XDG_CONFIG_HOME, 'user-dirs.dirs'),
          'XDG_DOWNLOAD_DIR="$HOME/.hidden-downloads"\nXDG_DESKTOP_DIR="/unavailable/user-desktop"\n',
        );
        const browser = executable(
          'test-browser',
          `const fs=require('node:fs');
          async function open() {
            const args=process.argv.slice(2), target=args.at(-1);
            const path=target.startsWith('file:') ? require('node:url').fileURLToPath(target) : target;
            const dir=require('node:path').dirname(path);
            const expected = new URL(${JSON.stringify(expected)});
            const html = fs.readFileSync(path,'utf8');
            const landing = new URL(/content="0;url=([^"]+)"/.exec(html)[1]);
            const rel=require('node:path').relative(process.env.TEST_LOGIN_HOME,path);
            if (!rel || rel.split('/').some(part=>part.startsWith('.')) || require('node:path').isAbsolute(rel)) return false;
            if (args.length !== 1 || args.some(x=>x.includes('token=') || x.includes('synthetic')) ||
              html.includes('token=') || landing.protocol!==expected.protocol || landing.hostname!==expected.hostname ||
              landing.port===expected.port || (fs.statSync(dir).mode & 0o777)!==0o700 ||
              (fs.statSync(path).mode & 0o777)!==0o600) return false;
            const page = await fetch(landing, {redirect:'manual'});
            const content = await page.text();
            const replay = await fetch(landing).then(r=>r.status,()=>0);
            return page.status===200 && page.headers.get('cache-control')==='no-store' &&
              page.headers.get('referrer-policy')==='no-referrer' && replay!==200 &&
              content.includes('http-equiv="refresh" content="0;url=' + expected.href + '"');
          }
          open().catch(()=>false).then(ok=>fs.appendFileSync(process.env.JOURNAL,ok?'opened\\n':'wrong\\n'));`,
        );
        const editor = executable(
          'test-editor',
          "require('node:fs').appendFileSync(process.env.JOURNAL,'editor\\n')",
        );
        const browserName = snap ? 'firefox_firefox' : 'browser';
        for (const [name, program, mime] of [
          [browserName, browser, 'x-scheme-handler/http'],
          ['editor', editor, 'text/html'],
        ]) {
          writeFileSync(
            join(apps, name + '.desktop'),
            '[Desktop Entry]\nType=Application\nName=' +
              name +
              '\nExec="' +
              program +
              '" %U\nMimeType=' +
              mime +
              ';\n' +
              (snap && name === browserName
                ? 'X-SnapInstanceName=firefox\n'
                : ''),
          );
        }
        writeFileSync(
          join(env.XDG_CONFIG_HOME, 'mimeapps.list'),
          '[Default Applications]\nx-scheme-handler/http=' +
            browserName +
            '.desktop;\ntext/html=editor.desktop;\n',
        );
        if (resolver === 'real-gio') {
          symlinkSync('/usr/bin/gio', join(bin, 'gio'));
          for (const [mime, name] of [
            ['text/html', 'editor'],
            ['x-scheme-handler/http', browserName],
          ]) {
            const query = spawnSync('/usr/bin/gio', ['mime', mime], {
              env: { ...env, LC_ALL: 'C' },
              encoding: 'utf8',
            });
            assert.equal(query.status, 0);
            assert.match(
              query.stdout,
              new RegExp(
                '^Default application for [^\\n]+: ' + name + '\\.desktop$',
                'm',
              ),
            );
          }
        } else {
          const queryArgs =
            resolver === 'xdg-mime'
              ? ['query', 'default', 'x-scheme-handler/http']
              : ['get', 'default-web-browser'];
          executable(
            resolver,
            'if (JSON.stringify(process.argv.slice(2)) === ' +
              JSON.stringify(JSON.stringify(queryArgs)) +
              ") console.log('browser.desktop'); else process.exit(1);",
          );
          executable(
            'gtk-launch',
            "const [id,target]=process.argv.slice(2); if(id!=='browser.desktop') process.exit(1); process.exit(require('node:child_process').spawnSync(" +
              JSON.stringify(browser) +
              ',[target]).status);',
          );
        }
      }
      if (first) installBrowser('xdg-mime');
      if (scenario === 'authenticated' || group) installBrowser('real-gio');
      const start = (launchEnv = env) =>
        spawn(process.execPath, [trayJs, '--root', base], { env: launchEnv });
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
        assert.equal(existsSync(browserDir), false);
        installBrowser('xdg-settings');
        assert.deepEqual(await once(start(), 'close'), [0, null]);
      }
      await waitFor(
        () => events().includes('opened'),
        'authorized URL did not reach browser',
      );
      const terminalEnv = { ...env };
      delete terminalEnv.XDG_RUNTIME_DIR;
      assert.deepEqual(await once(start(terminalEnv), 'close'), [0, null]);
      await waitFor(
        () => events().endsWith('opened\nopened\n'),
        'second desktop click did not reopen',
      );
      assert.equal(events(), 'launch\nwaiting\nopened\nopened\n');
      if (group) {
        const remove = spawn(
          '/bin/bash',
          [packageUninstaller(base), '--quiet'],
          { env: { ...terminalEnv, PATH: '/usr/bin:/bin' } },
        );
        assert.deepEqual(await once(remove, 'close'), [0, null]);
        assert.ok(events().endsWith('uninstall\n'));
      } else tray.kill('SIGTERM');
      assert.deepEqual(await closed, [0, null]);
      assert.equal(existsSync(browserDir), false);
      assert.match(output, /diagnostic/);
      assert.doesNotMatch(output, /synthetic/);
      if (group) {
        assert.equal(lstatSync(fallbackHome).mode & 0o777, 0o775);
        assert.equal(lstatSync(dataHome).mode & 0o777, snap ? 0o775 : 0o700);
        assert.equal(
          existsSync(join(allowedParent, browserDir.split('/').at(-1))),
          false,
        );
      }
    },
  );
}

test(
  '并发快捷方式只启动一个托盘，异常退出后可接管遗留状态',
  { skip: process.platform !== 'linux', timeout: 20000 },
  async (t) => {
    const { base, runtime, bin, sessionDir, browserDir, fallbackHome } =
      installation(t);
    const log = join(base, 'launches');
    writeFileSync(log, '');
    writeFileSync(
      join(runtime, 'cli.mjs'),
      `
    import {appendFileSync} from 'node:fs';
    import {pathOperationLock} from '${new URL('../runtime/operation-lock.mjs', import.meta.url).href}';
    const release=pathOperationLock(process.argv[process.argv.indexOf('--root')+1]);
    appendFileSync(process.env.LOG, process.pid+'\\n');
    process.stdin.on('data', () => {release();process.exit(0);});
    process.stdin.on('end', () => setTimeout(()=>{release();process.exit(0);}, 5100));
  `,
    );
    const children = [];
    const start = () => {
      const child = spawn(process.execPath, [trayJs, '--root', base], {
        env: {
          ...process.env,
          HOME: fallbackHome,
          XDG_RUNTIME_DIR: base,
          PATH: bin,
          LOG: log,
        },
      });
      const done = once(child, 'close');
      children.push({ child, done });
      return { child, done };
    };
    t.after(async () => {
      for (const { child } of children)
        if (child.exitCode === null && child.signalCode === null)
          child.kill('SIGTERM');
      await Promise.all(children.map((item) => item.done));
    });
    for (let i = 0; i < 8; i++) start();
    await waitFor(
      () => children.filter(({ child }) => child.exitCode === 0).length === 7,
      'seven activation requests were not acknowledged',
    );
    await waitFor(
      () => readFileSync(log, 'utf8').includes('\n'),
      'missing actual launcher',
    );
    assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 1);
    const owner = children.find(({ child }) => child.exitCode === null);
    owner.child.kill('SIGSTOP');
    try {
      assert.equal(
        (await start().done)[0],
        1,
        'no live acknowledgement while owner is paused',
      );
    } finally {
      owner.child.kill('SIGCONT');
    }
    owner.child.kill('SIGKILL');
    await owner.done;
    const dir = sessionDir;
    assert.ok(
      existsSync(join(dir, 'control.sock')),
      'previous owner left a socket',
    );
    writeFileSync(join(dir, 'owner.lock'), String(process.pid)); // live unrelated PID in old metadata
    mkdirSync(browserDir, { mode: 0o700 });
    const stale = join(
      browserDir,
      'handoff-00000000-0000-0000-0000-000000000001.html',
    );
    writeFileSync(stale, 'stale', { mode: 0o600 });
    const next = start();
    await waitFor(
      () => readFileSync(log, 'utf8').trim().split('\n').length === 2,
      'replacement launcher did not start',
    );
    assert.equal(existsSync(stale), false);
    assert.deepEqual(await start().done, [0, null]);
    next.child.kill('SIGTERM');
    assert.deepEqual(await next.done, [0, null]);
  },
);

test(
  '托盘等待慢退出的进程树，停止确认发生在清理完成后',
  { skip: process.platform !== 'linux', timeout: 25000 },
  async (t) => {
    const { base, runtime, bin, fallbackHome } = installation(t);
    // A pre-existing name in the shared temporary directory is irrelevant to
    // both desktop startup and uninstall. Never modify an occupied fixture.
    const digest = createHash('sha256').update(base).digest('hex').slice(0, 24);
    const legacy = join(
      '/tmp',
      'auriga-tray-' + process.getuid() + '-' + digest,
    );
    writeFileSync(legacy, 'untouched', { flag: 'wx', mode: 0o600 });
    t.after(() => rmSync(legacy, { force: true }));
    const log = join(base, 'stages');
    writeFileSync(log, '');
    const uninstall = packageUninstaller(base);
    writeFileSync(
      join(runtime, 'cli.mjs'),
      `
    import {appendFileSync} from 'node:fs';
    import {spawn} from 'node:child_process';
    if (process.argv[2]==='uninstall') {appendFileSync(process.env.LOG,'uninstall\\n');process.exit(0);}
    const child=spawn(process.execPath,['-e',"process.on('message',()=>setTimeout(()=>process.exit(0),9000));process.send('ready')"],{stdio:['ignore','inherit','inherit','ipc']});
    child.once('message',()=>appendFileSync(process.env.LOG,'ready\\n'));
    child.once('exit',()=>{appendFileSync(process.env.LOG,'clean\\n');process.exit(0);});
    process.stdin.on('data',()=>child.send('stop'));
  `,
    );
    const env = {
      ...process.env,
      HOME: fallbackHome,
      XDG_RUNTIME_DIR: base,
      PATH: bin,
      LOG: log,
    };
    const owner = spawn(process.execPath, [trayJs, '--root', base], { env });
    const done = once(owner, 'close');
    t.after(async () => {
      if (owner.exitCode === null) owner.kill('SIGTERM');
      await done;
    });
    await waitFor(
      () => readFileSync(log, 'utf8').includes('ready'),
      'child not ready',
    );
    const stopEnv = { ...env, PATH: '/usr/bin:/bin' };
    delete stopEnv.XDG_RUNTIME_DIR;
    const stop = spawn('/bin/bash', [uninstall, '--quiet'], { env: stopEnv });
    assert.deepEqual(await once(stop, 'close'), [0, null]);
    assert.equal(readFileSync(log, 'utf8'), 'ready\nclean\nuninstall\n');
    assert.equal(readFileSync(legacy, 'utf8'), 'untouched');
    assert.deepEqual(await done, [0, null]);
  },
);

test(
  '启动器异常退出且子进程持有输出管道时托盘收回进程组',
  { skip: process.platform !== 'linux', timeout: 20000 },
  async (t) => {
    const { base, runtime, bin, fallbackHome } = installation(t);
    const log = join(base, 'child');
    writeFileSync(
      join(runtime, 'cli.mjs'),
      `
    import {spawn} from 'node:child_process';
    const code = "require('node:fs').writeFileSync(process.env.LOG,String(process.pid));setTimeout(()=>require('node:fs').writeFileSync(process.env.LOG,'still-running'),10000)";
    spawn(process.execPath,['-e',code],{stdio:['ignore','inherit','inherit']});
    process.stdin.once('data',()=>process.exit(17));
  `,
    );
    const env = {
      ...process.env,
      HOME: fallbackHome,
      LOG: log,
      PATH: bin,
      XDG_RUNTIME_DIR: base,
    };
    const owner = spawn(process.execPath, [trayJs, '--root', base], { env });
    const done = once(owner, 'close');
    t.after(async () => {
      if (owner.exitCode === null) owner.kill('SIGTERM');
      await done;
    });
    await waitFor(
      () => existsSync(log) && readFileSync(log, 'utf8').length > 0,
      'child did not start',
    );
    const pid = Number(readFileSync(log, 'utf8'));
    assert.ok(pid > 1);
    const stop = spawn(process.execPath, [trayJs, '--stop', base], { env });
    assert.deepEqual(await once(stop, 'close'), [0, null]);
    await done;
    const stateFile = '/proc/' + pid + '/status';
    await waitFor(
      () =>
        !existsSync(stateFile) ||
        /^State:\s+Z/m.test(readFileSync(stateFile, 'utf8')),
      'isolated descendant is still running',
    );
    assert.equal(readFileSync(log, 'utf8'), String(pid));
  },
);

test(
  '0775 目录且缺少图形运行目录时提示修复，卸载仍检查实际安装锁',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const login = lstatSync(userInfo().homedir, { throwIfNoEntry: false });
    if (login?.isDirectory() && !(login.mode & 0o022))
      return t.skip('needs group-writable login home');
    if (existsSync(join('/run/user', String(process.getuid()))))
      return t.skip('needs absent login runtime');
    const { base, runtime, bin, dataHome, fallbackHome } = installation(t);
    chmodSync(dataHome, 0o775);
    chmodSync(fallbackHome, 0o775);
    const env = { ...process.env, HOME: fallbackHome, PATH: '/usr/bin:/bin' };
    const { pathOperationLock } = await import('../runtime/operation-lock.mjs');
    const status = spawnSync(process.execPath, [trayJs, '--root', base], {
      env: { ...env, PATH: bin },
      encoding: 'utf8',
    });
    assert.equal(status.status, 1);
    assert.match(status.stderr, /chmod go-w/);
    const uninstall = packageUninstaller(base);
    writeFileSync(
      join(runtime, 'cli.mjs'),
      `
    import {openVersionSession} from '${new URL('../runtime/core.mjs', import.meta.url).href}';
    if(process.argv[2]!=='uninstall') throw new Error('unexpected command');
    openVersionSession(process.argv[process.argv.indexOf('--root')+1]).close();
  `,
    );
    const run = () =>
      spawnSync('/bin/bash', [uninstall, '--quiet'], { env, encoding: 'utf8' });
    for (const path of [base, dataHome]) {
      const release = pathOperationLock(path);
      try {
        assert.notEqual(run().status, 0);
      } finally {
        release();
      }
    }
    assert.equal(run().status, 0);
    assert.equal(lstatSync(dataHome).mode & 0o777, 0o775);
    assert.equal(lstatSync(fallbackHome).mode & 0o777, 0o775);
  },
);
