import { setImmediate } from 'node:timers';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveTasks } from '../../src/network/remote/live.js';

test('task clocks isolate sessions and managers and keep changes between reads', async (t) => {
  const live = createLiveTasks();
  t.after(() => live.dispose());
  const a = {},
    b = {};
  const read = (sessionId, manager, after) =>
    live.watch(sessionId, manager, { action: 'watch', sessionId, after });
  const { revision } = await read('s', a);
  let done = false;
  const next = read('s', a, revision).then((r) => {
    done = true;
    return r;
  });
  live.notifyRemote('other', a);
  live.notifyRemote('s', b);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(done, false);
  live.notifyRemote('s', a);
  const second = await next;
  assert.notEqual(second.revision, revision);
  live.notifyRemote('s', a);
  assert.notEqual(
    (await read('s', a, second.revision)).revision,
    second.revision,
  );
});

test('watch validates scope, bounds waits and releases aborted or disposed readers', async () => {
  const live = createLiveTasks(),
    manager = {};
  const watch = (extra, signal) =>
    live.watch(
      's',
      manager,
      { sessionId: 's', action: 'watch', ...extra },
      signal,
    );
  for (const invalid of [
    { sessionId: 'x' },
    { action: 'list' },
    { after: 'bad' },
    { unknown: true },
  ]) {
    await assert.rejects(watch(invalid), /protocol_error/);
  }
  const input = { after: (await watch()).revision };
  const abort = new AbortController();
  const p = watch(input, abort.signal);
  const rest = Array.from({ length: 7 }, () => watch(input));
  await assert.rejects(watch(input), /overloaded/);
  abort.abort();
  await assert.rejects(p, { name: 'AbortError' });
  rest.push(watch(input));
  live.dispose();
  for (const item of rest) await assert.rejects(item, /unauthorized/);
  await assert.rejects(watch(input), /unauthorized/);
});
