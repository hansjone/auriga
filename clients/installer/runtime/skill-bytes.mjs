import { TextDecoder } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { assertLocalPath } from './host-lock.mjs';
import { readBounded, sha } from './resource-observer.mjs';

const decoder = new TextDecoder('utf-8', { fatal: true });
const collisionKey = (path) =>
  path.normalize('NFC').toUpperCase().toLowerCase().normalize('NFC');

// P1 text-only payloads. Aligned with client skill-package.js limits and strict USTAR rules.
export function skillFiles(archive) {
  if (!archive.length || archive.length > 5242880)
    throw new Error('Skill payload limit');
  const tar = gunzipSync(archive, { maxOutputLength: 20971520 });
  if (tar.length % 512 || tar.length > archive.length * 100)
    throw new Error('unsafe Skill tar');
  const files = new Map();
  const seen = new Set();
  let offset = 0;
  let entries = 0;
  let ended = false;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((b) => b === 0)) {
      if (
        offset + 512 > tar.length ||
        tar.subarray(offset).some((b) => b !== 0)
      )
        throw new Error('unsafe Skill tar');
      ended = true;
      break;
    }
    const magic = header.subarray(257, 265).toString('ascii');
    if (
      ++entries > 512 ||
      (magic !== 'ustar\0' + '00' && magic !== '\0\0\0\0\0\0\0\0')
    )
      throw new Error('unsafe Skill tar');
    const field = (a, b) => {
      const slice = header.subarray(a, b);
      const nul = slice.indexOf(0);
      return decoder.decode(nul < 0 ? slice : slice.subarray(0, nul));
    };
    const octal = (a, b) => {
      const text = header
        .subarray(a, b)
        .toString('ascii')
        .replace(/\0/g, '')
        .trim();
      if (!/^[0-7]+$/.test(text)) throw new Error('unsafe Skill tar');
      return Number.parseInt(text, 8);
    };
    const prefix = field(345, 500);
    const leaf = field(0, 100);
    const name = (prefix ? prefix + '/' : '') + leaf;
    const size = octal(124, 136);
    const mode = octal(100, 108);
    const stored = octal(148, 156);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : header[i];
    const type = header[156];
    const isDir = type === 53;
    const normalized = name.replace(/\/$/, '');
    const key = collisionKey(normalized);
    if (
      stored !== sum ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      mode & 0o7000 ||
      (!isDir && mode & 0o111) ||
      offset + Math.ceil(size / 512) * 512 > tar.length ||
      header.subarray(157, 257).some((b) => b !== 0) ||
      !normalized ||
      name.startsWith('/') ||
      name.includes('\\') ||
      name.includes(':') ||
      seen.has(key) ||
      normalized
        .split('/')
        .some(
          (s) =>
            !s ||
            s === '..' ||
            s === '.' ||
            /[. ]$/.test(s) ||
            /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(s),
        )
    )
      throw new Error('unsafe Skill tar');
    if (type !== 0 && type !== 48 && type !== 53)
      throw new Error('Skill links/extensions are not accepted');
    seen.add(key);
    if (isDir) {
      if (size !== 0) throw new Error('unsafe Skill tar');
    } else {
      if (files.has(name) || files.size >= 512 || size > 2097152)
        throw new Error('Skill payload limit');
      const bytes = tar.subarray(offset, offset + size);
      if (bytes.includes(0)) throw new Error('Skill payload is not text');
      // Fatal UTF-8 decoding proves text without normalizing the signed bytes.
      decoder.decode(bytes);
      files.set(name, sha(bytes));
    }
    offset += Math.ceil(size / 512) * 512;
  }
  if (!ended || !files.has('SKILL.md')) throw new Error('Skill entry missing');
  return files;
}

export function verifySkillDirectory(directory, expected, checkedFiles) {
  const found = new Map();
  function walk(path, prefix = '') {
    assertLocalPath(path);
    if (!lstatSync(path).isDirectory())
      throw new Error('Skill root is not directory');
    for (const name of readdirSync(path)) {
      const file = join(path, name);
      assertLocalPath(file);
      const key = prefix + name;
      if (lstatSync(file).isDirectory()) {
        if (![...expected.keys()].some((k) => k.startsWith(key + '/')))
          throw new Error('unexpected empty Skill directory');
        walk(file, key + '/');
      } else {
        const digest = sha(readBounded(file));
        found.set(key, digest);
        checkedFiles.push({ file, digest });
      }
      if (found.size > 512) throw new Error('Skill file limit');
    }
  }
  walk(directory);
  if (
    found.size !== expected.size ||
    [...expected].some(([file, digest]) => found.get(file) !== digest)
  )
    throw new Error('materialized Skill differs from signed artifact');
}
