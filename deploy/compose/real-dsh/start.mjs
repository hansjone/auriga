import { readFileSync } from 'node:fs';
import { installedRuntime } from './runtime.mjs';
import { launch } from './cloud/launch.mjs';

if (
  process.argv.length !== 3 ||
  process.argv[2] !== 'cloud' ||
  process.env.AURIGA_MODE !== undefined
)
  throw new Error('Expected an independent cloud client');

const plugin = JSON.parse(readFileSync('/opt/auriga-dsh/package.json', 'utf8'));
const runtime = installedRuntime(
  '/opt/dsh',
  JSON.parse(readFileSync('/opt/fixture/versions.json', 'utf8')),
  plugin,
);

await launch(runtime);
