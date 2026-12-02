#!/usr/bin/env node
/**
 * Linux Desktop tray substitute. Owns `cli.mjs launch --stdin-control` the same
 * way the Windows WinForms tray does: open the local DSH UI, forward stop /
 * login-fallback, and exit cleanly. Uses notify-send instead of a system tray
 * icon until a native indicator is added.
 */
import { execFile, spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmdirSync,
  realpathSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { once } from 'node:events';
import { homedir, userInfo } from 'node:os';
import { createInterface } from 'node:readline';
import { promisify, stripVTControlCharacters } from 'node:util';
import { createConnection, createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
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

const query = promisify(execFile);

async function defaultBrowser() {
  // GIO and xdg-mime explicitly distinguish the HTTP handler from text/html.
  for (const [tool, args] of [
    ['xdg-mime', ['query', 'default', 'x-scheme-handler/http']],
    ['gio', ['mime', 'x-scheme-handler/http']],
    ['xdg-settings', ['get', 'default-web-browser']],
  ]) {
    try {
      const { stdout } = await query(tool, args, {
        timeout: 2000,
        maxBuffer: 65536,
        env: { ...process.env, LC_ALL: 'C' },
      });
      const id =
        tool === 'gio'
          ? /^Default application for [^\n]+?: (.+)$/m.exec(stdout)?.[1]
          : stdout.trim();
      if (id && /^[A-Za-z0-9_][A-Za-z0-9_.+-]*\.desktop$/.test(id)) return id;
    } catch {
      /* Try the other desktop resolver. */
    }
  }
}

function browserEntry(id) {
  const dirs = [
    process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'),
    ...(process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':'),
  ];
  return dirs
    .filter(isAbsolute)
    .map((dir) => join(dir, 'applications', id))
    .find(existsSync);
}

async function launchBrowser(id, desktopFile, target) {
  const launchers = [['gtk-launch', [id, target]]];
  if (desktopFile) launchers.push(['gio', ['launch', desktopFile, target]]);
  for (const [tool, args] of launchers) {
    const child = spawn(tool, args, { detached: true, stdio: 'ignore' });
    child.unref();
    try {
      const [code] = await once(child, 'exit');
      if (code === 0) return true;
    } catch {
      /* The display may provide only one launch utility. */
    }
  }
  return false;
}

function redirectDocument(url) {
  // Both destinations are constructed from loopback hosts and URL-safe tokens.
  return (
    '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=' +
    url.href +
    '">'
  );
}

async function openUi(dirs, url, handoffs, initializedDirs) {
  let file;
  const route = '/' + randomUUID();
  const landing = new URL(route, url);
  let used = false;
  // A real same-site document initiates the exchange so the browser can send
  // DSH's SameSite=Strict cookie on its redirect back to the application.
  const bridge = createHttpServer((req, res) => {
    const accepted =
      !used &&
      req.method === 'GET' &&
      req.url === route &&
      req.headers.host === landing.host;
    res.writeHead(accepted ? 200 : 404, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      Connection: 'close',
    });
    if (!accepted) return res.end();
    used = true;
    res.end(redirectDocument(url), close);
  });
  function close() {
    clearTimeout(timer);
    handoffs.delete(close);
    bridge.close();
    bridge.closeAllConnections();
    if (file) {
      rmSync(file, { force: true });
      removeEmptyDirectory(dirname(file));
    }
  }
  const timer = setTimeout(close, 60000);
  timer.unref();
  handoffs.add(close);
  try {
    // IPv6 URLs include square brackets; localhost keeps its browser hostname
    // while the server itself binds only an IP loopback interface.
    bridge.listen(0, url.hostname === '[::1]' ? '::1' : '127.0.0.1');
    await once(bridge, 'listening');
    if (!handoffs.has(close)) return;
    landing.port = String(bridge.address().port);
    const id = await defaultBrowser();
    if (!handoffs.has(close)) return;
    if (id) {
      const entry = browserEntry(id);
      const dir = browserDirectory(dirs, entry);
      if (!initializedDirs.has(dir)) {
        clearHandoffs(dir);
        initializedDirs.add(dir);
      }
      file = join(privateDirectory(dir), 'handoff-' + randomUUID() + '.html');
      writeFileSync(file, redirectDocument(landing), {
        flag: 'wx',
        mode: 0o600,
      });
      if ((await launchBrowser(id, entry, pathToFileURL(file).href)) || used)
        return;
    }
    notify(
      '无法打开默认浏览器。请配置桌面默认浏览器，并安装 GIO 或 GTK 桌面启动工具，然后再次点击 Auriga DSH。',
    );
  } catch (error) {
    close();
    throw error;
  }
  close();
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

function protectedParent(path) {
  if (!path || !isAbsolute(path) || !existsSync(path)) return;
  const real = realpathSync(path);
  const stat = lstatSync(real);
  if (
    stat.isDirectory() &&
    stat.uid === process.getuid() &&
    !(stat.mode & 0o022)
  )
    return real;
}

function privateDirectory(dir) {
  if (!dir) throw new Error('需要当前用户拥有且其他用户不可写入的本地主目录。');
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const stat = lstatSync(dir);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid() ||
    (stat.mode & 0o777) !== 0o700
  )
    throw new Error('桌面运行目录必须仅供当前用户访问。');
  return dir;
}

const privateSessionHint =
  '请重新登录 Linux 图形会话以建立 /run/user/<UID> 私有目录，或由账户所有者取消主目录的组和其他用户写权限（chmod go-w "$HOME"），再点击 Auriga DSH。';

function trayDirectories(root) {
  const digest = createHash('sha256')
    .update(realpathSync(root))
    .digest('hex')
    .slice(0, 24);
  const state = JSON.parse(readFileSync(join(root, 'install.json'), 'utf8'));
  const loginHome = userInfo().homedir;
  const accountHome = protectedParent(loginHome);
  const home = existsSync(loginHome) ? accountHome : protectedParent(homedir());
  const runtime = '/run/user/' + process.getuid();
  const st = lstatSync(runtime, { throwIfNoEntry: false });
  const privateRuntime =
    st?.isDirectory() &&
    st.uid === process.getuid() &&
    (st.mode & 0o777) === 0o700
      ? runtime
      : undefined;
  const controlParent =
    protectedParent(state.dataHome) ?? accountHome ?? privateRuntime;
  if (!controlParent)
    throw Object.assign(new Error(privateSessionHint), {
      code: 'desktop.no_private_control',
    });
  const name = 'Auriga DSH Login-' + digest;
  return {
    control: privateDirectory(join(controlParent, '.auriga-tray-' + digest)),
    browser: home && join(home, name),
    runtime: privateRuntime,
    name,
  };
}

// A confined Snap may read its own session runtime tree even when its user's
// login home is group-writable. Use only the selected desktop entry's instance.
function browserDirectory(dirs, entry) {
  if (dirs.browser) return dirs.browser;
  if (!dirs.runtime) throw new Error(privateSessionHint);
  const instance =
    entry &&
    /^X-SnapInstanceName=([a-z0-9][a-z0-9-]*(?:_[a-z0-9]+)?)\r?$/m.exec(
      readFileSync(entry, 'utf8'),
    )?.[1];
  const parent = instance
    ? privateDirectory(join(dirs.runtime, 'snap.' + instance))
    : dirs.runtime;
  return join(parent, dirs.name);
}

function removeEmptyDirectory(dir) {
  try {
    rmdirSync(dir);
  } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error;
  }
}

