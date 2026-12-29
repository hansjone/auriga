#!/usr/bin/env node
/**
 * Linux Desktop tray. Owns `cli.mjs launch --stdin-control` the same way the
 * Windows WinForms tray does: native system tray icon + menu via
 * auriga-tray-indicator.py (with automatic notify-send fallback when no
 * graphical indicator toolkit is present), local DSH UI, updates, and clean exit.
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
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  clearInterval,
  clearTimeout,
  setInterval,
  setTimeout,
} from 'node:timers';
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

function readPendingVersion(root) {
  try {
    const raw = readFileSync(
      join(root, 'desktop-pending', 'release.json'),
      'utf8',
    );
    const parsed = JSON.parse(raw);
    return typeof parsed?.version === 'string' && parsed.version.trim()
      ? parsed.version.trim()
      : null;
  } catch {
    return null;
  }
}

async function approvePendingUpdate(root) {
  try {
    const { stdout } = await query(
      nodeBin(root),
      [cliPath(root), 'update', 'approve', '--root', root],
      { timeout: 15000, maxBuffer: 65536 },
    );
    const parsed = JSON.parse(stdout);
    return Boolean(parsed?.approved);
  } catch {
    return false;
  }
}

function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function readTrayInfo(root) {
  let version = null;
  let product = BRAND;
  let dataHome = null;
  let logsDir = root;
  try {
    const ver = currentVersion(root);
    const manifest = readJsonFile(join(root, 'versions', ver, 'manifest.json'));
    if (typeof manifest?.bundleVersion === 'string')
      version = manifest.bundleVersion;
    if (typeof manifest?.product === 'string') product = manifest.product;
  } catch {
    /* ignore missing manifest */
  }
  const install = readJsonFile(join(root, 'install.json'));
  if (typeof install?.dataHome === 'string' && install.dataHome) {
    dataHome = install.dataHome;
    logsDir = join(install.dataHome, 'logs');
  }
  const binding = readJsonFile(join(root, 'desktop-origin.json'));
  const origin =
    typeof binding?.origin === 'string' && binding.origin.trim()
      ? binding.origin.trim()
      : null;
  const update = readJsonFile(join(root, 'desktop-update.json')) || {};
  const updateEnabled =
    typeof update.enabled === 'boolean' ? update.enabled : true;
  const autoDownload =
    typeof update.autoDownload === 'boolean' ? update.autoDownload : true;
  const availableVersion =
    typeof update?.available?.version === 'string' &&
    update.available.version.trim()
      ? update.available.version.trim()
      : null;
  const pendingVersion = readPendingVersion(root);
  return {
    product,
    version,
    dataHome,
    logsDir,
    origin,
    updateEnabled,
    autoDownload,
    availableVersion,
    pendingVersion,
    restartRequired: Boolean(pendingVersion),
  };
}

function normalizeLocaleTag(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase().replaceAll('_', '-');
  if (!trimmed) return null;
  if (trimmed === 'zh' || trimmed.startsWith('zh-')) return 'zh';
  if (trimmed === 'en' || trimmed.startsWith('en-')) return 'en';
  return null;
}

