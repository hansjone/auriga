import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { prepareDirectory } from '../../src/resources/submission-package.js';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixture } from '../network/host/native/fixtures.js';
import { installSubmissionTools } from '../../src/resources/submission-tools.js';

const packageId = '00000000-0000-0000-0000-000000000001';
const versionId = '00000000-0000-0000-0000-000000000002';
const sampleDigest = 'sha256:' + 'a'.repeat(64);
const bilingual = {
  displayName: { en: 'Example', 'zh-CN': '示例' },
  description: { en: 'Public fixture', 'zh-CN': '公开夹具' },
};
const market = {
  localizedTags: { en: ['Operations'], 'zh-CN': ['运维'] },
  usage: { en: 'Run the check.', 'zh-CN': '执行检查。' },
};
const input = {
  kind: 'skill',
  directory: 'skills/example',
  metadata: {
    license: 'MIT',
    version: '1.0.0',
    ...bilingual,
    permissions: { tools: [], outboundHosts: [], dataAccess: [] },
  },
};
const result = {
  packageId,
  versionId,
  state: 'pending_review',
  digest: sampleDigest,
};

function setup(
  t,
  {
    submit,
    prepare,
    now,
    registry,
    ownedPackages,
    packageVersions,
    lifecycle,
    cwd,
  } = {},
) {
  const f = fixture();
  if (cwd) f.seed('session-a', { cwd });
  const agent = f.attach('session-a');
  const registered = new Map();
  const calls = [];
  let dispose,
    identity = {
      tenantId: packageId,
      ownerId: packageId,
      clientId: versionId,
    },
    generation = 'login-1';
  const runtime = {
    identity: () => identity,
    catalogGeneration: () => generation,
  };
  let current = runtime;
  const ctx = Object.assign(f.ctx, {
    inject(names, use) {
      for (const name of names) assert.ok(this[name], name);
      use(this);
    },
    tools: {
      register(tool) {
        assert.ok(!registered.has(tool.name));
        registered.set(tool.name, tool);
        const unregister = registry?.register(tool);
        return () => {
          unregister?.();
          registered.delete(tool.name);
        };
      },
    },
    effect(init) {
      dispose = init();
    },
  });
  const service = {
    ...lifecycle,
    async submitPrepared(args, assertCurrent) {
      calls.push(['submit', args]);
      return submit
        ? submit(args, assertCurrent)
        : { ...result, extra: 'internal detail' };
    },
    ...(packageVersions ? { packageVersions } : {}),
    ...(ownedPackages ? { ownedPackages } : {}),
  };
  const install = () =>
    installSubmissionTools(ctx, {
      current: () => current,
      service: (active) => {
        assert.equal(active, runtime);
        return service;
      },
      prepare: async (args) => {
        calls.push(['prepare', args]);
        return prepare
          ? prepare(args)
          : {
              manifest: {
                ...market,
                kind: args.kind,
                name: 'example',
                version: '1.0.0',
                displayName: bilingual.displayName,
                description: bilingual.description,
                artifacts: [
                  {
                    id: 'payload',
                    role: 'payload',
                    digest: sampleDigest,
                    sizeBytes: 17,
                  },
                ],
                details: 'internal detail',
              },
              archive: Buffer.from('portable snapshot'),
            };
      },
      now,
    });
  install();
  t.after(() => dispose?.());
  return {
    ...f,
    agent,
    registered,
    calls,
    install,
    close: () => dispose(),
    change: (values) => {
      if ('identity' in values) identity = values.identity;
      if ('generation' in values) generation = values.generation;
      if ('runtime' in values) current = values.runtime;
    },
    call(name, args, caller = agent, signal) {
      return registered
        .get('auriga_resource_' + name)
        .execute(args, { agent: caller, signal });
    },
  };
}

test('warns reviewers who can read the rejection before they enter a reason', (t) => {
  const f = setup(t);
  const fields = f.registered.get('auriga_resource_admin_action').parameters
    .properties;
  for (const field of [fields.decision, fields.reason]) {
    assert.match(field.description, /驳回理由会向该版本原作者展示/);
    assert.match(field.description, /请勿填写内部信息/);
  }
});

