#!/usr/bin/env node
/**
 * Linux Desktop tray substitute. Owns `cli.mjs launch --stdin-control` the same
 * way the Windows WinForms tray does: open the local DSH UI, forward stop /
 * login-fallback, and exit cleanly. Uses notify-send instead of a system tray
 * icon until a native indicator is added.
 */
import { spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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

async function openUi(url) {
  for (const [command, args] of [
    ['xdg-open', [url.href]],
    ['gio', ['open', url.href]],
  ]) {
    // Browser programs can echo their arguments on failure. Keep the login URL
    // out of both diagnostics and notifications, including the fallback path.
    const browser = spawn(command, args, { detached: true, stdio: 'ignore' });
    browser.unref();
    try {
      const [code] = await once(browser, 'exit');
      if (code === 0) return;
    } catch {
      // The desktop may provide only one of these launchers.
    }
  }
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

function lockPath(root) {
  const digest = createHash('sha256')
    .update(resolve(root).toLowerCase())
    .digest('hex')
    .slice(0, 16);
  const dir = join(
    process.env.XDG_RUNTIME_DIR || '/tmp',
    'auriga-desktop-tray',
  );
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return join(dir, `lock-${digest}`);
}

function acquireSingleton(root) {
  const file = lockPath(root);
  const fd = openSync(file, 'a+', 0o600);
  try {
    // Route another desktop click to the existing launcher.
    const previous = readFileSync(file, 'utf8').trim();
    if (previous) {
      const pid = Number(previous);
      if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid) {
        let ownerAlive = false;
        try {
          process.kill(pid, 0);
          ownerAlive = true;
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
        if (ownerAlive) {
          // An activation request contains no URL or credentials.
          closeSync(openSync(file + '.open-' + pid, 'a', 0o600));
          closeSync(fd);
          return null;
        }
      }
    }
    writeFileSync(file, String(process.pid));
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  return () => {
    try {
      writeFileSync(file, '');
    } catch {
      /* ignore */
    }
    closeSync(fd);
  };
}

function stopSignalFile(root) {
  return join(
    process.env.XDG_RUNTIME_DIR || '/tmp',
    'auriga-desktop-tray',
    `stop-${createHash('sha256').update(resolve(root)).digest('hex').slice(0, 16)}`,
  );
}

async function requestStop(root) {
  const file = stopSignalFile(root);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, String(Date.now()), { mode: 0o600 });
  // Wait briefly for a running tray to notice; uninstall continues regardless.
  await delay(1500);
}

async function runTray(root) {
  if (!existsSync(join(root, 'install.json')))
    throw new Error('desktop installation missing');
  const release = acquireSingleton(root);
  if (!release) return;
  const openFile = lockPath(root) + '.open-' + process.pid;
  let launcher = null;
  let stopping = false;
  const stopFile = stopSignalFile(root);

  const send = (command) => {
    if (!launcher || launcher.killed || !launcher.stdin?.writable) return;
    try {
      launcher.stdin.write(command + '\n');
    } catch {
      /* ignore */
    }
  };

  let killTimer;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    send('stop');
    killTimer = setTimeout(() => launcher?.kill('SIGTERM'), 8000);
    killTimer.unref();
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  let platformState;
  let dshUrl;
  let openRequested = true;
  const maybeOpen = () => {
    if (stopping || !openRequested || !platformState || !dshUrl) return;
    openRequested = false;
    const url = new URL(dshUrl);
    if (platformState !== 'authenticated') url.hash = 'auriga=platform-login';
    void openUi(url);
  };
  const watcher = setInterval(() => {
    if (existsSync(stopFile) && readFileSync(stopFile, 'utf8').trim())
      shutdown();
    if (existsSync(openFile)) {
      rmSync(openFile, { force: true });
      openRequested = true;
      maybeOpen();
    }
  }, 500);
  watcher.unref();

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
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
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

  try {
    const [code] = await once(launcher, 'close');
    if (!stopping) {
      notify(`Desktop 已退出 (${code ?? 'signal'})`);
      process.exitCode = code ?? 1;
    }
  } finally {
    clearInterval(watcher);
    clearTimeout(killTimer);
    process.off('SIGINT', shutdown);
    process.off('SIGTERM', shutdown);
    rmSync(openFile, { force: true });
    if (existsSync(stopFile)) writeFileSync(stopFile, '');
    release();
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
  if (args.stop) await requestStop(root);
  else await runTray(root);
} catch (error) {
  console.error(error.message || error);
  process.exit(1);
}
