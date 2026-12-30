import { createHash } from 'node:crypto';
import {
  cpSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const recipe = 'deploy/compose/real-dsh';
const plugin = 'clients/dsh-plugin';
// These inputs remain in the base layers during an incremental plugin update.
export const clientTrees = [
  'web/panel/src',
  plugin + '/skills',
  recipe + '/cloud',
];
const clientFiles = [
  'tsconfig.base.json',
  'clients/dsh-plugin/tsconfig.json',
  'contracts/network/auto-renewal-v2.schema.json',
  'web/panel/package.json',
  // Vite reads the nearest tsconfig for each module, including shared sources.
  'web/panel/tsconfig.json',
  'web/panel/vite.config.ts',
  'web/panel/DSH-MARKET-LICENSE.txt',
  'web/shared/tsconfig.json',
  'web/shared/src/browserUuid.ts',
  'web/shared/src/category-strip.css',
  ...['category-strip', 'plugin-market', 'resource-metadata', 'locale'].map(
    (name) => 'web/shared/src/' + name + '.ts',
  ),
  plugin + '/scripts/package-ui.mjs',
  plugin + '/scripts/package-network-trust.mjs',
];
export const clientInputs = [
  `${recipe}/Dockerfile`,
  `${recipe}/client-inputs.mjs`,
  `${recipe}/versions.json`,
  'package.json',
  'pnpm-workspace.yaml',
  '.npmrc',
  'web/pnpm-lock.yaml',
  `${plugin}/package.json`,
  ...clientFiles,
  ...clientTrees,
];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Operate only on the checked private context, never the checkout directly.
export function clientSourceSha256(root) {
  const files = [];
  function walk(path) {
    const absolute = join(root, path);
    const stat = lstatSync(absolute);
    if (stat.isDirectory())
      for (const name of readdirSync(absolute).sort()) walk(path + '/' + name);
    else if (stat.isFile()) files.push([path, sha256(readFileSync(absolute))]);
    else throw new Error('Unexpected client build input: ' + path);
  }
  for (const path of [...clientInputs].sort()) walk(path);
  return sha256(JSON.stringify(files));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [context, destination, keyFile] = process.argv.slice(2);
  const key = clientSourceSha256(context);
  for (const path of [...clientFiles, ...clientTrees]) {
    const output = join(destination, path);
    mkdirSync(dirname(output), { recursive: true });
    cpSync(join(context, path), output, {
      recursive: clientTrees.includes(path),
    });
  }
  mkdirSync(dirname(keyFile), { recursive: true });
  writeFileSync(keyFile, key + '\n');
}