test('uses the exact native session cwd, advertises seven tools, rejects author and exposes only safe fields', async (t) => {
  const f = setup(t);
  assert.deepEqual(
    [...f.registered.keys()],
    [
      'auriga_resource_list',
      'auriga_resource_prepare',
      'auriga_resource_submit',
      'auriga_resource_versions',
      'auriga_resource_manage',
      'auriga_resource_admin_query',
      'auriga_resource_admin_action',
    ],
  );
  await assert.rejects(
    f.call('prepare', { ...input, cwd: '/elsewhere' }),
    /common.validation_failed/,
  );
  await assert.rejects(
    f.call('prepare', { ...input, kind: 'tool' }),
    /common.validation_failed/,
  );
  await assert.rejects(
    f.call('prepare', {
      ...input,
      metadata: { ...input.metadata, author: 'Spoofed' },
    }),
    /common.validation_failed/,
  );
  await assert.rejects(
    f.call('prepare', {
      ...input,
      metadata: { ...input.metadata, role: 'admin' },
    }),
    /common.validation_failed/,
  );
  await assert.rejects(
    f.call('prepare', input, { ...f.agent }),
    /common.forbidden/,
  );
  const preflight = await f.call('prepare', input);
  assert.deepEqual(f.calls[0], ['prepare', { cwd: '/work/project', ...input }]);
  assert.match(preflight.nextStep, /仅预检.*尚未上传/);
  assert.deepEqual(preflight, {
    handle: preflight.handle,
    nextStep: preflight.nextStep,
    mode: 'unknown',
    kind: 'skill',
    name: 'example',
    version: '1.0.0',
    displayName: bilingual.displayName,
    description: bilingual.description,
    tags: market.localizedTags,
    usage: market.usage,
    license: '',
    permissions: { tools: [], outboundHosts: [], dataAccess: [] },
    digest: sampleDigest,
    archiveBytes: 17,
    fileCount: 0,
    estimatedRisk: 'r1',
  });
  assert.equal('files' in preflight, false);
  const submission = { handle: preflight.handle, reason: 'Review this skill' };
  await assert.rejects(
    f.call('submit', { ...submission, origin: 'https://example.com' }),
    /common.validation_failed/,
  );
  assert.deepEqual(await f.call('submit', submission), result);
});

test('verifies digest match on submit and elevates risk for skills with scripts', async (t) => {
  const f = setup(t, {
    prepare: async (args) => ({
      manifest: {
        ...market,
        kind: args.kind,
        name: 'scripted-skill',
        version: '1.0.1',
        artifacts: [{ id: 'payload', role: 'payload', digest: sampleDigest }],
      },
      archive: Buffer.from('scripted archive'),
      files: ['SKILL.md', 'requirements.txt', 'scripts/run.py'],
      hasScripts: true,
    }),
    submit: async () => ({
      packageId,
      versionId,
      state: 'pending_review',
      digest: 'sha256:' + 'b'.repeat(64),
    }),
  });
  const preflight = await f.call('prepare', input);
  assert.equal(preflight.digest, sampleDigest);
  assert.equal(preflight.estimatedRisk, 'r2');
  assert.equal(preflight.fileCount, 3);
  assert.equal('files' in preflight, false);
  await assert.rejects(
    f.call('submit', { handle: preflight.handle, reason: 'Submit scripted' }),
    /common.unavailable/,
  );
});

