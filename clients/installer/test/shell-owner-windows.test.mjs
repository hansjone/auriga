import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildBroker } from '../../shell-auth/build.mjs';
import { startShellAuth } from '../runtime/shell-auth.mjs';
import { createShellAuthOwner } from '../runtime/shell-auth-owner.mjs';

test(
  'Windows: the same DSH child rediscovers the launcher after a real transient shell startup failure',
  { skip: process.platform !== 'win32', timeout: 60000 },
  async () => {
    const base = mkdtempSync(join(tmpdir(), 'auriga-owner-ipc-'));
    const root = join(base, 'install'),
      dir = join(root, 'versions', 'test');
    const dataHome = join(base, 'profile');
    const artifact = join(dir, 'auriga', 'shell-auth');
    const vault = join(dataHome, 'auriga', 'shell-auth');
    const obstruction = join(vault, 'uploads');
    let child,
      exit,
      owner,
      starts = 0,
      outbound = 0;
    try {
      buildBroker(artifact);
      writeFileSync(
        join(root, 'desktop-origin.json'),
        JSON.stringify({ origin: 'https://offline.invalid' }),
      );
      mkdirSync(vault, { recursive: true });
      // No credentials are needed. A regular file prevents the uploads directory
      // from being created on the first attempt, then the fixture removes it.
      writeFileSync(obstruction, '');
      owner = createShellAuthOwner({
        // Hold automatic retry so it cannot race the first child observation.
        schedule: () => ({}),
        cancel: () => {},
        start(onFailure) {
          starts++;
          return startShellAuth({
            root,
            dir,
            dataHome,
            onFailure,
            fetcher: async () => {
              outbound++;
              throw new Error('outbound disabled in this test');
            },
          });
        },
      });
      await owner.start();
      assert.equal(owner.failure, 'unavailable');
      assert.equal(owner.auth, undefined);
      const plugin = new URL(
        '../../dsh-plugin/src/local/broker-package.js',
        import.meta.url,
      ).href;
      // Only the phase + final state travel over test messages. The real
      // descriptor belongs solely to the production request/reply protocol.
      const script = `
        import { randomUUID } from 'node:crypto';
        import { connectPackagedBroker } from ${JSON.stringify(plugin)};
        const client = await connectPackagedBroker({directory: ${JSON.stringify(artifact)}});
        const snapshot = async () => {
          const event = await client.ipc.call({protocolVersion: 1, requestId: randomUUID(), action: 'snapshot',
            shellEpoch: '00000000-0000-0000-0000-000000000000', expectedRevision: 0});
          client.validate('ShellAuthEvent', event);
          return event.snapshot.state;
        };
        try {
          let first;
          try { first = await snapshot(); } catch { first = 'unavailable'; }
          const retry = new Promise(resolve => {
            const listen = m => { if (m?.testPhase === 'retry') { process.off('message', listen); resolve(); } };
            process.on('message', listen);
          });
          process.send({testPhase: 'first', state: first});
          await retry;
          client.ipc.reconnect(true);
          const state = await snapshot();
          await new Promise((resolve,reject) => process.send({testPhase:'second',state}, e => e ? reject(e) : resolve()));
        } finally { client.ipc.close(); process.disconnect(); }
      `;
      child = spawn(process.execPath, ['--input-type=module', '-e', script], {
        cwd: base,
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore', 'ignore', 'ipc'],
        env: {
          ...process.env,
          AURIGA_DESKTOP_AUTH_OWNER_PID: String(process.pid),
        },
      });
      exit = once(child, 'exit');
      owner.attach(child);
      // Bound every wait and don't turn child failure into a hung test.
      function phase(name) {
        return new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => done(new Error('missing child phase: ' + name)),
            15000,
          );
          const ended = () => done(new Error('child exited before ' + name));
          const message = (m) => {
            if (m?.testPhase === name) done(undefined, m.state);
          };
          function done(error, state) {
            clearTimeout(timer);
            child.off('message', message);
            child.off('exit', ended);
            if (error) reject(error);
            else resolve(state);
          }
          child.on('message', message);
          child.once('exit', ended);
        });
      }
      assert.equal(await phase('first'), 'unavailable');
      assert.equal(starts, 1);
      unlinkSync(obstruction);
      const second = phase('second');
      child.send({ testPhase: 'retry' });
      assert.equal(await second, 'signed_out');
      assert.equal(owner.auth.snapshot().state, 'signed_out');
      assert.equal(starts, 2);
      assert.equal(outbound, 0);
    } finally {
      if (child && child.exitCode === null && child.signalCode === null)
        child.kill();
      if (exit) await exit;
      await owner?.close();
      rmSync(base, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    }
  },
);
