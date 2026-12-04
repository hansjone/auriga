import * as nativeFs from 'node:fs';
import path from 'node:path';

export const PROFILE_SNAPSHOT_MANIFEST = 'profile-snapshot-tree.manifest.json';
const FORMAT = 'auriga-profile-snapshot-tree';

function fail(reason) {
  const error = new Error(
    `Profile snapshot tree refused: ${reason}. Source/snapshot is unchanged; an incomplete destination may remain.`,
  );
  error.code = 'ERR_PROFILE_SNAPSHOT_TREE';
  throw error;
}
function exists(fs, name) {
  try {
    return fs.lstatSync(name);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
function ordinaryAncestors(fs, name) {
  for (let current = path.resolve(name); ; current = path.dirname(current)) {
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink() || !stat.isDirectory())
      fail('root/ancestor is not an ordinary directory');
    if (path.dirname(current) === current) break;
  }
}
function inside(root, name) {
  const rel = path.relative(root, name);
  return (
    rel === '' ||
    (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`))
  );
}
function prepare(fs, source, destination) {
  source = path.resolve(source);
  destination = path.resolve(destination);
  ordinaryAncestors(fs, source);
  ordinaryAncestors(fs, path.dirname(destination));
  const realSource = fs.realpathSync(source);
  const realDestination = path.join(
    fs.realpathSync(path.dirname(destination)),
    path.basename(destination),
  );
  if (
    inside(realSource, realDestination) ||
    inside(realDestination, realSource)
  )
    fail('source and destination overlap');
  if (exists(fs, destination)) fail('destination must not exist');
  return { source, realSource, destination };
}
// Use a portable, unambiguous path subset, including on POSIX: snapshots must
// not acquire alternate streams, device names or case aliases on Windows.
function entryPath(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 32767 ||
    // eslint-disable-next-line no-control-regex
    /[\\\x00-\x1f\x7f:]/.test(value)
  )
    fail('invalid manifest entry path');
  for (const part of value.split('/')) {
    if (
      !part ||
      part === '.' ||
      part === '..' ||
      /[<>"|?*]/.test(part) ||
      /[. ]$/.test(part) ||
      /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part)
    )
      fail('unsafe manifest entry path');
  }
  return value;
}
const key = (value) => value.toLowerCase();
function scan(fs, root, allowLinks) {
  const entries = [];
  const seen = new Set();
  function visit(relative) {
    const name = relative ? path.join(root, ...relative.split('/')) : root;
    const stat = fs.lstatSync(name);
    if (relative) {
      entryPath(relative);
      if (seen.has(key(relative))) fail('duplicate/case-aliased tree path');
      seen.add(key(relative));
    }
    if (stat.isSymbolicLink()) {
      if (!allowLinks) fail('snapshot tree contains a physical link');
      const target = fs.readlinkSync(name);
      if (typeof target !== 'string' || !target || target.includes('\0'))
        fail('invalid link target');
      entries.push({ path: relative, kind: 'link', target });
    } else if (stat.isDirectory()) {
      entries.push({ path: relative, kind: 'directory', stat });
      for (const child of fs.readdirSync(name))
        visit(relative ? `${relative}/${child}` : child);
    } else if (stat.isFile())
      entries.push({ path: relative, kind: 'file', stat });
    else fail('special filesystem entry is unsupported');
  }
  visit('');
  return entries;
}
function copyOrdinary(fs, source, destination, entries) {
  // Caller must keep both trees quiescent. Node's portable path-based fs API
  // cannot provide openat/O_NOFOLLOW protection against a hostile concurrent writer.
  for (const entry of entries) {
    if (entry.kind === 'link') continue;
    const from = path.join(source, entry.path);
    const to = path.join(destination, entry.path);
    const current = fs.lstatSync(from);
    if (
      current.isSymbolicLink() ||
      (entry.kind === 'file' ? !current.isFile() : !current.isDirectory())
    )
      fail('source changed during copy');
    if (entry.kind === 'directory') fs.mkdirSync(to);
    else {
      fs.copyFileSync(from, to, nativeFs.constants.COPYFILE_EXCL);
      fs.chmodSync(to, entry.stat.mode & 0o7777);
    }
  }
}
function directoryModes(fs, destination, entries) {
  for (const entry of [...entries].reverse()) {
    if (entry.kind === 'directory')
      fs.chmodSync(
        path.join(destination, entry.path),
        entry.stat.mode & 0o7777,
      );
  }
}

/**
 * Synchronous link-free snapshot, with a versioned sibling manifest. The parent
 * directory must already exist and be dedicated to this snapshot. The caller
 * publishes that whole directory atomically (profile + manifest).
 * No links are created or traversed, including dangling/external/cyclic links.
 * Mode is retained; timestamps follow cpSync's default preserveTimestamps=false.
 * Errors propagate; this helper never removes source or incomplete output.
 * options.fs overrides native *Sync operations for fault injection.
 */
export function copyProfileSnapshotTree(profile, destination, options = {}) {
  const fs = { ...nativeFs, ...options.fs };
  const prepared = prepare(fs, profile, destination);
  const source = prepared.source;
  destination = prepared.destination;
  const manifestPath = path.join(
    path.dirname(destination),
    PROFILE_SNAPSHOT_MANIFEST,
  );
  if (exists(fs, manifestPath)) fail('manifest already exists');
  const entries = scan(fs, source, true);
  const links = entries
    .filter((entry) => entry.kind === 'link')
    .map(({ path, target }) => ({ path, target }));
  const manifest = {
    format: FORMAT,
    version: 1,
    sourcePlatform: process.platform,
    sourceRoot: prepared.realSource,
    links,
  };
  const serialized = `${JSON.stringify(manifest, null, 2)}\n`;
  if (Buffer.byteLength(serialized) > 16 * 1024 * 1024)
    fail('manifest exceeds format size limit');
  copyOrdinary(fs, source, destination, entries);
  directoryModes(fs, destination, entries);
  fs.writeFileSync(manifestPath, serialized, { flag: 'wx', mode: 0o600 });
  return { manifestPath, linkCount: links.length };
}

function validateManifest(fs, source, entries) {
  const manifestPath = path.join(
    path.dirname(source),
    PROFILE_SNAPSHOT_MANIFEST,
  );
  const stat = fs.lstatSync(manifestPath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024 * 1024)
    fail('manifest must be a bounded ordinary file');
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) fail('invalid manifest JSON');
    throw error;
  }
  if (
    !manifest ||
    manifest.format !== FORMAT ||
    manifest.version !== 1 ||
    ![
      'win32',
      'linux',
      'darwin',
      'freebsd',
      'openbsd',
      'aix',
      'sunos',
      'android',
    ].includes(manifest.sourcePlatform) ||
    typeof manifest.sourceRoot !== 'string' ||
    manifest.sourceRoot.includes('\0') ||
    !Array.isArray(manifest.links)
  )
    fail('unsupported manifest schema/version');
  const sourcePath =
    manifest.sourcePlatform === 'win32' ? path.win32 : path.posix;
  if (
    !sourcePath.isAbsolute(manifest.sourceRoot) ||
    sourcePath.normalize(manifest.sourceRoot) !== manifest.sourceRoot
  )
    fail('invalid original root');
  const nodes = new Map(entries.map((entry) => [key(entry.path), entry]));
  const links = [];
  for (const record of manifest.links) {
    if (
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      Object.keys(record).sort().join(',') !== 'path,target'
    )
      fail('invalid link record');
    const relative = entryPath(record.path);
    if (
      typeof record.target !== 'string' ||
      !record.target ||
      record.target.includes('\0') ||
      record.target.length > 32767
    )
      fail('invalid link target');
    if (nodes.has(key(relative))) fail('duplicate or occupied manifest path');
    const entry = { path: relative, target: record.target, kind: 'link' };
    nodes.set(key(relative), entry);
    links.push(entry);
  }
  // All entries are registered before validating: parent/child links cannot hide
  // behind ordering, and every parent must physically exist as a directory.
  for (const link of links) {
    const parent = path.posix.dirname(link.path);
    const parentPath = parent === '.' ? '' : parent;
    const parentNode = nodes.get(key(parentPath));
    if (parentNode?.kind !== 'directory' || parentNode.path !== parentPath)
      fail('link parent is missing, case-aliased or is another link');
  }
  function resolveLink(link, active = new Set()) {
    if (active.has(key(link.path))) fail('cyclic link target');
    active = new Set(active).add(key(link.path));
    // A Windows drive-relative or root-relative target is not relocatable.
    if (
      manifest.sourcePlatform === 'win32' &&
      !sourcePath.isAbsolute(link.target) &&
      /[:\\]/.test(link.target.slice(0, 2))
    )
      fail('ambiguous Windows link target');
    // Permit pnpm's leading ../../ traversal, but never normalize an embedded
    // alias/../ suffix: its filesystem meaning depends on alias resolution.
    const rawParts = link.target.split(
      manifest.sourcePlatform === 'win32' ? /[\\/]/ : /\//,
    );
    let entered = false;
    for (const component of rawParts) {
      if (component === '..' && entered)
        fail(
          'embedded parent traversal requires a different explicit restore policy',
        );
      if (component && component !== '.' && component !== '..') entered = true;
    }
    const deNamespace = (value) =>
      manifest.sourcePlatform === 'win32'
        ? value
            .replace(/^\\\\\?\\UNC\\/i, '\\\\')
            .replace(/^\\\\\?\\(?=[a-z]:\\)/i, '')
        : value;
    const originalRoot = deNamespace(manifest.sourceRoot);
    const absolute = sourcePath.resolve(
      originalRoot,
      sourcePath.dirname(link.path),
      deNamespace(link.target),
    );
    const rel = sourcePath.relative(originalRoot, absolute);
    if (
      sourcePath.isAbsolute(rel) ||
      rel === '..' ||
      rel.startsWith(`..${sourcePath.sep}`)
    )
      fail('external link requires a different explicit restore policy');
    const parts = rel ? rel.split(sourcePath.sep) : [];
    let resolved = '';
    for (let index = 0; index < parts.length; index++) {
      resolved = resolved ? `${resolved}/${parts[index]}` : parts[index];
      const node = nodes.get(key(resolved));
      if (
        !node ||
        (manifest.sourcePlatform !== 'win32' && node.path !== resolved)
      )
        fail('dangling link target');
      if (node.kind === 'link') resolved = resolveLink(node, active);
      else if (node.kind !== 'directory')
        fail('file links are not supported by internal-directory policy');
      else resolved = node.path;
    }
    return nodes.get(key(resolved))?.path ?? resolved;
  }
  for (const link of links) link.resolved = resolveLink(link);
  // Directory graph cycles (including pnpm dependency cycles) are representable
  // and preserved. We never traverse restored links. Only link-resolution cycles
  // with no final ordinary directory are rejected by resolveLink above.
  return links;
}

/**
 * Explicit, restricted restore into a NONEXISTENT destination. All manifest and
 * tree validation completes before any destination write. Only internal
 * directory links resolving to ordinary directories are supported. Windows uses junctions pointing exclusively
 * into destination; POSIX uses relative directory symlinks. Thus original raw
 * target text is archived, but internal absolute links are explicitly relocated.
 * External, file and dangling links fail closed; none are skipped/materialized.
 * This is NOT an automatic rollback API. Keep trees and ancestors quiescent.
 * destination must be the final restore location: Windows absolute junctions
 * are NOT portable across a subsequent rename of the restored directory.
 * Archiving every link does not mean every snapshot satisfies this policy.
 * The sibling manifest is written last; publishing/.complete checks belong to
 * the integrating backup protocol, not this standalone tree format.
 */
export function restoreProfileSnapshotTree(
  snapshotProfile,
  destination,
  options = {},
) {
  if ((options.linkPolicy ?? 'internal-directory') !== 'internal-directory')
    fail('unsupported restore policy');
  const fs = { ...nativeFs, ...options.fs };
  const prepared = prepare(fs, snapshotProfile, destination);
  const source = prepared.source;
  destination = prepared.destination;
  const entries = scan(fs, source, false);
  const links = validateManifest(fs, source, entries);
  copyOrdinary(fs, source, destination, entries);
  for (const link of links) {
    const name = path.join(destination, link.path);
    const target = path.join(destination, link.resolved);
    const windows = (options.platform ?? process.platform) === 'win32';
    fs.symlinkSync(
      windows ? target : path.relative(path.dirname(name), target) || '.',
      name,
      windows ? 'junction' : 'dir',
    );
  }
  directoryModes(fs, destination, entries);
  return { linkCount: links.length };
}
