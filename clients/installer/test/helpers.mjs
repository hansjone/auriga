import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  PRODUCT,
  DESKTOP_CORE_DIR,
  computeId,
  PINNED_TREES,
  isPinnedPath,
  listFiles,
  sha256File,
  treeDigest,
} from '../runtime/verify.mjs';

const put = (dir, path, content) => {
  const file = join(dir, ...path.split('/'));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};

/**
 * Build a small but fully valid package directory (real manifest, real
 * checksums) so tests run the real verification.
 */
export function buildPayload(base, options = {}) {
  const {
    name = 'p',
    pluginVersion = '1.0.0',
    dshVersion = '0.2.1-rc.3',
    enginesDsh = '>=0.2.1-rc.3',
    nodeContent = 'node-binary',
    coreContent = 'core',
    pnpmVersion = '11.28.5',
    isolated = false,
  } = options;
  const dir = join(base, `payload-${name}`);
  put(dir, 'upstream/node/node.exe', nodeContent);
  if (options.pythonContent) {
    put(dir, 'runtime/python/python.exe', options.pythonContent);
    put(dir, 'runtime/python/runtime.json', '{"version":"3.12.14"}');
    put(dir, 'runtime/python/Lib/site-packages/fixture.py', 'pass');
  }
  put(
    dir,
    'upstream/app/package.json',
    JSON.stringify(
      isolated ? { dependencies: { 'auriga-dsh': pluginVersion } } : {},
    ),
  );
  put(
    dir,
    'upstream/app/package-lock.json',
    JSON.stringify({
      packages: {
        'node_modules/@deepseek-ai/dsh': { integrity: 'sha512-dsh' },
      },
    }),
  );
  put(
    dir,
    'upstream/app/node_modules/@deepseek-ai/dsh/package.json',
    JSON.stringify({ name: '@deepseek-ai/dsh', version: dshVersion }),
  );
  put(dir, 'upstream/app/node_modules/@deepseek-ai/dsh/index.js', 'module');
  put(dir, 'tools/pnpm/package.json', '{}');
  put(
    dir,
    'tools/pnpm/node_modules/pnpm/package.json',
    JSON.stringify({ name: 'pnpm', version: pnpmVersion }),
  );
  put(dir, 'tools/bin/pnpm.cmd', 'rem pnpm');
  put(dir, 'auriga/plugin/auriga-dsh.tgz', `tgz-${name}-${pluginVersion}`);
  put(
    dir,
    (isolated ? DESKTOP_CORE_DIR : 'auriga/plugin/node_modules/auriga-dsh') +
      '/package.json',
    JSON.stringify({
      name: 'auriga-dsh',
      version: pluginVersion,
      engines: { dsh: enginesDsh },
    }),
  );
  put(
    dir,
    (isolated ? DESKTOP_CORE_DIR : 'auriga/plugin') +
      '/node_modules/@nats-io/nats-core/package.json',
    '{}',
  );
  put(dir, 'auriga/runtime/core.mjs', coreContent);
  if (options.strictGuard)
    put(dir, 'auriga/runtime/strict-guard.mjs', 'export {};');
  if (options.shellAuth)
    put(dir, 'auriga/shell-auth/desktop.mjs', options.shellAuth);
  put(dir, 'auriga/launcher/auriga-desktop.cmd', `rem ${name}`);
  put(dir, 'auriga/launcher/rollback.cmd', `rem rollback ${name}`);
  for (const [file, content] of Object.entries(options.launchers ?? {}))
    put(dir, 'auriga/launcher/' + file, content);
  put(dir, 'licenses/NOTICE.txt', 'notice');
  if (options.releasePublicKey)
    put(dir, 'auriga/runtime/release-public-key.txt', options.releasePublicKey);
  if (options.siteTrust)
    put(
      dir,
      'auriga/runtime/platform-site-trust.json',
      JSON.stringify(options.siteTrust),
    );
  if (options.resourceTrust)
    put(
      dir,
      'auriga/runtime/resource-roots.json',
      JSON.stringify(options.resourceTrust),
    );
  const files = listFiles(dir)
    .filter((f) => f !== 'manifest.json' && !isPinnedPath(f))
    .map((f) => ({
      path: f,
      size: readFileSync(join(dir, f)).length,
      sha256: sha256File(join(dir, f)),
    }));
  const manifest = {
    schema: 1,
    id: '',
    bundleVersion: pluginVersion,
    product: PRODUCT,
    target: 'win-x64',
    pnpm: { version: pnpmVersion, integrity: 'sha512-pnpm' },
    upstream: {
      name: '@deepseek-ai/dsh',
      version: dshVersion,
      integrity: 'sha512-dsh',
      lockSha256: sha256File(join(dir, 'upstream/app/package-lock.json')),
      nodeVersion: '24.0.0',
      nodeZipSha256: createHash('sha256').update(nodeContent).digest('hex'),
    },
    plugin: {
      name: 'auriga-dsh',
      ...(isolated ? { scope: 'installation' } : {}),
      version: pluginVersion,
      enginesDsh,
      tgzSha256: sha256File(join(dir, 'auriga/plugin/auriga-dsh.tgz')),
    },
    trees: PINNED_TREES.map((p) => treeDigest(dir, p.slice(0, -1))),
    files,
  };
  manifest.id = computeId(manifest);
  writeFileSync(
    join(dir, 'manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n',
  );
  return { dir, id: manifest.id, manifest };
}

export function tempBase(t) {
  // Windows CI TEMP can use an 8.3 name (RUNNER~1). Feed the same canonical
  // absolute path to every contender so fixtures stay stable across spellings.
  const base = realpathSync.native(
    mkdtempSync(join(tmpdir(), 'auriga-installer-')),
  );
  t.after(() =>
    rmSync(base, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    }),
  );
  return base;
}

/** Write a real PKZIP of stageDirectory (GNU tar -a is not portable ZIP). */
export function writeStageZip(stageDirectory, zipPath) {
  const script =
    'import os,sys,zipfile\n' +
    'root,out=sys.argv[1:3]\n' +
    'with zipfile.ZipFile(out,"w",zipfile.ZIP_DEFLATED) as archive:\n' +
    '  for dirpath,_,names in os.walk(root):\n' +
    '    for name in names:\n' +
    '      path=os.path.join(dirpath,name)\n' +
    '      archive.write(path, os.path.relpath(path, root).replace(os.sep,"/"))\n';
  const runners =
    process.platform === 'win32'
      ? [['py', '-3'], ['python'], ['python3']]
      : [['python3'], ['python']];
  let last;
  for (const [command, ...args] of runners) {
    last = spawnSync(
      command,
      [...args, '-c', script, stageDirectory, zipPath],
      {
        encoding: 'utf8',
        windowsHide: true,
      },
    );
    if (last.status === 0) return zipPath;
  }
  throw new Error(
    `unable to write zip fixture: ${last?.stderr || last?.error || last?.status}`,
  );
}

export function wrapSetupFixture(archive) {
  const zip = readFileSync(archive);
  const trailer = Buffer.alloc(16);
  trailer.write('AURZIP01');
  trailer.writeBigInt64LE(BigInt(zip.length), 8);
  writeFileSync(
    archive,
    Buffer.concat([Buffer.from('MZ-test-stub'), zip, trailer]),
  );
}
