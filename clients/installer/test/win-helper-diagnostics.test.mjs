import assert from 'node:assert/strict';
import test from 'node:test';
import { runStartupProbe } from '../runtime/win-helper.mjs';

const args = ['startup-probe', 'private-home'];
const options = { timeout: 15000 };
const invoke = (result) =>
  runStartupProbe('helper', args, options, () => result);

for (const [label, result, expected] of [
  [
    'cannot create process',
    { error: { code: 'EACCES' }, pid: 0 },
    'outcome=spawn-failed pid=unavailable code=EACCES',
  ],
  [
    'created but timed out',
    { error: { code: 'ETIMEDOUT' }, pid: 32, signal: 'SIGTERM' },
    'outcome=timeout pid=32 code=ETIMEDOUT timeoutMs=15000 signal=SIGTERM',
  ],
  [
    'early NTSTATUS exit (signed)',
    { status: -1073741819, pid: 40 },
    'outcome=exited pid=40 exit=-1073741819 exitHex=0xC0000005',
  ],
  [
    'early NTSTATUS exit (unsigned)',
    { status: 3221225477, pid: 40 },
    'outcome=exited pid=40 exit=3221225477 exitHex=0xC0000005',
  ],
  [
    'signal without timeout',
    { signal: 'SIGTERM', pid: 44 },
    'outcome=signaled pid=44 signal=SIGTERM',
  ],
  [
    'buffer error after creation',
    { error: { code: 'ENOBUFS' }, pid: 46 },
    'outcome=execution-error pid=46 code=ENOBUFS',
  ],
]) {
  test(`startup-probe: ${label}`, () => {
    assert.throws(
      () =>
        invoke({ stdout: 'private command line', stderr: 'secret', ...result }),
      {
        message: `auriga-win-helper.exe startup-probe: ${expected}`,
      },
    );
  });
}

test('startup-probe returns unmodified stdout on success', () => {
  assert.equal(
    invoke({ pid: 40, status: 0, stdout: '{"ok":true}\n' }),
    '{"ok":true}\n',
  );
});
