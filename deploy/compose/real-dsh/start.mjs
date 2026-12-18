import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { installedRuntime } from './runtime.mjs';

const plugin = JSON.parse(readFileSync('/opt/auriga-dsh/package.json', 'utf8'));
const runtime = installedRuntime(
  '/opt/dsh',
  JSON.parse(readFileSync('/opt/fixture/versions.json', 'utf8')),
  plugin,
);

// An independent Compose project opts in explicitly. Existing managed
// launches still require every node-owned input below.
if (process.argv[2] === 'cloud') {
  const { launch } = await import('./cloud/launch.mjs');
  await launch(runtime);
} else {
  managed();
}

function managed() {
  for (const key of [
    'AURIGA_INSTANCE_ID',
    'AURIGA_OWNER_ID',
    'AURIGA_PLATFORM_URL',
    'AURIGA_IDENTITY_KEYS_FILE',
    'AURIGA_INSTANCE_TOKEN_FILE',
    'DSH_HOME',
  ]) {
    if (!process.env[key]) throw new Error(`Missing ${key}`);
  }
  if (process.env.AURIGA_MODE !== 'managed')
    throw new Error('Managed mode required');
  const PATCH = '/run/auriga/cordis.patch.yml';
  if (!existsSync(PATCH)) throw new Error(`Missing ${PATCH}`);
  const workspace = '/home/dsh/workspace';
  const cache = '/home/dsh/.cache';
  const temp = '/home/dsh/.tmp';
  for (const dir of [workspace, cache, temp, process.env.DSH_HOME]) {
    mkdirSync(dir, { recursive: true });
  }
  // DSH resolves plugins from manifest dependency closures, not arbitrary package
  // links under the installation. Declare only this fixture's prebuilt plugin;
  // this materializes metadata and a link, never installs runtime dependencies.
  const profile = join(process.env.DSH_HOME, 'profiles', 'web');
  const modules = join(profile, 'node_modules');
  mkdirSync(modules, { recursive: true });
  const profileFile = join(profile, 'package.json');
  const profilePackage = existsSync(profileFile)
    ? JSON.parse(readFileSync(profileFile, 'utf8'))
    : {
        name: 'auriga-real-dsh-profile',
        private: true,
        dependencies: {},
        dsh: {
          profile: {
            bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'],
          },
        },
      };
  // Keep public CLI selections and personal plugins across container replacements.
  profilePackage.dependencies ??= {};
  profilePackage.dependencies['auriga-dsh'] = 'link:/opt/auriga-dsh';
  writeFileSync(profileFile, JSON.stringify(profilePackage, null, 2) + '\n');
  const link = join(modules, 'auriga-dsh');
  if (!existsSync(link)) symlinkSync('/opt/auriga-dsh', link, 'dir');
  // No dependency installation, downloads, host config copying or token arguments.
  const child = spawn(
    process.execPath,
    [
      runtime.bin,
      'web',
      // Rendered by the node agent: plugin row, listener (DSH refuses
      // `--host 0.0.0.0`, the webserver row binds instead), trustedHosts, MCP.
      '--patch',
      PATCH,
      // Launcher options must precede app arguments: --no-open starts pass-through.
      '--no-open',
    ],
    {
      cwd: workspace,
      stdio: 'inherit',
      env: {
        ...process.env,
        DSH_VERSION: runtime.dshVersion,
        HOME: '/home/dsh',
        XDG_CACHE_HOME: cache,
        TMP: temp,
        TEMP: temp,
        TMPDIR: temp,
        DSH_WORKSPACE_ROOT: workspace,
        AURIGA_WORKSPACE_ROOT: workspace,
        XDG_CONFIG_HOME: join(process.env.DSH_HOME, 'config'),
      },
    },
  );
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.on(signal, () => child.kill(signal));
  child.on('error', () => {
    process.exitCode = 1;
  });
  child.on('exit', (code, signal) => {
    process.exitCode = code ?? (signal ? 1 : 0);
  });
}
