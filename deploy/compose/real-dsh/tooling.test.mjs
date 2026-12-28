import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyPluginEntry } from './runtime.mjs';
import {
  findToolingTarball,
  installedTooling,
  toolingInputs,
  verifyToolingTarball,
  runtimePnpmEntry,
} from './tooling.mjs';
import {
  commonInputs,
  withRealDshContext,
} from '../scripts/real-dsh-context.mjs';

const recipe = dirname(fileURLToPath(import.meta.url));
const upstream = JSON.parse(
  readFileSync(join(recipe, '../../../clients/installer/upstream.json')),
);
const pkg = JSON.parse(readFileSync(join(recipe, 'tooling/package.json')));
const lock = JSON.parse(
  readFileSync(join(recipe, 'tooling/package-lock.json')),
);
const hash = (bytes, algorithm = 'sha256') =>
  createHash(algorithm)
    .update(bytes)
    .digest(algorithm === 'sha512' ? 'base64' : 'hex');
function fixture(t) {
  const parent = resolve(tmpdir()),
    root = mkdtempSync(join(parent, 'auriga-tooling-'));
  t.after(() => {
    assert(resolve(root).startsWith(parent + sep));
    rmSync(root, { recursive: true });
  });
  const put = (name, value) => {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      typeof value === 'string' ? value : JSON.stringify(value),
    );
    return file;
  };
  return { root, put };
}

test('runtime lock reuses exact installer pnpm distribution, separately from build Corepack', () => {
  const pin = toolingInputs(pkg, lock, upstream);
  assert.equal(pin.version, '11.28.5');
  assert.equal(pin.integrity, upstream.pnpmIntegrity);
  for (const change of [
    (x) => {
      x.packages['node_modules/pnpm'].version = '11.28.6';
    },
    (x) => {
      x.packages['node_modules/pnpm'].resolved =
        'https://example.com/unreviewed.tgz';
    },
    (x) => {
      x.packages['node_modules/other'] = { version: '1.0.0' };
    },
  ]) {
    const bad = globalThis.structuredClone(lock);
    change(bad);
    assert.throws(() => toolingInputs(pkg, bad, upstream), /pin mismatch/);
  }
});

test('original distribution bytes require the exact SHA512; absence, tampering and relative inputs fail', (t) => {
  const f = fixture(t),
    input = f.put('original.tgz', 'fixture original distribution');
  const pin = { integrity: 'sha512-' + hash(readFileSync(input), 'sha512') };
  assert.equal(
    verifyToolingTarball(input, pin).sha256,
    hash(readFileSync(input)),
  );
  f.put('original.tgz', 'tampered');
  assert.throws(() => verifyToolingTarball(input, pin), /integrity/);
  assert.throws(() => findToolingTarball(f.root, 'relative.tgz'), /absolute/);
  assert.throws(
    () => findToolingTarball(f.root, join(f.root, 'missing')),
    /ENOENT/,
  );
});

test('matching standalone and cumulative source+kit bindings locate the pinned original, never a tool command', (t) => {
  const f = fixture(t),
    source = f.put('source/.auriga-devkit.json', {
      root: join(f.root, 'kit'),
      baseline: { version: '0.2.0' },
    });
  const input = f.put(
      'kit/cache/runtime-tooling.tgz',
      'original registry bytes',
    ),
    sha = hash(readFileSync(input));
  f.put('kit/devkit.json', {
    release: {
      build: { runtimeTooling: { url: 'runtime-tooling.tgz', sha256: sha } },
    },
  });
  assert.equal(findToolingTarball(dirname(source)), input);
  f.put('kit/blobs/' + sha, 'original registry bytes');
  f.put('kit/devkit-catalog.json', {
    versions: {
      '0.2.0': {
        files: { 'runtime-tooling.tgz': sha },
        kit: { release: { build: { runtimeTooling: { sha256: sha } } } },
      },
    },
  });
  assert.equal(
    findToolingTarball(dirname(source)),
    join(f.root, 'kit/blobs', sha),
  );
  f.put('source/.auriga-devkit.json', {
    root: join(f.root, 'kit'),
    baseline: { version: '0.2.0-site.1', upstreamVersion: '0.2.0' },
  });
  assert.equal(
    findToolingTarball(dirname(source)),
    join(f.root, 'kit/blobs', sha),
  );
  f.put('kit/blobs/' + sha, 'tampered');
  assert.throws(() => findToolingTarball(dirname(source)), /bytes differ/);
  f.put('source/.auriga-devkit.json', {
    root: join(f.root, 'kit'),
    baseline: { version: 'uncovered' },
  });
  assert.throws(() => findToolingTarball(dirname(source)), /matching devkit/);
});

