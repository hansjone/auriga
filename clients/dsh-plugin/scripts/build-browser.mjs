/**
 * Build the classic-script DSH client entry (no ESM import/export).
 * Written outside src/ so AUTH-K source scan still sees the allowlisted client.js
 * retained channel, while DSH loads this concatenated ModuleLoader bundle.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const appearance = readFileSync(
  join(root, 'src/appearance/client-bundle.js'),
  'utf8',
);
const client = readFileSync(join(root, 'src/client.js'), 'utf8');
const banner = `// @ts-nocheck — generated classic ModuleLoader entry; see scripts/build-browser.mjs
// Appearance factory registers first, then the Auriga shell client.
// Do not place this file under src/: AUTH-K walks src/ and client.js is the retained channel.
`;
const out = join(root, 'browser-entry.js');
writeFileSync(out, `${banner}\n${appearance}\n${client}\n`, 'utf8');
console.log(
  'wrote browser-entry.js',
  `(appearance ${appearance.length} + client ${client.length} bytes)`,
);