test('lists owned packages, detects upgrade mode, warns on duplicate version and forwards changeNotes', async (t) => {
  const existingId = '00000000-0000-0000-0000-000000000099';
  const f = setup(t, {
    ownedPackages: async (kind) => [
      {
        packageId: existingId,
        kind: kind ?? 'plugin',
        name: 'my-decoration',
        visibility: 'tenant',
        enabled: true,
        defaultVersionId: versionId,
        publishedVersion: '1.0.0',
        latestVersion: '1.0.0',
        latestState: 'published',
        description: 'Decoration plugin',
      },
    ],
    prepare: async (args) => ({
      manifest: {
        ...market,
        kind: args.kind,
        name: 'my-decoration',
        version: args.metadata.version ?? '1.1.0',
        description: 'Decoration plugin v2',
        license: 'MIT',
        permissions: args.metadata.permissions,
        plugin: {
          packageName: '@local/my-decoration',
          dshVersionRange: '>=0.3.0-rc.3',
        },
        artifacts: [{ id: 'payload', role: 'payload', digest: sampleDigest }],
      },
      archive: Buffer.from('upgrade snapshot'),
      files: ['package.json', 'cordis.patch.yml', 'index.js'],
      changeNotes: args.metadata.changeNotes,
    }),
  });

  const listed = await f.call('list', { kind: 'plugin' });
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].packageId, existingId);

  const pluginMeta = {
    ...bilingual,
    description: {
      en: 'Decoration plugin v2',
      'zh-CN': '装饰插件 v2',
    },
    permissions: { tools: [], outboundHosts: [], dataAccess: [] },
  };
  const dup = await f.call('prepare', {
    kind: 'plugin',
    directory: 'plugins/my-decoration',
    metadata: {
      ...pluginMeta,
      version: '1.0.0',
    },
  });
  assert.equal(dup.mode, 'upgrade');
  assert.equal(dup.existingPackage.packageId, existingId);
  assert.ok(dup.warnings?.some((w) => w.includes('1.0.0')));

  const preflight = await f.call('prepare', {
    kind: 'plugin',
    directory: 'plugins/my-decoration',
    metadata: {
      ...pluginMeta,
      version: '1.1.0',
      changeNotes: '新增导出能力',
    },
  });
  assert.equal(preflight.mode, 'upgrade');
  assert.equal(preflight.fileCount, 3);
  assert.equal(preflight.estimatedRisk, 'r2');
  assert.equal(preflight.warnings, undefined);

  await f.call('submit', {
    handle: preflight.handle,
    reason: '升级到 1.1.0',
  });
  const submitCall = f.calls.find(([kind]) => kind === 'submit');
  assert.equal(submitCall[1].packageId, existingId);
  assert.equal(submitCall[1].changeNotes, '新增导出能力');
});

test('warns before upgrading below the published or latest semantic version', async (t) => {
  for (const row of [
    { latestVersion: '1.0.1-rc.1', publishedVersion: '0.9.0' },
    { latestVersion: '0.9.0', publishedVersion: '1.0.0+build' },
  ]) {
    const f = setup(t, {
      ownedPackages: async () => [
        { packageId, kind: 'skill', name: 'example', ...row },
      ],
    });
    const prepared = await f.call('prepare', input);
    assert.equal(prepared.mode, 'upgrade');
    assert.match(prepared.warnings[0], /metadata\.version.*重新预检/);
    assert.equal(f.calls.length, 1);
  }
});

test('native author tools keep review lookup, withdrawal and both draft removal actions available', async (t) => {
  const reviewId = randomUUID();
  const version = { versionId, reviewId, state: 'rejected', version: '1.0.0' };
  const writes = [];
  const f = setup(t, {
    packageVersions: async () => ({ packageId, versions: [version] }),
    lifecycle: {
      async adminQuery(args) {
        assert.deepEqual(args, { action: 'review_detail', reviewId });
        return {
          decisions: [
            { decision: 'reject', reason: 'Please document permissions' },
          ],
        };
      },
      async cancelSubmission(args) {
        writes.push(args);
        return { state: 'draft' };
      },
      async deleteVersion(args) {
        writes.push(args);
        return { deleted: true };
      },
      async deletePackage(args) {
        writes.push(args);
        return { deleted: true };
      },
    },
  });
  const row = (await f.call('versions', { packageId })).versions[0];
  assert.deepEqual(row, version);
  const review = await f.call('admin_query', {
    action: 'review_detail',
    reviewId: row.reviewId,
  });
  assert.equal(review.decisions[0].reason, 'Please document permissions');
  assert.deepEqual(writes, []);
  const pendingId = randomUUID();
  assert.deepEqual(
    await f.call('manage', {
      action: 'cancel_submission',
      packageId,
      versionId: pendingId,
      reason: 'Revise',
    }),
    { state: 'draft' },
  );
  for (const args of [
    { action: 'delete_version', packageId, versionId },
    { action: 'delete_package', packageId },
  ]) {
    await assert.rejects(f.call('manage', { ...args, installPolicy: 'all' }), {
      code: 'common.validation_failed',
    });
    assert.deepEqual(await f.call('manage', args), { deleted: true });
  }
  assert.deepEqual(
    writes.map(({ key, ...args }) => {
      assert.match(key, /^[0-9a-f-]{36}$/);
      return args;
    }),
    [
      { packageId, versionId: pendingId, reason: 'Revise' },
      { packageId, versionId },
      { packageId },
    ],
  );
});

