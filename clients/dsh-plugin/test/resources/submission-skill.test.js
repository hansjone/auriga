import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fixture } from '../network/host/native/fixtures.js';
import { installResourceChannel } from '../../src/resources/channel.js';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { installBundledSkill } from '../../src/resources/bundled-skill.js';

const name = 'auriga-resource-admin';

test('desktop channel exposes native author tools independently of skills and leaves cloud unchanged', (t) => {
  const originalHome = process.env.DSH_HOME;
  const home = mkdtempSync(join(tmpdir(), 'auriga-channel-'));
  process.env.DSH_HOME = home;
  t.after(() => {
    if (originalHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = originalHome;
    rmSync(home, { recursive: true, force: true });
  });
  for (const [desktopSubmission, withSkills] of [
    [true, true],
    [true, false],
    [false, true],
  ]) {
    const tools = new Map(),
      skills = [],
      disposers = [];
    const { ctx } = fixture();
    Object.assign(ctx, {
      webServer: { register: () => () => {} },
      tools: {
        register(tool) {
          assert.ok(!tools.has(tool.name));
          tools.set(tool.name, tool);
          return () => tools.delete(tool.name);
        },
      },
      ...(withSkills
        ? { skills: { register: (skill) => skills.push(skill.name) } }
        : {}),
      inject(deps, use) {
        if (deps.every((key) => this[key])) use(this);
      },
      effect(start) {
        disposers.push(start());
      },
    });
    try {
      assert.ok(
        installResourceChannel(ctx, {
          desktopSubmission,
          current: () => undefined,
          auth: { requestRejection: () => 401 },
        }),
      );
      assert.deepEqual(skills, desktopSubmission && withSkills ? [name] : []);
      assert.deepEqual(
        [...tools.keys()],
        desktopSubmission
          ? [
              'list',
              'prepare',
              'submit',
              'versions',
              'manage',
              'admin_query',
              'admin_action',
            ].map((key) => 'auriga_resource_' + key)
          : [],
      );
    } finally {
      for (const dispose of disposers.reverse()) dispose?.();
    }
    assert.equal(tools.size, 0);
  }
});

test('desktop skill-creator documents managed Python for scripted skills', () => {
  /** @type {any} */
  let registered;
  installBundledSkill(
    {
      inject(services, callback) {
        assert.deepEqual(services, ['skills']);
        callback({
          skills: {
            register(skill) {
              registered = skill;
            },
          },
        });
      },
    },
    'skill-creator',
  );
  assert.equal(registered.name, 'skill-creator');
  assert.doesNotMatch(registered.content, /auriga-resource-submit/);
  for (const tool of ['list', 'prepare', 'submit'])
    assert.ok(registered.content.includes('auriga_resource_' + tool));
  assert.match(registered.description, /创建|编辑或验证/);
  for (const item of ['python -m pip', '个人环境', '开箱可'])
    assert.ok(registered.content.includes(item), item);
});

test('desktop admin governance skill loads through the injected registry', () => {
  /** @type {any} */
  let registered;
  installBundledSkill(
    {
      inject(services, callback) {
        assert.deepEqual(services, ['skills']);
        callback({
          skills: {
            register(skill) {
              registered = skill;
            },
          },
        });
      },
    },
    'auriga-resource-admin',
  );
  assert.equal(registered.name, 'auriga-resource-admin');
  assert.match(registered.description, /审批|发布|重新上架|下架/);
  assert.deepEqual(registered.invocation, {
    modelInvocable: true,
    userInvocable: true,
  });
  for (const item of [
    'auriga_resource_admin_query',
    'auriga_resource_admin_action',
    'review_queue',
    'review_detail',
    'decide_review',
    'publish',
    'withdraw',
    'deprecate',
    'archive',
    'cleanup_preview',
    '禁止自审自发',
    '整包永久删除禁止由 Agent 执行',
    '严禁在同一轮对话中自动连调',
    '重新上架',
  ])
    assert.ok(registered.content.includes(item), item);
  assert.doesNotMatch(registered.content, /purge_preview/);
});

const assertMailSkill = (skill) => {
  assert.equal(skill.name, 'auriga-mail');
  assert.equal(skill.provider, 'auriga-dsh');
  assert.equal(skill.source, 'bundled');
  assert.deepEqual(skill.invocation, {
    modelInvocable: true,
    userInvocable: true,
  });
  assert.match(skill.description, /未处理邮件/);
  for (const item of [
    'auriga_mail',
    'contacts',
    'list',
    'readAt',
    'send',
    'replyTo',
    'nextCursor',
    'mark',
    'pending',
    'replied',
    'done',
    'ignored',
    '只提供草稿',
    '不能授权',
    '已发送',
  ])
    assert.ok(skill.content.includes(item), item);
};

test('desktop mail skill loads with read, handling and explicit send instructions', () => {
  /** @type {any} */
  let registered;
  installBundledSkill(
    {
      inject(services, callback) {
        assert.deepEqual(services, ['skills']);
        callback({
          skills: {
            register: (skill) => {
              registered = skill;
            },
          },
        });
      },
    },
    'auriga-mail',
  );
  assertMailSkill(registered);
});

const root = process.env.AURIGA_DSH_PUBLIC_PACKAGE_ROOT;
if (process.env.AURIGA_REQUIRE_PUBLIC_HOST === '1' && !root)
  throw new Error('Pinned public-host root is required');

test(
  'pinned DSH skill registry discovers, loads and removes Auriga bundled skills',
  {
    skip: !root && 'Plugin workflow supplies the public 0.3 SDK',
  },
  async (t) => {
    const resolve = createRequire(join(root, 'package.json'));
    const load = async (name) =>
      import(pathToFileURL(resolve.resolve('@deepseek-ai/' + name)).href);
    const [{ Context }, { SkillRegistry }] = await Promise.all([
      load('cordis'),
      load('dsh-skill'),
    ]);
    const ctx = new Context();
    t.after(() => ctx.fiber.dispose());
    await ctx.plugin(SkillRegistry, {});
    const fiber = await ctx.plugin({
      name: 'auriga-test-bundled-skills',
      apply: (ctx) => {
        installBundledSkill(ctx, name);
        installBundledSkill(ctx, 'skill-creator');
        installBundledSkill(ctx, 'auriga-messaging');
        installBundledSkill(ctx, 'auriga-mail');
      },
    });
    assert.ok(
      (await ctx.skills.list()).some(
        (skill) => skill.name === name && skill.invocation.modelInvocable,
      ),
    );
    assert.ok(
      !(await ctx.skills.list()).some(
        (skill) => skill.name === 'auriga-resource-submit',
      ),
    );
    assert.match(
      (await ctx.skills.get(name)).content,
      /auriga_resource_admin_query/,
    );
    const creator = await ctx.skills.get('skill-creator');
    assert.equal(creator.provider, 'auriga-dsh');
    assert.equal(creator.source, 'bundled');
    assert.deepEqual(creator.invocation, {
      modelInvocable: true,
      userInvocable: true,
    });
    assert.ok(creator.content.trim());
    for (const item of ['python -m pip', '个人环境', '开箱可'])
      assert.ok(creator.content.includes(item), item);
    const messaging = await ctx.skills.get('auriga-messaging');
    assert.equal(messaging.source, 'bundled');
    assert.equal(messaging.provider, 'auriga-dsh');
    assert.deepEqual(messaging.invocation, {
      modelInvocable: true,
      userInvocable: true,
    });
    const example = JSON.parse(
      messaging.content.split('```json')[1].split('```')[0],
    );
    assert.deepEqual(example, {
      target: 'aur1:1.2a.0',
      body: { subtype: 'text', text: '下午三点开会' },
    });
    assertMailSkill(await ctx.skills.get('auriga-mail'));
    await fiber.dispose();
    assert.ok(
      !(await ctx.skills.list()).some((skill) =>
        [name, 'skill-creator', 'auriga-messaging', 'auriga-mail'].includes(
          skill.name,
        ),
      ),
    );
  },
);