function readDshLocaleFromDataHome(dataHome) {
  if (!dataHome) return null;
  const file = join(dataHome, 'cordis.patch.yml');
  try {
    if (!existsSync(file)) return null;
    const source = readFileSync(file, 'utf8');
    const trimmed = source.trimStart();
    if (trimmed.startsWith('[')) {
      try {
        const rows = JSON.parse(trimmed);
        if (Array.isArray(rows)) {
          let found = null;
          for (const row of rows) {
            if (
              row?.id === 'locale' &&
              typeof row?.config?.preference === 'string'
            ) {
              const norm = normalizeLocaleTag(row.config.preference);
              if (norm) found = norm;
            }
          }
          if (found) return found;
        }
      } catch {
        // Fall through to YAML scan.
      }
    }
    let found = null;
    let itemId = null;
    let itemPref = null;
    let inItem = false;
    let inConfig = false;
    let configIndent = 0;
    const commit = () => {
      if (inItem && itemId === 'locale' && itemPref) found = itemPref;
      itemId = null;
      itemPref = null;
      inConfig = false;
    };
    for (const rawLine of source.split(/\r?\n/)) {
      const line = rawLine.replace(/\s+#.*$/, '');
      const t = line.trim();
      if (!t || t === '---' || t === '...') {
        if (t === '...') commit();
        continue;
      }
      const item = /^-\s+(.*)$/.exec(line);
      if (item) {
        commit();
        inItem = true;
        const rest = item[1].trim();
        const idM = /^id\s*:\s*['"]?([^'"]+)['"]?\s*$/.exec(rest);
        if (idM) itemId = idM[1].trim();
        else if (/^config\s*:\s*\{/.test(rest)) {
          const inlineM = /preference\s*:\s*['"]?([A-Za-z0-9_-]+)['"]?/.exec(
            rest,
          );
          if (inlineM) itemPref = normalizeLocaleTag(inlineM[1]);
        } else if (/^config\s*:\s*$/.test(rest)) {
          inConfig = true;
          configIndent = 2;
        }
        continue;
      }
      if (!inItem) continue;
      const indent = /^(\s*)/.exec(line)[1].length;
      if (indent === 0) {
        commit();
        inItem = false;
        continue;
      }
      if (inConfig && indent <= configIndent) inConfig = false;
      if (inConfig) {
        const pref = /^preference\s*:\s*['"]?([A-Za-z0-9_-]+)['"]?\s*$/.exec(t);
        if (pref) {
          const norm = normalizeLocaleTag(pref[1]);
          if (norm) itemPref = norm;
        }
        continue;
      }
      const subId = /^id\s*:\s*['"]?([^'"]+)['"]?\s*$/.exec(t);
      if (subId) {
        itemId = subId[1].trim();
        continue;
      }
      const inline =
        /^config\s*:\s*\{.*preference\s*:\s*['"]?([A-Za-z0-9_-]+)['"]?/.exec(t);
      if (inline) {
        const norm = normalizeLocaleTag(inline[1]);
        if (norm) itemPref = norm;
        continue;
      }
      if (/^config\s*:\s*$/.test(t)) {
        inConfig = true;
        configIndent = indent;
      }
    }
    commit();
    return found;
  } catch {
    return null;
  }
}

function trayUseEnglish(dataHome) {
  const fromDsh = readDshLocaleFromDataHome(dataHome);
  if (fromDsh) return fromDsh === 'en';
  const envLang =
    process.env.AURIGA_LOCALE ||
    process.env.LC_ALL ||
    process.env.LC_MESSAGES ||
    process.env.LANG ||
    '';
  const norm = normalizeLocaleTag(envLang.split('.')[0]);
  if (norm) return norm === 'en';
  return true;
}

function tFor(en, zh, enText) {
  return en ? enText : zh;
}

function platformText(state, reason, en = false) {
  switch (state) {
    case 'authenticated':
      return tFor(en, '平台已连接', 'Platform connected');
    case 'login_required':
      return tFor(en, '需要登录平台', 'Platform sign-in required');
    case 'connecting':
      return tFor(en, '正在连接平台…', 'Connecting to platform...');
    case 'unconfigured':
      return tFor(en, '平台未配置', 'Platform not configured');
    case 'error':
      return tFor(
        en,
        `平台连接异常（${reason || 'unknown'}）`,
        `Platform error (${reason || 'unknown'})`,
      );
    default:
      return reason
        ? tFor(
            en,
            `平台连接暂不可用（${reason}）`,
            `Platform unavailable (${reason})`,
          )
        : tFor(en, '平台连接状态未知', 'Platform status unknown');
  }
}

function autostartDesktopPath(root) {
  const digest = createHash('sha256').update(root).digest('hex').slice(0, 16);
  const configHome = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return join(configHome, 'autostart', `auriga-desktop-${digest}.desktop`);
}

function isAutostartEnabled(root) {
  return existsSync(autostartDesktopPath(root));
}

// Keep the installer's GTK/KDE/GNOME precedence when the user recreates
// the XDG entry. Source only the helper packaged alongside this tray.
function desktopIcon(bin) {
  const black = join(bin, 'auriga.png');
  const white = join(bin, 'auriga-white.png');
  if (!existsSync(white)) return black;
  const helper = fileURLToPath(
    new URL('../launcher/shell-integration.sh', import.meta.url),
  );
  const result = spawnSync(
    '/bin/bash',
    ['-c', 'source "$1" && desktop_icon "$2"', 'auriga', helper, bin],
    { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] },
  );
  return result.status === 0 && result.stdout === white + '\n' ? white : black;
}

export function setAutostartEnabled(root, enabled) {
  const file = autostartDesktopPath(root);
  if (!enabled) {
    rmSync(file, { force: true });
    return false;
  }
  mkdirSync(dirname(file), { recursive: true });
  const launcherBin = join(root, 'bin', 'auriga-desktop');
  const icon = desktopIcon(join(root, 'bin'));
  const content = [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    `Name=${BRAND}`,
    'Comment=Auriga DSH desktop client',
    `Exec="${launcherBin}"`,
    `Icon=${icon}`,
    'Terminal=false',
    'Categories=Development;Office;',
    'StartupNotify=false',
    '',
  ].join('\n');
  writeFileSync(file, content, 'utf8');
  return true;
}

async function runCliJson(root, cliArgs, timeoutMs = 120000) {
  const { stdout } = await query(nodeBin(root), [cliPath(root), ...cliArgs], {
    timeout: timeoutMs,
    maxBuffer: 1024 * 1024,
  });
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i]);
    } catch {
      /* scan earlier line */
    }
  }
  return null;
}

