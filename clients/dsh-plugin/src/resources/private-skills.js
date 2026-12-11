import { parseDocument, isAlias, isMap, isPair, isCollection } from 'yaml';
import { createHash, randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  unlink,
  rmdir,
} from 'node:fs/promises';
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { TextDecoder } from 'node:util';
import {
  readSubmissionMarket,
  submissionManifestLimit,
  submissionManifestName,
} from './submission-manifest.js';
import { refuse } from './trust.js';

const decoder = new TextDecoder('utf-8', { fatal: true });
const frozenSnapshotLimit = 41943040;
const namePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const hash = (/** @type {Uint8Array} */ bytes) =>
  'sha256:' + createHash('sha256').update(bytes).digest('hex');

/** @param {Record<string,string>} files */
function snapshotRevision(files) {
  const ordered = Object.keys(files)
    .sort()
    .map((key) => [key, files[key]]);
  return hash(Buffer.from(JSON.stringify(ordered)));
}
/** Parse the native YAML format without tags, aliases, duplicate keys or deep graphs.
 * Preserve the original SKILL.md bytes; parsed metadata is for validation only.
 * @param {string} source */
export function validatePrivateSkill(source) {
  if (
    typeof source !== 'string' ||
    Buffer.byteLength(source) > 262144 ||
    source.includes('\0') ||
    Buffer.from(source).toString('utf8') !== source
  )
    refuse('common.validation_failed');
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
  if (!match) refuse('common.validation_failed');
  const document = parseDocument(match[1], {
    version: '1.2',
    schema: 'core',
    strict: true,
    uniqueKeys: true,
    prettyErrors: false,
    logLevel: 'silent',
  });
  if (
    document.errors.length ||
    document.warnings.length ||
    !isMap(document.contents)
  )
    refuse('common.validation_failed');
  let count = 0;
  /** @param {any} node @param {number} depth */
  function inspect(node, depth) {
    if (!node) return;
    if (
      ++count > 4096 ||
      depth > 16 ||
      isAlias(node) ||
      node.anchor ||
      node.tag
    )
      refuse('common.validation_failed');
    if (isPair(node)) {
      inspect(node.key, depth + 1);
      inspect(node.value, depth + 1);
    } else if (isCollection(node))
      for (const item of node.items) inspect(item, depth + 1);
  }
  inspect(document.contents, 0);
  const fields = document.toJS({ maxAliasCount: 0 });
  const allowed = [
    'name',
    'description',
    'whenToUse',
    'metadata',
    'disable-model-invocation',
    'user-invocable',
  ];
  if (
    !fields ||
    typeof fields !== 'object' ||
    Array.isArray(fields) ||
    Object.keys(fields).some((key) => !allowed.includes(key))
  )
    refuse('common.validation_failed');
  for (const key of ['disable-model-invocation', 'user-invocable'])
    if (Object.hasOwn(fields, key) && typeof fields[key] !== 'boolean')
      refuse('common.validation_failed');
  if (
    typeof fields.name !== 'string' ||
    fields.name.length > 64 ||
    !namePattern.test(fields.name) ||
    /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(fields.name) ||
    typeof fields.description !== 'string' ||
    !fields.description.trim() ||
    fields.description.length > 2048 ||
    (Object.hasOwn(fields, 'whenToUse') &&
      (typeof fields.whenToUse !== 'string' || fields.whenToUse.length > 2048))
  )
    refuse('common.validation_failed');
  if (Object.hasOwn(fields, 'metadata')) {
    if (
      !fields.metadata ||
      typeof fields.metadata !== 'object' ||
      Array.isArray(fields.metadata)
    )
      refuse('common.validation_failed');
    /** @param {any} value */
    function jsonValue(value) {
      if (typeof value === 'number' && !Number.isFinite(value))
        refuse('common.validation_failed');
      if (value && typeof value === 'object')
        for (const child of Object.values(value)) jsonValue(child);
    }
    jsonValue(fields.metadata);
    if (Buffer.byteLength(JSON.stringify(fields.metadata)) > 8192)
      refuse('common.validation_failed');
  }
  return {
    name: /** @type {string} */ (fields.name),
    description: /** @type {string} */ (fields.description),
    ...(Object.hasOwn(fields, 'whenToUse')
      ? { whenToUse: /** @type {string} */ (fields.whenToUse) }
      : {}),
    ...(Object.hasOwn(fields, 'disable-model-invocation')
      ? {
          'disable-model-invocation': /** @type {boolean} */ (
            fields['disable-model-invocation']
          ),
        }
      : {}),
    ...(Object.hasOwn(fields, 'user-invocable')
      ? { 'user-invocable': /** @type {boolean} */ (fields['user-invocable']) }
      : {}),
  };
}

