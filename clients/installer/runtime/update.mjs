import {
  isZipSetupArchive,
  readSetupManifest,
  unpackSetup,
} from './setup-archive.mjs';
import { BRAND_NAME } from './brand.mjs';
/** Anonymous transport is bound to the configured platform origin. */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  renameSync,
  rmSync,
  existsSync,
  linkSync,
  openSync,
  closeSync,
  writeSync,
  statSync,
  appendFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { recordTiming } from './install-history.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { randomUUID, createHash } from 'node:crypto';
import * as winHelper from './win-helper.mjs';
import { verifyRelease, releaseDigest } from './release.mjs';
import {
  verifyPackageAsync,
  verifyPackageManifest,
  sha256File,
} from './verify.mjs';
import {
  defaultSmoke,
  install,
  isScopedCore,
  openVersionSession,
  readState,
  stageVersionDir,
  versionDir,
} from './core.mjs';
import {
  changeUpdateState,
  cleanupDownloads,
  downloadActive,
  downloadLock,
  readUpdateState,
  transferLock,
} from './update-state.mjs';
import { systemTool } from './system-tools.mjs';
import { compare } from './semver-lite.mjs';
import { updateOrigin } from './platform-origin.mjs';
import {
  rememberUpdateAttempt,
  finishUpdateAttempt,
  updateWasRolledBack,
} from './desktop-report.mjs';
import { desktopPlatform } from './desktop-platform.mjs';

function desktopHost() {
  return desktopPlatform();
}

function latestPath(channel) {
  const platform = desktopHost().target;
  const query = new URLSearchParams({ platform });
  if (channel && channel !== 'stable') query.set('channel', channel);
  return `latest?${query}`;
}

function stagedPackagePath(rootOrDir) {
  return join(rootOrDir, desktopHost().stagedPackageName);
}

const RM_RETRY = { force: true, maxRetries: 10, retryDelay: 200 };
const RM_DIR_RETRY = {
  recursive: true,
  force: true,
  maxRetries: 10,
  retryDelay: 200,
};
// A recursive fs.rm maxRetries budget applies to every nested path and
// again to its ancestors. Keep a single asynchronous budget for scratch.
async function removeScratch(path, root) {
  const start = performance.now();
  const { maxRetries, retryDelay, ...options } = RM_DIR_RETRY;
  let retries = 0;
  let lastCode;
  try {
    for (;;) {
      try {
        await rm(path, options);
        return;
      } catch (error) {
        if (
          ![
            'EBUSY',
            'EACCES',
            'EPERM',
            'ENOTEMPTY',
            'EMFILE',
            'ENFILE',
          ].includes(error.code)
        )
          throw error;
        lastCode = error.code;
        if (retries === maxRetries) throw error;
        await delay(++retries * retryDelay);
      }
    }
  } finally {
    recordTiming(
      (detail) => logUpdateTiming(root, detail),
      'scratch-cleanup',
      start,
      { retries, lastCode },
    );
  }
}

const UPDATE_ERROR_CODE_RE = /^(?:E[A-Z0-9_]{1,30}|desktop\.[a-z_]{1,40})$/;

export function supportsSystemCa(nodeVersion = process.versions.node) {
  if (
    typeof process.allowedNodeEnvironmentFlags?.has === 'function' &&
    process.allowedNodeEnvironmentFlags.has('--use-system-ca')
  )
    return true;
  const major = Number(String(nodeVersion ?? '').split('.')[0]);
  return Number.isInteger(major) && major >= 24;
}