function copyTextToClipboard(text) {
  for (const [cmd, cmdArgs] of [
    ['wl-copy', []],
    ['xclip', ['-selection', 'clipboard']],
    ['xsel', ['--clipboard', '--input']],
  ]) {
    const res = spawnSync(cmd, cmdArgs, {
      input: text,
      encoding: 'utf8',
      stdio: ['pipe', 'ignore', 'ignore'],
      timeout: 2000,
    });
    if (res.status === 0) return true;
  }
  return false;
}

function openPathWithDesktop(targetPath) {
  try {
    mkdirSync(targetPath, { recursive: true });
  } catch {
    /* ignore */
  }
  try {
    const child = spawn('xdg-open', [targetPath], {
      detached: true,
      stdio: 'ignore',
    });
    child.on('error', () => {});
    child.unref();
  } catch {
    /* ignore */
  }
}

function resolveTrayIcon(root) {
  const candidates = [
    join(dirname(fileURLToPath(import.meta.url)), 'auriga.png'),
    join(root, 'bin', 'auriga.png'),
  ];
  return candidates.find(existsSync) || '';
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
  let indicator;
  let indicatorReady = false;
  let stopping = false;
  let restartingForUpdate = false;
  let busyAction = null;
  let killTimer;
  let pendingTimer;
  let notifiedPendingVersion = null;
  let appliedVersion = null;
  let pendingTargetVersion = null;
  let versionBeforeRestart = null;
  let platformReason = null;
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
  function armKillTimer(ms) {
    clearTimeout(killTimer);
    killTimer = setTimeout(killGroup, ms);
    killTimer.unref();
  }
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    pushTrayState();
    launcher?.stdin.end('stop\n');
    // The runtime owns normal shutdown (5s DSH grace + 5s tree cleanup).
    // Only a stuck launcher and its isolated group need this final fallback.
    armKillTimer(30000);
  };
  const enNow = () => trayUseEnglish(readTrayInfo(root).dataHome);
  const tr = (zh, enText) => tFor(enNow(), zh, enText);
  const pushTrayState = () => {
    if (!indicatorReady || !indicator || indicator.killed) return;
    const info = readTrayInfo(root);
    const en = trayUseEnglish(info.dataHome);
    const L = (zh, enText) => tFor(en, zh, enText);
    const busy = Boolean(busyAction || restartingForUpdate || stopping);
    let statusLabel = L('正在启动…', 'Starting...');
    if (stopping) statusLabel = L('正在退出…', 'Exiting...');
    else if (restartingForUpdate)
      statusLabel = L('正在重启安装更新…', 'Restarting to install update...');
    else if (busyAction === 'checking')
      statusLabel = L('正在检查更新…', 'Checking for updates...');
    else if (busyAction === 'downloading')
      statusLabel = L('正在下载更新…', 'Downloading update...');
    else if (busyAction === 'resetting-python')
      statusLabel = L(
        '正在重置 Python 环境…',
        'Resetting Python environment...',
      );
    else if (busyAction === 'diagnosing')
      statusLabel = L('正在诊断启动…', 'Running startup diagnostics...');
    else if (dshUrl)
      statusLabel = info.version
        ? L(`运行中 (v${info.version})`, `Running (v${info.version})`)
        : L('运行中', 'Running');

    let tooltip = info.version ? `${BRAND} — v${info.version}` : BRAND;
    if (info.restartRequired) {
      tooltip = L(
        `${BRAND} — 新版本 v${info.pendingVersion} 已就绪，点击重启更新`,
        `${BRAND} — v${info.pendingVersion} ready, click to restart and update`,
      );
    } else if (info.availableVersion) {
      tooltip = L(
        `${BRAND} — 发现新版本 v${info.availableVersion}`,
        `${BRAND} — Update v${info.availableVersion} available`,
      );
    }

    const menu = [
      {
        id: 'open',
        label: L('打开 Auriga', 'Open Auriga'),
        enabled: !stopping,
        bold: true,
      },
      {
        id: 'fallback-login',
        label: L('浏览器登录（备用）', 'Browser sign-in (fallback)'),
        visible: platformState !== 'authenticated',
        enabled: Boolean(launcher && !stopping && !restartingForUpdate),
      },
      { label: statusLabel, enabled: false },
      {
        label: platformText(platformState, platformReason, en),
        enabled: false,
      },
      { type: 'separator' },
      {
        id: 'check-update',
        label: L('检查更新', 'Check for updates'),
        enabled: !busy,
      },
      {
        id: 'download-update',
        label: info.availableVersion
          ? L(
              `立即更新 (v${info.availableVersion})`,
              `Update now (v${info.availableVersion})`,
            )
          : L('立即更新', 'Update now'),
        visible: Boolean(info.availableVersion && !info.restartRequired),
        enabled: !busy,
      },
      {
        id: 'restart-update',
        label: info.pendingVersion
          ? L(
              `立即重启并更新 (v${info.pendingVersion})`,
              `Restart to update (v${info.pendingVersion})`,
            )
          : L('重启以完成更新', 'Restart to complete update'),
        visible: info.restartRequired,
        enabled: !stopping && !restartingForUpdate && !busyAction,
        bold: true,
      },
      { type: 'separator' },
      {
        label: L('设置', 'Settings'),
        enabled: !stopping,
        submenu: [
          {
            id: 'toggle-autostart',
            label: L('开机自动启动', 'Launch at sign-in'),
            checked: isAutostartEnabled(root),
            enabled: !stopping,
          },
          {
            id: 'toggle-auto-check',
            label: L('自动检查更新', 'Automatically check for updates'),
            checked: info.updateEnabled,
            enabled: !busy,
          },
          {
            id: 'toggle-auto-download',
            label: L(
              '自动下载并预备更新（重启生效）',
              'Automatically download and prepare updates (apply on restart)',
            ),
            checked: info.autoDownload,
            enabled: !busy,
          },
          { type: 'separator' },
          {
            id: 'copy-origin',
            label: L(
              `平台地址：${info.origin || '未配置'}`,
              `Platform URL: ${info.origin || 'Not configured'}`,
            ),
            enabled: Boolean(info.origin),
          },
          {
            id: 'reset-python',
            label: L(
              '重置个人 Python 环境',
              'Reset personal Python environment',
            ),
            enabled: !busy,
          },
        ],
      },
      {
        id: 'diagnose-startup',
        label: L('诊断客户端启动', 'Diagnose startup'),
        enabled: !busy,
      },
      {
        id: 'open-logs',
        label: L('打开日志目录', 'Open logs folder'),
        enabled: !stopping,
      },
      {
        id: 'about',
        label: L(`关于 ${BRAND}`, `About ${BRAND}`),
        enabled: true,
      },
      { type: 'separator' },
      { id: 'exit', label: L('退出', 'Exit'), enabled: !stopping },
    ];

    try {
      indicator.stdin.write(
        JSON.stringify({
          type: 'state',
          icon: resolveTrayIcon(root),
          tooltip,
          menu,
        }) + '\n',
      );
    } catch {
      /* ignore closed pipe */
    }
  };

  const checkPendingNotification = () => {
    if (stopping || restartingForUpdate) return;
    const pendingVersion = readPendingVersion(root);
    pushTrayState();
    if (!pendingVersion) {
      notifiedPendingVersion = null;
      return;
    }
    if (pendingVersion !== notifiedPendingVersion) {
      notifiedPendingVersion = pendingVersion;
      notify(
        tr(
          `新版本 v${pendingVersion} 已准备就绪，请在托盘菜单或客户端内点击“立即重启并更新”完成升级。`,
          `Version v${pendingVersion} is ready. Click "Restart to update" in the tray menu or app to finish upgrading.`,
        ),
      );
    }
  };
  const triggerUpdateRestart = async (currentLauncher) => {
    pendingTargetVersion = readPendingVersion(root);
    try {
      versionBeforeRestart = currentVersion(root);
    } catch {
      versionBeforeRestart = null;
    }
    pushTrayState();
    notify(
      tr('正在重启以完成 Auriga 更新…', 'Restarting to apply Auriga update...'),
    );
    const approved = await approvePendingUpdate(root);
    if (stopping || launcher !== currentLauncher) return;
    if (!approved) {
      restartingForUpdate = false;
      pushTrayState();
      notify(
        tr(
          '无法确认待安装的更新，请稍后重试。',
          'Could not confirm the pending update. Please try again later.',
        ),
      );
      return;
    }
    currentLauncher.stdin.end('stop\n');
    // Applying a pending update during shutdown may extract and verify files.
    armKillTimer(180000);
  };

  const handleTrayAction = async (actionId) => {
    if (stopping) return;
    switch (actionId) {
      case 'open':
        openRequested = true;
        maybeOpen();
        return;
      case 'fallback-login':
        launcher?.stdin.write('login-fallback\n');
        return;
      case 'restart-update':
        if (
          !restartingForUpdate &&
          !busyAction &&
          launcher &&
          existsSync(join(root, 'desktop-pending', 'release.json'))
        ) {
          restartingForUpdate = true;
          void triggerUpdateRestart(launcher);
        }
        return;
      case 'check-update':
        if (busyAction || restartingForUpdate) return;
        busyAction = 'checking';
        pushTrayState();
        try {
          const result = await runCliJson(
            root,
            ['update', 'check', '--root', root],
            60000,
          );
          const avail =
            typeof result?.available === 'string' && result.available.trim()
              ? result.available.trim()
              : typeof result?.available?.version === 'string' &&
                  result.available.version.trim()
                ? result.available.version.trim()
                : '';
          if (avail)
            notify(
              tr(
                `发现新版本 v${avail}，可在托盘菜单点击“立即更新”。`,
                `Update v${avail} available. Click "Update now" in the tray menu.`,
              ),
            );
          else notify(tr('当前已是最新版本。', 'You are up to date.'));
        } catch {
          notify(
            tr(
              '检查更新失败，请检查网络连接或查看日志。',
              'Failed to check for updates. Check your network connection or view logs.',
            ),
          );
        } finally {
          busyAction = null;
          pushTrayState();
        }
        return;
      case 'download-update':
        if (busyAction || restartingForUpdate) return;
        busyAction = 'downloading';
        pushTrayState();
        notify(
          tr(
            '正在后台下载并校验更新包…',
            'Downloading and verifying update in the background...',
          ),
        );
        try {
          await runCliJson(
            root,
            ['update', 'download', '--root', root],
            600000,
          );
          const readyVer = readPendingVersion(root);
          if (readyVer) {
            notifiedPendingVersion = readyVer;
            notify(
              tr(
                `新版本 v${readyVer} 已准备就绪，请点击“立即重启并更新”。`,
                `Version v${readyVer} is ready. Click "Restart to update".`,
              ),
            );
          } else {
            notify(tr('更新包下载完成。', 'Update download complete.'));
          }
        } catch {
          notify(
            tr(
              '下载更新失败，请稍后重试。',
              'Failed to download update. Please try again later.',
            ),
          );
        } finally {
          busyAction = null;
          pushTrayState();
        }
        return;
      case 'toggle-autostart':
        try {
          const next = setAutostartEnabled(root, !isAutostartEnabled(root));
          notify(
            next
              ? tr('已开启开机自动启动', 'Launch at sign-in enabled')
              : tr('已关闭开机自动启动', 'Launch at sign-in disabled'),
          );
        } catch {
          notify(
            tr(
              '无法修改开机自动启动配置。',
              'Could not change launch at sign-in setting.',
            ),
          );
        }
        pushTrayState();
        return;
      case 'toggle-auto-check': {
        if (busyAction || restartingForUpdate) return;
        const info = readTrayInfo(root);
        busyAction = 'checking';
        pushTrayState();
        try {
          await runCliJson(
            root,
            [
              'update',
              'configure',
              '--root',
              root,
              '--enabled',
              info.updateEnabled ? 'false' : 'true',
            ],
            30000,
          );
        } catch {
          notify(
            tr(
              '修改自动检查更新设置失败。',
              'Failed to change automatic update check setting.',
            ),
          );
        } finally {
          busyAction = null;
          pushTrayState();
        }
        return;
      }
      case 'toggle-auto-download': {
        if (busyAction || restartingForUpdate) return;
        const info = readTrayInfo(root);
        busyAction = 'checking';
        pushTrayState();
        try {
          await runCliJson(
            root,
            [
              'update',
              'configure',
              '--root',
              root,
              '--auto-download',
              info.autoDownload ? 'false' : 'true',
            ],
            30000,
          );
        } catch {
          notify(
            tr(
              '修改自动下载更新设置失败。',
              'Failed to change automatic update download setting.',
            ),
          );
        } finally {
          busyAction = null;
          pushTrayState();
        }
        return;
      }
      case 'copy-origin': {
        const info = readTrayInfo(root);
        if (info.origin) {
          const copied = copyTextToClipboard(info.origin);
          notify(
            copied
              ? tr(
                  `已复制平台地址：${info.origin}`,
                  `Copied platform URL: ${info.origin}`,
                )
              : tr(`平台地址：${info.origin}`, `Platform URL: ${info.origin}`),
          );
        }
        return;
      }
      case 'reset-python':
        if (busyAction || restartingForUpdate) return;
        busyAction = 'resetting-python';
        pushTrayState();
        notify(
          tr(
            '正在重置个人 Python 环境…',
            'Resetting personal Python environment...',
          ),
        );
        try {
          await runCliJson(root, ['python', 'reset', '--root', root], 180000);
          notify(
            tr(
              '个人 Python 环境已重置。',
              'Personal Python environment has been reset.',
            ),
          );
        } catch {
          notify(
            tr(
              '重置个人 Python 环境失败，请查看日志。',
              'Failed to reset personal Python environment. Please check logs.',
            ),
          );
        } finally {
          busyAction = null;
          pushTrayState();
        }
        return;
      case 'diagnose-startup':
        if (busyAction || restartingForUpdate) return;
        busyAction = 'diagnosing';
        pushTrayState();
        try {
          const diag = await runCliJson(
            root,
            ['diagnostics', 'startup', '--root', root],
            30000,
          );
          notify(
            diag?.ok === false
              ? tr(
                  `启动诊断发现异常：${diag.summary || diag.code || '请查看日志'}`,
                  `Startup diagnostics found an issue: ${diag.summary || diag.code || 'check logs'}`,
                )
              : tr('客户端启动诊断正常。', 'Startup diagnostics passed.'),
          );
        } catch {
          notify(
            tr(
              '启动诊断执行失败，请查看日志。',
              'Failed to run startup diagnostics. Please check logs.',
            ),
          );
        } finally {
          busyAction = null;
          pushTrayState();
        }
        return;
      case 'open-logs':
        openPathWithDesktop(readTrayInfo(root).logsDir);
        return;
      case 'about': {
        const info = readTrayInfo(root);
        notify(
          `${info.product} ${info.version ? 'v' + info.version : ''}${info.dataHome ? tr('\n数据目录：', '\nData directory: ') + info.dataHome : ''}`,
        );
        return;
      }
      case 'exit':
        shutdown();
        return;
      default:
        return;
    }
  };

  const startIndicator = () => {
    const customCmd = process.env.AURIGA_LINUX_TRAY_INDICATOR;
    const helperScript = join(
      dirname(fileURLToPath(import.meta.url)),
      'auriga-tray-indicator.py',
    );
    if (!customCmd && !existsSync(helperScript)) return;
    if (!customCmd && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)
      return;
    try {
      const cmd = customCmd || 'python3';
      const cmdArgs = customCmd ? [] : [helperScript, resolveTrayIcon(root)];
      const child = spawn(cmd, cmdArgs, {
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      indicator = child;
      child.stdin.on('error', () => {});
      child.on('error', () => {
        if (indicator === child) {
          indicatorReady = false;
          indicator = undefined;
        }
      });
      child.on('exit', () => {
        if (indicator === child) {
          indicatorReady = false;
          indicator = undefined;
        }
      });
      const out = createInterface({ input: child.stdout, crlfDelay: Infinity });
      out.on('line', (line) => {
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          return;
        }
        if (msg?.event === 'ready') {
          indicatorReady = true;
          pushTrayState();
        } else if (msg?.event === 'action' && typeof msg.id === 'string') {
          void handleTrayAction(msg.id);
        }
      });
    } catch {
      /* gracefully fall back to notify-send */
    }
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
  startIndicator();
  pendingTimer = setInterval(checkPendingNotification, 15000);
  pendingTimer.unref();
  try {
    for (;;) {
      const updateRestartKey = randomBytes(16).toString('hex');
      const currentLauncher = spawn(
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
        {
          detached: true,
          stdio: ['pipe', 'pipe', 'pipe', ownerFd],
          env: {
            ...process.env,
            AURIGA_TRAY_UPDATE_RESTART_KEY: updateRestartKey,
          },
        },
      );
      launcher = currentLauncher;
      currentLauncher.stdin.on('error', () => {}); // EPIPE if the runtime already exited.
      checkPendingNotification();
      const lines = createInterface({
        input: currentLauncher.stdout,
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
            platformReason =
              typeof event.reason === 'string' ? event.reason : null;
            pushTrayState();
            maybeOpen();
          }
          if (event?.event === 'fallback-login' && event.opened)
            notify(tr('已打开平台登录页', 'Opened platform sign-in page'));
          if (
            event?.event === 'update-restart' &&
            event.key === updateRestartKey &&
            !stopping &&
            !restartingForUpdate &&
            existsSync(join(root, 'desktop-pending', 'release.json'))
          ) {
            restartingForUpdate = true;
            void triggerUpdateRestart(currentLauncher);
          }
          if (event?.event === 'update') {
            if (restartingForUpdate) armKillTimer(180000);
            if (event.phase === 'applied' && typeof event.version === 'string')
              appliedVersion = event.version;
            else if (event.phase === 'failed')
              notify(
                tr(
                  '更新安装失败，已保留当前版本。',
                  'Update failed. Your current version was preserved.',
                ),
              );
          }
        } else {
          const url = authorizationUrl(line);
          if (url) {
            dshUrl = url;
            pushTrayState();
            maybeOpen();
          }
        }
      });

      const errors = createInterface({
        input: currentLauncher.stderr,
        crlfDelay: Infinity,
      });
      let migrationFailure, proxyFailure;
      errors.on('line', (line) => {
        const safe = stripVTControlCharacters(line).replace(
          /token=\S+/gi,
          'token=[已隐藏]',
        );
        const failure =
          /^(?:Auriga DSH 启动失败。)?\[(?:desktop\.)?strict_proxy_(invalid|unavailable|port|restart)\]$/.exec(
            safe,
          );
        if (failure) {
          const en = enNow();
          const L = (zh, enText) => tFor(en, zh, enText);
          proxyFailure = {
            invalid: L(
              '代理设置缺失或已更改，已阻止启动。请检查代理配置并完全退出后重新打开。',
              'Proxy configuration is missing or changed; startup blocked. Check proxy settings and restart.',
            ),
            unavailable: L(
              '系统网络隔离不可用，已阻止启动。请检查 Linux 命名空间支持和用户权限。',
              'System network isolation is unavailable; startup blocked. Check Linux namespace support and permissions.',
            ),
            port: L(
              '本机端口配置无效，已阻止启动。请检查桌面服务端口。',
              'Local port configuration is invalid; startup blocked. Check desktop service ports.',
            ),
            restart: L(
              '代理设置已更改。请完全退出后重新打开客户端。',
              'Proxy settings changed. Exit completely and reopen the client.',
            ),
          }[failure[1]];
        }
        if (safe.endsWith('[desktop.https_migration_failed]'))
          migrationFailure = tr(
            'HTTPS 迁移失败。请核对签名迁移配置、HTTPS 服务和站点证书链后重启。',
            'HTTPS migration failed. Verify signed migration config, HTTPS service, and certificates, then restart.',
          );
        else if (safe.endsWith('[desktop.https_identity_mismatch]'))
          migrationFailure = tr(
            'HTTPS 迁移失败。站点身份与签名授权不符，请联系站点管理员。',
            'HTTPS migration failed. Site identity does not match signed authorization; contact your site administrator.',
          );
        if (
          safe === '[desktop.https_migration_failed]' ||
          safe === '[desktop.https_identity_mismatch]'
        )
          notify(
            migrationFailure +
              tr(
                '继续使用原平台地址。',
                ' Continuing with the previous platform URL.',
              ),
          );
        process.stderr.write(safe + '\n');
      });

      // Descendants may still own stdout/stderr after a launcher failure.
      const [code] = await once(currentLauncher, 'exit');
      clearTimeout(killTimer);
      killTimer = undefined;
      killGroup();
      currentLauncher.stdout.destroy();
      currentLauncher.stderr.destroy();
      if (restartingForUpdate && !stopping) {
        restartingForUpdate = false;
        platformState = undefined;
        dshUrl = undefined;
        openRequested = true;
        notifiedPendingVersion = null;
        let versionAfterRestart = null;
        try {
          versionAfterRestart = currentVersion(root);
        } catch {
          versionAfterRestart = null;
        }
        const upgradedVersion =
          appliedVersion ||
          (versionBeforeRestart &&
          versionAfterRestart &&
          versionAfterRestart !== versionBeforeRestart
            ? pendingTargetVersion
            : null);
        appliedVersion = null;
        pendingTargetVersion = null;
        versionBeforeRestart = null;
        if (upgradedVersion)
          notify(
            tr(
              `Auriga 已更新至 v${upgradedVersion}`,
              `Auriga updated to v${upgradedVersion}`,
            ),
          );
        continue;
      }
      if (!stopping) {
        notify(
          proxyFailure ??
            migrationFailure ??
            tr(
              `Desktop 已退出 (${code ?? 'signal'})`,
              `Desktop exited (${code ?? 'signal'})`,
            ),
        );
        process.exitCode = code ?? 1;
      }
      break;
    }
  } finally {
    clearInterval(pendingTimer);
    clearTimeout(killTimer);
    if (indicator && !indicator.killed) {
      try {
        indicator.stdin.end(JSON.stringify({ type: 'quit' }) + '\n');
      } catch {
        /* ignore */
      }
      try {
        indicator.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    }
    process.off('SIGINT', shutdown);
    process.off('SIGTERM', shutdown);
    const closed = new Promise((resolve) => server.close(resolve));
    for (const close of handoffs) close();
    for (const socket of stopClients) socket.end('1');
    await closed;
  }
}

if (
  import.meta.main ??
  resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)
) {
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
}