test('marks mode unknown and warns when catalog listing is incomplete or fails', async (t) => {
  const truncated = setup(t, {
    ownedPackages: async () => ({ items: [], complete: false }),
  });
  const res1 = await truncated.call('prepare', input);
  assert.equal(res1.mode, 'unknown');
  assert.ok(res1.warnings?.some((w) => w.includes('packageId')));

  const failed = setup(t, {
    ownedPackages: async () => {
      throw new Error('network down');
    },
  });
  const res2 = await failed.call('prepare', input);
  assert.equal(res2.mode, 'unknown');
  assert.ok(res2.warnings?.some((w) => w.includes('packageId')));
});

test('freezes bytes, coalesces concurrent submits and retries only the frozen operation', async (t) => {
  const archive = Buffer.from('first');
  const manifest = {
    ...market,
    kind: 'skill',
    name: 'example',
    version: '1.0.0',
    nested: { label: 'first' },
  };
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  let tries = 0;
  const f = setup(t, {
    prepare: async () => ({ archive, manifest }),
    submit: async () => {
      if (++tries === 1) {
        await pending;
        throw Object.assign(new Error('private service URL'), {
          code: 'common.unavailable',
        });
      }
      return result;
    },
  });
  const { handle } = await f.call('prepare', input);
  archive.fill(0);
  manifest.nested.label = 'changed';
  const same = { handle, reason: 'Review', packageId };
  const first = f.call('submit', same);
  const duplicate = f.call('submit', same);
  const rejected = Promise.allSettled([first, duplicate]);
  await assert.rejects(
    f.call('submit', { ...same, reason: 'Different' }),
    /common.conflict/,
  );
  release();
  for (const attempt of await rejected)
    assert.match(attempt.reason.message, /^common\.unavailable \[submit\]/);
  assert.deepEqual(await f.call('submit', same), result);
  assert.deepEqual(await f.call('submit', same), result);
  const submissions = f.calls
    .filter(([action]) => action === 'submit')
    .map(([, args]) => args);
  assert.equal(submissions.length, 2);
  assert.equal(submissions[0].key, submissions[1].key);
  assert.equal(submissions[0].archive.toString(), 'first');
  assert.equal(submissions[0].manifest.nested.label, 'first');
});

test('fences device, account generation, session replacement, expiry, and disable/reload', async (t) => {
  let time = 0;
  const f = setup(t, { now: () => time });
  const prepare = (caller) => f.call('prepare', input, caller);
  const submit = ({ handle }, caller) =>
    f.call('submit', { handle, reason: 'Review' }, caller);
  f.seed('session-b');
  const other = f.attach('session-b');
  let ready = await prepare();
  await assert.rejects(submit(ready, other), /common.not_found/);
  await assert.rejects(
    submit(ready, f.attach('session-a')),
    /common.not_found/,
  );
  ready = await prepare(other);
  f.change({ generation: undefined });
  await assert.rejects(submit(ready, other), /common.unauthenticated/);
  f.change({ generation: 'login-2' });
  await assert.rejects(submit(ready, other), /common.not_found/);
  ready = await prepare(other);
  f.change({
    identity: { tenantId: packageId, ownerId: packageId, clientId: packageId },
  });
  await assert.rejects(submit(ready, other), /common.not_found/);
  ready = await prepare(other);
  f.change({
    identity: { tenantId: packageId, ownerId: versionId, clientId: packageId },
  });
  await assert.rejects(submit(ready, other), /common.not_found/);
  ready = await prepare(other);
  time += 20 * 60000;
  await assert.rejects(submit(ready, other), /common.not_found/);
  ready = await prepare(other);
  const stale = f.registered.get('auriga_resource_submit');
  f.close();
  assert.equal(f.registered.size, 0);
  await assert.rejects(
    stale.execute({ handle: ready.handle, reason: 'Review' }, { agent: other }),
    /common.unauthenticated/,
  );
  f.install();
  await assert.rejects(submit(ready, other), /common.not_found/);
  assert.equal(f.calls.filter(([action]) => action === 'submit').length, 0);
});

