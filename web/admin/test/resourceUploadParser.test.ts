import { expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { File as NodeFile } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import {
  parseResourceSource,
  finalizeResourceUpload,
  UploadParseError,
} from '../src/admin/resourceUploadParser';
import { tarText } from '../src/admin/resourceSkillPreview';
import { gunzipSync } from 'node:zlib';
Object.defineProperty(globalThis, 'File', {
  value: NodeFile,
  configurable: true,
});
Object.defineProperty(globalThis, 'crypto', {
  value: webcrypto,
  configurable: true,
});
export function folderFile(path: string, text: string) {
  const f = new NodeFile([text], path.split('/').at(-1)!) as unknown as File;
  Object.defineProperty(f, 'webkitRelativePath', { value: 'sample/' + path });
  return f;
}
export function pluginFile(entries: Record<string, string>, type = '0') {
  const blocks: Buffer[] = [];
  for (const [path, text] of Object.entries(entries)) {
    const data = Buffer.from(text),
      h = Buffer.alloc(512);
    h.write(path);
    h.write('0000644\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('00000000000\0', 136);
    h.fill(32, 148, 156);
    h.write(type, 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    h.write(
      h
        .reduce((n, b) => n + b, 0)
        .toString(8)
        .padStart(6, '0') + '\0 ',
      148,
    );
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return new NodeFile(
    [gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))],
    'plugin.tgz',
  ) as unknown as File;
}
const localizedMetadata = {
  localizedTags: { en: ['Example'], 'zh-CN': ['示例'] },
  usage: { en: 'Run the check.', 'zh-CN': '执行检查。' },
};
function finalizeWithMetadata(
  source: Parameters<typeof finalizeResourceUpload>[0],
  manifest = source.manifest,
) {
  return finalizeResourceUpload(source, { ...manifest, ...localizedMetadata });
}
it('requires usage instructions and distinct tags in both languages for new uploads', async () => {
  const source = await parseResourceSource([plugin()], 'plugin', 'Current');
  await expect(finalizeResourceUpload(source)).rejects.toMatchObject({
    code: 'tagsInvalid',
  });
  await expect(
    finalizeResourceUpload(source, {
      ...source.manifest,
      ...localizedMetadata,
      usage: { en: 'Run the check.', 'zh-CN': '' },
    }),
  ).rejects.toMatchObject({ code: 'usageInvalid' });
  await expect(
    finalizeResourceUpload(source, {
      ...source.manifest,
      ...localizedMetadata,
      localizedTags: { en: ['Example'], 'zh-CN': ['示例', '示例'] },
    }),
  ).rejects.toMatchObject({ code: 'tagsInvalid' });
  const ready = await finalizeWithMetadata(source);
  expect(ready.manifest).toMatchObject(localizedMetadata);
  expect(ready.metadata).not.toHaveProperty('usage');
  expect(ready.metadata).not.toHaveProperty('localizedTags');
});

const pkg = {
  name: '@example/sample_plugin',
  version: '2.0.0',
  description: 'Example',
  author: { name: 'Alice' },
  license: 'MIT',
  peerDependencies: { '@deepseek-ai/dsh': '^0.3.0-rc.3' },
  dsh: { bundle: { patch: 'index.js' } },
};
const plugin = (p: Record<string, unknown> = pkg, extra = {}) =>
  pluginFile({
    'package/package.json': JSON.stringify(p),
    'package/index.js': 'export default {}',
    ...extra,
  });
it('accepts 19- and 24-segment plugin paths and names a 25-segment path', async () => {
  const path = (depth: number) =>
    'package/' + 'd/'.repeat(depth - 2) + 'file.js';
  await expect(
    parseResourceSource(
      [plugin(pkg, { [path(19)]: '', [path(24)]: '' })],
      'plugin',
      'Current',
    ),
  ).resolves.toMatchObject({ manifest: { kind: 'plugin' } });
  await expect(
    parseResourceSource([plugin(pkg, { [path(25)]: '' })], 'plugin', 'Current'),
  ).rejects.toMatchObject({ code: 'pluginArchivePathDepth', path: path(25) });
});
it.each(['windows', 'linux'] as const)(
  'preserves an imported %s platform and writes a platform edit without changing the tarball',
  async (os) => {
    const initial = await parseResourceSource([plugin()], 'plugin', 'Current');
    const original = await finalizeWithMetadata(initial);
    if (original.manifest.kind !== 'plugin') throw new Error('expected plugin');
    const imported = { ...original.manifest.artifacts[0]!, os };
    const file = new File(
      [JSON.stringify({ ...original.manifest, artifacts: [imported] })],
      'auriga-resource.json',
    );
    const source = await parseResourceSource(
      [initial.payload, file],
      'plugin',
      'Current',
    );
    expect((await finalizeResourceUpload(source)).file).toBe(file);
    if (source.manifest.kind !== 'plugin') throw new Error('expected plugin');
    const edited = await finalizeResourceUpload(source, {
      ...source.manifest,
      artifacts: [{ ...imported, os: 'any' }],
    });
    expect(edited.manifest.artifacts[0]).toEqual({ ...imported, os: 'any' });
    expect(edited.artifacts).toEqual([initial.payload]);
    expect(edited.metadata.expectedDigest).not.toBe(
      source.preparedArchive?.metadata.expectedDigest,
    );
  },
);

it.each(['plugin', 'skill'] as const)(
  'preserves an unchanged %s manifest and writes edits into the same manifest when changed',
  async (kind) => {
    const skill = folderFile(
      'SKILL.md',
      '---\nname: sample\ndescription: Sample\n---\nBody',
    );
    const preview = await parseResourceSource(
      kind === 'plugin' ? [plugin()] : [skill],
      kind,
      'Current',
    );
    const input = { ...preview.manifest, ...localizedMetadata };
    const raw = JSON.stringify(input, null, 4) + '\n';
    const manifest = new NodeFile(
      [raw],
      'auriga-resource.json',
    ) as unknown as File;
    const source = await parseResourceSource(
      [preview.payload, manifest],
      kind,
      'Current',
    );
    expect(source.hasUploadManifest).toBe(true);
    const ready = await finalizeResourceUpload(source);
    expect(ready.manifest).toEqual(input);
    expect(ready.file).toBe(manifest);
    expect(await ready.file.text()).toBe(raw);
    expect(ready.artifacts).toEqual([preview.payload]);
    expect(Object.keys(ready.metadata).sort()).toEqual([
      'expectedDigest',
      'version',
    ]);

    const edits = {
      description: { ...input.description, 'zh-CN': '修改后的简介。' },
      localizedTags: { en: ['Updated'], 'zh-CN': ['更新'] },
      usage: { en: 'Open the updated panel.', 'zh-CN': '打开更新后的面板。' },
      permissions: {
        ...input.permissions,
        outboundHosts: ['example.com'],
      },
    };
    const edited = await finalizeResourceUpload(source, {
      ...source.manifest,
      ...edits,
    });
    expect(edited.file.name).toBe('auriga-resource.json');
    const editedRaw = await edited.file.text();
    expect(JSON.parse(editedRaw)).toEqual({ ...input, ...edits });
    expect(edited.metadata.expectedDigest).toBe(
      'sha256:' + createHash('sha256').update(editedRaw).digest('hex'),
    );
    expect(edited.metadata.expectedDigest).not.toBe(
      ready.metadata.expectedDigest,
    );
    expect(edited.artifacts).toEqual([preview.payload]);
    expect(source.manifest).toEqual(input);
    await expect(
      finalizeResourceUpload(source, {
        ...source.manifest,
        usage: { ...edits.usage, 'zh-CN': '' },
      }),
    ).rejects.toMatchObject({ code: 'usageInvalid' });
    await expect(
      finalizeResourceUpload(
        source,
        source.manifest.kind === 'plugin'
          ? { ...source.manifest, version: '8.0.0' }
          : {
              ...source.manifest,
              description: { ...source.manifest.description, en: 'Changed' },
            },
      ),
    ).rejects.toMatchObject({
      code: kind === 'plugin' ? 'pluginMismatch' : 'skillManifestMismatch',
    });

    if (kind === 'plugin') {
      const changedDescription = {
        ...source.manifest,
        description: { ...source.manifest.description, en: 'Changed' },
      };
      await expect(
        finalizeResourceUpload(source, changedDescription),
      ).rejects.toMatchObject({
        code: 'pluginDescriptionMismatch',
      });
      const mismatchedDescription = new NodeFile(
        [JSON.stringify(changedDescription)],
        'auriga-resource.json',
      ) as unknown as File;
      await expect(
        parseResourceSource(
          [preview.payload, mismatchedDescription],
          kind,
          'Current',
        ),
      ).rejects.toMatchObject({ code: 'pluginDescriptionMismatch' });
    }

    const mismatched = new NodeFile(
      [
        JSON.stringify({
          ...input,
          artifacts: [
            { ...input.artifacts[0], digest: 'sha256:' + 'a'.repeat(64) },
          ],
        }),
      ],
      'auriga-resource.json',
    ) as unknown as File;
    await expect(
      parseResourceSource([preview.payload, mismatched], kind, 'Current'),
    ).rejects.toMatchObject({ code: 'artifactMismatch' });
  },
);

it('uses the root skill manifest to build the snapshot without packaging the manifest itself', async () => {
  const skill = folderFile(
    'SKILL.md',
    '---\nname: sample\ndescription: Sample\n---\nBody',
  );
  const preview = await parseResourceSource([skill], 'skill', 'Current');
  const source = await parseResourceSource(
    [
      skill,
      folderFile(
        'auriga-resource.json',
        JSON.stringify({
          ...preview.manifest,
          ...localizedMetadata,
          artifacts: [],
        }),
      ),
    ],
    'skill',
    'Current',
  );
  const ready = await finalizeResourceUpload(source);
  expect(ready.manifest).toMatchObject(localizedMetadata);
  const entries = tarText(
    gunzipSync(new Uint8Array(await ready.artifacts[0]!.arrayBuffer())),
  );
  expect(entries.map((entry) => entry.path)).toEqual(['SKILL.md']);
});

it('reads plugin npm metadata and generates exact artifact and manifest hashes', async () => {
  const source = await parseResourceSource([plugin()], 'plugin', 'Current');
  expect(source.manifest).toMatchObject({
    name: 'sample-plugin',
    version: '2.0.0',
    author: { displayName: 'Alice' },
    plugin: { packageName: pkg.name, dshVersionRange: '^0.3.0-rc.3' },
    signature: { mode: 'detached', algorithm: 'Ed25519' },
  });
  const ready = await finalizeWithMetadata(source);
  expect(ready.manifest.artifacts[0]!.sizeBytes).toBe(source.payload.size);
  expect(ready.metadata.expectedDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
});
it('reads folded and quoted skill frontmatter, extracts version, and excludes advanced metadata from the snapshot', async () => {
  const source = await parseResourceSource(
    [
      folderFile(
        'SKILL.md',
        '---\nname: sample\ndescription: >-\n  Useful skill\n  for teams\nversion: 2.1.0\n---\nBody',
      ),
    ],
    'skill',
    'Current',
  );
  expect(source.manifest).toMatchObject({
    version: '2.1.0',
    displayName: { en: 'sample', 'zh-CN': 'sample' },
    description: {
      en: 'Useful skill for teams',
      'zh-CN': 'Useful skill for teams',
    },
    author: { displayName: 'Current' },
    license: 'UNLICENSED',
  });
  const texts = tarText(
    gunzipSync(new Uint8Array(await source.payload.arrayBuffer())),
  );
  expect(texts[0]!.text).not.toContain('version:');
  const again = await parseResourceSource([source.payload], 'skill', 'Current');
  expect(again.manifest.name).toBe('sample');
});
it.each(['version', 'author', 'license'])(
  'rejects %s in the SKILL.md header of an immutable payload before creating a package',
  async (field) => {
    const value = field === 'version' ? '1.0.0' : 'example';
    const header =
      '---\nname: sample\ndescription: A shared skill\n' +
      field +
      ': ' +
      value +
      '\n---\nBody';
    const source = pluginFile({ 'SKILL.md': header });
    const normalized = await parseResourceSource([source], 'skill', 'Current');
    const ready = await finalizeWithMetadata(normalized);
    const original = {
      ...ready.manifest.artifacts[0]!,
      sizeBytes: source.size,
      digest:
        'sha256:' +
        createHash('sha256')
          .update(new Uint8Array(await source.arrayBuffer()))
          .digest('hex'),
    };
    const manifest = new File(
      [JSON.stringify({ ...ready.manifest, artifacts: [original] })],
      'auriga-resource.json',
    );
    await expect(
      parseResourceSource([source, manifest], 'skill', 'Current'),
    ).rejects.toMatchObject({
      code: 'skillManifestFields',
      path: field,
    });
    expect(
      tarText(
        gunzipSync(new Uint8Array(await normalized.payload.arrayBuffer())),
      )[0]!.text,
    ).not.toContain(field + ':');
  },
);

it('honors an embedded advanced manifest and replaces stale artifact metadata', async () => {
  const base = await parseResourceSource([plugin()], 'plugin', 'Current');
  const manifest = {
    ...base.manifest,
    name: 'custom-name',
    displayName: { en: 'Custom', 'zh-CN': '自定义' },
    description: { en: 'Custom', 'zh-CN': '自定义' },
    artifacts: [],
  };
  const source = await parseResourceSource(
    [plugin(pkg, { 'package/auriga.manifest.json': JSON.stringify(manifest) })],
    'plugin',
    'Current',
  );
  expect(source.manifest.name).toBe('custom-name');
  expect(source.manifest.description).toEqual({
    en: 'Custom',
    'zh-CN': '自定义',
  });
  expect(source.manifest.artifacts[0]!.sizeBytes).toBe(source.payload.size);
});
it.each([
  [() => pluginFile({ 'package/index.js': 'x' }), 'plugin', 'missingPackage'],
  [() => plugin({ ...pkg, name: '_bad' }), 'plugin', 'npmNameInvalid'],
  [
    () => pluginFile({ 'package/package.json': JSON.stringify(pkg) }, '2'),
    'plugin',
    'archiveUnsafe',
  ],
  [
    () => pluginFile({ '../package/package.json': JSON.stringify(pkg) }),
    'plugin',
    'pathUnsafe',
  ],
  [
    () => plugin({ ...pkg, scripts: { postinstall: 'sh x' } }),
    'plugin',
    'pluginScripts',
  ],
  [() => folderFile('assets/.DS_Store', 'x'), 'skill', 'missingSkill'],
  [
    () => folderFile('SKILL.md', 'no frontmatter'),
    'skill',
    'frontmatterInvalid',
  ],
] as const)(
  'rejects malformed sources with a specific reason %#',
  async (make, kind, code) => {
    await expect(
      parseResourceSource([make()], kind, 'Current'),
    ).rejects.toMatchObject({ code });
  },
);
it('rejects system files, oversized entries, collisions, unsafe frontmatter and mismatched advanced metadata', async () => {
  const skill = folderFile(
    'SKILL.md',
    '---\nname: sample\ndescription: Test\n---\nBody',
  );
  for (const files of [
    [skill, folderFile('.DS_Store', 'x')],
    [skill, folderFile('assets/a.md', '\0')],
    [skill, folderFile('assets/A.md', 'a'), folderFile('assets/a.md', 'b')],
    [skill, folderFile('assets/large.txt', 'x'.repeat(2097153))],
  ]) {
    await expect(
      parseResourceSource(files, 'skill', 'Current'),
    ).rejects.toBeInstanceOf(UploadParseError);
  }
  await expect(
    parseResourceSource(
      [plugin(pkg, { 'package/auriga.manifest.json': '{}' })],
      'plugin',
      'Current',
    ),
  ).rejects.toMatchObject({ code: 'manifestInvalid' });
});
it('keeps plugin archive bytes unchanged and uses a locked compatible DSH default', async () => {
  const bytes = plugin({ ...pkg, peerDependencies: {} });
  const source = await parseResourceSource([bytes], 'plugin', 'Current');
  expect(await source.payload.arrayBuffer()).toEqual(await bytes.arrayBuffer());
  expect(
    source.manifest.kind === 'plugin' && source.manifest.plugin.dshVersionRange,
  ).toBe('^0.3.0-rc.3');
});
it('uses skill advanced metadata, synchronizes the editable preview, and keeps only supported payload files', async () => {
  const skill = folderFile(
    'SKILL.md',
    '---\nname: sample\ndescription: Original\nversion: 2.0.0\nmetadata:\n  category: docs\n---\nBody',
  );
  const original = await parseResourceSource([skill], 'skill', 'Current');
  const embedded = {
    ...original.manifest,
    name: 'advanced-skill',
    displayName: { en: 'Advanced', 'zh-CN': '高级' },
    description: {
      en: 'Advanced description',
      'zh-CN': '高级说明',
    },
    version: '3.0.0',
  };
  const source = await parseResourceSource(
    [skill, folderFile('auriga.manifest.json', JSON.stringify(embedded))],
    'skill',
    'Current',
  );
  const ready = await finalizeWithMetadata(source, {
    ...source.manifest,
    name: 'edited',
    version: '4.0.0',
  });
  const entries = tarText(
    gunzipSync(new Uint8Array(await ready.artifacts[0]!.arrayBuffer())),
  );
  expect(entries.map((e) => e.path)).toEqual(['SKILL.md']);
  expect(entries[0]!.text).toContain('name: "edited"');
  expect(entries[0]!.text).toContain('description: "Advanced description"');
  expect(entries[0]!.text).toContain('  category: docs');
  expect(entries[0]!.text).not.toContain('version:');
  expect(ready.manifest.version).toBe('4.0.0');
});
it('rejects malformed permissions and archive corruption without executing content', async () => {
  const source = await parseResourceSource([plugin()], 'plugin', 'Current');
  await expect(
    finalizeWithMetadata(source, {
      ...source.manifest,
      permissions: {
        tools: [],
        outboundHosts: ['https://example.com'],
        dataAccess: [],
      },
    }),
  ).rejects.toMatchObject({ code: 'permissionsInvalid' });
  await expect(
    parseResourceSource(
      [new NodeFile(['broken'], 'bad.tgz') as unknown as File],
      'plugin',
      'Current',
    ),
  ).rejects.toMatchObject({ code: 'archiveInvalid' });
  await expect(
    parseResourceSource(
      [pluginFile({ 'package/a': 'x' }, 'x')],
      'plugin',
      'Current',
    ),
  ).rejects.toMatchObject({ code: 'archiveUnsafe' });
  await expect(
    parseResourceSource(
      [
        folderFile(
          'SKILL.md',
          '---\nname: sample\nname: duplicate\ndescription: Test\n---\nBody',
        ),
      ],
      'skill',
      'Current',
    ),
  ).rejects.toMatchObject({ code: 'frontmatterInvalid' });
});
it('preserves a reference named SKILL.md without treating it as the root entry', async () => {
  const source = await parseResourceSource(
    [
      folderFile('SKILL.md', '---\nname: sample\ndescription: Test\n---\nBody'),
      folderFile(
        'references/SKILL.md',
        'Plain reference, without frontmatter.',
      ),
    ],
    'skill',
    'Current',
  );
  const entries = tarText(
    gunzipSync(new Uint8Array(await source.payload.arrayBuffer())),
  );
  expect(entries.find((e) => e.path === 'references/SKILL.md')!.text).toBe(
    'Plain reference, without frontmatter.',
  );
});
it('extracts optional skill author and license into metadata accepted by the existing upload API', async () => {
  const source = await parseResourceSource(
    [
      folderFile(
        'SKILL.md',
        '---\nname: sample\ndescription: Test\nauthor: Original author\nlicense: MIT\n---\nBody',
      ),
    ],
    'skill',
    'Current',
  );
  expect(source.manifest.author.displayName).toBe('Original author');
  expect(source.manifest.license).toBe('MIT');
  const entry = tarText(
    gunzipSync(new Uint8Array(await source.payload.arrayBuffer())),
  )[0]!;
  expect(entry.text).not.toContain('author:');
  expect(entry.text).not.toContain('license:');
});
it('uses engines.dsh ahead of a conflicting DSH peer range', async () => {
  const source = await parseResourceSource(
    [
      plugin({
        ...pkg,
        engines: { dsh: '^0.3.0-rc.3' },
        peerDependencies: { '@deepseek-ai/dsh': '^0.2.0' },
      }),
    ],
    'plugin',
    'Current',
  );
  expect(
    source.manifest.kind === 'plugin' && source.manifest.plugin.dshVersionRange,
  ).toBe('^0.3.0-rc.3');
  await expect(finalizeWithMetadata(source)).resolves.toBeDefined();
});
it('previews an unsupported derived range with an editable default and validates the edited range on upload', async () => {
  const source = await parseResourceSource(
    [plugin({ ...pkg, peerDependencies: { '@deepseek-ai/dsh': '0.2.x' } })],
    'plugin',
    'Current',
  );
  expect(
    source.manifest.kind === 'plugin' && source.manifest.plugin.dshVersionRange,
  ).toBe('^0.3.0-rc.3');
  expect(source.warnings).toContain('rangeDefaulted');
  if (source.manifest.kind !== 'plugin') throw new Error('Plugin fixture');
  await expect(
    finalizeWithMetadata(source, {
      ...source.manifest,
      plugin: { ...source.manifest.plugin, dshVersionRange: '0.2.x' },
    }),
  ).rejects.toMatchObject({ code: 'rangeInvalid' });
  await expect(finalizeWithMetadata(source)).resolves.toBeDefined();
});
it('keeps invalid engines.dsh editable in the preview while preserving the server equality requirement on upload', async () => {
  const source = await parseResourceSource(
    [plugin({ ...pkg, engines: { dsh: '0.2.x' } })],
    'plugin',
    'Current',
  );
  expect(source.warnings).toContain('rangeDefaulted');
  await expect(finalizeWithMetadata(source)).rejects.toMatchObject({
    code: 'rangeMismatch',
  });
});
it.each(['', null, 123])(
  'does not silently ignore an invalid engines.dsh value: %s',
  async (range) => {
    const source = await parseResourceSource(
      [plugin({ ...pkg, engines: { dsh: range } })],
      'plugin',
      'Current',
    );
    expect(source.warnings).toContain('rangeDefaulted');
    await expect(finalizeWithMetadata(source)).rejects.toMatchObject({
      code: 'rangeMismatch',
    });
  },
);
it('allows correcting oversized and legacy npm metadata in the preview before strict upload validation', async () => {
  const source = await parseResourceSource(
    [
      plugin({
        ...pkg,
        name: 'a'.repeat(80),
        description: 'd'.repeat(1025),
        author: 'A'.repeat(129),
        license: { type: 'MIT', url: 'https://example.com/license' },
      }),
    ],
    'plugin',
    'Current',
  );
  expect(source.manifest.name).toHaveLength(80);
  expect(source.manifest.description.en).toHaveLength(1025);
  expect(source.manifest.author.displayName).toHaveLength(129);
  expect(source.manifest.license).toBe('MIT');
  expect(source.warnings).toEqual(
    expect.arrayContaining([
      'nameInvalid',
      'metadataInvalid',
      'metadataAdjusted',
    ]),
  );
  await expect(finalizeWithMetadata(source)).rejects.toMatchObject({
    code: 'nameInvalid',
  });
  const ready = await finalizeWithMetadata(source, {
    ...source.manifest,
    name: 'edited',
    displayName: { en: 'Edited', 'zh-CN': '已编辑' },
    description: { en: 'Edited', 'zh-CN': '已编辑' },
    author: { displayName: 'Alice' },
  });
  expect(ready.manifest.name).toBe('edited');
});
it.each([
  'Use *wildcard* literally & keep !punctuation',
  'Ask @scope/team for help',
])(
  'accepts literal punctuation inside frontmatter text: %s',
  async (description) => {
    const source = await parseResourceSource(
      [
        folderFile(
          'SKILL.md',
          `---\nname: sample\ndescription: ${description}\n---\nBody`,
        ),
      ],
      'skill',
      'Current',
    );
    expect(source.manifest.description.en).toBe(description);
  },
);
it.each(['*alias', '&anchor text', '!tag text'])(
  'rejects actual YAML aliases, anchors or tags at the start of a value: %s',
  async (value) => {
    await expect(
      parseResourceSource(
        [
          folderFile(
            'SKILL.md',
            `---\nname: sample\ndescription: ${value}\n---\nBody`,
          ),
        ],
        'skill',
        'Current',
      ),
    ).rejects.toMatchObject({ code: 'frontmatterInvalid' });
  },
);
it('checks embedded npm identity against the archive rather than against its own preview', async () => {
  const original = await parseResourceSource([plugin()], 'plugin', 'Current');
  if (original.manifest.kind !== 'plugin') throw new Error('Plugin fixture');
  const embedded = {
    ...original.manifest,
    plugin: { ...original.manifest.plugin, packageName: '@example/other' },
  };
  await expect(
    parseResourceSource(
      [
        plugin(pkg, {
          'package/auriga.manifest.json': JSON.stringify(embedded),
        }),
      ],
      'plugin',
      'Current',
    ),
  ).rejects.toMatchObject({ code: 'pluginMismatch' });
});
it.each(['auriga-dsh', '@deepseek-ai/dsh', '@deepseek-ai/official-plugin'])(
  'explains that reserved package %s is deployment-managed',
  async (name) => {
    await expect(
      parseResourceSource([plugin({ ...pkg, name })], 'plugin', 'Current'),
    ).rejects.toMatchObject({ code: 'reservedPlugin' });
  },
);
it('removes npm author email and URL from the editable display name', async () => {
  const source = await parseResourceSource(
    [
      plugin({
        ...pkg,
        author: 'Alice <author@example.com> (https://example.com/alice)',
      }),
    ],
    'plugin',
    'Current',
  );
  expect(source.manifest.author.displayName).toBe('Alice');
});
it('previews an invalid skill name and rejects it only when uploading', async () => {
  const source = await parseResourceSource(
    [folderFile('SKILL.md', '---\nname: Bad Name\ndescription: x\n---\nx')],
    'skill',
    'Current',
  );
  expect(source.warnings).toContain('nameInvalid');
  await expect(finalizeWithMetadata(source)).rejects.toMatchObject({
    code: 'nameInvalid',
  });
  await expect(
    finalizeWithMetadata(source, {
      ...source.manifest,
      name: 'edited-skill',
    }),
  ).resolves.toBeDefined();
});
it('does not retain a second copy of expanded plugin code or binary payload bytes', async () => {
  const binary = randomBytes(2 * 1024 * 1024).toString('base64');
  const bytes = plugin(pkg, { 'package/data.bin': binary });
  const slice = vi.spyOn(Uint8Array.prototype, 'slice');
  try {
    const source = await parseResourceSource([bytes], 'plugin', 'Current');
    expect(source.payload).toBe(bytes);
    expect(
      slice.mock.results
        .filter((r) => r.type === 'return')
        .every((r) => r.value.byteLength < 1024 * 1024),
    ).toBe(true);
  } finally {
    slice.mockRestore();
  }
});
