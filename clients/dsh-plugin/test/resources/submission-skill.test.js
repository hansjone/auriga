import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { installBundledSkill } from '../../src/resources/bundled-skill.js';

const name = 'auriga-resource-submit';
const assertSkill = (skill) => {
  assert.equal(skill.name, name);
  assert.doesNotMatch(skill.content, /分类|categoryIds|taxonomy/iu);
  const pairs = [
    ...skill.content.matchAll(/^\| ([^| ]+) +\| `([a-z0-9-]+)` +\|$/gmu),
  ];
  assert.ok(pairs.length >= 50);
  for (const column of [1, 2]) {
    const labels = pairs.map((pair) => pair[column]);
    assert.equal(new Set(labels).size, labels.length);
    assert.ok(labels.every((label) => label.length <= 32));
  }
  assert.ok(
    pairs.some(([, zh, en]) => zh === '演示文稿' && en === 'presentation'),
  );
  assert.match(skill.description, /发布到 Auriga/);
  assert.deepEqual(skill.invocation, {
    modelInvocable: true,
    userInvocable: true,
  });
  for (const item of [
    'auriga_resource_prepare',
    'auriga_resource_submit',
    'skills/example/SKILL.md',
    'plugins/example/package.json',
    'pending_review',
    'common.not_found',
    'displayName',
    'zh-CN',
    '只改别名',
    'metadata.description.zh-CN',
    'metadata.os',
    '"os": "windows"',
    'python -m pip',
    '个人环境',
  ])
    assert.ok(skill.content.includes(item), item);
};

test('desktop submission skill loads the actual packaged instructions through the injected registry', () => {
  const ctx = {
    inject(services, callback) {
      assert.deepEqual(services, ['skills']);
      callback({ skills: { register: assertSkill } });
    },
  };
  installBundledSkill(ctx, name);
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
  assert.match(registered.description, /创建|编辑或验证/);
  for (const item of ['python -m pip', '个人环境', '开箱可'])
    assert.ok(registered.content.includes(item), item);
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
    skip: !root && 'Plugin workflow supplies the public rc.3 SDK',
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
    assertSkill(await ctx.skills.get(name));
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