test('discards prepare or submit results after auth changes while work is pending', async (t) => {
  let releasePreflight, releaseSubmission;
  const preflightGate = Promise.withResolvers();
  const submitGate = Promise.withResolvers();
  let generation = 'prepare';
  const f = setup(t, {
    async prepare({ kind }) {
      const value = {
        archive: Buffer.from('package'),
        manifest: { ...market, kind, name: 'example', version: '1.0.0' },
      };
      if (generation === 'prepare') {
        const work = Promise.withResolvers();
        releasePreflight = () => work.resolve(value);
        preflightGate.resolve();
        return work.promise;
      }
      return value;
    },
    async submit() {
      const work = Promise.withResolvers();
      releaseSubmission = () => work.resolve(result);
      submitGate.resolve();
      return work.promise;
    },
  });
  const preparing = f.call('prepare', input);
  const rejectedPrepare = assert.rejects(preparing, /common.unauthenticated/);
  await preflightGate.promise;
  generation = 'submit';
  f.change({ generation });
  releasePreflight();
  await rejectedPrepare;

  const { handle } = await f.call('prepare', input);
  const submitting = f.call('submit', { handle, reason: 'Review' });
  const rejectedSubmit = assert.rejects(submitting, /common.unauthenticated/);
  await submitGate.promise;
  f.change({ generation: undefined });
  releaseSubmission();
  await rejectedSubmit;
});

test('keeps a bounded shared set of handles and recovers expired capacity', async (t) => {
  let time = 0;
  const f = setup(t, { now: () => time });
  for (let i = 0; i < 8; i++) await f.call('prepare', input);
  await assert.rejects(f.call('prepare', input), /common.rate_limited/);
  time += 15 * 60000;
  await f.call('prepare', input);
});

test('returns actionable native error text without forwarding private server details', async (t) => {
  let localFailure = true;
  let platformError = {
    code: 'common.validation_failed',
    stage: 'upload',
    rule: 'bundle_patch_missing',
    reason: 'private server details',
    path: '/private/server/file',
  };
  const f = setup(t, {
    prepare: async ({ kind }) => {
      if (localFailure)
        throw Object.assign(new Error('/private/workspace'), {
          code: 'common.validation_failed',
          path: 'SKILL.md',
          reason: 'invalid skill front matter',
        });
      return {
        archive: Buffer.from('package'),
        manifest: { ...market, kind, name: 'example', version: '1.0.0' },
      };
    },
    submit: async () => {
      throw Object.assign(new Error('private exception'), platformError);
    },
  });
  await assert.rejects(
    f.call('prepare', input),
    (error) =>
      /common\.validation_failed \[prepare\] SKILL\.md: invalid skill front matter/.test(
        error.message,
      ) && !error.message.includes('/private/workspace'),
  );
  localFailure = false;
  const { handle } = await f.call('prepare', input);
  const args = { handle, reason: 'Review this skill' };
  await assert.rejects(
    f.call('submit', { ...args, reason: 'x'.repeat(1025) }),
    /common.validation_failed/,
  );
  await assert.rejects(
    f.call('submit', args),
    (error) =>
      /common\.validation_failed \[upload\] bundle_patch_missing/.test(
        error.message,
      ) && !error.message.includes('private'),
  );
  platformError = { code: 'common.forbidden', stage: 'package' };
  await assert.rejects(f.call('submit', args), /common\.forbidden \[package\]/);
});

