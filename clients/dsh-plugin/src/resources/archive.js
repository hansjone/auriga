import { gunzip } from 'node:zlib';
import { TextDecoder, promisify } from 'node:util';
import { parseStrictJson } from './json.js';
import { resourceFailure } from './diagnostics.js';
/** @param {string} reason @returns {never} */
const fail = (reason) => {
  throw resourceFailure('resource.apply_failed', reason, 'verification');
};
const decoder = new TextDecoder('utf-8', { fatal: true });
const decompress = promisify(gunzip);
/** Validate without extracting or executing. Only the same bounded strict USTAR
 * subset accepted by the resource service is supported. Package-manager scripts
 * and network-resolved dependencies are not admitted as signed local bytes.
 * @param {Uint8Array} archive @param {{name:string,version:string}} expected */
export async function validateArchive(archive, expected) {
  if (!archive.byteLength || archive.byteLength > 67108864)
    fail('archive_invalid_format');
  const data = await decompress(archive, { maxOutputLength: 268435456 });
  if (data.length > archive.byteLength * 100 || data.length % 512)
    fail('archive_invalid_format');
  /** @type {Map<string,Buffer>} */ const files = new Map();
  const paths = new Set();
  let offset = 0,
    entries = 0,
    ended = false;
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
  while (offset + 512 <= data.length) {
    const header = data.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((b) => b === 0)) {
      if (
        offset + 512 > data.length ||
        data.subarray(offset).some((b) => b !== 0)
      )
        fail('archive_invalid_format');
      ended = true;
      break;
    }
    if (
      ++entries > 4096 ||
      header.subarray(257, 263).toString('ascii') !== 'ustar\0' ||
      header.subarray(263, 265).toString('ascii') !== '00'
    )
      fail('archive_invalid_format');
    const checksum = header.reduce(
      (sum, b, i) => sum + (i >= 148 && i < 156 ? 32 : b),
      0,
    );
    if (checksum !== octal(header.subarray(148, 156)))
      fail('archive_invalid_format');
    const prefix = string(header.subarray(345, 500)),
      name = string(header.subarray(0, 100));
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
    const kind = header[156],
      size = octal(header.subarray(124, 136));
    if (
      ![0, 48, 53].includes(kind) ||
      (normalized === 'package' && kind !== 53) ||
      (kind === 53 && size !== 0) ||
      octal(header.subarray(100, 108)) & 0o7000 ||
      offset + size > data.length
    )
      fail('archive_invalid_format');
    if (kind !== 53)
      files.set(normalized, data.subarray(offset, offset + size));
    offset += Math.ceil(size / 512) * 512;
  }
  if (!ended) fail('archive_invalid_format');
  const root = 'package/';
  const manifestBytes = files.get(root + 'package.json');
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
    !files.has(root + patch)
  )
    fail('archive_manifest_mismatch');
  // No lifecycle script can run, including scripts of vendored dependencies.
  for (const [path, bytes] of files)
    if (path.endsWith('/package.json') || path === 'package.json') {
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
          !files.has(base + 'node_modules/' + dep + '/package.json')
        )
          fail('archive_unbundled_dependency');
      }
      for (const peer of Object.keys(pkg.peerDependencies ?? {}))
        if (!/^@deepseek-ai\/dsh(?:$|-)/.test(peer))
          fail('archive_peer_disallowed');
    }
  return { name: manifest.name, version: manifest.version };
}
