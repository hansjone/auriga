import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runtimeInputs } from './runtime.mjs';

const bytes = (name) => readFileSync(new URL(name, import.meta.url));
const read = (name) => JSON.parse(bytes(name));
const pin = read('./versions.json');
const lock = read('./package-lock.json');

test('full and incremental images have one independent client entry', () => {
  for (const recipe of ['Dockerfile', 'Dockerfile.incremental']) {
    const text = bytes(recipe).toString();
    assert.match(
      text,
      /ENTRYPOINT \["node", "\/opt\/fixture\/start\.mjs"\]\r?\nCMD \["cloud"\]\s*$/,
    );
    assert.equal(text.match(/^USER .+$/gm)?.at(-1), 'USER 200000:200000');
    assert.doesNotMatch(text, /^EXPOSE\b/m);
  }
});

test('retired and ambiguous starts stop before reading any client state', () => {
  const main = fileURLToPath(new URL('./start.mjs', import.meta.url));
  for (const [args, mode] of [
    [[]],
    [['managed']],
    [['cloud', 'extra']],
    [['cloud'], ''],
    [['cloud'], 'connect'],
    [['cloud'], 'managed'],
    [['cloud'], 'standalone'],
  ]) {
    const run = spawnSync(process.execPath, [main, ...args], {
      env: mode === undefined ? {} : { AURIGA_MODE: mode },
      encoding: 'utf8',
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Expected an independent cloud client/);
    assert.doesNotMatch(run.stderr, /ENOENT|Cannot find module/);
  }
});

test('cloud with no mode hands the pinned runtime to the launcher', () => {
  const main = new URL('./start.mjs', import.meta.url);
  // Run the entry as written, replacing just the three image-only dependencies.
  const preload = `
    import { registerHooks } from "node:module";
    const entry = ${JSON.stringify(main.href)};
    const provided = new Map([
      ['node:fs', 'export function readFileSync() { return "{}"; }'],
      ['./runtime.mjs', 'export function installedRuntime() { return "pinned"; }'],
      ['./cloud/launch.mjs', 'export function launch(value) { process.stdout.write(value); }'],
    ]);
    registerHooks({
      resolve(specifier, context, next) {
        if (context.parentURL === entry && provided.has(specifier))
          return {
            url: 'data:text/javascript,' + encodeURIComponent(provided.get(specifier)),
            shortCircuit: true,
          };
        return next(specifier, context);
      },
    });
  `;
  const run = spawnSync(
    process.execPath,
    [
      '--import',
      'data:text/javascript,' + encodeURIComponent(preload),
      fileURLToPath(main),
      'cloud',
    ],
    { env: {}, encoding: 'utf8' },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, 'pinned');
});

const plugin = read('../../../clients/dsh-plugin/package.json');
const inputs = (data) =>
  runtimeInputs(read('./package.json'), data, pin, plugin);

test('desktop, Linux, public test hosts and source release use the same DSH baseline', () => {
  const desktop = read('../../../clients/installer/upstream.json');
  const build = read('../../../scripts/client-release/build-node.json');
  assert.equal(build.version, desktop.node);
  assert.equal(build.winX64ZipSha256, desktop.nodeWinX64Sha256);
  assert.equal(build.linuxX64TarSha256, desktop.nodeLinuxX64Sha256);
  assert.equal(pin.dshVersion, desktop.dsh);
  assert.equal(pin.nodeVersion, desktop.node);
  assert.equal(
    read('../../offline/dsh-source-pin.json').version,
    pin.dshVersion,
  );
  assert.equal(plugin.devDependencies['@deepseek-ai/dsh-llm'], desktop.dsh);
  assert.equal(
    createHash('sha256').update(bytes('./package-lock.json')).digest('hex'),
    pin.lockSha256,
  );
  for (const dir of [
    'clients/dsh-plugin/test/public-host',
    'scripts/beta-ui/dsh-runtime',
    'e2e/network/support/dsh-runtime',
  ]) {
    assert.deepEqual(read('../../../' + dir + '/package-lock.json'), lock);
    assert.equal(
      read('../../../' + dir + '/package.json').dependencies[
        '@deepseek-ai/dsh'
      ],
      desktop.dsh,
    );
  }
  const desktopLock = read(
    '../../../clients/installer/locks/dsh-' +
      desktop.dsh +
      '.package-lock.json',
  );
  assert.equal(
    desktopLock.packages['node_modules/@deepseek-ai/dsh'].integrity,
    desktop.dshIntegrity,
  );
  const { '': root, ...dependencies } = desktopLock.packages;
  assert.equal(root.dependencies['@deepseek-ai/dsh'], desktop.dsh);
  assert.deepEqual({ ...dependencies, '': lock.packages[''] }, lock.packages);
});

test('the Linux inventory only omits the Darwin-only optional helper after validating its pin', () => {
  const path = 'node_modules/@deepseek-ai/dsh-cua-macos';
  const includes = (data, name) =>
    inputs(data).some((item) => item.path === name);
  assert.ok(!includes(lock, path));
  assert.ok(includes(lock, 'node_modules/@deepseek-ai/dsh-cua-windows'));
  const data = JSON.parse(JSON.stringify(lock));
  data.packages[path].optional = false;
  assert.ok(includes(data, path));
  data.packages[path].optional = true;
  data.packages[path].os.push('linux');
  assert.ok(includes(data, path));
  data.packages[path].os = ['darwin'];
  data.packages[path].version = '0.2.1-rc.3';
  assert.throws(() => inputs(data), /Mixed DSH package group/);
});
