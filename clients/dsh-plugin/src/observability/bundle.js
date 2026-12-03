import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { logDirectory, mask } from './index.js';
import { storeZip } from './zip.js';

const MiB = 1024 * 1024;
const maxFile = 2 * MiB;
const maxArchive = 10 * MiB;
const maxCandidates = 24;
const maxDirectoryEntries = 512;

/** @param {{plugin?:string,dataHome?:string,desktopRoot?:string}} [paths] */
export function diagnosticDirectories({
  plugin = logDirectory(),
  dataHome = process.env.DSH_HOME || join(homedir(), '.dsh'),
  desktopRoot = process.env.AURIGA_DESKTOP_ROOT,
} = {}) {
  return {
    plugin: resolve(plugin),
    desktop: join(resolve(dataHome), 'auriga', 'logs'),
    desktopRoot:
      desktopRoot && isAbsolute(desktopRoot) ? resolve(desktopRoot) : undefined,
  };
}

class UnsafeLogPath extends Error {}

/** Check each path component, including junctions on Windows.
 * @param {string} path @param {boolean} directory */
async function checkedStat(path, directory) {
  const parent = dirname(path);
  if (parent !== path) await checkedStat(parent, true);
  const info = await lstat(path);
  if (
    info.isSymbolicLink() ||
    (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)
  )
    throw new UnsafeLogPath();
  return info;
}

/** @param {unknown} error */
function sourceError(error) {
  if (error instanceof UnsafeLogPath) return 'rejected';
  return /** @type {NodeJS.ErrnoException} */ (error)?.code === 'ENOENT'
    ? 'missing'
    : 'unreadable';
}

// Existing log records can contain exception context or arbitrary fields. Remove
// raw transport data before applying the normal log redactor a second time.
const rawField =
  /^(?:(?:raw|upstream)_)*(?:exception|cause|stack(?:_?trace)?|url|uri|query(?:_?string)?|headers?|(?:request|response)(?:_?(?:body|headers?))?|body|payload|details?|env(?:ironment)?)$/i;
const secretField =
  /(?:password|passwd|(?:^|_)pwd|secret|cookie|authorization|credential|private_?key|(?:^|_)token|(?:^|_)ticket|api_?key|auth_?key|passphrase)/i;

/** @param {string} line */
function redactRecord(line) {
  if (line.length > 65536 || !line.trimStart().startsWith('{'))
    return undefined;
  try {
    const record = JSON.parse(line);
    const projected = JSON.stringify(record, (key, value) => {
      const normalized = key
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replaceAll('-', '_');
      if (rawField.test(normalized) || secretField.test(normalized))
        return undefined;
      if (typeof value !== 'string') return value;
      return value.replace(
        /\b[a-z][a-z\d+.-]{0,31}:\/\/[^\s"'<>]+/gi,
        '[URL omitted]',
      );
    });
    const safe = mask(projected);
    return safe.startsWith('{') ? safe : undefined;
  } catch {
    // Omit partial and unstructured records, including PEM continuations.
    return undefined;
  }
}

/** @param {string} path @param {number} limit */
async function readTail(path, limit) {
  await checkedStat(path, false);
  const file = await open(
    path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const actual = await file.stat();
    const expected = await checkedStat(path, false);
    if (
      !actual.isFile() ||
      actual.nlink !== 1 ||
      actual.dev !== expected.dev ||
      actual.ino !== expected.ino
    )
      throw new UnsafeLogPath();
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
    const first = start ? bytes.subarray(0, read).indexOf(10) + 1 : 0;
    if (start && !first)
      return {
        body: Buffer.alloc(0),
        truncated: true,
        omittedRecords: 1,
        inputBytes: Math.max(0, read - 1),
      };
    const lines = bytes.subarray(first, read).toString('utf8').split('\n');
    let omittedRecords = Number(first > 1),
      size = 0;
    let truncated = start > 0 || read !== bytes.length;
    const safeLines = [];
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].trim()) continue;
      const safe = redactRecord(lines[i]);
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

/** @typedef {{directory:string,names?:string[],pattern?:RegExp,prefix?:string}} LogLocation */
/** @param {LogLocation} location */
async function entries({ directory, names, pattern, prefix = '' }) {
  /** @type {{path:string,name:string,modified:number}[]} */ const candidates =
    [];
  const issues = new Set();
  let limited = false;
  if (names === undefined) {
    names = [];
    try {
      await checkedStat(directory, true);
      let scanned = 0;
      for await (const entry of await opendir(directory)) {
        if (++scanned > maxDirectoryEntries) {
          limited = true;
          break;
        }
        if (pattern?.test(entry.name)) names.push(entry.name);
      }
    } catch (error) {
      issues.add(sourceError(error));
    }
  }
  for (const name of names) {
    const path = join(directory, name);
    try {
      const info = await checkedStat(path, false);
      candidates.push({ path, name: prefix + name, modified: info.mtimeMs });
    } catch (error) {
      issues.add(sourceError(error));
    }
  }
  return { candidates, issues, limited };
}

/** @param {string} name @param {number} index */
function archiveName(name, index) {
  // Preserve producer-owned names. An unexpected filename may contain secrets.
  if (
    /^(?:plugin-logs\/auriga-dsh-\d{1,3}\.jsonl|desktop-launch\.jsonl|desktop-update\.log|uac-steps\/(?:uac-steps|auriga-shell-auth(?:\.previous)?)\.jsonl)(?:\.1)?$/.test(
      name,
    )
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
      const { path, name } = candidates[index];
      const destination = archiveName(name, index);
      if (files.has(destination)) continue;
      try {
        const tail = await readTail(path, Math.min(maxFile, remaining));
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