/** Local owner-only private store. No platform calls, shared roots or host config.
 * Paths come exclusively from trusted installation DSH_HOME, never browser input.
 * @param {{home:string}} options */
export function createPrivateSkills({ home }) {
  if (!isAbsolute(home) || resolve(home) !== home || home.startsWith('\\\\'))
    refuse('resource.storage_unavailable');
  const root = join(home, 'skills'),
    hidden = join(home, 'auriga', 'private-skills');
  /** Reject every existing ancestor link, including Windows junctions.
   * @param {string} path @param {boolean} [missing] */
  async function safe(path, missing = false) {
    if (relative(home, path).startsWith('..') || !isAbsolute(path))
      refuse('resource.storage_unavailable');
    let current = parse(path).root;
    for (const part of path.slice(current.length).split(sep)) {
      current = join(current, part);
      try {
        const stat = await lstat(current);
        if (stat.isSymbolicLink()) refuse('resource.storage_unavailable');
      } catch (error) {
        if (missing && /** @type {any} */ (error).code === 'ENOENT') return;
        throw error;
      }
    }
  }
  /** @param {string} name */
  function validName(name) {
    if (
      typeof name !== 'string' ||
      name.length > 64 ||
      !namePattern.test(name) ||
      /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(name)
    )
      refuse('common.validation_failed');
    return name;
  }
  async function initialize() {
    await safe(home);
    await safe(hidden, true);
    await mkdir(hidden, { recursive: true });
    await safe(root, true);
    await mkdir(root, { recursive: true });
  }
  /** Cross-process private writes fail closed after crashes; no stale lock removal.
   * @template T @param {()=>Promise<T>} work */
  async function locked(work) {
    await initialize();
    const lock = join(hidden, 'write.lock.d');
    try {
      await mkdir(lock);
    } catch {
      refuse('common.conflict');
    }
    try {
      return await work();
    } finally {
      await rmdir(lock);
    }
  }
  /** @param {string} name @param {boolean} enabled */
  const directory = (name, enabled) =>
    join(enabled ? root : join(hidden, 'disabled'), validName(name));
  /** Bounded text-only snapshot; reject links, executable bits, unsafe names and case aliases.
   * @param {string} dir */
  async function snapshot(dir) {
    await safe(dir);
    /** @type {Record<string,string>} */ const files = Object.create(null);
    let size = 0,
      entries = 0;
    const seen = new Set();
    /** @param {string} parent @param {string} prefix */
    async function visit(parent, prefix) {
      for (const entry of await readdir(parent, { withFileTypes: true })) {
        // Preserve a legacy editor temporary outside discovery once no private
        // writer lock remains. Never remove or traverse an unknown user file.
        if (
          !prefix &&
          /^\.auriga-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(
            entry.name,
          ) &&
          entry.isFile()
        ) {
          try {
            await lstat(join(hidden, 'write.lock.d'));
          } catch (error) {
            if (/** @type {any} */ (error).code !== 'ENOENT') throw error;
            const temporaryRoot = join(hidden, 'temporary');
            await safe(temporaryRoot, true);
            await mkdir(temporaryRoot, { recursive: true });
            const source = join(parent, entry.name);
            await safe(source);
            try {
              await rename(
                source,
                join(temporaryRoot, randomUUID() + '.recovered'),
              );
            } catch (moveError) {
              if (/** @type {any} */ (moveError).code !== 'ENOENT')
                throw moveError;
            }
            continue;
          }
        }
        const path = prefix + entry.name;
        if (
          ++entries > 512 ||
          Buffer.byteLength(path) > 240 ||
          path.split('/').length > 8 ||
          /[\\:]/.test(path) ||
          /~[0-9]/i.test(path) ||
          [...path].some((c) => {
            const code = c.codePointAt(0) ?? 0;
            if (path === 'scripts' || path.startsWith('scripts/')) {
              return !(
                (code >= 0x20 && code <= 0x7e) ||
                (code >= 0x4e00 && code <= 0x9fff)
              );
            }
            return code < 32 || (code >= 0x7f && code <= 0x9f);
          }) ||
          /[. ]$/.test(entry.name) ||
          /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(entry.name)
        )
          refuse('common.validation_failed');
        const key = path
          .normalize('NFC')
          .toUpperCase()
          .toLowerCase()
          .normalize('NFC');
        if (seen.has(key)) refuse('common.validation_failed');
        seen.add(key);
        const target = join(parent, entry.name),
          stat = await lstat(target);
        if (stat.isSymbolicLink()) refuse('common.validation_failed');
        if (stat.isDirectory()) {
          if (!['references', 'assets', 'scripts'].includes(path.split('/')[0]))
            refuse('common.validation_failed');
          await visit(target, path + '/');
        } else {
          const slash = path.lastIndexOf('/');
          const dot = path.lastIndexOf('.');
          const extExact = dot > slash ? path.slice(dot) : '';
          const ext = extExact.toLowerCase();
          const maxBytes =
            path === submissionManifestName ? submissionManifestLimit : 2097152;
          if (
            !stat.isFile() ||
            stat.size > maxBytes ||
            (process.platform !== 'win32' && stat.mode & 0o111) ||
            (path !== 'SKILL.md' &&
              ![
                submissionManifestName,
                'requirements.txt',
                'pyproject.toml',
                'package.json',
                'uv.lock',
                'poetry.lock',
              ].includes(path) &&
              !(
                (path.startsWith('references/') ||
                  path.startsWith('assets/')) &&
                ['.md', '.txt', '.json', '.yaml', '.yml'].includes(extExact)
              ) &&
              !(
                path.startsWith('scripts/') &&
                [
                  '.py',
                  '.sh',
                  '.bash',
                  '.ps1',
                  '.js',
                  '.mjs',
                  '.cjs',
                  '.ts',
                  '.mts',
                  '.cts',
                  '.md',
                  '.txt',
                  '.json',
                  '.yaml',
                  '.yml',
                  '.toml',
                  '.ini',
                  '.cfg',
                  '.csv',
                  '.sql',
                  '.lock',
                ].includes(ext)
              ))
          )
            refuse('common.validation_failed');
          const bytes = await readFile(target);
          if (bytes.length > maxBytes || (size += bytes.length) > 20971520)
            refuse('common.validation_failed');
          const content = decoder.decode(bytes);
          if (content.includes('\0')) refuse('common.validation_failed');
          files[path] = content;
        }
      }
    }
    await visit(dir, '');
    const metadata = validatePrivateSkill(files['SKILL.md']);
    return {
      ...metadata,
      files,
      revision: snapshotRevision(files),
    };
  }
  /** @param {string} name @param {boolean} enabled */
  async function read(name, enabled) {
    const value = await snapshot(directory(name, enabled));
    if (value.name !== name) refuse('common.validation_failed');
    return { ...value, enabled };
  }
  return {
    async writeLock() {
      await initialize();
      const path = join(hidden, 'write.lock.d');
      try {
        await safe(path);
        return { path };
      } catch (error) {
        if (/** @type {any} */ (error).code === 'ENOENT') return undefined;
        throw error;
      }
    },
    /** Read only an explicitly frozen immutable local snapshot.
     * @param {string} id */
    async frozen(id) {
      if (!/^[a-f0-9-]{36}$/.test(id)) refuse('common.validation_failed');
      const file = join(hidden, 'frozen', id + '.json');
      await safe(file);
      const stat = await lstat(file);
      if (!stat.isFile() || stat.size > frozenSnapshotLimit)
        refuse('common.validation_failed');
      const value = JSON.parse(await readFile(file, 'utf8'));
      if (value.revision !== snapshotRevision(value.files))
        refuse('common.conflict');
      const meta = validatePrivateSkill(value.files['SKILL.md']);
      if (meta.name !== value.name || meta.description !== value.description)
        refuse('common.validation_failed');
      return value;
    },
    // Presentation-only scan. Do not initialize storage, recover editor files or
    // read skill bodies to populate a startup inventory. The editing API below
    // still performs its full snapshot validation before any management action.
    async inventory() {
      const rows = [];
      for (const enabled of [true, false]) {
        const parent = enabled ? root : join(hidden, 'disabled');
        await safe(parent, true);
        let entries;
        try {
          entries = await readdir(parent, { withFileTypes: true });
        } catch (error) {
          if (/** @type {any} */ (error).code === 'ENOENT') continue;
          throw error;
        }
        if (entries.length > 1000) refuse('resource.storage_unavailable');
        for (const entry of entries) {
          if (
            !entry.isDirectory() ||
            entry.isSymbolicLink() ||
            !namePattern.test(entry.name)
          )
            continue;
          const manifest = join(parent, entry.name, 'SKILL.md');
          try {
            await safe(manifest);
            if ((await lstat(manifest)).isFile())
              rows.push({ name: entry.name, enabled });
          } catch (error) {
            if (/** @type {any} */ (error).code !== 'ENOENT') throw error;
          }
        }
      }
      return rows;
    },
    async list() {
      await initialize();
      const result = [];
      for (const enabled of [true, false]) {
        const parent = enabled ? root : join(hidden, 'disabled');
        await safe(parent, true);
        let entries;
        try {
          entries = await readdir(parent, { withFileTypes: true });
        } catch (error) {
          if (/** @type {any} */ (error).code === 'ENOENT') continue;
          throw error;
        }
        if (entries.length > 1000) refuse('resource.storage_unavailable');
        for (const entry of entries) {
          if (
            !entry.isDirectory() ||
            entry.isSymbolicLink() ||
            !namePattern.test(entry.name)
          )
            continue;
          try {
            const value = await read(entry.name, enabled);
            result.push({
              name: value.name,
              description: value.description,
              revision: value.revision,
              enabled,
            });
          } catch {
            result.push({ name: entry.name, enabled, unavailable: true });
          }
        }
      }
      return result;
    },
    read,
    /** Explicit create/import. No overwrite and no archive execution.
     * @param {string} source */
    async create(source) {
      const { name } = validatePrivateSkill(source);
      validName(name);
      return locked(async () => {
        const dir = directory(name, true);
        await safe(dir, true);
        await mkdir(dir);
        const file = await open(join(dir, 'SKILL.md'), 'wx', 0o600);
        try {
          await file.writeFile(source, 'utf8');
          await file.sync();
        } finally {
          await file.close();
        }
        return read(name, true);
      });
    },
    /** CAS checks include all attachments; never overwrite an externally edited bundle.
     * @param {{name:string,enabled:boolean,revision:string,action:string,source?:string,manifest?:string}} input */
    change(input) {
      return locked(async () => {
        const { name, enabled, revision, action } = input;
        if (typeof enabled !== 'boolean') refuse('common.validation_failed');
        const before = await read(name, enabled);
        if (before.revision !== revision) refuse('common.conflict');
        const dir = directory(name, enabled);
        if (action === 'edit') {
          if (validatePrivateSkill(input.source ?? '').name !== name)
            refuse('common.validation_failed');
          const temporaryRoot = join(hidden, 'temporary');
          await safe(temporaryRoot, true);
          await mkdir(temporaryRoot, { recursive: true });
          const temp = join(temporaryRoot, randomUUID() + '.tmp');
          const handle = await open(temp, 'wx', 0o600);
          try {
            await handle.writeFile(input.source ?? '', 'utf8');
            await handle.sync();
          } finally {
            await handle.close();
          }
          try {
            await rename(temp, join(dir, 'SKILL.md'));
          } catch (error) {
            await unlink(temp);
            throw error;
          }
          return read(name, enabled);
        }
        if (!['enable', 'disable', 'remove', 'freeze'].includes(action))
          refuse('common.validation_failed');
        if (action === 'freeze') {
          const manifest =
            input.manifest === undefined
              ? before.files[submissionManifestName]
              : input.manifest;
          if (
            typeof manifest !== 'string' ||
            Buffer.byteLength(manifest) > submissionManifestLimit
          )
            refuse('common.validation_failed');
          const bytes = Buffer.from(manifest);
          if (bytes.toString('utf8') !== manifest)
            refuse('common.validation_failed');
          readSubmissionMarket(bytes, { kind: 'skill', name });
          const files = { ...before.files, [submissionManifestName]: manifest };
          const revision = snapshotRevision(files);
          const snapshotJson = JSON.stringify({ ...before, files, revision });
          if (Buffer.byteLength(snapshotJson) > frozenSnapshotLimit)
            refuse('common.validation_failed');
          const id = randomUUID(),
            parent = join(hidden, 'frozen');
          await safe(parent, true);
          await mkdir(parent, { recursive: true });
          const file = await open(join(parent, id + '.json'), 'wx', 0o600);
          try {
            await file.writeFile(snapshotJson);
            await file.sync();
          } finally {
            await file.close();
          }
          return { snapshotId: id, revision };
        }
        if (
          (action === 'enable' && enabled) ||
          (action === 'disable' && !enabled)
        )
          return before;
        const target =
          action === 'remove'
            ? join(hidden, 'removed', randomUUID())
            : directory(name, action === 'enable');
        const parent = resolve(target, '..');
        await safe(parent, true);
        await mkdir(parent, { recursive: true });
        await safe(target, true);
        try {
          await lstat(target);
          refuse('common.conflict');
        } catch (error) {
          if (/** @type {any} */ (error).code !== 'ENOENT') throw error;
        }
        // Preserve the complete user bundle, including attachments, outside discovery.
        await rename(dir, target);
        if (action === 'remove') await pruneRemoved(parent);
        return {
          name,
          enabled: action === 'enable',
          removed: action === 'remove',
        };
      });
    },
    async pruneRemoved(maxAgeMs = 7 * 86400_000, maxEntries = 50) {
      return locked(() =>
        pruneRemoved(join(hidden, 'removed'), maxAgeMs, maxEntries),
      );
    },
  };
  /** Best-effort retention pruning for hidden removed skill bundles.
   * @param {string} removedRoot
   * @param {number} [maxAgeMs]
   * @param {number} [maxEntries] */
  async function pruneRemoved(
    removedRoot,
    maxAgeMs = 7 * 86400_000,
    maxEntries = 50,
  ) {
    try {
      const entries = await readdir(removedRoot, { withFileTypes: true });
      const items = [];
      const cutoff = Date.now() - maxAgeMs;
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = join(removedRoot, entry.name);
        try {
          const st = await lstat(full);
          if (st.isSymbolicLink()) continue;
          items.push({ full, mtimeMs: st.mtimeMs });
        } catch {
          /* entry may have been cleaned concurrently */
        }
      }
      items.sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (let i = 0; i < items.length; i++) {
        if (i >= maxEntries || items[i].mtimeMs < cutoff) {
          await rm(items[i].full, { recursive: true, force: true }).catch(
            () => {},
          );
        }
      }
    } catch {
      /* ignore missing removed root or transient fs errors */
    }
  }
}
