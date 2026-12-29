import { BRAND_NAME } from './brand.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  realpathSync,
  unlinkSync,
} from 'node:fs';
import {
  basename,
  dirname,
  join,
  parse,
  posix as posixPath,
  resolve,
  win32 as win32Path,
} from 'node:path';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { assertLocalPath, durableJson, seedBootId } from './host-lock.mjs';
import { parseStrictJson } from './json.mjs';
import { execWinHelper } from './win-helper.mjs';

const REMOTE_FS =
  /^(nfs|nfs4|cifs|smb|smbfs|fuse\.sshfs|fuse\.davfs|fuse\.rclone|afs|9p)$/i;

const ps = (code) =>
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '$ErrorActionPreference="Stop"; ' + code,
    ],
    {
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

let cachedNtfs = null;
let cachedStartupProcesses = null;

function resolveRealWindowsPath(target) {
  let probe = resolve(target);
  const missing = [];
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) return resolve(target);
    missing.unshift(basename(probe));
    probe = parent;
  }
  const realBase = realpathSync
    .native(probe)
    .replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, '');
  return missing.length ? join(realBase, ...missing) : realBase;
}

const ntfsRetryWaitBuffer = new Int32Array(new SharedArrayBuffer(4));
const syncSleep = (ms) => {
  if (ms > 0) Atomics.wait(ntfsRetryWaitBuffer, 0, 0, ms);
};

function summarizeHelperFailure(error) {
  const parts = [];
  if (
    typeof error?.code === 'string' &&
    /^[A-Z0-9_.-]{1,32}$/i.test(error.code)
  )
    parts.push(`code:${error.code}`);
  if (Number.isInteger(error?.status) && error.status !== 0)
    parts.push(`exit:${error.status}`);
  if (
    typeof error?.signal === 'string' &&
    /^[A-Z0-9_]{1,16}$/i.test(error.signal)
  )
    parts.push(`sig:${error.signal}`);
  return parts.length > 0 ? parts.join('|') : 'helper_failed';
}

function validateNtfsInfo(
  info,
  targetPath,
  driveRoot = '',
  pathApi = win32Path,
) {
  if (info.type !== 3 || info.fs !== 'NTFS') {
    const err = new Error(
      `only local fixed NTFS volumes are supported (drive=${driveRoot || 'unknown'}, type=${info.type}, fs=${info.fs || 'unknown'})`,
    );
    err.ntfsValidationFailure = true;
    throw err;
  }
  if (info.reparse) {
    if (
      !info.reparsePath ||
      pathApi.resolve(info.reparsePath).toLowerCase() ===
        pathApi.resolve(targetPath).toLowerCase()
    ) {
      const err = new Error(
        `reparse point rejected: ${info.reparsePath || targetPath}`,
      );
      err.ntfsValidationFailure = true;
      throw err;
    }
  }
}

/**
 * Run a single native helper invocation at startup to collect NTFS validation,
 * host bootId, and the initial process snapshot in one shot (~150-200ms total
 * instead of 10+ sequential PowerShell cold starts).
 */
export function primeStartupProbe(home) {
  if (process.platform !== 'win32') return false;
  assertLocalPath(home);
  const realHome = resolveRealWindowsPath(home);
  let raw;
  try {
    raw = execWinHelper(['startup-probe', realHome], { timeout: 15000 });
  } catch (error) {
    if (error?.ntfsValidationFailure) throw error;
    return false;
  }
  if (raw === null) return false;
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return false;
  }
  if (data.ntfs) {
    validateNtfsInfo(data.ntfs, realHome, parse(realHome).root);
    cachedNtfs = { home: realHome.toLowerCase(), at: performance.now() };
  }
  if (data.bootId) seedBootId(data.bootId);
  if (Array.isArray(data.processes)) {
    const me = data.processes.find((p) => p.pid === process.pid);
    if (me && Number.isFinite(Date.parse(me.createdAt))) {
      ownIdentity = me;
      cachedStartupProcesses = { list: data.processes, at: performance.now() };
    }
  }
  return true;
}

function linuxBootSeconds() {
  const text = readFileSync('/proc/stat', 'utf8');
  const line = text.split('\n').find((row) => row.startsWith('btime '));
  if (!line) throw new Error('unable to read boot time');
  const value = Number(line.slice(6).trim());
  if (!Number.isFinite(value) || value < 1)
    throw new Error('invalid boot time');
  return value;
}

