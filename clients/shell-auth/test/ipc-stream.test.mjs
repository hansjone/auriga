import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startIpc } from '../ipc.mjs';
import { buildHelper } from '../windows/build.mjs';
import { fixture } from './fixtures.mjs';

test(
  'completed transfer subscriptions are released on both sides of the desktop connection',
  {
    skip: !['win32', 'linux'].includes(process.platform),
    timeout: 20000,
  },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'auriga-stream-'));
    t.after(() =>
      rmSync(directory, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      }),
    );
    const { broker } = fixture();
    const stopped = [];
    const streams = {
      streams: new Map(),
      subscribe({ terminal }, owner, send) {
        if (terminal === 'refused') throw new Error('unavailable');
        send({ type: 'data' });
        if (terminal === 'end') send({ type: terminal });
        else setImmediate(() => send({ type: terminal }));
        return () => stopped.push(terminal);
      },
    };
    const helper =
      process.platform === 'win32'
        ? buildHelper(join(directory, 'helper.exe'))
        : undefined;
    const ipc = await startIpc({
      directory,
      helper,
      broker,
      business: { streams },
    });
    t.after(async () => {
      await ipc.close();
      await broker.close();
    });
    const script = `
    import { createReadStream } from 'node:fs';
    import { createInterface } from 'node:readline';
    import { once } from 'node:events';
    import { connectIpc } from ${JSON.stringify(new URL('../ipc.mjs', import.meta.url).href)};
    const input = createReadStream('', { fd: 3 });
    const lines = createInterface({ input });
    const [line] = await once(lines, 'line');
    lines.close();
    input.destroy();
    const client = connectIpc(JSON.parse(line));
    const events = [];
    for (const terminal of ['end', 'error', 'closed', 'refused']) {
      await new Promise((resolve, reject) => {
        client.subscribeStream({ terminal }, event => {
          events.push(event?.type ?? null);
          if (event?.type !== 'data') resolve();
        }).catch(reject);
      });
    }
    client.close();
    console.log(JSON.stringify(events));`;
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', script],
      {
        stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    t.after(() => child.kill());
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    const exited = once(child, 'exit');
    await ipc.attach(child);
    assert.equal((await exited)[0], 0);
    assert.deepEqual(JSON.parse(output), [
      'data',
      'end',
      'data',
      'error',
      'data',
      'closed',
      null,
    ]);
    await ipc.close();
    assert.deepEqual(stopped, []);
  },
);