test('native tool declarations carry author workflow, bilingual market guidance and deletion safeguards', (t) => {
  const { registered } = setup(t);
  const tool = (key) => registered.get('auriga_resource_' + key);
  const prepare =
    JSON.stringify(tool('prepare').parameters) + tool('prepare').description;
  for (const item of [
    '上传送审',
    '更新',
    '仅预检',
    'auriga-resource.json',
    'localizedTags',
    'usage',
    'zh-CN',
    'SKILL.md',
    'package.json',
    'dsh.bundle.patch',
    'permissions',
    '安装授权',
    '只改别名',
    'changeNotes',
    'windows',
    'linux',
    'any',
  ])
    assert.ok(prepare.includes(item), item);
  assert.doesNotMatch(prepare, /auriga-resource-submit|categoryIds|taxonomy/);
  const pairs = [...prepare.matchAll(/([\p{Script=Han}]+|PDF)=([a-z0-9-]+)/gu)];
  assert.ok(pairs.length >= 50);
  for (const column of [1, 2]) {
    const labels = pairs.map((pair) => pair[column]);
    assert.equal(new Set(labels).size, labels.length);
    assert.ok(labels.every((label) => label.length <= 32));
  }
  assert.ok(
    pairs.some(([, zh, en]) => zh === '演示文稿' && en === 'presentation'),
  );
  for (const item of [
    '明确',
    '15 分钟',
    '账号',
    '设备',
    '会话',
    'pending_review',
    '待审核',
    'digest',
    'versionId',
    '重试',
  ])
    assert.ok(tool('submit').description.includes(item), item);
  for (const item of ['驳回原因', 'review_detail', 'reviewId', '不得猜测'])
    assert.ok(tool('versions').description.includes(item), item);
  for (const item of [
    '不可逆',
    '下一轮',
    '逐项',
    'versionId',
    'packageId',
    'auriga-resource-admin',
    'cancel_submission',
    'delete_version',
    'delete_package',
  ])
    assert.ok(tool('manage').description.includes(item), item);
});

test('prepare and submit reject install governance even inside bilingual metadata', async (t) => {
  const f = setup(t);
  for (const extra of [
    { visibility: 'tenant' },
    { groupIds: [packageId] },
    { installPolicy: 'all' },
    { assignments: [] },
    { grants: [] },
  ]) {
    for (const metadata of [
      { ...input.metadata, ...extra },
      {
        ...input.metadata,
        permissions: { ...input.metadata.permissions, ...extra },
      },
      {
        ...input.metadata,
        displayName: { ...bilingual.displayName, ...extra },
      },
      {
        ...input.metadata,
        description: { ...bilingual.description, ...extra },
      },
    ])
      await assert.rejects(f.call('prepare', { ...input, metadata }), {
        code: 'common.validation_failed',
      });
    await assert.rejects(f.call('prepare', { ...input, ...extra }), {
      code: 'common.validation_failed',
    });
    await assert.rejects(
      f.call('submit', { handle: randomUUID(), reason: 'Review', ...extra }),
      { code: 'common.validation_failed' },
    );
  }
  assert.deepEqual(f.calls, []);
});

test('invalid metadata points to the missing field and repair before any work', async (t) => {
  const f = setup(t);
  for (const [override, field] of [
    [{ description: { en: 'Public fixture' } }, 'metadata.description.zh-CN'],
    [
      { displayName: { ...bilingual.displayName, en: ' ' } },
      'metadata.displayName.en',
    ],
    [{ name: '@example/example' }, 'metadata.name'],
    [{ version: '' }, 'metadata.version'],
    [{ license: '' }, 'metadata.license'],
    [{ permissions: {} }, 'metadata.permissions'],
    [{ os: 'windows' }, 'metadata.os'],
  ])
    await assert.rejects(
      f.call('prepare', {
        ...input,
        metadata: { ...input.metadata, ...override },
      }),
      (error) =>
        error.code === 'common.validation_failed' &&
        error.message.includes(field) &&
        error.message.includes('重新预检'),
    );
  assert.deepEqual(f.calls, []);
});

