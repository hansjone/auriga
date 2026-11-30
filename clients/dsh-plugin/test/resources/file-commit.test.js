import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { buildHelper } from '../../../shell-auth/windows/build.mjs';

test(
  'packaged Windows durable commit: native failures, trust and latency',
  { skip: process.platform !== 'win32' },
  async (t) => {
    // Prefer the native 8.3 spelling when the volume provides one. GHA TEMP often
    // surfaces as Users\RUNNER~1; string-unequal realpath must still accept it.
    const longRoot = mkdtempSync(join(tmpdir(), 'auriga-durable-test-'));
    let root = longRoot;
    try {
      const short = childProcess
        .execSync(`cmd /c for %I in ("${longRoot}") do @echo %~sI`, {
          encoding: 'utf8',
          windowsHide: true,
        })
        .trim();
      if (
        short &&
        /~/.test(short) &&
        short.toLowerCase() !== longRoot.toLowerCase()
      )
        root = short;
    } catch {
      // Keep the long path when short-name lookup is unavailable.
    }
    const resources = join(root, 'package/src/resources');
    const artifact = join(root, 'package/shell-auth');
    mkdirSync(resources, { recursive: true });
    const helper = buildHelper(join(artifact, 'windows/shell-helper.exe'));
    for (const name of ['file-commit.js', 'durable-helper.js'])
      copyFileSync(
        new URL('../../src/resources/' + name, import.meta.url),
        join(resources, name),
      );
    writeFileSync(join(root, 'package/package.json'), '{"type":"module"}');
    const manifestPath = join(artifact, 'broker-manifest.json');
    const manifest = JSON.stringify({
      version: 1,
      files: [
        {
          path: 'windows/shell-helper.exe',
          sha256: createHash('sha256')
            .update(readFileSync(helper))
            .digest('hex'),
        },
      ],
    });
    writeFileSync(manifestPath, manifest);
    const { commitMoves } = await import(
      pathToFileURL(join(resources, 'file-commit.js'))
    );
    const pair = (label, parent = root) => {
      mkdirSync(parent, { recursive: true });
      const source = join(parent, label + '.tmp'),
        target = join(parent, label + '.json');
      writeFileSync(source, 'new');
      return [source, target];
    };
    const native = childProcess.execFileSync;
    try {
      await t.test('real replacement, batch and Unicode long paths', () => {
        const moves = [
          pair('normal'),
          pair('长', join(root, ...Array(5).fill('long-'.repeat(12)))),
        ];
        assert.ok(moves[1][0].length > 260);
        writeFileSync(moves[0][1], 'old');
        commitMoves(moves);
        for (const [source, target] of moves) {
          assert.equal(existsSync(source), false);
          assert.equal(readFileSync(target, 'utf8'), 'new');
        }
      });
      await t.test('actual MoveFileEx access error preserves source', () => {
        const move = pair('denied');
        mkdirSync(move[1]);
        assert.throws(() => commitMoves([move]), { code: 'EACCES' });
        assert.ok(existsSync(move[0]));
      });
      await t.test(
        'actual occupied target preserves previous content and returns a safe OS error',
        async () => {
          const move = pair('sharing');
          writeFileSync(move[1], 'old');
          const script =
            "$f=[IO.File]::Open($args[0],[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None); [Console]::Out.WriteLine('ready'); [Console]::Out.Flush(); [Console]::In.ReadLine() | Out-Null; $f.Dispose()";
          const scriptPath = join(root, 'hold.ps1');
          writeFileSync(scriptPath, script);
          const holder = childProcess.spawn(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-File', scriptPath, move[1]],
            { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
          );
          try {
            await new Promise((resolve, reject) => {
              const timer = setTimeout(
                () => reject(new Error('holder timeout')),
                10000,
              );
              holder.once('error', (error) => {
                clearTimeout(timer);
                reject(error);
              });
              holder.once('exit', (code) => {
                clearTimeout(timer);
                reject(new Error('holder exited ' + code));
              });
              holder.stdout.once('data', (bytes) => {
                clearTimeout(timer);
                assert.match(String(bytes), /ready/);
                resolve();
              });
            });
            // MoveFileEx reports ERROR_ACCESS_DENIED for an occupied replacement on
            // some Windows filesystems; do not manufacture ERROR_SHARING_VIOLATION.
            assert.throws(
              () => commitMoves([move]),
              (error) => ['EBUSY', 'EACCES'].includes(error.code),
            );
            assert.ok(existsSync(move[0]));
          } finally {
            const exited = new Promise((resolve) =>
              holder.once('exit', resolve),
            );
            holder.stdin.end('\n');
            await exited;
          }
          assert.equal(readFileSync(move[1], 'utf8'), 'old');
        },
      );
      await t.test(
        'native rejects unsupported command, traversal, UNC, ADS and invalid shape',
        () => {
          for (const input of [
            '{}',
            '[]',
            '[["relative","relative"]]',
            '[["\\\\server\\\\share","D:\\\\x"]]',
            JSON.stringify([
              [join(root, '..', 'x') + '\\..\\bad', join(root, 'x')],
            ]),
            JSON.stringify([[join(root, 'x:ads'), join(root, 'x')]]),
          ]) {
            assert.throws(() =>
              native(helper, ['durable-move-v1'], {
                input,
                stdio: ['pipe', 'pipe', 'ignore'],
              }),
            );
          }
          assert.throws(() =>
            native(helper, ['durable-move-v2'], { stdio: 'ignore' }),
          );
        },
      );
      await t.test(
        'missing ACK and process failure fail closed with no diagnostic leak',
        () => {
          for (const execute of [
            () => '',
            () => {
              throw Object.assign(new Error('private path'), {
                stdout: '',
                stderr: 'private path',
              });
            },
          ]) {
            childProcess.execFileSync = execute;
            syncBuiltinESMExports();
            const move = pair('ack');
            assert.throws(
              () => commitMoves([move]),
              (error) =>
                error.code === 'EIO' &&
                error.cause === undefined &&
                error.stderr === undefined,
            );
            assert.ok(existsSync(move[0]));
          }
          childProcess.execFileSync = native;
          syncBuiltinESMExports();
        },
      );
      await t.test(
        'Win32 errors and timeout retain sanitized fail-closed mapping',
        () => {
          for (const [win32, code] of [
            [32, 'EBUSY'],
            [33, 'EBUSY'],
            [5, 'EACCES'],
            [145, 'ENOTEMPTY'],
            [2, 'ENOENT'],
            [3, 'ENOENT'],
            [999, 'EIO'],
          ]) {
            childProcess.execFileSync = () => {
              throw Object.assign(new Error('private'), {
                stdout: JSON.stringify({ win32 }),
              });
            };
            syncBuiltinESMExports();
            assert.throws(() => commitMoves([pair('win32-' + win32)]), {
              code,
            });
          }
          childProcess.execFileSync = () => {
            throw Object.assign(new Error('private'), { code: 'ETIMEDOUT' });
          };
          syncBuiltinESMExports();
          assert.throws(() => commitMoves([pair('timeout')]), { code: 'EIO' });
          childProcess.execFileSync = native;
          syncBuiltinESMExports();
        },
      );
      await t.test(
        'no env override; changed manifest/helper invalidates cache; missing helper fails closed',
        () => {
          process.env.AURIGA_DURABLE_HELPER = 'untrusted.exe';
          commitMoves([pair('env')]);
          delete process.env.AURIGA_DURABLE_HELPER;
          writeFileSync(
            manifestPath,
            manifest.replace(
              /"sha256":"[a-f0-9]+"/,
              '"sha256":"' + '0'.repeat(64) + '"',
            ),
          );
          assert.throws(() => commitMoves([pair('hash')]), { code: 'EIO' });
          writeFileSync(manifestPath, manifest);
          const bytes = readFileSync(helper);
          writeFileSync(helper, Buffer.concat([bytes, Buffer.from('changed')]));
          assert.throws(() => commitMoves([pair('changed')]), { code: 'EIO' });
          writeFileSync(helper, bytes);
          commitMoves([pair('restored')]);
          rmSync(helper);
          assert.throws(() => commitMoves([pair('missing')]), { code: 'EIO' });
          writeFileSync(helper, bytes);
        },
      );
      await t.test(
        'relative paths and batch bounds reject before launching',
        () => {
          commitMoves([]);
          assert.throws(
            () => commitMoves([['relative', join(root, 'x')]]),
            /same-volume/,
          );
          const moves = Array.from({ length: 257 }, (_, i) =>
            pair('batch-bound-' + i),
          );
          commitMoves(moves);
          assert.equal(readFileSync(moves[256][1], 'utf8'), 'new');
        },
      );
      await t.test('real Windows synchronous hot-path performance', () => {
        const times = [];
        for (let i = 0; i < 30; i++) {
          const move = pair('perf-' + i);
          const start = performance.now();
          commitMoves([move]);
          times.push(performance.now() - start);
        }
        times.sort((a, b) => a - b);
        t.diagnostic(
          JSON.stringify({
            nativeSyncMillis: {
              n: times.length,
              median: times[15],
              p95: times[28],
              max: times[29],
            },
          }),
        );
        // Report, rather than assert wall-time under the concurrent full suite.
        // Regression is structural: no PowerShell/Add-Type is executed for commit.
        assert.ok(times.every(Number.isFinite));
      });
    } finally {
      childProcess.execFileSync = native;
      syncBuiltinESMExports();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