function clearHandoffs(dir) {
  if (!dir || !existsSync(dir)) return;
  const stat = lstatSync(dir);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid() ||
    (stat.mode & 0o777) !== 0o700
  )
    return;
  for (const name of readdirSync(dir)) {
    if (/^handoff-[a-f0-9-]+\.html$/.test(name))
      rmSync(join(dir, name), { force: true });
  }
  removeEmptyDirectory(dir);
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
  const dirs = trayDirectories(root);
  // An fd-relative pathname also works for home and data paths exceeding
  // Linux's 108-byte sockaddr_un limit. Every caller opens the same directory.
  const dirFd = openSync(dirs.control, 'r');
  const socketPath = '/proc/self/fd/' + dirFd + '/control.sock';
  let fd;
  try {
    fd = openSync(join(dirs.control, 'owner.lock'), 'a', 0o600);
    const deadline = Date.now() + 35000;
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
    clearHandoffs(dirs.browser);
    if (dirs.runtime) clearHandoffs(join(dirs.runtime, dirs.name));
    if (!stop && !dirs.browser && !dirs.runtime)
      throw new Error(privateSessionHint);
    if (!stop) await runTray(root, dirs, socketPath, fd);
  } finally {
    if (fd !== undefined) closeSync(fd);
    closeSync(dirFd);
  }
}

async function runTray(root, dirs, socketPath, ownerFd) {
  if (!existsSync(join(root, 'install.json')))
    throw new Error('desktop installation missing');
  let launcher;
  let stopping = false;
  let killTimer;
  const stopClients = new Set();
  const handoffs = new Set();
  const initializedDirs = new Set();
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
    void openUi(dirs, url, handoffs, initializedDirs).catch((error) =>
      notify(
        error.message === privateSessionHint
          ? privateSessionHint
          : '无法创建私有浏览器入口，请检查桌面运行目录。',
      ),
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
      // A crashed tray closes stdin. The launcher retains the same flock until
      // its finally blocks release both installation and data-directory locks.
      { detached: true, stdio: ['pipe', 'pipe', 'pipe', ownerFd] },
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
    for (const close of handoffs) close();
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
  if (!args.stop && error.message === privateSessionHint)
    notify(privateSessionHint);
  console.error(error.message || error);
  // The uninstall CLI independently takes the installation and data locks.
  process.exit(
    args.stop && error.code === 'desktop.no_private_control' ? 3 : 1,
  );
}
