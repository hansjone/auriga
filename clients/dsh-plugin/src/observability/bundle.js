import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { logDirectory, mask } from './index.js';
import { redactBundleRecord } from './bundle-record.js';
import { storeZip } from './zip.js';

const MiB = 1024 * 1024;
const maxFile = 2 * MiB;
const maxArchive = 10 * MiB;
const maxCandidates = 24;
const maxDirectoryEntries = 512;

/** @param {{plugin?:string,dataHome?:string,desktopRoot?:string,desktopRuntime?:string}} [paths] */
export function diagnosticDirectories({
  plugin = logDirectory(),
  dataHome = process.env.DSH_HOME || join(homedir(), '.dsh'),
  desktopRoot = process.env.AURIGA_DESKTOP_ROOT,
  desktopRuntime = process.env.AURIGA_DESKTOP_RUNTIME,
} = {}) {
  return {
    plugin: resolve(plugin),
    desktop: join(resolve(dataHome), 'auriga', 'logs'),
    desktopRoot:
      desktopRoot && isAbsolute(desktopRoot) ? resolve(desktopRoot) : undefined,
    desktopRuntime:
      desktopRuntime && isAbsolute(desktopRuntime)
        ? resolve(desktopRuntime)
        : undefined,
  };
}

class UnsafeLogPath extends Error {}

/** @typedef {import('node:fs').Stats} Stats */
/** Check every component and retain the identities for the subsequent open.
 * @param {string} path @param {boolean} directory
 * @returns {Promise<Stats[]>} */
async function checkedPath(path, directory) {
  const parent = dirname(path);
  const chain = parent === path ? [] : await checkedPath(parent, true);
  const info = await lstat(path);
  if (
    info.isSymbolicLink() ||
    (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)
  )
    throw new UnsafeLogPath();
  chain.push(info);
  return chain;
}

/** @param {Stats|undefined} a @param {Stats|undefined} b */
const sameEntry = (a, b) => !!a && !!b && a.dev === b.dev && a.ino === b.ino;

/** @param {string} path @param {boolean} directory @param {Stats[]} expected */
async function assertPath(path, directory, expected) {
  const current = await checkedPath(path, directory);
  if (
    current.length !== expected.length ||
    current.some((part, i) => !sameEntry(part, expected[i]))
  )
    throw new UnsafeLogPath();
}

/** @param {string} path @param {Stats[]} expected */
async function openChecked(path, expected) {
  await assertPath(path, false, expected);
  const file = await open(
    path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || !sameEntry(info, expected.at(-1)))
      throw new UnsafeLogPath();
    await assertPath(path, false, expected);
    return { file, info };
  } catch (error) {
    await file.close();
    throw error;
  }
}

/** Read the manifest next to the supervisor-selected runtime, which stays tied
 * to this process even if an update changes the installation's current version.
 * @param {ReturnType<typeof diagnosticDirectories>} directories */
export async function desktopManifestVersions({ desktopRoot, desktopRuntime }) {
  if (!desktopRoot || !desktopRuntime) return {};
  const parts = relative(desktopRoot, desktopRuntime).split(sep);
  const [versions, bundle, auriga, runtime, updater] = parts;
  if (
    parts.length !== 5 ||
    versions !== 'versions' ||
    !/^[a-z\d][a-z\d._-]{0,127}$/i.test(bundle) ||
    auriga !== 'auriga' ||
    runtime !== 'runtime' ||
    updater !== 'update.mjs'
  )
    return {};
  const path = join(desktopRoot, versions, bundle, 'manifest.json');
  try {
    const expected = await checkedPath(path, false);
    const { file, info } = await openChecked(path, expected);
    try {
      if (info.size > 2 * MiB) return {};
      const buffer = Buffer.alloc(info.size);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead !== buffer.length) return {};
      await assertPath(path, false, expected);
      const manifest = JSON.parse(buffer.toString('utf8'));
      const bundleVersion = manifest?.bundleVersion;
      return {
        desktop:
          typeof bundleVersion === 'string' &&
          bundleVersion.length <= 128 &&
          /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(
            bundleVersion,
          )
            ? bundleVersion
            : undefined,
        client: manifest?.upstream?.version,
      };
    } finally {
      await file.close();
    }
  } catch {
    return {};
  }
}

