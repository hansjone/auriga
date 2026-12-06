import { createGunzip } from 'node:zlib';
import { Readable } from 'node:stream';
import { TextDecoder } from 'node:util';
import { parseStrictJson } from './json.js';
import { resourceFailure } from './diagnostics.js';
/** @param {string} reason @returns {never} */
const fail = (reason) => {
  throw resourceFailure('resource.apply_failed', reason, 'verification');
};
const decoder = new TextDecoder('utf-8', { fatal: true });
/** Validate without extracting or executing. Uses streaming gunzip so only
 * package.json files are buffered in memory (never full 256MB payloads).
 * @param {Uint8Array} archive @param {{name:string,version:string}} expected */
export async function validateArchive(archive, expected) {
  if (!archive.byteLength || archive.byteLength > 67108864)
    fail('archive_invalid_format');
  const maxBytes = Math.min(268435456, archive.byteLength * 100);
  /** @type {Set<string>} */ const fileNames = new Set();
  /** @type {Map<string,Buffer>} */ const pkgFiles = new Map();
  const paths = new Set();
  let totalBytes = 0;
  let entries = 0;
  let zeroBlocks = 0;
  let ended = false;
  /** @param {Buffer} b */
  const string = (b) =>
    decoder.decode(b.subarray(0, b.indexOf(0) < 0 ? b.length : b.indexOf(0)));
  /** @param {Buffer} b */
  const octal = (b) => {
    const s = b.toString('ascii').replace(/\0/g, '').trim();
    if (!/^[0-7]*$/.test(s)) fail('archive_invalid_format');
    const n = parseInt(s || '0', 8);
    if (!Number.isSafeInteger(n)) fail('archive_invalid_format');
    return n;
  };

  /** @type {'header'|'data'|'trailing'} */ let mode = 'header';
  let currentPath = '';
  let currentRemaining = 0;
  let currentPad = 0;
  let captureCurrent = false;
  /** @type {Buffer[]} */ let currentChunks = [];
  /** @type {Buffer} */ let carry = Buffer.alloc(0);

  /** @param {Buffer} block */
  const processBlock = (block) => {
    if (mode === 'trailing') {
      if (block.some((b) => b !== 0)) fail('archive_invalid_format');
      zeroBlocks++;
      return;
    }
    if (mode === 'data') {
      if (currentRemaining > 0) {
        const take = Math.min(512, currentRemaining);
        if (captureCurrent)
          currentChunks.push(Buffer.from(block.subarray(0, take)));
        currentRemaining -= take;
        currentPad = take < 512 ? 512 - take : 0;
      }
      if (currentRemaining === 0) {
        if (captureCurrent) {
          pkgFiles.set(currentPath, Buffer.concat(currentChunks));
          currentChunks = [];
        }
        mode = 'header';
      }
      return;
    }
    // header mode
    if (block.every((b) => b === 0)) {
      zeroBlocks = 1;
      mode = 'trailing';
      return;
    }
    if (
      ++entries > 4096 ||
      block.subarray(257, 263).toString('ascii') !== 'ustar\0' ||
      block.subarray(263, 265).toString('ascii') !== '00'
    )
      fail('archive_invalid_format');
    const checksum = block.reduce(
      (sum, b, i) => sum + (i >= 148 && i < 156 ? 32 : b),
      0,
    );
    if (checksum !== octal(block.subarray(148, 156)))
      fail('archive_invalid_format');
    const prefix = string(block.subarray(345, 500)),
      name = string(block.subarray(0, 100));
    const path = (prefix ? prefix + '/' : '') + name;
    if (
      !path ||
      /[\\:]/.test(path) ||
      [...path].some((c) => c.charCodeAt(0) < 32) ||
      path.startsWith('/') ||
      path.split('/').includes('..')
    )
      fail('archive_invalid_format');
    const normalized = path.replace(/^(?:\.\/)+/, '').replace(/\/$/, '');
    const collisionKey = normalized
      .normalize('NFC')
      .toUpperCase()
      .toLowerCase()
      .normalize('NFC');
    if (
      !normalized ||
      (normalized !== 'package' && !normalized.startsWith('package/')) ||
      normalized
        .split('/')
        .some(
          (p) =>
            !p ||
            p === '.' ||
            /[. ]$/.test(p) ||
            /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p),
        ) ||
      paths.has(collisionKey)
    )
      fail('archive_invalid_format');
    paths.add(collisionKey);
    const kind = block[156],
      size = octal(block.subarray(124, 136));
    if (
      ![0, 48, 53].includes(kind) ||
      (normalized === 'package' && kind !== 53) ||
      (kind === 53 && size !== 0) ||
      octal(block.subarray(100, 108)) & 0o7000
    )
      fail('archive_invalid_format');
    if (kind !== 53) {
      fileNames.add(normalized);
      const isPkgJson =
        normalized.endsWith('/package.json') || normalized === 'package.json';
      if (isPkgJson && size > 1048576) fail('archive_manifest_mismatch');
      if (size === 0) {
        if (isPkgJson) pkgFiles.set(normalized, Buffer.alloc(0));
      } else {
        mode = 'data';
        currentPath = normalized;
        currentRemaining = size;
        currentPad = 0;
        captureCurrent = isPkgJson;
        currentChunks = [];
      }
    }
  };

  const gunzipStream = createGunzip({ maxOutputLength: maxBytes });
  const source = Readable.from([archive]);
  source.pipe(gunzipStream);
  try {
    for await (const chunk of gunzipStream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) fail('archive_invalid_format');
      let combined = carry.length ? Buffer.concat([carry, buf]) : buf;
      let pos = 0;
      while (pos + 512 <= combined.length) {
        processBlock(combined.subarray(pos, pos + 512));
        pos += 512;
      }
      carry =
        pos < combined.length
          ? Buffer.from(combined.subarray(pos))
          : Buffer.alloc(0);
    }
  } catch (error) {
    if (/** @type {any} */ (error)?.code === 'resource.apply_failed')
      throw error;
    fail('archive_invalid_format');
  }
  if (
    carry.length !== 0 ||
    /** @type {string} */ (mode) !== 'trailing' ||
    zeroBlocks < 2 ||
    totalBytes % 512 !== 0
  )
    fail('archive_invalid_format');
  ended = true;
  if (!ended) fail('archive_invalid_format');
  const root = 'package/';
  const manifestBytes = pkgFiles.get(root + 'package.json');
  if (!manifestBytes || manifestBytes.length > 1048576)
    fail('archive_manifest_mismatch');
  const manifest = parseStrictJson(manifestBytes);
  if (
    manifest.name !== expected.name ||
    manifest.version !== expected.version ||
    !manifest.dsh?.bundle ||
    typeof manifest.dsh.bundle.patch !== 'string'
  )
    fail('archive_manifest_mismatch');
  const patch = manifest.dsh.bundle.patch.replace(/^\.\//, '');
  if (
    patch.startsWith('/') ||
    /[\\:]/.test(patch) ||
    patch.split('/').includes('..') ||
    !fileNames.has(root + patch)
  )
    fail('archive_manifest_mismatch');
  // No lifecycle script can run, including scripts of vendored dependencies.
  for (const [path, bytes] of pkgFiles) {
    if (bytes.length > 1048576) fail('archive_manifest_mismatch');
    const pkg = parseStrictJson(bytes);
    if (pkg.scripts && Object.keys(pkg.scripts).length)
      fail('archive_scripts_disallowed');
    if (pkg.pnpm?.onlyBuiltDependencies?.length || pkg.pnpm?.allowBuilds)
      fail('archive_scripts_disallowed');
    const base = path.slice(0, -'package.json'.length);
    const bundled = pkg.bundledDependencies ?? pkg.bundleDependencies;
    for (const dep of Object.keys({
      ...pkg.dependencies,
      ...pkg.optionalDependencies,
    })) {
      if (
        !/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(dep) ||
        !(
          bundled === true ||
          (Array.isArray(bundled) && bundled.includes(dep))
        ) ||
        !fileNames.has(base + 'node_modules/' + dep + '/package.json')
      )
        fail('archive_unbundled_dependency');
    }
    for (const peer of Object.keys(pkg.peerDependencies ?? {}))
      if (!/^@deepseek-ai\/dsh(?:$|-)/.test(peer))
        fail('archive_peer_disallowed');
  }
  void currentPad;
  return { name: manifest.name, version: manifest.version };
}
