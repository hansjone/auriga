import { execFileSync } from 'node:child_process';
import { closeSync, fsyncSync, openSync, renameSync, statSync } from 'node:fs';
import { dirname, isAbsolute, toNamespacedPath } from 'node:path';
import { durableHelper } from './durable-helper.js';

/** Persistent same-volume replacements. Windows uses packaged MoveFileEx flags 9.
 * This remains synchronous (one native process per batch), not an async API.
 * Old/missing/unverified helpers fail closed; never compile or fall back to rename.
 * Batches may partially commit if an OS error occurs after the first replacement.
 * @param {[string,string][]} moves */
export function commitMoves(moves) {
  if (!moves.length) return;
  for (const [source, target] of moves)
    if (
      !isAbsolute(source) ||
      !isAbsolute(target) ||
      statSync(source).dev !== statSync(dirname(target)).dev
    )
      throw new Error('same-volume absolute commit paths required');
  if (process.platform === 'win32') {
    try {
      const helper = durableHelper();
      /** @type {string[]} */ let batch = [];
      let length = 2;
      const flush = () => {
        if (!batch.length) return;
        const output = execFileSync(helper, ['durable-move-v1'], {
          input: '[' + batch.join(',') + ']',
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'ignore'],
          windowsHide: true,
          timeout: 10000,
          maxBuffer: 32768,
        });
        if (output.trim() !== 'auriga-durable-move-v1-ok')
          throw new Error('missing durable replacement acknowledgement');
        batch = [];
        length = 2;
      };
      for (const [source, target] of moves) {
        const pair = JSON.stringify([
          toNamespacedPath(source),
          toNamespacedPath(target),
        ]);
        if (pair.length + 2 > 1048576)
          throw new Error('durable replacement input limit');
        if (batch.length === 256 || length + pair.length + 1 > 1048576) flush();
        batch.push(pair);
        length += pair.length + 1;
      }
      flush();
    } catch (error) {
      let win32;
      try {
        win32 = JSON.parse(
          String(/** @type {any} */ (error).stdout).trim(),
        ).win32;
      } catch {
        /* Preserve an unclassified I/O failure without leaking paths. */
      }
      const code =
        win32 === 32 || win32 === 33
          ? 'EBUSY'
          : win32 === 5
            ? 'EACCES'
            : win32 === 145
              ? 'ENOTEMPTY'
              : win32 === 2 || win32 === 3
                ? 'ENOENT'
                : 'EIO';
      throw Object.assign(new Error('resource durable replacement failed'), {
        code,
      });
    }
    return;
  }
  const parents = new Set();
  for (const [source, target] of moves) {
    renameSync(source, target);
    parents.add(dirname(source));
    parents.add(dirname(target));
  }
  for (const parent of parents) {
    const fd = openSync(parent, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
}
