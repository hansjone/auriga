import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { confirmActivationRestart } from '../runtime/activation-restart.mjs';

for (const platform of ['win32', 'linux'])
  test(`${platform} desktop dialog only accepts an explicit affirmative exit`, async () => {
    for (const choice of [
      'yes',
      'no',
      'timeout',
      'dismissed',
      'missing',
      'aborted',
    ]) {
      const controller = new AbortController();
      const result = confirmActivationRestart(
        controller,
        platform,
        (exe, args, opts) => {
          assert.equal(opts.stdio, 'ignore');
          assert.equal(opts.signal, controller.signal);
          assert.ok(opts.timeout > 0);
          if (platform === 'win32') {
            assert.equal(exe, 'powershell.exe');
            assert.match(args.at(-1), /292\) -eq 6\) \{exit 0\}/); // Yes/No, default No; only IDYES -> 0
            assert.match(args.at(-1), /exit 1$/);
          } else {
            assert.equal(exe, 'zenity');
            assert.ok(args.includes('--default-cancel'));
          }
          const child = new EventEmitter();
          queueMicrotask(() => {
            if (choice === 'aborted') controller.abort();
            if (choice === 'missing') child.emit('error', new Error('ENOENT'));
            else
              child.emit(
                'exit',
                { yes: 0, no: 1, timeout: 5, dismissed: null, aborted: 0 }[
                  choice
                ],
              );
          });
          return child;
        },
      );
      assert.equal(await result, choice === 'yes');
    }
  });