function linuxClockTicks() {
  try {
    const value = Number(
      execFileSync('getconf', ['CLK_TCK'], {
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim(),
    );
    if (Number.isFinite(value) && value > 0) return value;
  } catch {
    /* fall through */
  }
  return 100;
}

function assertLocalLinuxVolume(home) {
  const absolute = resolve(home);
  if (!absolute.startsWith('/') || absolute.startsWith('//'))
    throw new Error('invalid local path');
  let current = '/';
  for (const part of absolute.slice(1).split('/').filter(Boolean)) {
    current = join(current, part);
    if (!existsSync(current)) continue;
    if (lstatSync(current).isSymbolicLink())
      throw new Error('reparse point rejected');
  }
  const real = realpathSync.native(existsSync(absolute) ? absolute : home);
  const mounts = readFileSync('/proc/mounts', 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(' ');
      return { mount: parts[1]?.replace(/\\040/g, ' '), fs: parts[2] };
    })
    .filter((row) => row.mount && row.fs)
    .sort((a, b) => b.mount.length - a.mount.length);
  const match = mounts.find((row) => {
    if (real === row.mount) return true;
    // Root mount is "/" — prefix must stay a single slash, not "//".
    const prefix = row.mount === '/' ? '/' : row.mount + '/';
    return real.startsWith(prefix);
  });
  if (!match) throw new Error('unable to resolve local volume');
  if (REMOTE_FS.test(match.fs))
    throw new Error('only local fixed volumes are supported');
}

export function assertNTFS(home, options = {}) {
  const platform = options.platform ?? process.platform;
  if (platform === 'win32' && process.platform !== 'win32') {
    if (
      typeof home !== 'string' ||
      !win32Path.isAbsolute(home) ||
      home.startsWith('\\\\')
    )
      throw new Error(`local absolute path required: ${home}`);
  } else {
    assertLocalPath(home);
  }
  if (platform === 'linux') {
    assertLocalLinuxVolume(home);
    return;
  }
  if (platform !== 'win32')
    throw new Error(
      'Desktop guardian requires local Windows NTFS or Linux volume',
    );
  const realHome = options.realPath
    ? options.realPath(home)
    : resolveRealWindowsPath(home);
  const useCache =
    !options.execHelper && !options.runPs && options.platform === undefined;
  if (
    useCache &&
    cachedNtfs &&
    cachedNtfs.home === realHome.toLowerCase() &&
    performance.now() - cachedNtfs.at < 5000
  )
    return;
  const root = win32Path.parse(realHome).root;
  if (!/^[A-Za-z]:\\$/.test(root))
    throw new Error(`invalid local drive: ${realHome}`);
  const execHelper = options.execHelper ?? execWinHelper;
  const runPs = options.runPs ?? ps;
  const sleep = options.sleep ?? syncSleep;
  const retryDelays = options.retryDelays ?? [500, 1500];
  let helperError;
  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    try {
      const helperOut = execHelper(['ntfs-check', realHome], {
        timeout: 15000,
      });
      if (helperOut === null) {
        helperError = undefined;
        break;
      }
      validateNtfsInfo(JSON.parse(helperOut), realHome, root, win32Path);
      if (useCache)
        cachedNtfs = { home: realHome.toLowerCase(), at: performance.now() };
      return;
    } catch (error) {
      if (error?.ntfsValidationFailure) throw error;
      helperError = error;
      if (attempt < retryDelays.length) sleep(retryDelays[attempt]);
    }
  }
  const drive = root[0];
  let info;
  try {
    info = JSON.parse(
      runPs(
        `$d=Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${drive}:'"; @{type=[int]$d.DriveType; fs=$d.FileSystem}|ConvertTo-Json -Compress`,
      ),
    );
  } catch (psError) {
    if (helperError && psError && typeof psError === 'object') {
      if (!psError.code && typeof helperError.code === 'string')
        psError.code = helperError.code;
      psError.helperDetail = summarizeHelperFailure(helperError);
    }
    throw psError;
  }
  if (info.type !== 3 || info.fs !== 'NTFS')
    throw new Error(
      `only local fixed NTFS volumes are supported (drive=${root}, type=${info.type}, fs=${info.fs || 'unknown'})`,
    );
  // Allow legitimate local ancestor redirections (e.g. C:\Users -> D:\Users);
  // only reject when the target directory itself is a reparse point.
  const targetExists = options.targetExists ?? existsSync;
  if (targetExists(realHome)) {
    const literal = "'" + realHome.replaceAll("'", "''") + "'";
    if (
      runPs(
        `if ((Get-Item -LiteralPath ${literal} -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { 'reparse' }`,
      ).trim()
    )
      throw new Error(`reparse point rejected: ${realHome}`);
  }
  if (useCache)
    cachedNtfs = { home: realHome.toLowerCase(), at: performance.now() };
}

