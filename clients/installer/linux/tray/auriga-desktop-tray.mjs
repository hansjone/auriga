#!/usr/bin/env node
/**
 * Linux Desktop tray substitute. Owns `cli.mjs launch --stdin-control` the same
 * way the Windows WinForms tray does: open the local DSH UI, forward stop /
 * login-fallback, and exit cleanly. Uses notify-send instead of a system tray
 * icon until a native indicator is added.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { once } from 'node:events';
import { Buffer } from 'node:buffer';
import { createInterface } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';
import { createConnection, createServer } from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { clearTimeout, setTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';

const BRAND = 'Auriga DSH';
const PORT = 12721;
const loginPrefixes = ['127.0.0.1', 'localhost', '[::1]'].map(
  (host) => `http://${host}:${PORT}/?token=`,
);

function usage() {
  console.error(`Usage:
  auriga-desktop-tray [--root <install-root>]
  auriga-desktop-tray --stop <install-root>
`);
  process.exit(2);
}

function parseArgs(argv) {
  const out = { root: null, stop: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root') {
      out.root = argv[++i];
    } else if (argv[i] === '--stop') {
      out.stop = true;
      out.root = argv[++i] ?? out.root;
    } else if (argv[i] === '--help' || argv[i] === '-h') usage();
    else if (!out.root && !argv[i].startsWith('-')) out.root = argv[i];
    else usage();
  }
  return out;
}

function notify(message) {
  try {
    const child = spawn(
      'notify-send',
      [`--app-name=${BRAND}`, BRAND, message],
      {
        stdio: 'ignore',
        detached: true,
      },
    );
    child.on('error', () => {
      console.error(message);
    });
    child.on('exit', (code) => {
      if (code !== 0) console.error(message);
    });
    child.unref();
  } catch {
    console.error(message);
  }
}

// Only accept the DSH login route on the loopback port assigned to this launcher.
function authorizationUrl(line) {
  for (const word of stripVTControlCharacters(line).split(/\s+/)) {
    const prefix = loginPrefixes.find((origin) => word.startsWith(origin));
    if (prefix && /^[A-Za-z0-9_-]+$/.test(word.slice(prefix.length)))
      return new URL(word);
  }
  return null;
}

async function openUi(dir, url) {
  // The validated URL alphabet contains no HTML attribute delimiters. External
  // opener and browser processes see only the name of this private local file.
  const file = join(dir, 'handoff-' + randomUUID() + '.html');
  writeFileSync(
    file,
    '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=' +
      url.href +
      '">',
    { flag: 'wx', mode: 0o600 },
  );
  const clean = () => rmSync(file, { force: true });
  const timer = setTimeout(clean, 60000);
  timer.unref();
  const target = pathToFileURL(file).href;
  for (const [command, args] of [
    ['xdg-open', [target]],
    ['gio', ['open', target]],
  ]) {
    const browser = spawn(command, args, { detached: true, stdio: 'ignore' });
    browser.unref();
    try {
      const [code] = await once(browser, 'exit');
      if (code === 0) return;
    } catch {
      // The desktop may provide only one of these launchers.
    }
  }
  clearTimeout(timer);
  clean();
  notify(
    '无法打开默认浏览器。请配置桌面默认浏览器并安装 xdg-utils 或 gio，然后再次点击 Auriga DSH。',
  );
}

function currentVersion(root) {
  return readFileSync(join(root, 'current.txt'), 'utf8').trim();
}

function nodeBin(root) {
  return join(
    root,
    'versions',
    currentVersion(root),
    'upstream',
    'node',
    'bin',
    'node',
  );
}

function cliPath(root) {
  return join(
    root,
    'versions',
    currentVersion(root),
    'auriga',
    'runtime',
    'cli.mjs',
  );
}

function sessionDirectory(root) {
  const uid = process.getuid();
  const digest = createHash('sha256')
    .update(realpathSync(root))
    .digest('hex')
    .slice(0, 24);
  const name = 'auriga-tray-' + uid + '-' + digest;
  const runtime = process.env.XDG_RUNTIME_DIR;
  const parent = runtime && lstatSync(runtime, { throwIfNoEntry: false });
  const privateRuntime =
    parent?.isDirectory() &&
    parent.uid === uid &&
    (parent.mode & 0o777) === 0o700 &&
    resolve(runtime) === runtime &&
    Buffer.byteLength(join(runtime, name, 'control.sock')) < 108;
  const dir = join(privateRuntime ? runtime : '/tmp', name);
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o777) !== 0o700)
    throw new Error('桌面运行目录必须仅供当前用户访问。');
  return dir;
}

function clearHandoffs(dir) {
  for (const name of readdirSync(dir)) {
    if (/^handoff-[a-f0-9-]+\.html$/.test(name))
      rmSync(join(dir, name), { force: true });
  }
}

async function request(socketPath, command) {
  const socket = createConnection(socketPath);
  socket.once('connect', () => socket.write(command));
  socket.setTimeout(command === 's' ? 35000 : 4000, () =>
    socket.destroy(new Error('桌面进程没有确认请求。')),
  );
  try {
    for await (const reply of socket) {
      if (reply.toString() === '1') return;
      break;
    }
    throw new Error('桌面进程未接受请求。');
  } finally {
    socket.destroy();
  }
}

async function desktop(root, stop) {
  const dir = sessionDirectory(root);
  const socketPath = join(dir, 'control.sock');
  const fd = openSync(join(dir, 'owner.lock'), 'a', 0o600);
  try {
    const deadline = Date.now() + 4000;
    for (;;) {
      // flock locks this open file description, shared with fd 3 in the helper.
      // The kernel releases it when the tray exits, even after SIGKILL.
      const result = spawnSync('/usr/bin/flock', ['-n', '-E', '75', '3'], {
        stdio: ['ignore', 'ignore', 'ignore', fd],
      });
      if (result.status === 0) break;
      if (result.status !== 75)
        throw new Error('桌面实例锁不可用，请检查系统的 util-linux flock。');
      try {
        await request(socketPath, stop ? 's' : 'o');
        return;
      } catch (error) {
        if (
          !['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE'].includes(
            error.code,
          ) ||
          Date.now() >= deadline
        )
          throw error;
        await delay(40);
      }
    }
    // Only the lock owner can retire files left by a crashed launcher.
    rmSync(socketPath, { force: true });
    clearHandoffs(dir);
    if (!stop) await runTray(root, dir, socketPath);
  } finally {
    closeSync(fd);
  }
}

async function runTray(root, dir, socketPath) {
  if (!existsSync(join(root, 'install.json')))
    throw new Error('desktop installation missing');
  let launcher;
  let stopping = false;
  let killTimer;
  const stopClients = new Set();
  function killGroup() {
    if (!launcher?.pid) return;
    try {
      process.kill(-launcher.pid, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    launcher?.stdin.end('stop\n');
    // The runtime owns normal shutdown (5s DSH grace + 5s tree cleanup).
    // Only a stuck launcher and its isolated group need this final fallback.
    killTimer = setTimeout(killGroup, 30000);
    killTimer.unref();
  };

  let platformState;
  let dshUrl;
  let openRequested = true;
  const maybeOpen = () => {
    if (stopping || !openRequested || !platformState || !dshUrl) return;
    openRequested = false;
    const url = new URL(dshUrl);
    if (platformState !== 'authenticated') url.hash = 'auriga=platform-login';
    void openUi(dir, url).catch(() =>
      notify('无法创建私有浏览器入口，请检查桌面运行目录。'),
    );
  };
  const server = createServer((socket) => {
    socket.on('error', () => {});
    socket.setTimeout(4000, () => socket.destroy());
    socket.once('data', (data) => {
      if (data.toString() === 's') {
        socket.setTimeout(0);
        stopClients.add(socket);
        socket.once('close', () => stopClients.delete(socket));
        shutdown();
      } else if (data.toString() === 'o' && !stopping) {
        openRequested = true;
        maybeOpen();
        socket.end('1');
      } else socket.end('0');
    });
  });
  server.listen(socketPath);
  await once(server, 'listening');
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  try {
    launcher = spawn(
      nodeBin(root),
      [
        cliPath(root),
        'launch',
        '--root',
        root,
        '--stdin-control',
        '--',
        '--no-open',
        '--port',
        String(PORT),
      ],
      { detached: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    launcher.stdin.on('error', () => {}); // EPIPE if the runtime already exited.
    const lines = createInterface({
      input: launcher.stdout,
      crlfDelay: Infinity,
    });
    lines.on('line', (line) => {
      if (line.startsWith('@@auriga ')) {
        let event;
        try {
          event = JSON.parse(line.slice('@@auriga '.length));
        } catch {
          return;
        }
        if (event?.event === 'platform' && typeof event.state === 'string') {
          platformState = event.state;
          maybeOpen();
        }
        if (event?.event === 'fallback-login' && event.opened)
          notify('已打开平台登录页');
      } else {
        const url = authorizationUrl(line);
        if (url) {
          dshUrl = url;
          maybeOpen();
        }
      }
    });

    const errors = createInterface({
      input: launcher.stderr,
      crlfDelay: Infinity,
    });
    errors.on('line', (line) => {
      const safe = stripVTControlCharacters(line).replace(
        /token=\S+/gi,
        'token=[已隐藏]',
      );
      process.stderr.write(safe + '\n');
    });

    // Descendants may still own stdout/stderr after a launcher failure.
    const [code] = await once(launcher, 'exit');
    killGroup();
    launcher.stdout.destroy();
    launcher.stderr.destroy();
    if (!stopping) {
      notify(`Desktop 已退出 (${code ?? 'signal'})`);
      process.exitCode = code ?? 1;
    }
  } finally {
    clearTimeout(killTimer);
    process.off('SIGINT', shutdown);
    process.off('SIGTERM', shutdown);
    const closed = new Promise((resolve) => server.close(resolve));
    clearHandoffs(dir);
    for (const socket of stopClients) socket.end('1');
    await closed;
  }
}

const args = parseArgs(process.argv.slice(2));
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(
  args.root ??
    process.env.AURIGA_INSTALL_DIR ??
    join(here, '..', '..', '..', '..'),
);

try {
  await desktop(root, args.stop);
} catch (error) {
  console.error(error.message || error);
  process.exit(1);
}
