// Source tests run against a real, temporary release-layout native helper.
// Production has no injectable helper path or fallback. This loader is test-only.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildHelper } from '../../shell-auth/windows/build.mjs';
const source = new URL('../', import.meta.url);
const args = process.argv.slice(2);
let root;
try {
  const preload = [];
  if (process.platform === 'win32') {
    root = mkdtempSync(join(tmpdir(), 'auriga-native-tests-'));
    const resources = join(root, 'package/src/resources');
    mkdirSync(resources, { recursive: true });
    writeFileSync(join(root, 'package/package.json'), '{"type":"module"}');
    copyFileSync(
      new URL('src/resources/durable-helper.js', source),
      join(resources, 'durable-helper.js'),
    );
    const helper = buildHelper(
      join(root, 'package/shell-auth/windows/shell-helper.exe'),
    );
    writeFileSync(
      join(root, 'package/shell-auth/broker-manifest.json'),
      JSON.stringify({
        version: 1,
        files: [
          {
            path: 'windows/shell-helper.exe',
            sha256: createHash('sha256')
              .update(readFileSync(helper))
              .digest('hex'),
          },
        ],
      }),
    );
    const original = new URL('src/resources/durable-helper.js', source).href;
    const fixture = pathToFileURL(join(resources, 'durable-helper.js')).href;
    const hook = join(root, 'fixture-loader.mjs');
    writeFileSync(
      hook,
      `import {registerHooks} from 'node:module'; registerHooks({resolve(specifier, context, next){ const result=next(specifier,context); return result.url===${JSON.stringify(original)} ? {...result,url:${JSON.stringify(fixture)}} : result; }});`,
    );
    preload.push('--import', pathToFileURL(hook).href);
  }
  const result = spawnSync(
    process.execPath,
    [
      ...preload,
      '--test',
      ...((process.platform === 'win32' || process.env.CI === 'true') &&
      !args.some((arg) => arg.startsWith('--test-concurrency'))
        ? ['--test-concurrency=2']
        : []),
      ...(args.length ? args : ['test/**/*.test.js', 'test/shared/*.test.mjs']),
    ],
    {
      cwd: fileURLToPath(source),
      stdio: 'inherit',
      windowsHide: true,
    },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  // Only the unique temporary directory allocated by this invocation is removed.
  if (root) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      console.error(
        'Native test fixture cleanup incomplete (possibly held by scanner).',
      );
      if (!process.exitCode) process.exitCode = 1;
    }
  }
}
