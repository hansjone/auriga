import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  copyProfileSnapshotTree,
  restoreProfileSnapshotTree,
  PROFILE_SNAPSHOT_MANIFEST,
} from '../runtime/profile-snapshot-tree.mjs';

function removeFixture(root) {
  // Never ask recursive rm to interpret cyclic junction targets.
  const stat = fs.lstatSync(root);
  if (stat.isSymbolicLink() || !stat.isDirectory()) return fs.unlinkSync(root);
  for (const name of fs.readdirSync(root)) removeFixture(path.join(root, name));
  fs.rmdirSync(root);
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-tree-'));
  t.after(() => removeFixture(root));
  const source = path.join(root, 'original');
  const backup = path.join(root, 'backup');
  fs.mkdirSync(source);
  fs.mkdirSync(backup);
  return {
    root,
    source,
    snapshot: path.join(backup, 'profile'),
    restored: path.join(root, 'restored'),
    manifest: path.join(backup, PROFILE_SNAPSHOT_MANIFEST),
  };
}
function write(root, name, data = 'hello') {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}
function link(root, name, target) {
  fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  fs.symlinkSync(
    process.platform === 'win32'
      ? path.resolve(root, path.dirname(name), target)
      : target,
    path.join(root, name),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
}
function mutate(f, change) {
  const manifest = JSON.parse(fs.readFileSync(f.manifest, 'utf8'));
  change(manifest);
  fs.writeFileSync(f.manifest, JSON.stringify(manifest));
}

test('real pnpm directory links: backup never creates symlinks; renamed snapshot restores independently', (t) => {
  const f = fixture(t);
  write(
    f.source,
    'node_modules/.pnpm/pkg@1/node_modules/pkg/index.js',
    'export default 42;',
  );
  link(f.source, 'node_modules/pkg', '.pnpm/pkg@1/node_modules/pkg');
  const raw = fs.readlinkSync(path.join(f.source, 'node_modules/pkg'));
  const result = copyProfileSnapshotTree(f.source, f.snapshot, {
    fs: {
      symlinkSync() {
        assert.fail('backup attempted symlink');
      },
    },
  });
  assert.equal(result.linkCount, 1);
  assert.equal(JSON.parse(fs.readFileSync(f.manifest)).links[0].target, raw);
  assert.equal(fs.existsSync(path.join(f.snapshot, 'node_modules/pkg')), false);
  removeFixture(f.source);
  const published = path.join(f.root, 'published');
  fs.renameSync(path.dirname(f.snapshot), published);
  restoreProfileSnapshotTree(path.join(published, 'profile'), f.restored);
  assert.equal(
    fs.readFileSync(path.join(f.restored, 'node_modules/pkg/index.js'), 'utf8'),
    'export default 42;',
  );
  assert.equal(
    fs.realpathSync(path.join(f.restored, 'node_modules/pkg')),
    fs.realpathSync(
      path.join(f.restored, 'node_modules/.pnpm/pkg@1/node_modules/pkg'),
    ),
  );
});

test('external, dangling and pure self-cycle links archived verbatim and rejected before restore writes', (t) => {
  for (const kind of ['external', 'dangling', 'self']) {
    const f = fixture(t);
    fs.mkdirSync(path.join(f.root, 'outside'));
    write(f.root, 'outside/private', 'external');
    write(f.source, 'a/plain');
    // Node 24.21 can stall inspecting a real self-referential Windows junction.
    // Use a real dangling junction and inject only its readlink text for this case;
    // this validates our format/resolver, not native self-junction compatibility.
    link(
      f.source,
      'a/link',
      { external: '../../outside', dangling: '../missing', self: '../missing' }[
        kind
      ],
    );
    copyProfileSnapshotTree(
      f.source,
      f.snapshot,
      kind === 'self'
        ? {
            fs: {
              readlinkSync(name) {
                return name === path.join(f.source, 'a/link')
                  ? 'link'
                  : fs.readlinkSync(name);
              },
            },
          }
        : {},
    );
    assert.equal(JSON.parse(fs.readFileSync(f.manifest)).links.length, 1);
    assert.throws(() => restoreProfileSnapshotTree(f.snapshot, f.restored), {
      code: 'ERR_PROFILE_SNAPSHOT_TREE',
    });
    assert.equal(fs.existsSync(f.restored), false);
  }
});

test('malicious manifests are validated in full before destination creation', (t) => {
  const attacks = [
    (m) => m.links.push({ path: '../escape', target: '.' }),
    (m) => m.links.push({ path: '/absolute', target: '.' }),
    (m) => m.links.push({ path: 'C:/escape', target: '.' }),
    (m) => m.links.push({ path: 'a\\evil', target: '.' }),
    (m) => m.links.push({ path: 'NUL', target: '.' }),
    (m) => m.links.push({ path: 'a.', target: '.' }),
    (m) => m.links.push({ path: 'dir:ads', target: '.' }),
    (m) =>
      m.links.push({ path: 'x', target: 'dir' }, { path: 'X', target: 'dir' }),
    (m) =>
      m.links.push(
        { path: 'x/child', target: 'dir' },
        { path: 'x', target: 'dir' },
      ),
    (m) => m.links.push({ path: 'dir', target: 'dir' }),
    (m) => m.links.push({ path: 'missing/link', target: 'dir' }),
    (m) => m.links.push({ path: 'x', target: null }),
    (m) => {
      m.version = 2;
    },
    (m) => {
      m.sourceRoot = '../bad';
    },
    (m) => m.links.push({ path: 'file-link', target: 'dir/data' }),
  ];
  for (const attack of attacks) {
    const f = fixture(t);
    write(f.source, 'dir/data');
    copyProfileSnapshotTree(f.source, f.snapshot);
    mutate(f, attack);
    assert.throws(() => restoreProfileSnapshotTree(f.snapshot, f.restored), {
      code: 'ERR_PROFILE_SNAPSHOT_TREE',
    });
    assert.equal(fs.existsSync(f.restored), false);
    assert.equal(
      fs.readFileSync(path.join(f.snapshot, 'dir/data'), 'utf8'),
      'hello',
    );
  }
});

test('rejects overlapping trees, link roots/ancestors and occupied destinations', (t) => {
  const f = fixture(t);
  write(f.source, 'data');
  assert.throws(
    () => copyProfileSnapshotTree(f.source, path.join(f.source, 'nested')),
    /overlap/,
  );
  assert.throws(() => copyProfileSnapshotTree(f.source, f.root), /overlap/);
  const alias = path.join(f.root, 'alias');
  fs.symlinkSync(
    f.source,
    alias,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  assert.throws(() => copyProfileSnapshotTree(alias, f.snapshot), /ancestor/);
  assert.throws(
    () => copyProfileSnapshotTree(f.source, path.join(alias, 'nested')),
    /ancestor/,
  );
  copyProfileSnapshotTree(f.source, f.snapshot);
  fs.mkdirSync(f.restored);
  assert.throws(
    () => restoreProfileSnapshotTree(f.snapshot, f.restored),
    /must not exist/,
  );
});

test('permissions propagate, never report success, never clean original or snapshot', (t) => {
  const f = fixture(t);
  write(f.source, 'data');
  const denied = () => {
    const error = new Error('denied');
    error.code = 'EACCES';
    throw error;
  };
  assert.throws(
    () =>
      copyProfileSnapshotTree(f.source, f.snapshot, {
        fs: { copyFileSync: denied },
      }),
    { code: 'EACCES' },
  );
  assert.equal(fs.readFileSync(path.join(f.source, 'data'), 'utf8'), 'hello');
  assert.equal(fs.existsSync(f.manifest), false);
  const f2 = fixture(t);
  write(f2.source, 'dir/data');
  link(f2.source, 'link', 'dir');
  copyProfileSnapshotTree(f2.source, f2.snapshot);
  assert.throws(
    () =>
      restoreProfileSnapshotTree(f2.snapshot, f2.restored, {
        fs: { symlinkSync: denied },
      }),
    { code: 'EACCES' },
  );
  assert.equal(
    fs.readFileSync(path.join(f2.snapshot, 'dir/data'), 'utf8'),
    'hello',
  );
  assert.equal(fs.existsSync(f2.restored), true);
});

test('special entries and physical snapshot links are rejected, no dereference', (t) => {
  const f = fixture(t);
  write(f.source, 'data');
  assert.throws(
    () =>
      copyProfileSnapshotTree(f.source, f.snapshot, {
        fs: {
          lstatSync(name) {
            const stat = fs.lstatSync(name);
            return name === path.join(f.source, 'data')
              ? {
                  isSymbolicLink: () => false,
                  isDirectory: () => false,
                  isFile: () => false,
                }
              : stat;
          },
        },
      }),
    /special/,
  );
  assert.equal(fs.existsSync(f.snapshot), false);
  copyProfileSnapshotTree(f.source, f.snapshot);
  fs.symlinkSync(
    f.source,
    path.join(f.snapshot, 'physical'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  assert.throws(
    () => restoreProfileSnapshotTree(f.snapshot, f.restored),
    /physical link/,
  );
});

test('manifest write and file copy failures preserve source and never report completion', (t) => {
  for (const operation of ['writeFileSync', 'copyFileSync', 'chmodSync']) {
    const f = fixture(t);
    write(f.source, 'data');
    assert.throws(
      () =>
        copyProfileSnapshotTree(f.source, f.snapshot, {
          fs: {
            [operation]() {
              const error = new Error('injected');
              error.code = operation === 'copyFileSync' ? 'EPERM' : 'EACCES';
              throw error;
            },
          },
        }),
      { code: operation === 'copyFileSync' ? 'EPERM' : 'EACCES' },
    );
    assert.equal(fs.existsSync(f.manifest), false);
    assert.equal(fs.readFileSync(path.join(f.source, 'data'), 'utf8'), 'hello');
    assert.throws(() => restoreProfileSnapshotTree(f.snapshot, f.restored));
    assert.equal(fs.existsSync(f.restored), false);
  }
});

test('pnpm dependency directory cycles and ancestor links remain readable without walking them', (t) => {
  const f = fixture(t);
  write(f.source, 'a/data');
  write(f.source, 'b/data');
  link(f.source, 'a/to-b', '../b');
  link(f.source, 'b/to-a', '../a');
  link(f.source, 'a/up', '..');
  copyProfileSnapshotTree(f.source, f.snapshot);
  restoreProfileSnapshotTree(f.snapshot, f.restored);
  assert.equal(
    fs.readFileSync(path.join(f.restored, 'a/to-b/to-a/data'), 'utf8'),
    'hello',
  );
  assert.equal(
    fs.realpathSync(path.join(f.restored, 'a/up')),
    fs.realpathSync(f.restored),
  );
});

test('embedded parent traversal refuses semantic normalization', (t) => {
  const f = fixture(t);
  write(f.source, 'dir/sub/data');
  copyProfileSnapshotTree(f.source, f.snapshot);
  mutate(f, (m) =>
    m.links.push(
      { path: 'alias', target: 'dir/sub' },
      { path: 'other', target: 'alias/../sub' },
    ),
  );
  assert.throws(
    () => restoreProfileSnapshotTree(f.snapshot, f.restored),
    /embedded parent/,
  );
  assert.equal(fs.existsSync(f.restored), false);
});

test(
  'Windows extended junction targets relocate to restored tree',
  { skip: process.platform !== 'win32' },
  (t) => {
    const f = fixture(t);
    write(f.source, 'dir/data');
    copyProfileSnapshotTree(f.source, f.snapshot);
    mutate(f, (m) =>
      m.links.push({
        path: 'alias',
        target: path.toNamespacedPath(path.join(f.source, 'dir')),
      }),
    );
    restoreProfileSnapshotTree(f.snapshot, f.restored);
    assert.equal(
      fs.readFileSync(path.join(f.restored, 'alias/data'), 'utf8'),
      'hello',
    );
  },
);

test('internal multi-hop links restore without source access', (t) => {
  const f = fixture(t);
  write(f.source, 'dir/sub/data');
  link(f.source, 'alias', 'dir');
  link(f.source, 'second', 'alias/sub');
  copyProfileSnapshotTree(f.source, f.snapshot);
  removeFixture(f.source);
  restoreProfileSnapshotTree(f.snapshot, f.restored);
  assert.equal(
    fs.readFileSync(path.join(f.restored, 'second/data'), 'utf8'),
    'hello',
  );
});

test('Windows junction injection uses restored root exclusively', (t) => {
  const f = fixture(t);
  write(f.source, 'dir/data');
  link(f.source, 'link', 'dir');
  copyProfileSnapshotTree(f.source, f.snapshot);
  const calls = [];
  restoreProfileSnapshotTree(f.snapshot, f.restored, {
    platform: 'win32',
    fs: {
      symlinkSync(...args) {
        calls.push(args);
      },
    },
  });
  assert.deepEqual(calls, [
    [path.join(f.restored, 'dir'), path.join(f.restored, 'link'), 'junction'],
  ]);
});

test('Windows 8.3 short source path normalizes manifest.sourceRoot to realSource so internal junctions restore cleanly', (t) => {
  const f = fixture(t);
  write(f.source, 'node_modules/.pnpm/pkg@1/node_modules/pkg/index.js', 'ok');
  const realSource = fs.realpathSync(f.source);
  const shortAlias = path.win32.join(
    'C:\\Users\\RUNNER~1\\AppData\\Local',
    'original',
  );
  const canonicalSource = path.win32.join(
    'C:\\Users\\runneradmin\\AppData\\Local',
    'original',
  );
  const longJunctionTarget = path.win32.join(
    canonicalSource,
    'node_modules\\.pnpm\\pkg@1\\node_modules\\pkg',
  );
  // Real fixture uses ordinary files + an injected internal junction target whose
  // path spelling uses the canonical long form while source is passed as 8.3 short form.
  link(f.source, 'node_modules/pkg', '.pnpm/pkg@1/node_modules/pkg');
  const originalLinkPath = path.join(f.source, 'node_modules/pkg');

  copyProfileSnapshotTree(f.source, f.snapshot, {
    fs: {
      realpathSync(name) {
        const resolved = path.resolve(name);
        if (resolved === path.resolve(f.source)) {
          return process.platform === 'win32' ? canonicalSource : realSource;
        }
        return fs.realpathSync(name);
      },
      readlinkSync(name) {
        if (
          process.platform === 'win32' &&
          path.resolve(name) === path.resolve(originalLinkPath)
        ) {
          return longJunctionTarget;
        }
        return fs.readlinkSync(name);
      },
    },
  });

  const manifest = JSON.parse(fs.readFileSync(f.manifest, 'utf8'));
  assert.equal(
    manifest.sourceRoot,
    process.platform === 'win32' ? canonicalSource : realSource,
  );
  assert.notEqual(manifest.sourceRoot, shortAlias);

  restoreProfileSnapshotTree(f.snapshot, f.restored);
  assert.equal(
    fs.readFileSync(path.join(f.restored, 'node_modules/pkg/index.js'), 'utf8'),
    'ok',
  );
});
