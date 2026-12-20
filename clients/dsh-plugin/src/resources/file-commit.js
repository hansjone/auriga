import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  renameSync,
  statSync,
} from 'node:fs';
import { dirname, isAbsolute, toNamespacedPath } from 'node:path';
import { durableHelper } from './durable-helper.js';

const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
const windowsRetryDelaysMs = [50, 150, 350];

/** @param {number} ms */
function sleepSync(ms) {
  Atomics.wait(sleepBuffer, 0, 0, ms);
}

/** @param {any} error */
function parseWin32Code(error) {
  try {
    return JSON.parse(String(error?.stdout).trim()).win32;
  } catch {
    return undefined;
  }
}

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
      /** @type {string[]} */ let batchSources = [];
      let length = 2;
      const flush = () => {
        if (!batch.length) return;
        const payload = '[' + batch.join(',') + ']';
        for (let attempt = 0; ; attempt++) {
          try {
            const output = execFileSync(helper, ['durable-move-v1'], {
              input: payload,
              encoding: 'utf8',
              stdio: ['pipe', 'pipe', 'ignore'],
              windowsHide: true,
              timeout: 10000,
              maxBuffer: 32768,
            });
            if (output.trim() !== 'auriga-durable-move-v1-ok')
              throw new Error('missing durable replacement acknowledgement');
            break;
          } catch (error) {
            const win32 = parseWin32Code(error);
            const transient = win32 === 32 || win32 === 33 || win32 === 5;
            if (
              transient &&
              attempt < windowsRetryDelaysMs.length &&
              batchSources.every((src) => existsSync(src))
            ) {
              sleepSync(windowsRetryDelaysMs[attempt]);
              continue;
            }
            throw error;
          }
        }
        batch = [];
        batchSources = [];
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
        batchSources.push(source);
        length += pair.length + 1;
      }
      flush();
    } catch (error) {
      const win32 = parseWin32Code(error);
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
      throw Object.assign(
        new Error('resource durable replacement failed', { cause: error }),
        {
          code,
          ...(win32 !== undefined ? { win32 } : {}),
        },
      );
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