function parseLinuxStat(pid) {
  const raw = readFileSync(`/proc/${pid}/stat`, 'utf8');
  const close = raw.lastIndexOf(')');
  if (close < 0) return null;
  const rest = raw.slice(close + 2).split(' ');
  // fields after comm: 1=state … 2=ppid … 20=starttime (1-based from start of rest → index 19)
  const parent = Number(rest[1]);
  const startTicks = Number(rest[19]);
  if (
    !Number.isSafeInteger(parent) ||
    parent < 0 ||
    !Number.isFinite(startTicks)
  )
    return null;
  let executable = null;
  try {
    executable = realpathSync.native(`/proc/${pid}/exe`);
  } catch {
    executable = null;
  }
  const createdAt = new Date(
    (linuxBootSeconds() + startTicks / linuxClockTicks()) * 1000,
  ).toISOString();
  return {
    pid: Number(pid),
    parent,
    createdAt,
    executable,
  };
}

function linuxProcessList() {
  const list = [];
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const info = parseLinuxStat(name);
      if (info) list.push(info);
    } catch {
      /* process exited */
    }
  }
  return list;
}

function observedIdentity(processes, pid) {
  const entry = processes.find((p) => p.pid === pid);
  if (entry && !Number.isFinite(Date.parse(entry.createdAt)))
    throw new Error('managed process identity unavailable');
  return entry;
}
function windowsSnapshot(value) {
  const list = Array.isArray(value) ? value : [value];
  if (!observedIdentity(list, process.pid))
    throw new Error('incomplete Windows process inventory');
  return list;
}
export function processList() {
  if (
    cachedStartupProcesses &&
    performance.now() - cachedStartupProcesses.at < 1500
  ) {
    const list = cachedStartupProcesses.list;
    cachedStartupProcesses = null;
    return list;
  }
  if (process.platform === 'linux') return linuxProcessList();
  const helperOut = execWinHelper(['proc-list'], { timeout: 15000 });
  if (helperOut !== null) {
    return windowsSnapshot(JSON.parse(helperOut));
  }
  const output = ps(
    "@(Get-CimInstance Win32_Process | ForEach-Object { @{pid=[int]$_.ProcessId; parent=[int]$_.ParentProcessId; createdAt=$_.CreationDate.ToUniversalTime().ToString('o'); executable=$_.ExecutablePath} }) | ConvertTo-Json -Compress",
  );
  return windowsSnapshot(JSON.parse(output));
}
let ownIdentity;
export function processIdentity(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1)
    throw new Error('invalid process id');
  if (pid === process.pid && ownIdentity) return ownIdentity;
  try {
    if (process.platform === 'linux') {
      const identity = parseLinuxStat(pid);
      if (pid === process.pid) ownIdentity = identity;
      return identity;
    }
    const helperOut = execWinHelper(['proc-info', String(pid)], {
      timeout: 15000,
    });
    const output = (
      helperOut !== null
        ? helperOut
        : ps(
            `$p=Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p -and $p.CreationDate) { @{pid=[int]$p.ProcessId; createdAt=$p.CreationDate.ToUniversalTime().ToString('o'); executable=$p.ExecutablePath} | ConvertTo-Json -Compress }`,
          )
    ).trim();
    const identity = output ? JSON.parse(output) : null;
    if (pid === process.pid) ownIdentity = identity;
    return identity;
  } catch {
    return null;
  }
}
export const sameProcess = (a, b) =>
  a && b && a.pid === b.pid && a.createdAt === b.createdAt;
