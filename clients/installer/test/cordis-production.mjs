import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { mergeSkillPatch, yamlParser } from '../runtime/skill-config.mjs';
import { migrateProfilePatch } from '../runtime/platform-https-migration.mjs';

export function checkProductionPlatformMigration(yaml) {
  const from = 'http://127.0.0.1:3000';
  const to = 'https://platform.example:8443';
  for (const flow of [true, false]) {
    const old = {
      platformOrigin: from,
      issuer: from,
      allowLocalHttp: true,
      providerId: 'settings-provider',
    };
    const patch = flow
      ? `  config: ${JSON.stringify({ connect: old })}\r\n`
      : `  config:\r\n    connect:\r\n      platformOrigin: "${from}" # address\r\n      issuer: ${from}\r\n      allowLocalHttp: true\r\n      providerId: settings-provider\r\n`;
    const unrelated = `- id: unrelated\r\n  config: { url: "${from}" }\r\n`;
    const source = '- id: auriga-dsh\r\n' + patch + unrelated;
    const result = migrateProfilePatch(source, from, to, yaml);
    assert.deepEqual(yaml.parse(result)[0].config.connect, {
      ...old,
      platformOrigin: to,
      issuer: to,
      allowLocalHttp: false,
    });
    assert.ok(result.endsWith(unrelated));
    if (!flow) assert.ok(result.includes('# address\r\n'));
    assert.equal(migrateProfilePatch(result, from, to, yaml), result);
    const custom = source.replace(from, 'https://custom.example');
    assert.equal(migrateProfilePatch(custom, from, to, yaml), custom);
    const inserted = '- insert:\r\n' + source.replace(/^(?=.)/gm, '    ');
    const updated = migrateProfilePatch(inserted, from, to, yaml);
    assert.equal(yaml.parse(updated)[0].insert[0].config.connect.issuer, to);
  }
}
export function checkProductionCordis(yaml) {
  const base = new URL('../../../contracts/resource/', import.meta.url);
  const fixtures = JSON.parse(
    readFileSync(new URL('cordis-upgrade-fixture.json', base)),
  );
  const parse = yamlParser(yaml);
  for (const item of fixtures.cases) {
    const input = readFileSync(new URL(item.inputPath, base), 'utf8');
    const expected = readFileSync(new URL(item.expectedPath, base), 'utf8');
    if (item.expectShared) {
      assert.equal(
        mergeSkillPatch(input, parse, process.cwd()),
        expected,
        item.id,
      );
      assert.equal(
        mergeSkillPatch(expected, parse, process.cwd()),
        expected,
        item.id + ' idempotent',
      );
    } else
      assert.throws(
        () => mergeSkillPatch(input, parse, process.cwd()),
        item.id,
      );
  }
  const windows = { polling: true, existingOnly: true };
  const stock = fixtures.cases.find((item) => item.id === 'idempotent');
  const original = readFileSync(new URL(stock.inputPath, base), 'utf8');
  for (const newline of ['\n', '\r\n']) {
    const input = original.replaceAll('\n', newline) + '# trailing comment';
    const expected = input.replace(
      `        watch: true${newline}`,
      `        watch: true${newline}        watchUsePolling: true${newline}`,
    );
    const merge = (source) =>
      mergeSkillPatch(source, parse, process.cwd(), windows);
    assert.equal(merge(input), expected);
    assert.equal(merge(expected), expected);
    const fold = (source) =>
      source.replace(
        "'auriga', 'skills-active'",
        `'auriga',${newline}            'skills-active'`,
      );
    assert.equal(merge(fold(input)), fold(expected));
    assert.equal(merge(fold(expected)), fold(expected));
    assert.equal(merge('- id: user-only'), '- id: user-only');
    assert.throws(() => merge(input.replace('watch: true', 'watch: false')));
    assert.throws(() =>
      merge(input.replace('watch: true', 'watch: true # custom')),
    );
  }
  assert.equal(
    parse(mergeSkillPatch('[]', parse, process.cwd(), { polling: true }))[0]
      .insert[0].config.watchUsePolling,
    true,
  );
  return fixtures.cases.length;
}

export async function checkProductionSkillWatcher(
  FileSystemSkillProvider,
  yaml,
  base,
) {
  const home = join(base, 'home');
  const root = join(home, 'auriga', 'skills-active', 'current');
  const staging = join(base, 'staging');
  const parse = yamlParser(yaml);
  const { config } = parse(
    mergeSkillPatch('[]', parse, home, { polling: true }),
  )[0].insert[0];
  let invalidations = 0;
  const warnings = [];
  const provider = new FileSystemSkillProvider(
    {
      get: () => undefined,
      logger: { warn: (message) => warnings.push(message) },
    },
    {
      signal: new globalThis.AbortController().signal,
      invalidate: () => invalidations++,
    },
    { ...config, dshHome: home, customSkillDirs: [root] },
  );
  const writeSkill = async (name) => {
    await mkdir(join(staging, name), { recursive: true });
    await writeFile(
      join(staging, name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: Isolated watcher fixture.\n---\nFixture.\n`,
    );
  };
  const move = async (from, to) => {
    // Match the installer's bounded handling of transient Windows rename
    // failures, but keep the provider's event loop responsive during retries.
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(from, to);
        return;
      } catch (error) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 15)
          throw error;
        await delay(Math.min(50 + attempt * 25, 250));
      }
    }
  };
  const list = async () =>
    (await provider.list({ cwd: home })).map((r) => r.name);
  const waitForInvalidation = async (previous) => {
    for (
      let attempt = 0;
      attempt < 100 && invalidations === previous;
      attempt++
    )
      await delay(50);
    assert(invalidations > previous, warnings.join('\n'));
  };
  try {
    await mkdir(home);
    assert.deepEqual(await list(), []);
    let previous = invalidations;
    await writeSkill('first');
    await mkdir(join(home, 'auriga', 'skills-active'), { recursive: true });
    await move(staging, root);
    await waitForInvalidation(previous);
    assert.deepEqual(await list(), ['first']);

    // Windows must allow C's rename-to-backup while the provider is watching.
    await writeSkill('second');
    previous = invalidations;
    await move(root, join(base, 'backup'));
    await move(staging, root);
    await waitForInvalidation(previous);
    assert.deepEqual(await list(), ['second']);
  } finally {
    await provider.dispose();
  }
}