/** @param {unknown} error */
function sourceError(error) {
  if (error instanceof UnsafeLogPath) return 'rejected';
  return /** @type {NodeJS.ErrnoException} */ (error)?.code === 'ENOENT'
    ? 'missing'
    : 'unreadable';
}

/** @param {string} path @param {Stats[]} expected @param {number} limit @param {boolean} tray */
async function readTail(path, expected, limit, tray) {
  const { file, info: actual } = await openChecked(path, expected);
  try {
    const start = Math.max(0, actual.size - limit);
    // Read one preceding byte to decide whether the first record is complete.
    const position = start ? start - 1 : 0;
    const bytes = Buffer.alloc(actual.size - position);
    let read = 0;
    while (read < bytes.length) {
      const { bytesRead } = await file.read(
        bytes,
        read,
        bytes.length - read,
        position + read,
      );
      if (!bytesRead) break;
      read += bytesRead;
    }
    await assertPath(path, false, expected);
    const first = start ? bytes.subarray(0, read).indexOf(10) + 1 : 0;
    if (start && !first)
      return {
        body: Buffer.alloc(0),
        truncated: true,
        omittedRecords: 1,
        inputBytes: Math.max(0, read - 1),
      };
    const lines = bytes.subarray(first, read).toString('utf8').split('\n');
    if (tray && start === 0 && lines[0].startsWith('\uFEFF'))
      lines[0] = lines[0].slice(1);
    let omittedRecords = Number(first > 1),
      size = 0;
    let truncated = start > 0 || read !== bytes.length;
    const safeLines = [];
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].trim()) continue;
      const safe = redactBundleRecord(lines[i], tray);
      if (!safe) {
        omittedRecords++;
        continue;
      }
      size += Buffer.byteLength(safe) + 1;
      if (size > limit) {
        truncated = true;
        break;
      }
      safeLines.push(safe + '\n');
    }
    return {
      body: Buffer.from(safeLines.reverse().join('')),
      truncated,
      omittedRecords,
      inputBytes: read - Number(start > 0 && read > 0),
    };
  } finally {
    await file.close();
  }
}

/** @typedef {{directory:string,names?:string[],pattern?:RegExp,prefix?:string, tray?:boolean}} LogLocation */
/** @param {LogLocation} location */
async function entries({
  directory,
  names,
  pattern,
  prefix = '',
  tray = false,
}) {
  /** @type {{path:string,name:string,modified:number,expected:Stats[],tray:boolean}[]} */ const candidates =
    [];
  const issues = new Set();
  let limited = false;
  try {
    const anchor = await checkedPath(directory, true);
    if (names === undefined) {
      names = [];
      let scanned = 0;
      for await (const entry of await opendir(directory)) {
        if (++scanned > maxDirectoryEntries) {
          limited = true;
          break;
        }
        if (pattern?.test(entry.name)) names.push(entry.name);
      }
    }
    await assertPath(directory, true, anchor);
    for (const name of names) {
      const path = join(directory, name);
      if (dirname(path) !== directory) continue;
      try {
        const info = await lstat(path);
        if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1)
          throw new UnsafeLogPath();
        candidates.push({
          path,
          name: prefix + name,
          modified: info.mtimeMs,
          expected: [...anchor, info],
          tray,
        });
      } catch (error) {
        issues.add(sourceError(error));
      }
    }
  } catch (error) {
    issues.add(sourceError(error));
  }
  return { candidates, issues, limited };
}

/** @param {string} name @param {number} index */
function archiveName(name, index) {
  // Preserve producer-owned names. An unexpected filename may contain secrets.
  if (
    /^(?:plugin-logs\/auriga-dsh-\d{1,3}\.jsonl|desktop-launch\.jsonl|desktop-update\.log|uac-steps\/(?:uac-steps|auriga-shell-auth(?:\.previous)?)\.jsonl)(?:\.1)?$/.test(
      name,
    ) ||
    /^desktop-tray\.log(?:\.1|\.old)?$/.test(name)
  )
    return name;
  const [directory] = name.split('/');
  return `${directory}/log-${index + 1}.jsonl${name.endsWith('.1') ? '.1' : ''}`;
}

