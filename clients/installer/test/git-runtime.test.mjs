import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createGitService } from '../runtime/git-runtime.mjs';

const baseEnv = { ...process.env };
for (const name of ['AURIGA_GIT_PATH', 'AURIGA_GIT_RUNTIME'])
  delete baseEnv[name];

async function sandbox(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'auriga Git 中文 '));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

test(
  'the packaged Git runs offline without system PATH and respects a valid override',
  {
    skip: !process.env.AURIGA_TEST_GIT_RUNTIME,
  },
  async (t) => {
    const dir = await sandbox(t);
    const env = {
      ...baseEnv,
      PATH: '',
      AURIGA_GIT_RUNTIME: process.env.AURIGA_TEST_GIT_RUNTIME,
    };
    for (const key of Object.keys(env))
      if (key !== 'PATH' && key.toUpperCase() === 'PATH') delete env[key];
    const service = createGitService({ env });
    const bundled = await service.status();
    assert.equal(bundled.source, 'bundled');
    await service.run(['init', '--initial-branch=main', '--template='], {
      cwd: dir,
    });
    const options = { cwd: dir, repository: true };
    assert.equal(
      (await service.run(['branch', '--show-current'], options)).trim(),
      'main',
    );
    assert.equal(await service.run(['remote'], options), '');
    const remote = await sandbox(t);
    await service.run(['init', '--bare', '--initial-branch=main'], {
      cwd: remote,
    });
    await writeFile(path.join(dir, 'page.md'), '# Page\n');
    await service.run(['add', '--', 'page.md'], options);
    await service.run(
      [
        '-c',
        'user.name=Auriga',
        '-c',
        'user.email=test@localhost',
        'commit',
        '-m',
        'page',
      ],
      options,
    );
    await service.run(['remote', 'add', 'origin', remote], options);
    await service.run(['push', 'origin', 'main'], {
      ...options,
      network: true,
    });
    await service.run(['pull', '--rebase', '--autostash', 'origin', 'main'], {
      ...options,
      network: true,
    });
    assert.equal(
      (
        await createGitService({
          env: { ...env, AURIGA_GIT_PATH: bundled.path },
        }).status()
      ).source,
      'override',
    );
  },
);

test('Git falls back to system or reports unavailable', async () => {
  const service = createGitService({
    env: {
      ...baseEnv,
      AURIGA_GIT_RUNTIME: path.resolve('missing-git'),
      AURIGA_GIT_PATH: 'relative/git',
    },
  });
  assert.equal((await service.status()).source, 'system');
  assert.equal(
    (await createGitService({ env: {} }).status()).source,
    'unavailable',
  );
});

test('Git isolates repository environment, bypasses hooks and rejects executable filters', async (t) => {
  const dir = await sandbox(t);
  const nested = path.join(dir, 'child');
  await mkdir(nested);
  const globalConfig = path.join(dir, 'global.cfg');
  const original = '[user]\n\tname = Outside\n';
  await writeFile(globalConfig, original);
  const service = createGitService({
    env: {
      ...baseEnv,
      GIT_DIR: path.join(nested, 'foreign'),
      GIT_CONFIG_GLOBAL: globalConfig,
      GIT_INDEX_FILE: path.join(nested, 'index'),
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.bare',
      GIT_CONFIG_VALUE_0: 'true',
    },
  });
  await service.run(['init', '--initial-branch=main'], { cwd: dir });
  const options = { cwd: dir, repository: true };
  await writeFile(
    path.join(dir, '.git', 'hooks', 'pre-commit'),
    '#!/bin/sh\nexit 1\n',
    { mode: 0o755 },
  );
  await writeFile(path.join(dir, 'page.md'), '# Page\n');
  await service.run(['add', '--', 'page.md'], options);
  await service.run(
    [
      '-c',
      'user.name=Auriga',
      '-c',
      'user.email=test@localhost',
      'commit',
      '-m',
      'page',
    ],
    options,
  );
  assert.equal(await readFile(globalConfig, 'utf8'), original);
  await assert.rejects(
    service.run(['status'], { cwd: nested, repository: true }),
    { code: 'GIT_REPOSITORY' },
  );
  await service.run(['config', 'filter.external.process', 'false'], options);
  await assert.rejects(service.run(['status'], options), {
    code: 'GIT_CONFIG',
  });
  await assert.rejects(service.run(['status'], { cwd: 'relative' }), TypeError);
});

test('Git rejects a foreign gitfile and accepts a registered linked worktree', async (t) => {
  const source = await sandbox(t);
  const foreign = await sandbox(t);
  const linked = await sandbox(t);
  const service = createGitService();
  await service.run(['init', '--initial-branch=main'], { cwd: source });
  const options = { cwd: source, repository: true };
  await service.run(
    [
      '-c',
      'user.name=Auriga',
      '-c',
      'user.email=test@localhost',
      'commit',
      '--allow-empty',
      '-m',
      'initial',
    ],
    options,
  );
  await writeFile(
    path.join(foreign, '.git'),
    `gitdir: ${path.join(source, '.git')}\n`,
  );
  await assert.rejects(
    service.run(['status'], { cwd: foreign, repository: true }),
    { code: 'GIT_REPOSITORY' },
  );
  await service.run(['worktree', 'add', '--detach', linked], options);
  await service.run(['status'], { cwd: linked, repository: true });
});

test('trusted global credential helpers are available only for remote requests', async (t) => {
  const home = await sandbox(t);
  const cwd = await sandbox(t);
  await writeFile(
    path.join(home, '.gitconfig'),
    '[credential]\n\thelper = manager\n\thelper = !unapproved\n',
  );
  const service = createGitService({
    env: { ...baseEnv, HOME: home, USERPROFILE: home },
  });
  await service.run(['init'], { cwd });
  const options = { cwd, repository: true };
  const query = ['config', '--get-all', 'credential.helper'];
  assert.equal((await service.run(query, options)).trim(), '');
  assert.equal(
    (await service.run(query, { ...options, network: true })).trim(),
    'manager',
  );
});

test('network-only unsafe config allows local commands and blocks network commands with configKey', async (t) => {
  const dir = await sandbox(t);
  const service = createGitService();
  await service.run(['init', '--initial-branch=main'], { cwd: dir });
  const options = { cwd: dir, repository: true };
  await service.run(['config', 'http.proxy', 'http://127.0.0.1:8080'], options);
  // Local read-only and commit operations remain usable.
  assert.equal(
    (await service.run(['branch', '--show-current'], options)).trim(),
    'main',
  );
  await assert.rejects(
    service.run(['ls-remote', '--heads', '.'], { ...options, network: true }),
    (err) => err?.code === 'GIT_CONFIG' && err?.configKey === 'http.proxy',
  );
});