/** Redact secrets/tokens/URL credentials while keeping actionable error context. */
export function sanitizeDiagnosticText(value, maxLen = 512) {
  if (value === undefined || value === null) return '';
  let text = String(value);
  // Redact URL embedded credentials for any scheme: scheme://user:pass@host -> scheme://user:***@host
  text = text.replace(
    /([a-z][a-z0-9+.-]*:\/\/)([^:@/\s]+):([^@/\s]+)@/gi,
    '$1$2:***@',
  );
  // Redact Authorization / Proxy-Authorization headers
  text = text.replace(
    /\b((?:proxy-)?authorization)\s*[:=]\s*[^\r\n]+/gi,
    '$1: REDACTED',
  );
  // Redact Bearer tokens
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer REDACTED');
  // Redact token/password/secret/api_key key=value and JSON/quoted pairs (strip key too so secret markers never leak)
  text = text.replace(
    /(["']?)(?:access_?|refresh_?|id_?)?(?:token|password|passwd|secret|api[_-]?key)\1\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s&;,\]"'<>]+)/gi,
    'REDACTED',
  );
  let cleaned = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    cleaned +=
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      code === 0x7f
        ? ' '
        : text[i];
  }
  text = cleaned.trim();
  if (text.length > maxLen) {
    text = text.slice(0, Math.max(0, maxLen - 3)) + '...';
  }
  return text;
}

export function describeUpdateError(error) {
  const info = {};
  if (!error) return info;
  const message = sanitizeDiagnosticText(
    error instanceof Error ? error.message : String(error),
    512,
  );
  if (message) info.message = message;
  if (Number.isInteger(error.httpStatus)) info.httpStatus = error.httpStatus;
  const cause = error.cause;
  if (cause && typeof cause === 'object') {
    if (typeof cause.code === 'string' && cause.code)
      info.causeCode = sanitizeDiagnosticText(cause.code, 64);
    const causeMessage = sanitizeDiagnosticText(
      cause instanceof Error ? cause.message : String(cause),
      512,
    );
    if (causeMessage && causeMessage !== message)
      info.causeMessage = causeMessage;
  } else if (typeof cause === 'string' && cause) {
    const causeMessage = sanitizeDiagnosticText(cause, 512);
    if (causeMessage && causeMessage !== message)
      info.causeMessage = causeMessage;
  }
  const rawDetail = error.detail ?? error.stderr;
  if (typeof rawDetail === 'string' && rawDetail.trim()) {
    info.detail = sanitizeDiagnosticText(rawDetail, 1024);
  }
  const releaseDiag = error.releaseDiagnostic ?? error.cause?.releaseDiagnostic;
  if (releaseDiag && typeof releaseDiag === 'object') {
    info.releaseCheck = {
      ...(typeof releaseDiag.reason === 'string'
        ? { reason: sanitizeDiagnosticText(releaseDiag.reason, 64) }
        : {}),
      ...(typeof releaseDiag.channel === 'string'
        ? { channel: sanitizeDiagnosticText(releaseDiag.channel, 64) }
        : {}),
      ...(typeof releaseDiag.currentVersion === 'string'
        ? {
            currentVersion: sanitizeDiagnosticText(
              releaseDiag.currentVersion,
              64,
            ),
          }
        : {}),
      ...(typeof releaseDiag.remoteVersion === 'string'
        ? {
            remoteVersion: sanitizeDiagnosticText(
              releaseDiag.remoteVersion,
              64,
            ),
          }
        : {}),
      ...(Number.isSafeInteger(releaseDiag.remoteSequence)
        ? { remoteSequence: releaseDiag.remoteSequence }
        : {}),
      ...(typeof releaseDiag.minimumVersion === 'string'
        ? {
            minimumVersion: sanitizeDiagnosticText(
              releaseDiag.minimumVersion,
              64,
            ),
          }
        : {}),
      ...(typeof releaseDiag.highestVersion === 'string'
        ? {
            highestVersion: sanitizeDiagnosticText(
              releaseDiag.highestVersion,
              64,
            ),
          }
        : {}),
      ...(Number.isSafeInteger(releaseDiag.highestSequence)
        ? { highestSequence: releaseDiag.highestSequence }
        : {}),
      ...(typeof releaseDiag.rollbackFrom === 'string'
        ? { rollbackFrom: sanitizeDiagnosticText(releaseDiag.rollbackFrom, 64) }
        : {}),
    };
  }
  const backupDiag = error.profileBackupDiagnostic;
  if (backupDiag && typeof backupDiag === 'object') {
    info.profileBackup = {
      ...(typeof backupDiag.stage === 'string'
        ? { stage: backupDiag.stage }
        : {}),
      ...(typeof backupDiag.syscall === 'string'
        ? { syscall: backupDiag.syscall }
        : {}),
      ...(typeof backupDiag.code === 'string' ? { code: backupDiag.code } : {}),
      ...(typeof backupDiag.relativePath === 'string'
        ? { relativePath: sanitizeDiagnosticText(backupDiag.relativePath, 160) }
        : {}),
    };
  }
  return info;
}

export function formatErrorChain(error) {
  if (!(error instanceof Error)) return sanitizeDiagnosticText(error, 1024);
  const parts = [];
  let cur = error;
  for (let depth = 0; cur && depth < 4; depth += 1) {
    const prefix = [];
    if (typeof cur.code === 'string' && cur.code) prefix.push(cur.code);
    if (Number.isInteger(cur.httpStatus)) prefix.push(`HTTP ${cur.httpStatus}`);
    const msg = sanitizeDiagnosticText(cur.message || String(cur), 512);
    const head = prefix.length ? `[${prefix.join(' ')}] ${msg}` : msg;
    if (head && !parts.includes(head)) parts.push(head);
    cur = cur.cause instanceof Error ? cur.cause : null;
  }
  const rawDetail = error.detail ?? error.stderr;
  const detail =
    typeof rawDetail === 'string' && rawDetail.trim()
      ? sanitizeDiagnosticText(rawDetail, 512)
      : '';
  const summary = parts.join(' <- ');
  return detail && !summary.includes(detail)
    ? `${summary} | detail: ${detail}`
    : summary;
}

function normalizeUpdateErrorCode(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  if (UPDATE_ERROR_CODE_RE.test(code)) return code;
  const causeCode =
    typeof error?.cause?.code === 'string' ? error.cause.code : '';
  if (UPDATE_ERROR_CODE_RE.test(causeCode)) return causeCode;
  return 'updateFailed';
}

function httpStatusError(message, status) {
  return Object.assign(new Error(`${message} (HTTP ${status})`), {
    code: 'desktop.update_http_error',
    httpStatus: status,
  });
}

function sanitizeLogEntry(entry) {
  const out = {};
  for (const [key, value] of Object.entries(entry ?? {})) {
    if (value === undefined) continue;
    if (typeof value === 'string') {
      const limit = key === 'detail' || key === 'stderr' ? 1024 : 512;
      out[key] = sanitizeDiagnosticText(value, limit);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function updateLogPath(root) {
  try {
    const state = readState(root);
    if (state?.dataHome && typeof state.dataHome === 'string') {
      return join(state.dataHome, 'auriga', 'logs', 'desktop-update.log');
    }
  } catch {
    /* fall back to install root when state cannot be read */
  }
  return join(root, 'desktop-update.log');
}

function writeLogLine(file, payload) {
  mkdirSync(dirname(file), { recursive: true });
  if (existsSync(file) && statSync(file).size >= 256 * 1024) {
    rmSync(file + '.1', RM_RETRY);
    renameSync(file, file + '.1');
  }
  appendFileSync(file, payload);
}

function logUpdate(root, entry) {
  const primary = updateLogPath(root);
  const fallback = join(root, 'desktop-update.log');
  const payload =
    JSON.stringify({
      at: new Date().toISOString(),
      ...sanitizeLogEntry(entry),
    }) + '\n';
  try {
    writeLogLine(primary, payload);
    return;
  } catch {
    if (primary === fallback) return;
  }
  try {
    writeLogLine(fallback, payload);
  } catch {
    /* diagnostics must not replace the operation's result */
  }
}

export function logUpdateTiming(root, detail) {
  logUpdate(root, { phase: 'timing', ...detail });
}

function logVersionRename(root) {
  return (detail) => logUpdate(root, { phase: 'version-rename', ...detail });
}

function logSmoke(root) {
  return (detail) => logUpdate(root, { phase: 'smoke', ...detail });
}

function readPendingInfo(root) {
  const queued = join(root, 'desktop-pending');
  if (!existsSync(queued)) return null;
  let release = null;
  let prepared = null;
  try {
    release = JSON.parse(readFileSync(join(queued, 'release.json'), 'utf8'));
  } catch {
    /* ignore malformed or missing release.json */
  }
  try {
    const file = join(queued, 'prepared.json');
    if (existsSync(file)) prepared = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    /* ignore malformed prepared.json */
  }
  return { release, prepared };
}

function cleanupPreparedVersion(root, packageId) {
  if (
    !packageId ||
    typeof packageId !== 'string' ||
    !/^[A-Za-z0-9.+-]{1,200}$/.test(packageId)
  )
    return;
  try {
    const state = readState(root);
    if (!state || state.current === packageId || state.previous === packageId)
      return;
    const versionsRoot = resolve(root, 'versions');
    const dir = resolve(versionDir(root, packageId));
    if (!dir.startsWith(versionsRoot + sep)) return;
    if (existsSync(dir)) {
      rmSync(dir, RM_DIR_RETRY);
    }
  } catch {
    /* best-effort cleanup of superseded/unactivated version */
  }
}

// Caller owns the transfer lock. Missing durable input cannot recover by retry.
function discardIncompletePending(root) {
  const queued = join(root, 'desktop-pending');
  if (!existsSync(queued)) return false;
  try {
    for (const name of ['release.json', desktopHost().stagedPackageName]) {
      const file = statSync(join(queued, name));
      if (!file.isFile() || file.size === 0)
        throw Object.assign(new Error('pending input incomplete'), {
          code: 'ENOENT',
        });
    }
    return false;
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
    if (!existsSync(join(root, '.auriga-desktop-install')) || !readState(root))
      throw new Error('desktop installation missing');
    const oldPreparedId = readPendingInfo(root)?.prepared?.packageId;
    rmSync(queued, RM_DIR_RETRY);
    cleanupPreparedVersion(root, oldPreparedId);
    const failure = {
      stage: 'verify-input',
      code: 'desktop.pending_incomplete',
      pathCategory: 'pending',
    };
    changeUpdateState(root, (state) => ({
      ...state,
      phase: 'failed',
      error: 'updateFailed',
      stage: failure.stage,
      failure,
      applyRetry: null,
    }));
    logUpdate(root, failure);
    finishUpdateAttempt(root, 'failed', failure.stage, failure.code);
    return true;
  }
}

export function platformUrl(origin, path, binding) {
  updateOrigin(origin, binding);
  return new URL('/api/resource/v1/desktop/' + path, origin).href;
}

function linkTreeSync(from, to) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, entry.name);
    const dst = join(to, entry.name);
    if (entry.isDirectory()) linkTreeSync(src, dst);
    else if (entry.isFile()) linkSync(src, dst);
    else throw new Error(`unsupported entry for hardlink reuse: ${src}`);
  }
}

/**
 * Determine unchanged immutable subtrees (node_modules, node binary) that can
 * be hard-linked from the current verified version on the same volume instead
 * of extracting tens of thousands of identical files. Never touches
 * `runtime/python` because it carries protected read-only ACLs.
 */
function findReusableSubtrees(oldDir, oldManifest, nextManifest) {
  if (!oldDir || !oldManifest || !nextManifest) return [];
  const subtrees = [];
  const oldTrees = new Map((oldManifest.trees ?? []).map((t) => [t.root, t]));
  for (const nextTree of nextManifest.trees ?? []) {
    const prev = oldTrees.get(nextTree.root);
    if (
      prev &&
      prev.files === nextTree.files &&
      prev.sha256 === nextTree.sha256 &&
      existsSync(join(oldDir, ...nextTree.root.split('/')))
    ) {
      subtrees.push(nextTree.root);
    }
  }
  if (
    oldManifest.upstream?.nodeZipSha256 &&
    oldManifest.upstream.nodeZipSha256 ===
      nextManifest.upstream?.nodeZipSha256 &&
    existsSync(join(oldDir, 'upstream', 'node'))
  ) {
    subtrees.push('upstream/node');
  }
  return subtrees;
}

/** Prefer archive content over host media so Linux CI can still unpack Win setup fixtures. */
function isGzipDesktopPackage(archive) {
  if (isZipSetupArchive(archive)) return false;
  if (/\.tar\.gz$/i.test(archive) || /\.tgz$/i.test(archive)) return true;
  return desktopHost().packageMedia === 'tar.gz';
}

function formatSpawnFailure(tool, res) {
  const parts = [];
  if (res?.error?.message) parts.push(`${tool} error: ${res.error.message}`);
  if (typeof res?.status === 'number' && res.status !== 0)
    parts.push(`${tool} exit=${res.status}`);
  if (typeof res?.stderr === 'string' && res.stderr.trim())
    parts.push(`${tool} stderr: ${res.stderr.trim()}`);
  return parts.join('; ');
}

/** Prefer native WinHelper on Windows when exported; otherwise tar -> python3 zipfile. */
function listZipEntries(zip) {
  const diagnostics = [];
  if (
    process.platform === 'win32' &&
    typeof winHelper.listZipEntriesViaHelper === 'function'
  ) {
    try {
      const res = winHelper.listZipEntriesViaHelper(zip);
      if (Array.isArray(res)) {
        return { status: 0, stdout: res.join('\n'), stderr: '' };
      }
      if (res && Array.isArray(res.entries)) {
        return { status: 0, stdout: res.entries.join('\n'), stderr: '' };
      }
      if (res && typeof res.status === 'number') {
        if (res.status === 0) return res;
        diagnostics.push(formatSpawnFailure('win-helper', res));
      }
    } catch (error) {
      diagnostics.push(
        `win-helper error: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const listed = spawnSync(systemTool('tar'), ['-tf', zip], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 ** 2,
  });
  if (!listed.error && listed.status === 0) return listed;
  diagnostics.push(formatSpawnFailure('tar', listed));
  const py = spawnSync(
    'python3',
    [
      '-c',
      'import zipfile,sys\nprint("\\n".join(zipfile.ZipFile(sys.argv[1]).namelist()))\n',
      zip,
    ],
    { encoding: 'utf8', maxBuffer: 32 * 1024 ** 2 },
  );
  if (!py.error && py.status === 0) return py;
  diagnostics.push(formatSpawnFailure('python3', py));
  return {
    ...py,
    status: py.status ?? 1,
    stderr: diagnostics.filter(Boolean).join(' | '),
  };
}

function extractZipArchive(
  zip,
  directory,
  excludeArgs = [],
  excludePrefixes = [],
) {
  const diagnostics = [];
  if (
    process.platform === 'win32' &&
    typeof winHelper.extractZipViaHelper === 'function'
  ) {
    try {
      const res =
        excludePrefixes.length > 0
          ? winHelper.extractZipViaHelper(zip, directory, {
              exclude: excludePrefixes,
            })
          : winHelper.extractZipViaHelper(zip, directory);
      if (res === undefined || res === true) {
        return { status: 0, stdout: '', stderr: '' };
      }
      if (res && typeof res.status === 'number') {
        if (res.status === 0) return res;
        diagnostics.push(formatSpawnFailure('win-helper', res));
      } else if (res) {
        return { status: 0, stdout: '', stderr: '' };
      }
    } catch (error) {
      diagnostics.push(
        `win-helper error: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const withTar = spawnSync(
    systemTool('tar'),
    ['-xf', zip, '-C', directory, ...excludeArgs],
    { encoding: 'utf8' },
  );
  if (!withTar.error && withTar.status === 0) return withTar;
  diagnostics.push(formatSpawnFailure('tar', withTar));
  if (excludeArgs.length) {
    return {
      ...withTar,
      stderr: diagnostics.filter(Boolean).join(' | '),
    };
  }
  const py = spawnSync(
    'python3',
    [
      '-c',
      'import zipfile,sys\nzipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])\n',
      zip,
      directory,
    ],
    { encoding: 'utf8' },
  );
  if (!py.error && py.status === 0) return py;
  diagnostics.push(formatSpawnFailure('python3', py));
  return {
    ...py,
    status: py.status ?? 1,
    stderr: diagnostics.filter(Boolean).join(' | '),
  };
}

export function extractArchive(archive, directory, { reuse = null } = {}) {
  mkdirSync(directory);
  let zip = archive;
  const gzip = isGzipDesktopPackage(archive);
  if (!gzip) {
    zip = join(directory, 'payload.zip');
    unpackSetup(archive, zip);
  }
  // Only a fully signature/hash-verified publisher archive reaches extract.
  const listed = gzip
    ? spawnSync(systemTool('tar'), ['-tzf', zip], {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 ** 2,
      })
    : listZipEntries(zip);
  const entries = (listed.stdout || '').split(/\r?\n/).filter(Boolean);
  if (
    listed.status !== 0 ||
    entries.some(
      (p) =>
        p.startsWith('/') ||
        p.includes('\\') ||
        p.includes(':') ||
        p.split('/').includes('..'),
    )
  ) {
    const detail = sanitizeDiagnosticText(
      listed.status !== 0
        ? listed.stderr || listed.error?.message || `exit=${listed.status}`
        : 'archive contains unsafe path entry',
      1024,
    );
    throw Object.assign(
      new Error(
        detail ? `unsafe update archive (${detail})` : 'unsafe update archive',
      ),
      {
        code: 'desktop.extract_failed',
        stderr: detail,
        detail,
      },
    );
  }

  const payloadDir = join(directory, 'payload');
  const reusable = reuse?.subtrees?.length ? reuse.subtrees : [];
  let extracted = false;
  if (reusable.length) {
    const excludeArgs = [];
    const excludePrefixes = [];
    for (const sub of reusable) {
      excludeArgs.push('--exclude', `payload/${sub}`);
      excludeArgs.push('--exclude', `payload/${sub}/*`);
      excludeArgs.push('--exclude', `./payload/${sub}`);
      excludeArgs.push('--exclude', `./payload/${sub}/*`);
      excludePrefixes.push(`payload/${sub}`);
    }
    const partial = gzip
      ? spawnSync(
          systemTool('tar'),
          ['-xzf', zip, '-C', directory, ...excludeArgs],
          { encoding: 'utf8' },
        )
      : extractZipArchive(zip, directory, excludeArgs, excludePrefixes);
    if (!partial.error && partial.status === 0) {
      try {
        for (const sub of reusable) {
          const src = join(reuse.sourceDir, ...sub.split('/'));
          const dst = join(payloadDir, ...sub.split('/'));
          rmSync(dst, RM_DIR_RETRY);
          linkTreeSync(src, dst);
        }
        extracted = true;
      } catch {
        // Cross-volume or ACL mismatch: fall back cleanly to full extraction.
        rmSync(payloadDir, RM_DIR_RETRY);
      }
    }
  }
  if (!extracted) {
    const result = gzip
      ? spawnSync(systemTool('tar'), ['-xzf', zip, '-C', directory], {
          encoding: 'utf8',
        })
      : extractZipArchive(zip, directory);
    if (result.error) {
      const detail = sanitizeDiagnosticText(
        result.stderr || result.error.message,
        1024,
      );
      if (detail) {
        result.error.stderr = detail;
        result.error.detail = detail;
      }
      throw result.error;
    }
    if (result.status !== 0) {
      const detail = sanitizeDiagnosticText(
        result.stderr || `exit=${result.status}`,
        1024,
      );
      throw Object.assign(
        new Error(
          detail
            ? `update archive extraction failed (${detail})`
            : 'update archive extraction failed',
        ),
        {
          code: 'desktop.extract_failed',
          stderr: detail,
          detail,
        },
      );
    }
  }
  // Only remove the intermediate ZIP peeled from a Windows setup archive.
  if (zip !== archive) rmSync(zip, RM_RETRY);
  return payloadDir;
}

/** Publish the verified resume directory as desktop-pending.
 * When superseding an already queued update, swap atomically via a backup path
 * so a transient failure never leaves the user without the previous pending update.
 * Windows AV/EDR often holds the freshly written package briefly; retry and keep
 * the resume tree if the atomic rename still cannot complete. */
async function publishPendingQueue(
  temporary,
  queued,
  {
    rename = renameSync,
    delays = [100, 250, 500, 1000, 2000, 3000, 5000, 8000],
    onRetry = () => {},
    onRenamed = () => {},
  } = {},
) {
  const renameRetry = async (from, to, operation) => {
    const start = performance.now();
    let lastCode;
    for (let attempt = 0; ; attempt++) {
      try {
        rename(from, to);
      } catch (error) {
        if (
          !['EPERM', 'EBUSY', 'EACCES'].includes(error.code) ||
          attempt >= delays.length
        )
          throw error;
        lastCode = error.code;
        onRetry(error, attempt + 1, operation, delays[attempt]);
        await delay(delays[attempt]);
        continue;
      }
      onRenamed({
        operation,
        retries: attempt,
        lastCode,
        elapsedMs: Math.round(performance.now() - start),
      });
      return;
    }
  };
  if (!existsSync(queued)) {
    await renameRetry(temporary, queued, 'publish');
    return;
  }
  const backup = `${queued}.replaced.${randomUUID().slice(0, 8)}`;
  await renameRetry(queued, backup, 'replace');
  try {
    await renameRetry(temporary, queued, 'publish');
  } catch (error) {
    try {
      if (!existsSync(queued) && existsSync(backup))
        await renameRetry(backup, queued, 'restore');
    } catch {
      /* best-effort restore of previous queued update */
    }
    throw error;
  }
  try {
    rmSync(backup, RM_DIR_RETRY);
  } catch {
    /* best-effort cleanup of replaced backup */
  }
}

export function createUpdater({
  root,
  origin,
  request,
  publicKey,
  extract = extractArchive,
  smoke,
  now = () => Date.now(),
  defer = true,
  requireApproval = false,
  random = Math.random,
  schedule = setTimeout,
  unschedule = clearTimeout,
  onState = () => {},
  rename = renameSync,
  queueRenameDelays,
  removeResume = rmSync,
}) {
  const bindingFile = join(root, 'desktop-origin.json');
  const binding = existsSync(bindingFile)
    ? JSON.parse(readFileSync(bindingFile, 'utf8'))
    : {};
  if (binding.origin && binding.origin !== origin)
    throw new Error('platform binding differs');
  updateOrigin(origin, binding);
  const load = () => readUpdateState(root);
  const change = (mutate) => {
    const saved = changeUpdateState(root, mutate);
    if (saved) onState(saved);
  };
  const current = () => {
    const state = readState(root);
    if (!state) throw new Error('desktop installation missing');
    return {
      ...state,
      version: JSON.parse(
        readFileSync(
          join(versionDir(root, state.current), 'manifest.json'),
          'utf8',
        ),
      ).bundleVersion,
    };
  };
  let busy = false,
    controller;
  if (!load().clientId)
    change((state) =>
      state.clientId ? undefined : { ...state, clientId: randomUUID() },
    );
  if (['downloading', 'verifying'].includes(load().phase))
    cleanupDownloads(root);
  const resume = join(root, '.desktop-resume');
  const progress = (phase, extra = {}) =>
    change((state) => ({ ...state, phase, ...extra }));
  const verified = (envelope, state = load()) => {
    const body = verifyRelease(envelope, {
      publicKey,
      now: now(),
      currentVersion: current().version,
      ...state.channelWatermarks?.[state.channel ?? 'stable'],
      channel: state.channel ?? 'stable',
    });
    if (body.platform !== desktopHost().target)
      throw new Error('release platform mismatch');
    return body;
  };
  const status = (state) => {
    let available = state.available ?? null;
    let body;
    try {
      const policy = available ?? state.requiredRelease;
      if (policy) body = verified(policy, state);
    } catch {
      available = null;
    }
    const pendingInfo = readPendingInfo(root);
    return {
      enabled: state.enabled !== false,
      autoDownload: state.autoDownload !== false,
      channel: state.channel ?? 'stable',
      available,
      required: !!body && compare(current().version, body.minimumVersion) < 0,
      phase: state.phase ?? 'idle',
      busy,
      transferActive:
        ['downloading', 'verifying'].includes(state.phase) &&
        downloadActive(root),
      downloading: busy && state.phase === 'downloading',
      downloadedBytes: state.downloadedBytes ?? 0,
      totalBytes: state.totalBytes ?? 0,
      error: state.error ?? null,
      stage: state.stage ?? null,
      failure: state.failure ?? null,
      manualRetryRequired: state.applyRetry?.manualRequired === true,
      applyFailures: state.applyRetry?.failures ?? 0,
      restartRequired: existsSync(join(root, 'desktop-pending')),
      pendingVersion:
        typeof pendingInfo?.release?.version === 'string'
          ? pendingInfo.release.version
          : null,
      prepared: Boolean(pendingInfo?.prepared?.packageId),
    };
  };
  const api = {
    status() {
      return status(load());
    },
    configure(enabled) {
      if (typeof enabled !== 'boolean')
        throw new Error('invalid update preference');
      change((state) => {
        if (!enabled && status(state).required)
          throw new Error('mandatory update required');
        return { ...state, enabled };
      });
      return api.status();
    },
    setAutoDownload(autoDownload) {
      if (typeof autoDownload !== 'boolean')
        throw new Error('invalid update preference');
      change((state) => ({ ...state, autoDownload }));
      return api.status();
    },
    setChannel(channel) {
      if (!['stable', 'beta'].includes(channel) || busy)
        throw new Error('invalid update channel');
      const unlock = transferLock(root);
      try {
        change((state) => {
          const current = status(state);
          if (current.required || current.restartRequired)
            throw new Error('invalid update channel');
          return { ...state, channel, available: null, requiredRelease: null };
        });
      } finally {
        unlock();
      }
      return api.status();
    },
    cancel() {
      if (busy && load().phase === 'downloading') controller?.abort();
      return api.status();
    },
    beginUpdate() {
      if (busy || !api.status().available) throw new Error('no update ready');
      void api.update().catch(() => {});
      return api.status();
    },
    async check() {
      if (busy) return api.status();
      busy = true;
      try {
        let repairUnlock;
        try {
          repairUnlock = transferLock(root);
        } catch (error) {
          if (error.code === 'desktop.in_use') return api.status();
          throw error;
        }
        try {
          discardIncompletePending(root);
        } finally {
          repairUnlock();
        }
        const observed = load();
        const channel = observed.channel ?? 'stable';
        let response;
        try {
          response = await request(
            platformUrl(origin, latestPath(channel), binding),
            {},
          );
        } catch (error) {
          logUpdate(root, {
            phase: 'check-failed',
            stage: 'check',
            code: normalizeUpdateErrorCode(error),
            ...describeUpdateError(error),
          });
          throw error;
        }
        const missing = response.status === 404;
        if (!response.ok && !missing) {
          const httpErr = httpStatusError(
            'release check failed',
            response.status,
          );
          logUpdate(root, {
            phase: 'check-failed',
            stage: 'check',
            code: httpErr.code,
            ...describeUpdateError(httpErr),
          });
          throw httpErr;
        }
        const envelope = missing
          ? null
          : JSON.parse((await bounded(response, 32768)).toString('utf8'));
        let unlock;
        try {
          unlock = transferLock(root);
        } catch (error) {
          if (error.code !== 'desktop.in_use') throw error;
          return api.status();
        }
        try {
          change((state) => {
            if ((state.channel ?? 'stable') !== channel) return;
            const queued = join(root, 'desktop-pending');
            let pendingDigest = null;
            if (existsSync(queued)) {
              const pendingInfo = readPendingInfo(root);
              const oldPreparedId = pendingInfo?.prepared?.packageId;
              if (state.applyRetry?.manualRequired) {
                if (
                  observed.checkId !== state.checkId ||
                  observed.applyRetry?.digest !== state.applyRetry.digest
                )
                  return;
                if (!missing) {
                  const active = verified(envelope, state);
                  if (releaseDigest(active) === state.applyRetry.digest)
                    return { ...state, lastCheckedAt: now() };
                }
                // A signed replacement or withdrawal retires the paused input.
                rmSync(queued, RM_DIR_RETRY);
                cleanupPreparedVersion(root, oldPreparedId);
                state = {
                  ...state,
                  applyRetry: null,
                  failure: null,
                  error: null,
                  phase: 'idle',
                };
              } else {
                if (missing) {
                  if (observed.checkId !== state.checkId) return;
                  // Server withdrew the release while user had not restarted yet.
                  rmSync(queued, RM_DIR_RETRY);
                  cleanupPreparedVersion(root, oldPreparedId);
                  return {
                    ...state,
                    available: null,
                    requiredRelease: null,
                    applyRetry: null,
                    failure: null,
                    error: null,
                    phase: 'idle',
                    checkId: randomUUID(),
                    lastCheckedAt: now(),
                  };
                }
                if (pendingInfo?.release) {
                  try {
                    const pendingBody = { ...pendingInfo.release };
                    delete pendingBody.signature;
                    pendingDigest = releaseDigest(pendingBody);
                  } catch {
                    pendingDigest = null;
                  }
                }
              }
            }
            if (missing) {
              if (observed.checkId !== state.checkId) return;
              return { ...state, available: null, checkId: randomUUID() };
            }
            const body = verified(envelope, state);
            const active = current();
            const version = active.version;
            const installed = compare(body.version, version) === 0;
            // A standalone installation may have completed a previously failed
            // update. Retire its live error, not the historical attempt/report.
            const resolvedFailure =
              installed &&
              active.current === body.packageId &&
              state.phase === 'failed' &&
              state.lastAttempt?.result === 'failed' &&
              state.lastAttempt.channel === channel &&
              state.lastAttempt.targetVersion === body.version;
            const required = compare(version, body.minimumVersion) < 0;
            const alreadyQueued =
              pendingDigest !== null && releaseDigest(body) === pendingDigest;
            if (installed && existsSync(queued)) {
              const oldPreparedId = readPendingInfo(root)?.prepared?.packageId;
              rmSync(queued, RM_DIR_RETRY);
              cleanupPreparedVersion(root, oldPreparedId);
            }
            const bucket =
              createHash('sha256')
                .update(state.clientId + ':' + body.sequence)
                .digest()
                .readUInt32BE(0) % 100;
            const eligible =
              required || bucket < (body.rolloutPercentage ?? 100);
            const available =
              eligible &&
              !installed &&
              !alreadyQueued &&
              (state.enabled !== false || required)
                ? envelope
                : null;
            const channelWatermarks = { ...state.channelWatermarks };
            if (available || installed || alreadyQueued) {
              channelWatermarks[channel] = {
                highestSequence: body.sequence,
                highestPublishedAt: body.publishedAt,
                highestVersion: body.version,
                acceptedDigest: body.sha256,
                acceptedEnvelope: releaseDigest(body),
              };
            }
            return {
              ...state,
              ...(resolvedFailure && {
                phase: 'idle',
                error: null,
                failure: null,
                stage: null,
                applyRetry: null,
                downloadedBytes: 0,
                totalBytes: 0,
              }),
              channelWatermarks,
              available,
              requiredRelease: required ? envelope : null,
              checkId: randomUUID(),
              lastCheckedAt: now(),
            };
          });
        } finally {
          unlock();
        }
        return api.status();
      } finally {
        busy = false;
      }
    },
    async update({ background = false } = {}) {
      if (busy) throw new Error('no update ready');
      busy = true;
      let unlock,
        temporary,
        retain = false,
        prestagedTargetId = null;
      let installStage = 'staging',
        previousId;
      let stageStart = performance.now(),
        timingFields;
      const finishStage = () => {
        if (installStage !== 'profile-backup')
          recordTiming(
            (detail) => logUpdateTiming(root, detail),
            installStage,
            stageStart,
            {
              operation: 'prepare',
              background,
              ...timingFields,
            },
          );
      };
      const beginStage = (stage, fields) => {
        if (stage === installStage) return;
        finishStage();
        installStage = stage;
        stageStart = performance.now();
        timingFields = fields;
      };
      const cleanResume = (dir) => removeResume(dir, RM_DIR_RETRY);
      controller = new AbortController();
      try {
        unlock = downloadLock(root);
        discardIncompletePending(root);
        const pending = load().available;
        if (!pending) throw new Error('no update ready');
        const body = verified(pending),
          state = current();
        const queued = join(root, 'desktop-pending');
        let oldPreparedId = null;
        if (existsSync(queued)) {
          const existingPending = readPendingInfo(root);
          oldPreparedId = existingPending?.prepared?.packageId ?? null;
          if (existingPending?.release) {
            try {
              const existingBody = { ...existingPending.release };
              delete existingBody.signature;
              if (releaseDigest(existingBody) === releaseDigest(body))
                throw new Error('no update ready');
            } catch (error) {
              if (error.message === 'no update ready') throw error;
            }
          }
        }
        previousId = state.current;
        rememberUpdateAttempt(root, body.version, body.channel, true);
        temporary = resume;
        const identity = join(resume, 'identity.json');
        if (
          existsSync(identity) &&
          readFileSync(identity, 'utf8') !== body.sha256
        )
          cleanResume(resume);
        mkdirSync(resume, { recursive: true });
        writeFileSync(identity, body.sha256, { mode: 0o600 });
        retain = true; // A staging failure must not discard a matching download.
        cleanResume(join(resume, 'unpacked'));
        if (process.platform === 'win32') {
          const who = spawnSync(
            systemTool('whoami'),
            ['/user', '/fo', 'csv', '/nh'],
            {
              encoding: 'utf8',
            },
          );
          const sid = who.stdout?.match(/S-1-5-[0-9-]+/)?.[0];
          if (
            !sid ||
            spawnSync(
              systemTool('icacls'),
              [temporary, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`],
              { windowsHide: true },
            ).status !== 0
          )
            throw new Error('cannot secure update staging');
        }
        const archive = stagedPackagePath(temporary);
        const savedBytes =
          statSync(archive, { throwIfNoEntry: false })?.size ?? 0;
        beginStage('download', { sizeBytes: body.sizeBytes, savedBytes });
        progress('downloading', {
          error: null,
          failure: null,
          totalBytes: body.sizeBytes,
          downloadedBytes: savedBytes > body.sizeBytes ? 0 : savedBytes,
          stage: 'download',
        });
        let lastProgress = 0,
          lastBytes = 0;
        const downloadResult = await downloadPackage(
          request,
          platformUrl(origin, `packages/${body.sequence}`, binding),
          archive,
          body.sizeBytes,
          {
            signal: controller.signal,
            onProgress: (downloadedBytes) => {
              if (
                now() - lastProgress >= 250 ||
                (lastBytes === 0 && downloadedBytes > 0) ||
                downloadedBytes === body.sizeBytes
              ) {
                lastProgress = now();
                lastBytes = downloadedBytes;
                progress('downloading', {
                  downloadedBytes,
                  stage: 'download',
                });
              }
            },
          },
        );
        // UI shows these verifying stages separately; Ed25519 on the release
        // envelope was already checked before the transfer started.
        progress('verifying', { stage: 'verify-archive' });
        beginStage('verify-archive');
        const actualSha = downloadResult?.sha256 ?? sha256File(archive);
        if (actualSha !== body.sha256) {
          retain = false;
          throw Object.assign(new Error('package SHA mismatch'), {
            code: 'desktop.archive_invalid',
          });
        }
        // Reuse verified bytes if local preparation fails.
        let payload;
        let manifest;
        let preparedMeta = null;
        const canPrestage =
          defer &&
          // Pre-staging may replace an invalid target. Leave both registered
          // versions intact until the stopped installer can preserve their logs.
          body.packageId !== state.current &&
          body.packageId !== state.previous &&
          extract === extractArchive &&
          (isZipSetupArchive(archive) || isGzipDesktopPackage(archive));
        if (canPrestage) {
          // Pre-extract, verify, protect runtime/python and pre-smoke into
          // versions/<packageId> while the current version stays running so
          // restart only needs a fast pointer switch.
          const oldDir = versionDir(root, state.current);
          let reuse = null;
          if (isZipSetupArchive(archive)) {
            try {
              const nextManifest = readSetupManifest(archive);
              const candidateDirs = [
                oldDir,
                ...(oldPreparedId && oldPreparedId !== state.current
                  ? [versionDir(root, oldPreparedId)]
                  : []),
              ].filter((d) => existsSync(join(d, 'manifest.json')));
              for (const srcDir of candidateDirs) {
                const srcManifest = JSON.parse(
                  readFileSync(join(srcDir, 'manifest.json'), 'utf8'),
                );
                const subtrees = findReusableSubtrees(
                  srcDir,
                  srcManifest,
                  nextManifest,
                );
                if (subtrees.length) {
                  reuse = { sourceDir: srcDir, subtrees };
                  break;
                }
              }
            } catch {
              /* fall back to full extraction */
            }
          }
          progress('verifying', { stage: 'extract' });
          beginStage('extract');
          const unpackedDir = join(temporary, 'unpacked');
          payload = await extract(archive, unpackedDir, { reuse });
          progress('verifying', { stage: 'verify-package' });
          beginStage('verify-package');
          const verifyConcurrency = background ? 4 : 12;
          try {
            manifest = reuse
              ? await verifyPackageAsync(payload, {
                  concurrency: verifyConcurrency,
                })
              : verifyPackageManifest(payload);
          } catch (error) {
            if (!reuse) throw error;
            // Old reusable subtree may have been damaged on disk; retry full extract.
            await removeScratch(unpackedDir, root);
            payload = await extract(archive, unpackedDir, { reuse: null });
            manifest = verifyPackageManifest(payload);
          }
          if (
            manifest.id !== body.packageId ||
            manifest.bundleVersion !== body.version
          )
            throw new Error('package ID/version mismatch');
          progress('verifying', { stage: 'prepare' });
          beginStage('prepare');
          const stagedTarget = await stageVersionDir({
            root,
            payload,
            id: body.packageId,
            signal: controller.signal,
            progress: (stage) => {
              beginStage(stage);
              progress('verifying', { stage });
            },
            onRename: logVersionRename(root),
            preverifiedManifest: manifest,
            archiveVerified: true,
          });
          prestagedTargetId = body.packageId;
          cleanResume(unpackedDir);
          let smokeVerified = false;
          if (isScopedCore(stagedTarget)) {
            progress('verifying', { stage: 'smoke' });
            beginStage('smoke');
            const smokeHome = mkdtempSync(
              join(tmpdir(), 'auriga-prestage-smoke-'),
            );
            try {
              if (smoke) smoke(stagedTarget, smokeHome);
              else
                defaultSmoke(stagedTarget, smokeHome, {
                  onSmoke: logSmoke(root),
                });
              smokeVerified = true;
            } finally {
              rmSync(smokeHome, RM_DIR_RETRY);
            }
          }
          preparedMeta = {
            packageId: body.packageId,
            version: body.version,
            releaseDigest: releaseDigest(body),
            preparedAt: now(),
            smokeVerified,
          };
        } else {
          progress('verifying', { stage: 'extract' });
          beginStage('extract');
          payload = await extract(archive, join(temporary, 'unpacked'));
          progress('verifying', { stage: 'verify-package' });
          beginStage('verify-package');
          manifest =
            extract === extractArchive
              ? verifyPackageManifest(payload)
              : await verifyPackageAsync(payload);
          if (
            manifest.id !== body.packageId ||
            manifest.bundleVersion !== body.version
          )
            throw new Error('package ID/version mismatch');
          // Applying a deferred, non-prestaged update re-verifies and extracts
          // the signed archive. Do not queue a second, unused full copy.
          if (defer && extract === extractArchive)
            await removeScratch(join(temporary, 'unpacked'), root);
        }
        progress('verifying', { stage: 'check-release' });
        beginStage('check-release');
        verified(pending); // expiry may have elapsed during the download
        // A withdrawn or replaced release must not be queued after a long transfer.
        const latestResponse = await request(
          platformUrl(origin, latestPath(body.channel), binding),
          { signal: controller.signal },
        );
        if (latestResponse.status === 404) {
          retain = false;
          throw new Error('release withdrawn');
        }
        if (!latestResponse.ok)
          throw httpStatusError(
            'release check unavailable',
            latestResponse.status,
          );
        const latest = verifyRelease(
          JSON.parse((await bounded(latestResponse, 32768)).toString('utf8')),
          { publicKey, now: now(), channel: body.channel },
        );
        if (releaseDigest(latest) !== releaseDigest(body)) {
          retain = false;
          throw new Error('release replaced');
        }
        if (defer) {
          progress('verifying', { stage: 'queue' });
          beginStage('queue');
          writeFileSync(
            join(temporary, 'release.json'),
            JSON.stringify(pending),
            { mode: 0o600 },
          );
          if (preparedMeta) {
            writeFileSync(
              join(temporary, 'prepared.json'),
              JSON.stringify(preparedMeta),
              { mode: 0o600 },
            );
          }
          if (!preparedMeta) rmSync(join(temporary, 'prepared.json'), RM_RETRY);
          const approval = join(temporary, 'approval-required');
          if (requireApproval) writeFileSync(approval, '', { mode: 0o600 });
          else rmSync(approval, RM_RETRY);
          await publishPendingQueue(temporary, queued, {
            rename,
            ...(queueRenameDelays ? { delays: queueRenameDelays } : {}),
            onRetry: (error, attempt, operation, delayMs) =>
              logUpdate(root, {
                stage: 'queue',
                phase: 'retrying',
                code: error.code,
                attempt,
                operation,
                delayMs,
              }),
            onRenamed: (detail) =>
              logUpdate(root, {
                stage: 'queue',
                phase: 'rename-complete',
                ...detail,
              }),
          });
          temporary = undefined;
          retain = false;
          prestagedTargetId = null;
          if (oldPreparedId && oldPreparedId !== body.packageId)
            cleanupPreparedVersion(root, oldPreparedId);
          progress('ready', { available: null, stage: null, applyRetry: null });
          return {
            restartRequired: true,
            queued: true,
            prepared: Boolean(preparedMeta),
            version: body.version,
          };
        }
        progress('installing');
        beginStage('installation');
        install({
          root,
          payload,
          dataHome: state.dataHome,
          smoke,
          transfer: unlock,
          onRename: logVersionRename(root),
          onSmoke: logSmoke(root),
          onTiming: (detail) => logUpdateTiming(root, detail),
          progress: (stage) => {
            beginStage(stage);
            if (stage === 'wait-files') progress('installing', { stage });
          },
        });
        finishUpdateAttempt(root, 'succeeded');
        retain = false;
        progress('ready', { available: null, stage: null });
        return {
          restartRequired: true,
          message: `更新完成。请关闭并重新打开 ${BRAND_NAME}。`,
        };
      } catch (error) {
        if (prestagedTargetId) cleanupPreparedVersion(root, prestagedTargetId);
        const failure = {
          stage: installStage,
          code: normalizeUpdateErrorCode(error),
        };
        const diag = describeUpdateError(error);
        error.updateFailure = failure;
        logUpdate(root, { phase: 'prepare-failed', ...failure, ...diag });
        try {
          if (previousId)
            finishUpdateAttempt(
              root,
              updateWasRolledBack(root, previousId, installStage)
                ? 'rolled_back'
                : 'failed',
              installStage === 'profile-backup' ? 'profile' : installStage,
              failure.code,
            );
          if (unlock)
            progress(controller.signal.aborted ? 'cancelled' : 'failed', {
              error: controller.signal.aborted ? null : 'updateFailed',
              stage: installStage,
              failure: controller.signal.aborted ? null : failure,
            });
        } catch {
          // A diagnostic write must not obscure the original failure.
        }
        throw error;
      } finally {
        finishStage();
        try {
          if (temporary && !retain) cleanResume(temporary);
        } catch (error) {
          logUpdate(root, {
            phase: 'cleanup-failed',
            stage: 'staging',
            code: normalizeUpdateErrorCode(error),
            ...describeUpdateError(error),
          });
        } finally {
          try {
            unlock?.();
          } finally {
            busy = false;
          }
        }
      }
    },
    start() {
      let timer,
        stopped = false;
      const tick = async () => {
        try {
          await api.check();
        } catch (error) {
          logUpdate(root, {
            phase: 'background-check-failed',
            stage: 'check',
            code: normalizeUpdateErrorCode(error),
            ...describeUpdateError(error),
          });
        }
        if (!stopped) {
          timer = schedule(tick, (4 + random() * 4) * 60 * 60 * 1000);
          timer.unref?.();
        }
      };
      void tick();
      return () => {
        stopped = true;
        unschedule(timer);
        controller?.abort();
      };
    },
  };
  return api;
}

async function bounded(response, limit) {
  const parts = [];
  let count = 0;
  for await (const chunk of response.body) {
    count += chunk.length;
    if (count > limit) throw new Error('response too large');
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts);
}

/** Retry interrupted transfers with a validated single byte range; verify full SHA afterwards. */
export async function downloadPackage(
  request,
  url,
  file,
  expected,
  { signal, onProgress = () => {} } = {},
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    signal?.throwIfAborted();
    let offset = existsSync(file) ? statSync(file).size : 0;
    if (offset > expected) {
      rmSync(file, RM_RETRY);
      offset = 0;
    }
    onProgress(offset);
    if (offset === expected) return; // full hash is still checked by the caller
    let response;
    try {
      response = await request(url, {
        signal,
        headers: offset ? { Range: `bytes=${offset}-` } : {},
      });
      if (!response.ok)
        throw httpStatusError('package download failed', response.status);
      if (response.status === 206) {
        const range = response.headers.get('content-range');
        if (range !== `bytes ${offset}-${expected - 1}/${expected}`)
          throw new Error('invalid package content range');
      } else if (response.status === 200)
        offset = 0; // server ignored Range: restart safely
      else throw new Error('invalid package response');
      const fd = openSync(file, offset ? 'a' : 'w', 0o600);
      const streamHash = offset === 0 ? createHash('sha256') : null;
      let count = offset;
      try {
        for await (const chunk of response.body) {
          signal?.throwIfAborted();
          count += chunk.length;
          if (count > expected) throw new Error('package size mismatch');
          const bytes = Buffer.from(chunk);
          streamHash?.update(bytes);
          let written = 0;
          while (written < bytes.length)
            written += writeSync(fd, bytes, written, bytes.length - written);
          onProgress(count);
        }
        if (count !== expected) throw new Error('interrupted package download');
        return { sha256: streamHash ? streamHash.digest('hex') : null };
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      await response?.cancel?.();
      signal?.throwIfAborted();
      await response?.body?.cancel?.().catch(() => {});
      // Never extract or trust partial bytes. Oversize/range violations fail closed.
      if (
        /size mismatch|content range|invalid package response/.test(
          error.message,
        ) ||
        attempt === 2
      )
        throw error;
      const backoffMs = 300 * 3 ** attempt;
      await new Promise((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(timer);
          reject(signal.reason ?? new Error('aborted'));
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, backoffMs);
        if (signal) {
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener('abort', onAbort, { once: true });
        }
      });
    }
  }
}

export function approvePending(root) {
  const release = transferLock(root);
  try {
    const queued = join(root, 'desktop-pending');
    if (!existsSync(join(queued, 'release.json')))
      throw new Error('no pending update');
    rmSync(join(queued, 'approval-required'), RM_RETRY);
    changeUpdateState(root, (state) => ({
      ...state,
      applyRetry: null,
      phase: 'ready',
    }));
  } finally {
    release();
  }
}

/** Called only by the launcher after the old DSH has stopped (or before next launch). */
export async function applyPending(root, options = {}) {
  const queued = join(root, 'desktop-pending');
  if (!existsSync(queued)) return false;
  const ownSession = options.session ? null : openVersionSession(root);
  try {
    const transfer = transferLock(root);
    try {
      if (discardIncompletePending(root)) {
        options.onState?.({
          phase: 'failed',
          ...readUpdateState(root).failure,
        });
        return false;
      }
      return await applyPendingLocked(root, {
        ...options,
        transfer,
        session: options.session ?? ownSession,
      });
    } finally {
      transfer();
    }
  } finally {
    ownSession?.close();
  }
}

async function applyPendingLocked(
  root,
  {
    publicKey,
    smoke,
    extract = extractArchive,
    now = Date.now(),
    request = fetch,
    session,
    transfer,
    verifiedCurrentManifest = null,
    onState = () => {},
  } = {},
) {
  const queued = join(root, 'desktop-pending');
  if (!existsSync(queued) || existsSync(join(queued, 'approval-required')))
    return false;
  let retain = true;
  let stage = 'verify-current';
  let identity;
  let previousId;
  let preparedPackageId = null;
  let supersedingRelease = null;
  const started = performance.now();
  let stageStart = started;
  const timed = (name, since) => {
    // The installer records the snapshot itself, also for offline setup.
    if (name !== 'profile-backup')
      recordTiming((detail) => logUpdateTiming(root, detail), name, since, {
        operation: 'apply',
      });
  };
  const note = (next) => {
    if (stage === next) return;
    timed(stage, stageStart);
    stage = next;
    stageStart = performance.now();
    changeUpdateState(root, (state) => ({
      ...state,
      stage,
      phase: 'installing',
      failure: null,
      error: null,
    }));
    logUpdate(root, { stage, phase: 'installing' });
    onState({ phase: 'installing', stage });
  };
  // An unsuccessful scratch removal has already spent its own retry
  // budget. Do not repeat extraction or rehash the archive four times.
  let scratchFailure;
  const resetScratch = async (path) => {
    try {
      await removeScratch(path, root);
    } catch (error) {
      scratchFailure = error;
      throw error;
    }
  };
  const retry = async (operation) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await operation();
      } catch (error) {
        if (
          // Version publication already waited its full budget. Do not
          // re-extract and repeat that wait for each outer install retry.
          stage === 'wait-files' ||
          error === scratchFailure ||
          !['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(error.code) ||
          attempt === 3
        )
          throw error;
        const retryState = {
          phase: 'retrying',
          stage,
          code: error.code,
          attempt: attempt + 1,
        };
        logUpdate(root, retryState);
        onState(retryState);
        await delay([150, 350, 750][attempt]);
      }
    }
  };
  const rejectInvalid = (operation, code = 'desktop.release_invalid') => {
    try {
      return operation();
    } catch (error) {
      // Native I/O failures can be retried. Untrusted bytes cannot.
      if (!error.code || !/^(E[A-Z]+)$/.test(error.code)) {
        retain = false;
        error.code ??= code;
      }
      throw error;
    }
  };
  const pendingInput = (operation) => {
    try {
      return operation();
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes(error.code)) {
        retain = false;
        error.code = 'desktop.pending_incomplete';
      }
      throw error;
    }
  };
  try {
    const saved = readUpdateState(root);
    const current = readState(root);
    previousId = current.current;
    const oldDir = versionDir(root, current.current);
    const old =
      verifiedCurrentManifest && verifiedCurrentManifest.id === current.current
        ? verifiedCurrentManifest
        : await verifyPackageAsync(oldDir, { trees: false });
    note('verify-release');
    const envelope = rejectInvalid(() =>
      JSON.parse(
        pendingInput(() => readFileSync(join(queued, 'release.json'), 'utf8')),
      ),
    );
    const body = rejectInvalid(() =>
      verifyRelease(envelope, {
        publicKey,
        now,
        currentVersion: old.bundleVersion,
        ...saved.channelWatermarks?.[saved.channel ?? 'stable'],
        channel: saved.channel ?? 'stable',
      }),
    );
    identity = releaseDigest(body);
    rememberUpdateAttempt(root, body.version, body.channel);
    // Recognize a committed transaction whose input survived the crash.
    if (
      current.current === body.packageId &&
      old.bundleVersion === body.version
    ) {
      retain = false;
      finishUpdateAttempt(root, 'succeeded');
      changeUpdateState(root, (state) => ({
        ...state,
        phase: 'idle',
        error: null,
        failure: null,
        stage: 'done',
        available: null,
        requiredRelease: null,
        applyRetry: null,
      }));
      return true;
    }
    const binding = JSON.parse(
      readFileSync(join(root, 'desktop-origin.json'), 'utf8'),
    );
    retain = true;
    note('check-release');
    const response = await request(
      platformUrl(binding.origin, latestPath(body.channel), binding),
      { signal: AbortSignal.timeout(15000) },
    );
    if (response.status === 404) {
      retain = false;
      throw Object.assign(new Error('queued release withdrawn'), {
        code: 'desktop.release_withdrawn',
      });
    }
    if (!response.ok)
      throw httpStatusError(
        'queued release check unavailable',
        response.status,
      );
    const activeText = (await bounded(response, 32768)).toString('utf8');
    const active = rejectInvalid(() => JSON.parse(activeText));
    const activeBody = rejectInvalid(() => {
      const verifiedActive = verifyRelease(active, {
        publicKey,
        now,
        currentVersion: old.bundleVersion,
        ...saved.channelWatermarks?.[body.channel],
        channel: body.channel,
      });
      if (verifiedActive.platform !== desktopHost().target)
        throw new Error('release platform mismatch');
      return verifiedActive;
    });
    if (
      releaseDigest(activeBody) !== releaseDigest(body) ||
      JSON.stringify(active.signature) !== JSON.stringify(envelope.signature)
    ) {
      // Allow completing an already valid, non-expired, non-rolled-back staged
      // version when a strictly newer release was just published, then queue
      // the newer release for background preparation after restart (respecting
      // rollout percentage and update preference).
      const canFinishStaged =
        compare(activeBody.version, body.version) > 0 &&
        activeBody.rollbackFrom !== body.version &&
        compare(body.version, activeBody.minimumVersion) >= 0;
      if (!canFinishStaged) {
        retain = false;
        throw Object.assign(new Error('queued release replaced'), {
          code: 'desktop.release_replaced',
        });
      }
      supersedingRelease = { envelope: active, body: activeBody };
    }
    if (
      saved.applyRetry?.manualRequired &&
      saved.applyRetry.digest === identity
    ) {
      changeUpdateState(root, (state) => ({
        ...state,
        phase: 'awaiting-retry',
        stage: saved.stage,
        failure: saved.failure,
        error: 'updateFailed',
      }));
      onState({ phase: 'awaiting-retry', ...saved.failure });
      return false;
    }
    const useRealExtract = extract === extractArchive;
    const prepared = readPendingInfo(root)?.prepared;
    let fastApplied = false;
    if (
      useRealExtract &&
      prepared &&
      prepared.packageId === body.packageId &&
      prepared.releaseDigest === identity
    ) {
      preparedPackageId = prepared.packageId;
      const target = versionDir(root, body.packageId);
      if (existsSync(target)) {
        try {
          note('verify-package');
          const fastManifest = await verifyPackageAsync(target, {
            trees: false,
          });
          if (
            fastManifest.id !== body.packageId ||
            fastManifest.bundleVersion !== body.version
          )
            throw new Error('prestaged package ID mismatch');
          note('install');
          await retry(async () =>
            install({
              root,
              payload: target,
              dataHome: current.dataHome,
              smoke,
              session,
              transfer,
              preverifiedManifest: fastManifest,
              prestaged: true,
              onRename: logVersionRename(root),
              onSmoke: logSmoke(root),
              onTiming: (detail) => logUpdateTiming(root, detail),
              skipPreverifiedSmoke:
                prepared.smokeVerified === true && smoke === undefined,
              progress: (step) => note(step),
            }),
          );
          fastApplied = true;
        } catch (fastError) {
          // If the pre-staged version was damaged while waiting for restart,
          // remove it and fall back cleanly to the signed archive; propagate
          // smoke/profile/I/O errors from install() directly.
          if (stage === 'verify-package') {
            cleanupPreparedVersion(root, body.packageId);
          } else {
            throw fastError;
          }
        }
      }
    }
    if (!fastApplied) {
      note('verify-archive');
      const archive = stagedPackagePath(queued);
      const checkArchive = () => {
        if (pendingInput(() => sha256File(archive)) !== body.sha256) {
          retain = false;
          throw Object.assign(new Error('queued package SHA mismatch'), {
            code: 'desktop.archive_invalid',
          });
        }
      };
      const unpacked = join(queued, 'apply');
      let usedReuse = false;
      let payload = await retry(async () => {
        note('verify-archive');
        checkArchive();
        note('extract');
        // The signed archive is the durable input. Rebuild scratch output after
        // interruption or failed extraction, while holding the transfer lock.
        await resetScratch(unpacked);
        usedReuse = false;
        if (useRealExtract) {
          let reuse = null;
          try {
            const nextManifest = readSetupManifest(archive);
            const subtrees = findReusableSubtrees(oldDir, old, nextManifest);
            if (subtrees.length) reuse = { sourceDir: oldDir, subtrees };
          } catch {
            /* Fall back to standard full extraction if manifest peek fails. */
          }
          usedReuse = Boolean(reuse);
          return await extract(archive, unpacked, { reuse });
        }
        return await extract(archive, unpacked);
      });
      note('verify-package');
      let manifest;
      try {
        manifest =
          useRealExtract && !usedReuse
            ? verifyPackageManifest(payload)
            : await verifyPackageAsync(payload);
      } catch (error) {
        if (usedReuse) {
          // An unchanged subtree in the old version may have been damaged on disk.
          // Fall back to a clean full extraction from the verified archive before
          // declaring the pending update package invalid.
          note('extract');
          payload = await retry(async () => {
            checkArchive();
            await resetScratch(unpacked);
            return await extract(archive, unpacked, { reuse: null });
          });
          note('verify-package');
          try {
            manifest = useRealExtract
              ? verifyPackageManifest(payload)
              : await verifyPackageAsync(payload);
          } catch (fullError) {
            if (!fullError.code || !/^(E[A-Z]+)$/.test(fullError.code)) {
              retain = false;
              fullError.code ??= 'desktop.package_invalid';
            }
            throw fullError;
          }
        } else {
          if (!error.code || !/^(E[A-Z]+)$/.test(error.code)) {
            retain = false;
            error.code ??= 'desktop.package_invalid';
          }
          throw error;
        }
      }
      if (
        manifest.id !== body.packageId ||
        manifest.bundleVersion !== body.version
      ) {
        retain = false;
        throw Object.assign(new Error('queued package ID mismatch'), {
          code: 'desktop.package_invalid',
        });
      }
      note('install');
      let installAttempt = 0;
      await retry(async () => {
        const retrying = installAttempt++ > 0;
        if (
          useRealExtract &&
          !existsSync(versionDir(root, manifest.id)) &&
          (retrying || !existsSync(join(payload, 'manifest.json')))
        ) {
          checkArchive();
          await resetScratch(unpacked);
          payload = await extract(archive, unpacked, { reuse: null });
          verifyPackageManifest(payload);
        }
        return install({
          root,
          payload,
          dataHome: current.dataHome,
          smoke,
          session,
          transfer,
          movePayload: useRealExtract,
          archiveVerified: useRealExtract,
          preverifiedManifest: useRealExtract ? manifest : null,
          onRename: logVersionRename(root),
          onSmoke: logSmoke(root),
          onTiming: (detail) => logUpdateTiming(root, detail),
          progress: (step) => note(step),
        });
      });
    }
    retain = false;
    finishUpdateAttempt(root, 'succeeded');
    changeUpdateState(root, (state) => {
      let nextAvailable = null;
      let nextRequired = null;
      const channelWatermarks = { ...state.channelWatermarks };
      if (supersedingRelease) {
        const nextBody = supersedingRelease.body;
        const required = compare(body.version, nextBody.minimumVersion) < 0;
        const bucket =
          createHash('sha256')
            .update((state.clientId ?? '') + ':' + nextBody.sequence)
            .digest()
            .readUInt32BE(0) % 100;
        const eligible =
          required || bucket < (nextBody.rolloutPercentage ?? 100);
        if (eligible && (state.enabled !== false || required)) {
          nextAvailable = supersedingRelease.envelope;
          if (required) nextRequired = supersedingRelease.envelope;
          channelWatermarks[nextBody.channel] = {
            highestSequence: nextBody.sequence,
            highestPublishedAt: nextBody.publishedAt,
            highestVersion: nextBody.version,
            acceptedDigest: nextBody.sha256,
            acceptedEnvelope: releaseDigest(nextBody),
          };
        }
      }
      return {
        ...state,
        channelWatermarks,
        phase: 'idle',
        error: null,
        available: nextAvailable,
        requiredRelease: nextRequired,
        failure: null,
        stage: 'done',
        applyRetry: null,
      };
    });
    return true;
  } catch (error) {
    const rolledBack = updateWasRolledBack(root, previousId, stage);
    finishUpdateAttempt(
      root,
      rolledBack ? 'rolled_back' : 'failed',
      stage === 'profile-backup' ? 'profile' : stage,
      error.code,
    );
    const failure = {
      stage,
      code: normalizeUpdateErrorCode(error),
      pathCategory: ['verify-release', 'check-release'].includes(stage)
        ? 'release'
        : ['verify-archive', 'extract', 'verify-package'].includes(stage)
          ? 'pending'
          : ['profile-backup', 'profile', 'smoke'].includes(stage)
            ? 'data'
            : 'installation',
    };
    error.updateFailure = failure;
    error.updateRolledBack = rolledBack;
    logUpdate(root, {
      phase: rolledBack ? 'rolled-back' : 'apply-failed',
      ...failure,
      ...describeUpdateError(error),
    });
    const updated = changeUpdateState(root, (state) => {
      let applyRetry = retain ? state.applyRetry : null;
      const deterministic =
        stage === 'smoke' ||
        stage === 'profile-backup' ||
        stage === 'profile' ||
        (stage === 'extract' && !/^E[A-Z]+$/.test(error.code ?? '')) ||
        ['EPERM', 'EACCES'].includes(error.code ?? '');
      if (retain && identity && deterministic) {
        const failures =
          (applyRetry?.digest === identity ? applyRetry.failures : 0) + 1;
        applyRetry = {
          digest: identity,
          failures,
          manualRequired: failures >= 3,
        };
      }
      return {
        ...state,
        phase: applyRetry?.manualRequired ? 'awaiting-retry' : 'failed',
        error: 'updateFailed',
        stage,
        failure,
        applyRetry,
      };
    });
    onState({ phase: updated.phase, ...failure });
    throw error;
  } finally {
    timed(stage, stageStart);
    if (!retain) {
      const cleanupStart = performance.now();
      const discardedId =
        preparedPackageId ?? readPendingInfo(root)?.prepared?.packageId;
      try {
        rmSync(queued, RM_DIR_RETRY);
      } catch (error) {
        // Cleanup must not turn a committed update into an apparent rollback,
        // or hide the original trust/installation error. A leftover queue is
        // checked again on the next launch, including the committed-ID guard.
        const cleanup = {
          phase: 'cleanup',
          stage: 'cleanup',
          code: /^E[A-Z]+$/.test(error.code ?? '')
            ? error.code
            : 'updateFailed',
          pathCategory: 'pending',
        };
        logUpdate(root, { ...cleanup, ...describeUpdateError(error) });
        onState(cleanup);
      }
      cleanupPreparedVersion(root, discardedId);
      timed('pending-cleanup', cleanupStart);
    }
    timed('apply-total', started);
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isAllowedRedirect(fromUrl, toUrl) {
  if (!['http:', 'https:'].includes(toUrl.protocol)) return false;
  // Never downgrade https -> http.
  if (fromUrl.protocol === 'https:' && toUrl.protocol !== 'https:')
    return false;
  // Allow any https redirect (CDN/object storage/enterprise artifact proxy)
  // or same-origin redirect (e.g. http LAN origin redirecting within itself).
  if (toUrl.protocol === 'https:') return true;
  return toUrl.origin === fromUrl.origin;
}

function stripCrossOriginHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    const lower = key.toLowerCase();
    if (
      lower === 'authorization' ||
      lower === 'proxy-authorization' ||
      lower === 'cookie'
    )
      continue;
    out[key] = value;
  }
  return out;
}

/**
 * Origin-bound transport for launcher/tray commands: controlled redirects
 * (up to maxRedirects hops, HTTPS or same-origin only, never https->http downgrade),
 * no credentials, and an idle (not total) timeout that each received chunk renews.
 */
export function idleRequest(
  origin,
  { idleMs = 60_000, fetcher = fetch, maxRedirects = 5 } = {},
) {
  return async (url, init = {}) => {
    const initialUrl = new URL(url);
    if (initialUrl.origin !== origin)
      throw new Error('untrusted desktop download');
    const controller = new AbortController();
    let timer;
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => controller.abort(new Error('desktop transfer idle timeout')),
        idleMs,
      );
    };
    reset();
    let currentUrl = initialUrl;
    let currentHeaders = { Accept: 'application/json', ...init.headers };
    let currentMethod = init.method;
    let response;
    try {
      for (let hops = 0; ; hops += 1) {
        reset();
        response = await fetcher(currentUrl.href, {
          ...init,
          ...(currentMethod ? { method: currentMethod } : {}),
          credentials: 'omit',
          redirect: 'manual',
          headers: currentHeaders,
          signal: init.signal
            ? AbortSignal.any([init.signal, controller.signal])
            : controller.signal,
        });
        const location = response.headers?.get?.('location');
        if (!REDIRECT_STATUSES.has(response.status) || !location) break;
        await response.body?.cancel?.().catch(() => {});
        if (hops >= maxRedirects) {
          throw Object.assign(
            new Error(`too many redirects (limit ${maxRedirects})`),
            {
              code: 'desktop.update_redirect_limit',
              httpStatus: response.status,
            },
          );
        }
        let nextUrl;
        try {
          nextUrl = new URL(location, currentUrl);
        } catch {
          throw Object.assign(new Error('invalid redirect location'), {
            code: 'desktop.update_redirect_invalid',
            httpStatus: response.status,
          });
        }
        if (!isAllowedRedirect(currentUrl, nextUrl)) {
          throw Object.assign(
            new Error(
              `disallowed redirect from ${currentUrl.protocol} to ${nextUrl.protocol}`,
            ),
            {
              code: 'desktop.update_redirect_insecure',
              httpStatus: response.status,
            },
          );
        }
        if (nextUrl.origin !== currentUrl.origin) {
          currentHeaders = stripCrossOriginHeaders(currentHeaders);
        }
        if (response.status === 303 && currentMethod && currentMethod !== 'GET')
          currentMethod = 'GET';
        currentUrl = nextUrl;
      }
    } catch (error) {
      clearTimeout(timer);
      throw error;
    }
    if (!response.ok || !response.body) {
      clearTimeout(timer);
      await response.body?.cancel().catch(() => {});
      return response;
    }
    const reader = response.body.getReader();
    return {
      ok: response.ok,
      status: response.status,
      headers: response.headers,
      async cancel() {
        clearTimeout(timer);
        controller.abort();
        await reader.cancel().catch(() => {});
      },
      body: (async function* () {
        try {
          for (;;) {
            reset();
            const { value, done } = await reader.read();
            if (done) break;
            yield value;
          }
        } finally {
          clearTimeout(timer);
          await reader.cancel().catch(() => {});
        }
      })(),
    };
  };
}