const same = sameProcess;
export function notifySharedRestart() {
  notifyDesktop('共享技能状态已更新，Desktop 正在重新启动，建议新建会话。');
}
function notifyDesktop(message) {
  console.error(message);
  if (process.platform === 'win32')
    spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$w=New-Object -ComObject WScript.Shell; $null=$w.Popup('${message.replaceAll("'", "''")}',8,'${BRAND_NAME}',64)`,
      ],
      { windowsHide: true, timeout: 10000, stdio: 'ignore' },
    );
  else if (process.platform === 'linux')
    spawnSync(
      'notify-send',
      ['--app-name=' + BRAND_NAME, BRAND_NAME, message],
      { timeout: 10000, stdio: 'ignore' },
    );
}

export class ProcessTree {
  constructor(home, list = processList) {
    this.directory = join(home, 'auriga', 'guardian');
    this.file = join(this.directory, 'process.json');
    this.list = list;
    assertLocalPath(this.directory);
    assertLocalPath(this.file);
    mkdirSync(this.directory, { recursive: true });
    this.record = existsSync(this.file)
      ? parseStrictJson(readFileSync(this.file), true)
      : { schemaVersion: 1, launcher: null, root: null, children: [] };
    if (
      this.record.schemaVersion !== 1 ||
      !Array.isArray(this.record.children) ||
      Object.keys(this.record).sort().join() !==
        'children,launcher,root,schemaVersion'
    )
      throw new Error('unknown process journal');
    for (const item of [
      this.record.root,
      this.record.launcher,
      ...this.record.children,
    ].filter(Boolean)) {
      if (
        !Number.isSafeInteger(item.pid) ||
        item.pid < 1 ||
        !Number.isFinite(Date.parse(item.createdAt))
      )
        throw new Error('invalid process identity');
    }
  }
  save() {
    durableJson(this.file, this.record);
  }
  singleton() {
    const directory = join(this.directory, 'supervisor.lock.d');
    assertLocalPath(directory);
    const owner = join(directory, 'owner.json');
    const processes = this.list();
    const me = observedIdentity(processes, process.pid);
    if (!me) throw new Error('cannot establish launcher identity');
    try {
      mkdirSync(directory);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      assertLocalPath(owner);
      const old = parseStrictJson(readFileSync(owner), true);
      if (
        !old.token ||
        !old.process ||
        !Number.isSafeInteger(old.process.pid) ||
        old.process.pid < 1 ||
        !Number.isFinite(Date.parse(old.process.createdAt))
      )
        throw new Error('unknown supervisor lock');
      if (
        same(observedIdentity(processes, old.process.pid), old.process) ||
        (this.list === processList &&
          same(processIdentity(old.process.pid), old.process))
      )
        throw new Error('guardian already running');
      // No writer can start through this launcher until the new singleton is acquired.
      const retired = `${directory}.${randomUUID()}.retired`;
      if (JSON.parse(readFileSync(owner)).token !== old.token)
        throw new Error('supervisor changed');
      renameSync(directory, retired);
      unlinkSync(join(retired, 'owner.json'));
      rmdirSync(retired);
      mkdirSync(directory);
    }
    const token = randomUUID();
    durableJson(owner, { token, process: me });
    this.record.launcher = me;
    this.save();
    return () => {
      if (JSON.parse(readFileSync(owner)).token !== token)
        throw new Error('supervisor ownership lost');
      unlinkSync(owner);
      rmdirSync(directory);
    };
  }
  attach(pid) {
    // Query only the newly spawned PID (~20-50ms) instead of enumerating every process on the host.
    const info =
      this.list === processList
        ? processIdentity(pid)
        : this.list().find((p) => p.pid === pid);
    if (!info)
      throw new Error('DSH exited before process identity was recorded');
    this.record.root = info;
    this.record.children = [];
    this.save();
  }
  refresh({ stopping = false } = {}) {
    const processes = this.list();
    const known = [this.record.root, ...this.record.children].filter(Boolean);
    // A restricted system process is normal. An unreadable managed PID or
    // potential descendant cannot be used as evidence of a successful stop.
    const unresolved = new Set();
    const readable = (entry) => {
      if (!entry) return false;
      if (Number.isFinite(Date.parse(entry.createdAt))) return true;
      if (stopping) throw new Error('managed process identity unavailable');
      unresolved.add(entry.pid);
      return false;
    };
    const live = known.filter((p) => {
      const current = processes.find((x) => x.pid === p.pid);
      return readable(current) && same(current, p);
    });
    const ids = new Set(live.map((p) => p.pid));
    for (let changed = true; changed;) {
      changed = false;
      for (const p of processes)
        if (
          ids.has(p.parent) &&
          !ids.has(p.pid) &&
          readable(p) &&
          Date.parse(p.createdAt) >=
            Date.parse(live.find((parent) => parent.pid === p.parent).createdAt)
        ) {
          live.push(p);
          ids.add(p.pid);
          changed = true;
        }
    }
    const children = live.filter((p) => !same(p, this.record.root));
    // Background sampling may be incomplete. Keep every previously confirmed
    // child whose PID is still present but unreadable until a fresh stop check.
    for (const child of this.record.children)
      if (unresolved.has(child.pid)) children.push(child);
    if (JSON.stringify(children) !== JSON.stringify(this.record.children)) {
      this.record.children = children;
      this.save();
    }
    return live;
  }
  async stopTree({
    platform = process.platform,
    run = spawnSync,
    wait = delay,
  } = {}) {
    if (!this.record.root && this.record.children.length === 0) return;
    // Windows can report a just-terminated process in the next snapshot.
    // Share a short confirmation window across the entire tree. Never issue a
    // second kill, swallow a failed inventory or forget a live writer.
    const checks = [50, 150, 300, 500];
    let deadline;
    const confirmed = async (stopped) => {
      if (await stopped()) return true;
      if (platform !== 'win32') return false;
      deadline ??= performance.now() + 1000;
      while (checks.length) {
        const remaining = deadline - performance.now();
        if (remaining <= 0) break;
        await wait(Math.min(remaining, checks.shift()));
        if (await stopped()) return true;
      }
      return false;
    };
    const live = this.refresh({ stopping: true });
    this.stoppedWriters = [this.record.root, ...this.record.children].filter(
      Boolean,
    );
    // A parent can create another writer between taskkill and its final
    // exit. Expand the journal from *each* snapshot while ancestry is known.
    // Only signal the original targets. Wait for late children or fail closed.
    const observedTree = () => {
      const observed = this.refresh({ stopping: true });
      for (const writer of observed) {
        if (!this.stoppedWriters.some((p) => same(p, writer)))
          this.stoppedWriters.push(writer);
      }
      return observed;
    };
    for (const owned of live) {
      const current = (
        platform === 'win32' ? observedTree() : this.list()
      ).find((p) => p.pid === owned.pid);
      if (!same(current, owned)) continue;
      if (platform === 'linux') {
        try {
          process.kill(owned.pid, 'SIGTERM');
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
        continue;
      }
      const result = run(
        'taskkill.exe',
        ['/PID', String(owned.pid), '/T', '/F'],
        {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 15000,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      if (
        result.status !== 0 &&
        !(await confirmed(() => !observedTree().some((p) => same(p, owned))))
      )
        throw new Error('owned process tree stop failed');
    }
    if (platform === 'linux' && live.length > 0) {
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline && !(await this.isStopped()))
        await delay(100);
      for (const owned of [this.record.root, ...this.record.children].filter(
        Boolean,
      )) {
        if (
          !same(
            this.list().find((p) => p.pid === owned.pid),
            owned,
          )
        )
          continue;
        try {
          process.kill(owned.pid, 'SIGKILL');
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
      }
    }
    if (
      live.length > 0 &&
      !(await confirmed(() =>
        platform === 'win32' ? observedTree().length === 0 : this.isStopped(),
      ))
    )
      throw new Error('owned processes remain alive');
    this.record.root = null;
    this.record.children = [];
    this.save();
  }
  async reapOrphanDsh(rootDir, { kill, platform = process.platform } = {}) {
    if (!rootDir || typeof rootDir !== 'string') return 0;
    let processes;
    try {
      processes = this.list();
    } catch {
      return 0;
    }
    if (!Array.isArray(processes) || processes.length === 0) return 0;
    const isWin = platform === 'win32';
    const pathApi = isWin ? win32Path : posixPath;
    const norm = (p) =>
      isWin ? pathApi.resolve(p).toLowerCase() : pathApi.resolve(p);
    const sep = isWin ? '\\' : '/';
    const rootPrefix = norm(rootDir).replace(/[\\/]+$/, '') + sep;
    const byPid = new Map(processes.map((p) => [p.pid, p]));
    const ancestors = new Set([process.pid]);
    let cursor = byPid.get(process.pid);
    for (let i = 0; i < 32 && cursor && cursor.parent > 0; i++) {
      if (ancestors.has(cursor.parent)) break;
      ancestors.add(cursor.parent);
      cursor = byPid.get(cursor.parent);
    }
    const tracked = new Set();
    if (Number.isSafeInteger(this.record.root?.pid))
      tracked.add(this.record.root.pid);
    for (const child of this.record.children || []) {
      if (Number.isSafeInteger(child?.pid)) tracked.add(child.pid);
    }
    const isBundledNode = (execPath) => {
      if (!execPath.startsWith(rootPrefix)) return false;
      const rel = execPath.slice(rootPrefix.length);
      const parts = rel.split(isWin ? /\\+/ : /\/+/).filter(Boolean);
      if (
        parts[0] !== 'versions' ||
        parts[2] !== 'upstream' ||
        parts[3] !== 'node'
      )
        return false;
      if (isWin) return parts.length === 5 && parts[4] === 'node.exe';
      return parts.length === 6 && parts[4] === 'bin' && parts[5] === 'node';
    };
    // Require an explicit DSH entry script; bare --profile is too common on helpers.
    const dshCmdline = (cmdline) =>
      typeof cmdline === 'string' &&
      (cmdline.includes('desktop-dsh.mjs') ||
        cmdline.includes('dsh-shutdown.mjs'));
    const readCmdline = (pid) => {
      try {
        if (platform === 'linux') {
          return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(
            /\0/g,
            ' ',
          );
        }
        if (platform === 'win32') {
          const output = ps(
            `$p=Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { $p.CommandLine }`,
          ).trim();
          return output || null;
        }
      } catch {
        /* best-effort */
      }
      return null;
    };
    // Protect the current launcher's descendants only (not pid 1 / system reapers
    // that appear in the upward ancestor walk after a crashed previous parent).
    const underLauncher = (proc) => {
      let cur = proc;
      for (let i = 0; i < 32 && cur; i++) {
        if (cur.parent === process.pid) return true;
        if (!Number.isSafeInteger(cur.parent) || cur.parent <= 1) return false;
        cur = byPid.get(cur.parent);
        if (!cur) return false;
      }
      return false;
    };
    const orphans = processes.filter((p) => {
      if (
        !Number.isSafeInteger(p?.pid) ||
        p.pid < 1 ||
        ancestors.has(p.pid) ||
        tracked.has(p.pid) ||
        typeof p.executable !== 'string' ||
        !p.executable
      )
        return false;
      if (underLauncher(p)) return false;
      const execPath = norm(p.executable);
      if (!isBundledNode(execPath)) return false;
      const cmdline =
        typeof p.commandLine === 'string'
          ? p.commandLine
          : typeof p.cmdline === 'string'
            ? p.cmdline
            : readCmdline(p.pid);
      if (cmdline != null && cmdline !== '') return dshCmdline(cmdline);
      // No cmdline: only reap true orphans (parent gone from the process list).
      return !byPid.has(p.parent);
    });
    let reaped = 0;
    for (const orphan of orphans) {
      try {
        if (kill) {
          await kill(orphan);
        } else if (isWin) {
          spawnSync('taskkill.exe', ['/PID', String(orphan.pid), '/T', '/F'], {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 15000,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
        } else {
          process.kill(orphan.pid, 'SIGTERM');
        }
        reaped++;
      } catch {
        // Best-effort cleanup of lingering orphan DSH; never block fresh startup.
      }
    }
    return reaped;
  }
  async isStopped() {
    const known = [this.record.root, ...this.record.children].filter(Boolean);
    if (known.length === 0) return true;
    const processes = this.list();
    return !known.some((p) => same(observedIdentity(processes, p.pid), p));
  }
}
