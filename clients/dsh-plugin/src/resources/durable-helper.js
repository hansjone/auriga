import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';

// Installation-owned artifact, identical trust boundary to verifyBrokerPackage.
// Never resolve an executable from environment, browser settings, PATH or argv.
const base = fileURLToPath(new URL('../../shell-auth/', import.meta.url));
/** @type {{identity:string}|undefined} */ let cached;
/** @param {string} path */
function regular(path) {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink())
    throw new Error('invalid helper file');
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}
export function durableHelper() {
  const manifestPath = join(base, 'broker-manifest.json');
  const helperPath = join(base, 'windows/shell-helper.exe');
  // Reject junction/reparse aliases in the executable ancestry, including base.
  for (
    let dir = dirname(helperPath);
    dir !== parse(dir).root;
    dir = dirname(dir)
  ) {
    if (lstatSync(dir).isSymbolicLink()) throw new Error('linked helper path');
  }
  // Windows casing and native 8.3 names can identify the same regular file
  // while differing from its realpath spelling (same pattern as trust roots).
  const helper = realpathSync.native(helperPath);
  if (regular(helper) !== regular(helperPath))
    throw new Error('helper path alias');
  const identity = regular(manifestPath) + '/' + regular(helper);
  if (cached?.identity === identity) return helper;
  if (
    lstatSync(manifestPath).size > 2097152 ||
    lstatSync(helper).size > 16777216
  )
    throw new Error('durable helper size limit');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(manifest.files) || manifest.files.length > 10000)
    throw new Error('durable helper manifest invalid');
  const entries = manifest.files.filter(
    (/** @type {any} */ entry) => entry?.path === 'windows/shell-helper.exe',
  );
  if (
    manifest.version !== 1 ||
    manifest.target !== undefined ||
    entries?.length !== 1 ||
    !/^[a-f0-9]{64}$/.test(entries[0].sha256) ||
    createHash('sha256').update(readFileSync(helper)).digest('hex') !==
      entries[0].sha256
  )
    throw new Error('durable helper verification failed');
  if (identity !== regular(manifestPath) + '/' + regular(helper))
    throw new Error('durable helper changed during verification');
  cached = { identity };
  return helper;
}