test('installed check binds exact current Node and fixed pnpm entry with no ambient credential environment', (t) => {
  const f = fixture(t);
  f.put('package.json', pkg);
  f.put('package-lock.json', lock);
  f.put('node_modules/pnpm/package.json', {
    name: 'pnpm',
    version: upstream.pnpm,
  });
  const entry = f.put(runtimePnpmEntry, 'fixture code never executed');
  const calls = [];
  const result = installedTooling(f.root, upstream, {
    run: (command, args, options) => {
      calls.push({ command, args, options });
      return upstream.pnpm + '\n';
    },
  });
  assert.equal(result.entry, runtimePnpmEntry);
  assert.equal(calls[0].command, process.execPath);
  assert.deepEqual(calls[0].args, [entry, '--version']);
  assert.equal(calls[0].options.env.COREPACK_ENABLE_NETWORK, '0');
  assert.deepEqual(
    Object.keys(calls[0].options.env).sort(),
    [
      'COREPACK_ENABLE_NETWORK',
      'HOME',
      'PATH',
      'PNPM_DISABLE_SELF_UPDATE_CHECK',
      'npm_config_update_notifier',
    ].sort(),
  );
  assert.throws(
    () => installedTooling(f.root, upstream, { run: () => '11.28.6' }),
    /version differs/,
  );
  rmSync(entry);
  assert.throws(
    () => installedTooling(f.root, upstream, { run: () => upstream.pnpm }),
    /ENOENT/,
  );
});

test('production recipe copies the verified offline tool into manifest scope, while build inputs retain pins', () => {
  const docker = readFileSync(join(recipe, 'Dockerfile'), 'utf8');
  assert.match(docker, /FROM \$\{NODE_IMAGE\} AS runtime-tooling/);
  assert.match(
    docker,
    /RUN --network=none node \/opt\/fixture\/tooling.mjs input/,
  );
  assert.match(docker, /npm ci --offline --ignore-scripts --bin-links=false/);
  assert.match(
    docker,
    /COPY --from=runtime-tooling \/opt\/auriga-tools \/opt\/auriga-tools/,
  );
  const stage = docker
    .split('FROM ${NODE_IMAGE} AS runtime-tooling')[1]
    .split('FROM toolchain AS client')[0];
  assert.doesNotMatch(stage, /corepack|npm install|https?:\/\//);
  assert(
    commonInputs.includes('deploy/compose/real-dsh/tooling/package-lock.json'),
  );
  assert(commonInputs.includes('clients/installer/upstream.json'));
  assert.match(
    readFileSync(join(recipe, 'build.mjs'), 'utf8'),
    /walk\('\/opt\/auriga-tools'\)/,
  );
});

test('the installed cloud plugin loads by its public package entry', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'auriga-plugin-entry-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const [id, contents, error] of [
    ['valid', "export const name = 'auriga-dsh'; export function apply() {}"],
    [
      'wrong',
      "export const name = 'different'; export function apply() {}",
      /entry is invalid/,
    ],
    ['missing', "export const name = 'auriga-dsh';", /entry is invalid/],
    ['broken', "import './absent.mjs';", { code: 'ERR_MODULE_NOT_FOUND' }],
  ]) {
    const base = join(directory, id);
    const plugin = join(base, 'node_modules/auriga-dsh');
    mkdirSync(plugin, { recursive: true });
    writeFileSync(
      join(plugin, 'package.json'),
      JSON.stringify({ main: './plugin.mjs' }),
    );
    writeFileSync(join(plugin, 'plugin.mjs'), contents);
    if (error) await assert.rejects(verifyPluginEntry(base, plugin), error);
    else await verifyPluginEntry(base, plugin);
  }
  await assert.rejects(
    verifyPluginEntry(
      join(directory, 'valid'),
      join(directory, 'wrong/node_modules/auriga-dsh'),
    ),
    /outside the installed entry/,
  );
});

