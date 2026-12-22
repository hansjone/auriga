import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFileLedgerStore } from '../../../src/network/host/store.js';

const linux = { skip: process.platform !== 'linux' };
async function fixture(t) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'cloud-lock-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const env = process.env;
  process.env = {
    ...env,
    AURIGA_CLOUD_MEMBER: '0',
    AURIGA_CLOUD_NETWORK: '/tmp/auriga-ABC123/network.sock',
  };
  t.after(() => {
    process.env = env;
  });
  return { dir, path: join(dir, 'ledger.lock') };
}

test(
  'cloud legacy PID reuse recovers stale lock and stale reclaim guard, preserving ledger',
  linux,
  async (t) => {
    const { dir, path } = await fixture(t);
    const raw = JSON.stringify({ pid: process.pid, token: '1'.repeat(32) });
    await fs.writeFile(path, raw);
    const slot =
      path +
      '.reclaim.' +
      createHash('sha256').update(raw).digest('hex') +
      '.0';
    await fs.writeFile(
      slot,
      JSON.stringify({ pid: process.pid, token: '2'.repeat(32) }),
    );
    await fs.writeFile(join(dir, 'ledger.json'), '{"revision":17}');
    // Simulate a volume from the previous container, keep real /proc data.
    const oldVolume = {
      ...fs,
      async lstat(file) {
        const value = await fs.lstat(file);
        value.mtimeMs = value.ctimeMs = 1000;
        return value;
      },
    };
    const h = await createFileLedgerStore({ dir, fs: oldVolume }).open();
    assert.deepEqual(await h.load(), { revision: 17 });
    await h.close();
    assert.deepEqual(await fs.readdir(dir), ['ledger.json']);
  },
);

test(
  'cloud refuses a live legacy owner, ambiguous record, or missing process evidence',
  linux,
  async (t) => {
    const { dir, path } = await fixture(t);
    process.env.AURIGA_CLOUD_MEMBER = '1';
    for (const token of ['a'.repeat(32), 'invalid']) {
      const raw = JSON.stringify({ pid: process.pid, token });
      await fs.writeFile(path, raw);
      await fs.utimes(path, 1, 1);
      await assert.rejects(
        createFileLedgerStore({ dir }).open(),
        /ledger locked/,
      );
      const unavailable = {
        ...fs,
        async readFile(file, ...args) {
          if (file.startsWith('/proc/')) throw new Error('unavailable');
          return fs.readFile(file, ...args);
        },
      };
      await assert.rejects(
        createFileLedgerStore({ dir, fs: unavailable }).open(),
        /ledger locked/,
      );
      assert.equal(await fs.readFile(path, 'utf8'), raw);
    }
  },
);

test(
  'cloud directory lock excludes another process even if PID is invisible and releases after crash',
  linux,
  async (t) => {
    const { dir, path } = await fixture(t);
    const url = new URL('../../../src/network/host/store.js', import.meta.url);
    const run = () =>
      spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
    import {createFileLedgerStore} from ${JSON.stringify(url.href)};
    process.kill = () => { throw Object.assign(new Error('not visible'), {code:'ESRCH'}); };
    try{
      await createFileLedgerStore({dir:process.argv[1]}).open();
      process.exit(0);
    } catch(e){if(e.message!=='ledger locked')throw e;process.exit(71);}
  `,
          dir,
        ],
        { encoding: 'utf8', timeout: 10000 },
      );
    const h = await createFileLedgerStore({ dir }).open();
    const original = await fs.readFile(path, 'utf8');
    const contender = run();
    assert.equal(contender.status, 71, contender.stderr);
    assert.equal(await fs.readFile(path, 'utf8'), original);
    await h.close();
    const crashed = run();
    assert.equal(crashed.status, 0, crashed.stderr);
    const record = JSON.parse(await fs.readFile(path, 'utf8'));
    assert.equal(record.guard, 'flock-v1');
    await fs.writeFile(path, JSON.stringify({ ...record, pid: process.pid }));
    const next = await createFileLedgerStore({ dir }).open();
    await next.close();
    assert.deepEqual(await fs.readdir(dir), []);
  },
);