/** @param {{ directories?:ReturnType<typeof diagnosticDirectories>, snapshot:object }} options */
export async function createDiagnosticBundle({
  directories = diagnosticDirectories(),
  snapshot,
}) {
  const { plugin, desktop, desktopRoot } = directories;
  const bundleId = randomUUID(),
    generatedAt = new Date().toISOString();
  /** @type {Map<string,Buffer>} */ const files = new Map();
  /** @type {{source:string,available:boolean,status:string,truncated:boolean,omittedRecords:number,issues:string[]}[]} */ const sources =
    [];
  /** @param {string} source @param {number} remaining @param {LogLocation[]} locations */
  async function collect(source, remaining, locations) {
    const found = await Promise.all(locations.map(entries));
    const candidates = found.flatMap((result) => result.candidates);
    candidates.sort(
      (a, b) => b.modified - a.modified || a.name.localeCompare(b.name),
    );
    const issues = new Set(found.flatMap((result) => [...result.issues]));
    let truncated =
      found.some((result) => result.limited) ||
      candidates.length > maxCandidates;
    let available = false,
      omittedRecords = 0;
    for (
      let index = 0;
      index < Math.min(candidates.length, maxCandidates);
      index++
    ) {
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      const { path, name, expected, tray } = candidates[index];
      const destination = archiveName(name, index);
      if (files.has(destination)) continue;
      try {
        const tail = await readTail(
          path,
          expected,
          Math.min(maxFile, remaining),
          tray,
        );
        files.set(destination, tail.body);
        remaining -= Math.max(tail.inputBytes, tail.body.length);
        truncated ||= tail.truncated;
        omittedRecords += tail.omittedRecords;
        available = true;
      } catch (error) {
        issues.add(sourceError(error));
      }
    }
    if (available) issues.delete('missing');
    const status = available
      ? truncated
        ? 'truncated'
        : 'available'
      : issues.has('rejected')
        ? 'rejected'
        : issues.has('unreadable')
          ? 'unreadable'
          : 'missing';
    sources.push({
      source,
      available,
      status,
      truncated,
      omittedRecords,
      issues: [...issues],
    });
  }

  const updateNames = ['desktop-update.log', 'desktop-update.log.1'];
  const uacPattern =
    /^(?:uac-steps(?:-[a-z\d-]{1,48})?|auriga-shell-auth(?:\.previous)?)\.jsonl(?:\.1)?$/i;
  await collect('plugin-logs', 4 * MiB, [
    {
      directory: plugin,
      pattern: /^auriga-dsh-[a-z\d_-]{1,48}\.jsonl(?:\.1)?$/i,
      prefix: 'plugin-logs/',
    },
  ]);
  await collect('desktop-launch', 2 * MiB, [
    {
      directory: desktop,
      names: ['desktop-launch.jsonl', 'desktop-launch.jsonl.1'],
    },
    {
      directory: desktop,
      names: ['desktop-tray.log', 'desktop-tray.log.1', 'desktop-tray.log.old'],
      tray: true,
    },
  ]);
  await collect('desktop-update', MiB, [
    { directory: desktop, names: updateNames },
    ...(desktopRoot && desktopRoot !== desktop
      ? [{ directory: desktopRoot, names: updateNames }]
      : []),
  ]);
  await collect('uac-steps', 2 * MiB, [
    { directory: desktop, pattern: uacPattern, prefix: 'uac-steps/' },
    {
      directory: join(desktop, 'uac-steps'),
      pattern: /^(?:[a-z\d_-]{1,64})\.jsonl(?:\.1)?$/i,
      prefix: 'uac-steps/',
    },
  ]);

  const logDirectory = { plugin: mask(plugin), desktop: mask(desktop) };
  const snapshotJson = mask(
    JSON.stringify({ ...snapshot, logDirectory, sources }),
  );
  files.set('diagnostics-snapshot.json', Buffer.from(snapshotJson));
  const manifest = {
    generatedAt,
    bundleId,
    sources,
    missingSources: sources
      .filter((source) => !source.available)
      .map(({ source }) => source),
    files: Array.from(files, ([name, body]) => ({
      name,
      bytes: body.length,
      sha256: createHash('sha256').update(body).digest('hex'),
    })),
  };
  files.set('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2)));
  const zip = storeZip(files);
  if (zip.length > maxArchive) throw new Error('diagnostic archive size limit');
  return {
    zip,
    bundleId,
    filename: `auriga-diagnostics-${generatedAt.replace(/[:.]/g, '-')}.zip`,
  };
}