async function nativeTools(t) {
  const require = createRequire(join(sdkRoot, 'package.json'));
  const load = (name) =>
    import(pathToFileURL(require.resolve('@deepseek-ai/' + name)).href);
  const [{ Context }, { ToolRuntime }, { default: SystemPrompt }] =
    await Promise.all([
      load('cordis'),
      load('dsh-tools'),
      load('dsh-system-prompt'),
    ]);
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin((await load('dsh-session-data-persisted')).default);
  await ctx.plugin((await load('dsh-session-projection')).default);
  await ctx.plugin(SystemPrompt, {});
  await ctx.plugin(ToolRuntime, {});
  await ctx.plugin(await load('dsh-tool-registry-native'));
  return ctx;
}
const sdkRoot = process.env.AURIGA_DSH_PUBLIC_PACKAGE_ROOT;
test(
  'public DSH dispatch delivers bounded corrective feedback and removes disabled tools',
  {
    skip: !sdkRoot && 'Plugin workflow supplies the public 0.3 SDK',
  },
  async (t) => {
    const ctx = await nativeTools(t);
    const f = setup(t, {
      registry: ctx.tools,
      async prepare() {
        throw Object.assign(new Error('private exception'), {
          code: 'common.validation_failed',
          path: 'SKILL.md',
          reason: 'invalid skill front matter',
        });
      },
    });
    const call = async () => {
      const id = randomUUID();
      const batch = await ctx.tools.execute({
        calls: [
          {
            type: 'tool-call',
            id,
            name: 'auriga_resource_prepare',
            arguments: JSON.stringify(input),
          },
        ],
        agent: f.agent,
        signal: new AbortController().signal,
      });
      assert.equal(batch.results.length, 1);
      assert.equal(batch.results[0].callId, id);
      return batch.results[0].result;
    };
    const validation = await call();
    assert.equal(validation.isError, true);
    assert.match(
      JSON.stringify(validation.content),
      /SKILL\.md: invalid skill front matter/,
    );
    assert.doesNotMatch(
      JSON.stringify(validation.content),
      /private exception/,
    );
    f.close();
    const disabled = await call();
    assert.equal(disabled.isError, true);
    assert.doesNotMatch(
      JSON.stringify(disabled.content),
      /invalid skill front matter/,
    );
  },
);

for (const change of ['archive', 'cwd', 'cancel', 'resolve', 'login']) {
  test(`original execution fences later writes after ${change}`, async (t) => {
    const controller = new AbortController();
    const writes = [];
    const f = setup(t, {
      async submit(_input, assertCurrent) {
        await assertCurrent();
        writes.push('package');
        if (change === 'archive')
          f.ctx.workspaceRegistry.archivedSessionIds.push(f.agent.id);
        if (change === 'cwd') f.agent.session.header.cwd = '/work/other';
        if (change === 'cancel') controller.abort();
        if (change === 'resolve')
          f.ctx.sessionController.resolveAgent = async () => ({
            error: 'closed',
          });
        if (change === 'login') f.change({ generation: 'login-2' });
        await assertCurrent();
        writes.push('upload');
        await assertCurrent();
        writes.push('submit');
        return result;
      },
    });
    const { handle } = await f.call('prepare', input);
    await assert.rejects(
      f.call(
        'submit',
        { handle, reason: 'Review' },
        f.agent,
        controller.signal,
      ),
      change === 'login' ? /common.unauthenticated/ : /common.forbidden/,
    );
    assert.deepEqual(writes, ['package']);
  });
}