test('full builds keep the pinned client and tools out of plugin updates', () => {
  const docker = readFileSync(join(recipe, 'Dockerfile'), 'utf8').replace(
    /\\\r?\n/g,
    ' ',
  );
  const [build, runtime] = docker
    .split('FROM ${NODE_IMAGE} AS build')[1]
    .split(/^FROM toolchain\r?$/m);
  const steps = build.split(/\r?\n/).map((line) => line.replace(/ +/g, ' '));
  assert.ok(
    steps.some(
      (step) =>
        step.startsWith('COPY ') &&
        step.endsWith(' /opt/fixture/') &&
        step.split(' ').includes('deploy/compose/real-dsh/start.mjs'),
    ),
  );
  assert.ok(
    steps.includes('COPY deploy/compose/real-dsh/cloud /opt/fixture/cloud'),
  );
  // Both the manifest and the link change directory mtimes after npm ci.
  const link = '/opt/dsh/node_modules/auriga-dsh';
  const last = steps.filter((step) => /^(RUN|COPY) /.test(step)).at(-1);
  assert.equal(
    last,
    'RUN --network=none ln -s /opt/auriga-dsh ' +
      link +
      ' && node /opt/fixture/build.mjs manifest' +
      ' && touch -h -d @0 /opt/dsh /opt/dsh/node_modules ' +
      link,
  );
  assert.ok(runtime.includes('ENTRYPOINT ["node", "/opt/fixture/start.mjs"]'));
  const layers = runtime.split(/\r?\n/).filter((s) => /^(COPY|RUN) /.test(s));
  assert.equal(layers.length, 6);
  assert.match(
    runtime,
    /USER 200000:200000\s+RUN --network=none node \/opt\/fixture\/runtime.mjs/,
  );
  for (const [i, name] of ['dsh', 'auriga-tools'].entries()) {
    const dir = '/opt/' + name;
    const mount = i === 0 ? '/from-dsh' : '/from-tools';
    assert.ok(docker.includes('find ' + dir + ' -exec touch -h -d @0 {} +'));
    assert.equal(
      layers[i].replace(/ +/g, ' '),
      `RUN --network=none --mount=type=bind,from=build,source=${dir},target=${mount} ` +
        `test ! -e ${dir} && cp -a ${mount} ${dir} && touch -h -d @0 /opt`,
    );
  }
  assert.deepEqual(
    layers.slice(2).map((row) => row.replace(/ +/g, ' ')),
    [
      'COPY --from=build /opt/auriga-dsh /opt/auriga-dsh',
      'COPY --from=build /opt/fixture /opt/fixture',
      "RUN --network=none grep -q '^dsh:' /etc/group || echo 'dsh:x:200000:' >> /etc/group " +
        "&& (grep -q '^dsh:' /etc/passwd || echo 'dsh:x:200000:200000:Auriga DSH:/home/dsh:/bin/sh' >> /etc/passwd) " +
        String.raw`&& printf '#!/bin/sh\nexec node /opt/fixture/cloud/pg-cli.mjs "$@"\n' > /usr/local/bin/auriga-pg ` +
        '&& chmod 0755 /usr/local/bin/auriga-pg',
      'RUN --network=none node /opt/fixture/runtime.mjs',
    ],
  );
});

test('the actual checked full-build context rejects wrong original bytes before any Docker callback', async (t) => {
  const f = fixture(t),
    key = 'AURIGA_REAL_DSH_TOOLING_TARBALL',
    prior = process.env[key],
    postgresKey = 'AURIGA_REAL_DSH_POSTGRES_ARCHIVE',
    priorPostgres = process.env[postgresKey];
  process.env[key] = f.put('wrong.tgz', 'wrong original distribution');
  // A caller-provided database archive would be checked before pnpm.
  delete process.env[postgresKey];
  t.after(() => {
    if (prior === undefined) delete process.env[key];
    else process.env[key] = prior;
    if (priorPostgres === undefined) delete process.env[postgresKey];
    else process.env[postgresKey] = priorPostgres;
  });
  let builds = 0;
  await assert.rejects(
    withRealDshContext(
      resolve(recipe, '../../..'),
      ['deploy/compose/real-dsh/Dockerfile', ...commonInputs],
      () => {
        builds++;
      },
    ),
    (error) =>
      /offline runtime pnpm/.test(error.message) &&
      /integrity/.test(error.cause?.message),
  );
  assert.equal(builds, 0);
});
