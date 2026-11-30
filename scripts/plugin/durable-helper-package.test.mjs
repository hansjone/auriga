import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { buildHelper } from '../../clients/shell-auth/windows/build.mjs';
import { packagePlugin } from './package.mjs';

test(
  'official plugin packaging carries executable durable helper and fixed runtime layout',
  { skip: process.platform !== 'win32' },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'auriga-durable-package-'));
    try {
      const plugin = join(root, 'clients/dsh-plugin');
      mkdirSync(join(plugin, 'src/resources'), { recursive: true });
      for (const file of [
        'package.json',
        'LICENSE',
        'README.md',
        'cordis.patch.yml',
        'browser-entry.js',
        'src/resources/file-commit.js',
        'src/resources/durable-helper.js',
      ])
        copyFileSync(
          new URL('../../clients/dsh-plugin/' + file, import.meta.url),
          join(plugin, file),
        );
      mkdirSync(join(plugin, 'ui'));
      mkdirSync(join(plugin, 'skills'));
      writeFileSync(join(plugin, 'ui/auriga-team-panel.js'), '// fixture');
      writeFileSync(join(plugin, 'ui/metadata.json'), '{}');
      const artifact = join(root, 'artifact');
      buildHelper(join(artifact, 'windows/shell-helper.exe'));
      for (const file of ['desktop.mjs', 'broker.mjs'])
        writeFileSync(join(artifact, file), '// fixture');
      const files = [
        'windows/shell-helper.exe',
        'desktop.mjs',
        'broker.mjs',
      ].map((path) => ({
        path,
        sha256: createHash('sha256')
          .update(readFileSync(join(artifact, path)))
          .digest('hex'),
      }));
      writeFileSync(
        join(artifact, 'broker-manifest.json'),
        JSON.stringify({ version: 1, files }),
      );
      const packed = await packagePlugin({
        root,
        version: '0.0.0-test',
        outDir: join(root, 'out'),
        build: false,
        brokerArtifact: artifact,
      });
      const extracted = join(root, 'extracted');
      mkdirSync(extracted);
      const result = spawnSync(
        join(process.env.SystemRoot, 'System32/tar.exe'),
        ['-xzf', packed.tarball, '-C', extracted],
        { encoding: 'utf8' },
      );
      assert.equal(result.status, 0, result.stderr);
      const { commitMoves } = await import(
        pathToFileURL(join(extracted, 'package/src/resources/file-commit.js'))
      );
      const source = join(root, 'new.tmp'),
        target = join(root, 'target.json');
      writeFileSync(source, 'packaged native commit');
      commitMoves([[source, target]]);
      assert.equal(readFileSync(target, 'utf8'), 'packaged native commit');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