for (const kind of ['plugin', 'skill']) {
  test(
    'native SDK without skills prepares, submits, upgrades and tracks a ' +
      kind,
    { skip: !sdkRoot && 'Plugin workflow supplies the public 0.3 SDK' },
    async (t) => {
      const ctx = await nativeTools(t);
      const cwd = await mkdtemp(join(tmpdir(), 'auriga-submit-sdk-'));
      t.after(() => rm(cwd, { recursive: true, force: true }));
      const put = (path, value) =>
        writeFile(
          join(cwd, path),
          typeof value === 'string' ? value : JSON.stringify(value),
        );
      const versions = [];
      const permissions = {
        tools: ['terminal.run'],
        outboundHosts: ['example.com'],
        dataAccess: ['workspace_read'],
      };
      const f = setup(t, {
        registry: ctx.tools,
        cwd,
        prepare: prepareDirectory,
        ownedPackages: async () =>
          versions.length
            ? [
                {
                  packageId,
                  kind,
                  name: 'example',
                  latestVersion: versions.at(-1).version,
                  latestState: 'pending_review',
                },
              ]
            : [],
        packageVersions: async () => ({ packageId, versions, complete: true }),
        submit: async ({ manifest, packageId: target }) => {
          assert.equal(target, versions.length ? packageId : undefined);
          assert.deepEqual(manifest.permissions, permissions);
          for (const field of [
            'installPolicy',
            'visibility',
            'assignments',
            'groupIds',
          ])
            assert.ok(!Object.hasOwn(manifest, field));
          const receipt = {
            ...result,
            versionId: randomUUID(),
            digest: manifest.artifacts[0].digest,
          };
          versions.push({
            version: manifest.version,
            versionId: receipt.versionId,
            state: receipt.state,
          });
          return receipt;
        },
      });
      const tools = ctx.tools
        .getAll(f.agent)
        .filter((tool) => tool.name.startsWith('auriga_resource_'));
      assert.equal(tools.length, 7);
      assert.match(
        tools.find((tool) => tool.name === 'auriga_resource_prepare')
          .description,
        /仅预检/,
      );
      async function call(key, args, expectedError) {
        const id = randomUUID();
        const { results } = await ctx.tools.execute({
          agent: f.agent,
          signal: new AbortController().signal,
          calls: [
            {
              type: 'tool-call',
              id,
              name: 'auriga_resource_' + key,
              arguments: JSON.stringify(args),
            },
          ],
        });
        assert.equal(results[0].callId, id);
        const { content, isError } = results[0].result;
        if (expectedError) {
          assert.equal(isError, true);
          assert.match(JSON.stringify(content), expectedError);
          return;
        }
        assert.equal(isError, false, JSON.stringify(content));
        return JSON.parse(content[0].text);
      }
      const args = {
        kind,
        directory: '.',
        metadata: { ...input.metadata, permissions },
      };
      await call(
        'prepare',
        args,
        /auriga-resource\.json.*localizedTags.*usage/,
      );
      await put('auriga-resource.json', {
        ...market,
        usage: { en: 'Run the check.' },
      });
      await call('prepare', args, /auriga-resource\.json.*usage.*zh-CN/);
      await put('auriga-resource.json', {
        ...market,
        installPolicy: 'all',
        visibility: 'tenant',
        assignments: [],
      });
      await call(
        'prepare',
        args,
        kind === 'skill'
          ? /SKILL\.md.*description/
          : /package\.json.*dsh\.bundle\.patch/,
      );
      for (const version of ['1.0.0', '1.1.0']) {
        args.metadata.version = version;
        if (kind === 'skill') {
          await put(
            'SKILL.md',
            '---\nname: example\ndescription: Public fixture\n---\nRun the check.\n',
          );
        } else {
          await put('package.json', {
            name: '@example/example',
            version,
            description: 'Public fixture',
            main: 'index.js',
            dsh: { bundle: { patch: './cordis.patch.yml' } },
          });
          await put('index.js', 'export const name = "example";');
          await put('cordis.patch.yml', '[]\n');
        }
        const count = versions.length;
        assert.equal((await call('list', { kind })).items.length, count);
        const prepared = await call('prepare', args);
        assert.equal(prepared.mode, count ? 'upgrade' : 'create');
        assert.match(prepared.nextStep, /仅预检.*明确/);
        assert.equal(versions.length, count);
        assert.deepEqual(prepared.permissions, permissions);
        const submission = {
          handle: prepared.handle,
          reason: 'Review',
          changeNotes: 'Public fixture',
        };
        await call(
          'submit',
          { ...submission, installPolicy: 'all' },
          /installPolicy|additional|unknown|validation_failed/i,
        );
        const receipt = await call('submit', submission);
        assert.equal(receipt.state, 'pending_review');
        assert.equal(receipt.digest, prepared.digest);
        assert.deepEqual(await call('submit', submission), receipt);
        assert.equal(versions.length, count + 1);
        assert.deepEqual(
          (await call('versions', { packageId })).versions,
          versions,
        );
        const duplicate = await call('prepare', args);
        assert.match(
          duplicate.warnings[0],
          kind === 'skill'
            ? /metadata.version.*重新预检/
            : /package.json.*重新预检/,
        );
      }
    },
  );
}
