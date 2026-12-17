import { resourceBroker } from './broker-fixture.js';
/* global AbortSignal */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { catalogService } from './broker-fixture.js';
import { createPrivateSkills } from '../../src/resources/private-skills.js';
import { sha } from '../../src/resources/desktop-skills.js';
import { acquireHostLock } from '../../src/resources/host-lock.js';
import { requireSchema } from '../../src/resources/schema.js';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { catalogFixture } from './catalog-fixture.js';
import { catalogRoutes } from './broker-fixture.js';
import { waitForHostAvailability } from '../../src/resources/catalog-service.js';
import { setTimeout as delay } from 'node:timers/promises';
import { inventoryReader } from '../../src/resources/local-inventory.js';
const action = (f) => ({
  packageId: f.packageId,
  versionId: f.versionId,
  action: 'install',
  revision: 0,
  key: 'first-install',
});
const json = (p) => JSON.parse(readFileSync(p, 'utf8'));
function service(f, extra = {}) {
  resourceBroker(extra.runtime ?? f.runtime, extra.fetchImpl ?? f.fetchImpl);
  return catalogService({
    ...f,
    privateSkills: createPrivateSkills({ home: f.home }),
    host: {
      observe: async () => ({
        state: 'observed',
        path: join(f.active, 'example/SKILL.md'),
        provider: 'auriga-shared',
        contentDigest: sha(Buffer.from('Verified body.')),
      }),
    },
    ...extra,
  });
}

const hostBusyError = () =>
  Object.assign(new Error('busy'), { hostLockOccupied: true, code: 'EEXIST' });
test('availability probe retries only explicit contention, within deadline and attempt budgets', async () => {
  let time = 0,
    probes = 0,
    checks = 0;
  const waits = [];
  const timing = {
    clock: () => time,
    wait: async (ms) => {
      waits.push(ms);
      time += ms;
    },
  };
  const busy = hostBusyError();
  await assert.rejects(
    waitForHostAvailability(
      () => {
        probes++;
        throw busy;
      },
      () => checks++,
      timing,
    ),
    (e) => e === busy,
  );
  assert.equal(time, 3000);
  assert.equal(probes, 6);
  assert.equal(checks, 12);
  assert.deepEqual(waits, [200, 400, 600, 600, 600, 600]);
  probes = 0;
  await assert.rejects(
    waitForHostAvailability(
      () => {
        probes++;
        throw busy;
      },
      () => {},
      { clock: () => 0, wait: async () => {} },
    ),
    (e) => e === busy,
  );
  assert.equal(probes, 7);
  for (const error of [
    new Error('schema invalid'),
    Object.assign(new Error('unrelated collision'), { code: 'EEXIST' }),
  ]) {
    probes = 0;
    await assert.rejects(
      waitForHostAvailability(
        () => {
          probes++;
          throw error;
        },
        () => {},
        { wait: async () => assert.fail('must not wait') },
      ),
      (e) => e === error,
    );
    assert.equal(probes, 1);
  }
});
test('availability probe rechecks authority after waiting and never retries after identity loss', async () => {
  let valid = true,
    probes = 0;
  const denied = new Error('authority changed');
  await assert.rejects(
    waitForHostAvailability(
      () => {
        probes++;
        throw hostBusyError();
      },
      () => {
        if (!valid) throw denied;
      },
      {
        wait: async () => {
          valid = false;
        },
      },
    ),
    (e) => e === denied,
  );
  assert.equal(probes, 1);
});
test('transient real host lock contention waits before selecting exactly once', async (t) => {
  const f = catalogFixture(t);
  // Contending lock must share the fixture clock; a real hostTime stamp looks
  // boot-changed to desktopSkills and would be auto-reclaimed as a zombie.
  const lock = acquireHostLock(f.home, 'C', f.time);
  let released = false,
    probes = 0,
    release;
  const s = service(f, {
    desktop: {
      ...f.desktop,
      available() {
        if (++probes === 1)
          release = delay(50).then(() => {
            lock.release();
            released = true;
          });
        return f.desktop.available();
      },
    },
  });
  try {
    await s.apply(action(f));
    assert.ok(probes > 1);
    assert.equal(
      f.requests.filter(
        (r) =>
          r.options.method === 'POST' &&
          r.path.endsWith('/member/installations'),
      ).length,
      1,
    );
  } finally {
    await release;
    if (!released) lock.release();
  }
});
test('identity loss during contention sends no selection write', async (t) => {
  const f = catalogFixture(t);
  let probes = 0;
  const s = service(f, {
    desktop: {
      ...f.desktop,
      available() {
        probes++;
        f.setCurrent(undefined);
        throw hostBusyError();
      },
    },
  });
  await assert.rejects(s.apply(action(f)));
  assert.equal(probes, 1);
  assert.equal(
    f.requests.filter(
      (r) =>
        r.options.method === 'POST' && r.path.endsWith('/member/installations'),
    ).length,
    0,
  );
});
test('post-selection contention is not retried or replayed', async (t) => {
  const f = catalogFixture(t);
  const busy = hostBusyError();
  let switches = 0;
  const s = service(f, {
    desktop: {
      ...f.desktop,
      switchIdentity() {
        switches++;
        throw busy;
      },
    },
  });
  await assert.rejects(s.apply(action(f)), (e) => e === busy);
  assert.equal(switches, 1);
  assert.equal(
    f.requests.filter(
      (r) =>
        r.options.method === 'POST' && r.path.endsWith('/member/installations'),
    ).length,
    1,
  );
});
test('catalog lists resources during host lock contention and reconciles shortly after release', async (t) => {
  const f = catalogFixture(t);
  let now = 0;
  const s = service(f, { now: () => now });
  const lock = acquireHostLock(f.home, 'C', f.time);
  try {
    const result = await s.list();
    assert.equal(result.hostBusy, true);
    assert.equal(result.pendingRestart, false);
    assert.equal(result.reportPending, true);
    assert.equal(result.items[0].resource.identity.packageId, f.packageId);
    assert.equal(result.items[0].state, 'applying');
    lock.check();
  } finally {
    lock.release();
  }
  const count = f.requests.length;
  now = 1001;
  await s.reconcile();
  assert.ok(f.requests.length > count);
  assert.equal((await s.list()).hostBusy, false);
});
test('Desktop reports a verified skill as applied after switching files without host observation', async (t) => {
  const f = catalogFixture(t),
    s = service(f, { host: {} });
  const protectedFile = join(f.home, 'auriga/guardian/high-watermarks.json');
  const before = existsSync(protectedFile)
    ? readFileSync(protectedFile, 'utf8')
    : null;
  const accepted = await s.apply(action(f));
  assert.equal(accepted.accepted, true);
  assert.equal(accepted.installation.reportSource, 'member');
  assert.equal(accepted.installation.state, 'applied');
  assert.equal(accepted.reportPending, false);
  assert.equal(existsSync(join(f.home, 'auriga/guardian/host.lock.d')), false);
  await s.list();
  assert.match(
    readFileSync(join(f.active, 'example/SKILL.md'), 'utf8'),
    /Verified body/,
  );
  const receipt = requireSchema(
    'UnifiedReceiptFile',
    json(join(f.directory, 'receipts', f.packageId, f.versionId + '.json')),
  );
  assert.equal(receipt.recordType, 'installation');
  assert.equal(receipt.selectionRevision, 7);
  assert.equal(f.getRow().state, 'applied');
  assert.equal(f.getRow().report.state, 'applied');
  assert.equal(f.getRow().report.observedGeneration, f.getRow().generation);
  assert.equal(
    existsSync(protectedFile) ? readFileSync(protectedFile, 'utf8') : null,
    before,
  );
  assert.equal(
    f.desktop.confirm(f.who, {
      ...f.getRow(),
      generation: f.getRow().generation + 1,
    }),
    undefined,
  );
  assert.equal(
    json(join(f.directory, 'ledger.json')).installations[0].state,
    'applied',
  );
});
test('a failed applied report keeps the local skill installed in action and lock-free list responses', async (t) => {
  const f = catalogFixture(t);
  let reportAvailable = false;
  let reportAttempts = 0;
  let now = 0;
  const s = service(f, {
    host: {},
    now: () => now,
    fetchImpl: async (url, options) => {
      if (url.pathname.endsWith('/installation-reports')) {
        reportAttempts++;
        if (!reportAvailable) throw new Error('temporary network error');
      }
      return f.fetchImpl(url, options);
    },
  });
  const accepted = await s.apply(action(f));
  assert.equal(accepted.installation.state, 'applied');
  assert.equal(accepted.reportPending, true);
  assert.equal(f.getRow().state, 'applying');

  const firstAttempts = reportAttempts;
  assert.ok(firstAttempts > 0);
  now = 500;
  const listing = await s.list({ reconcile: false });
  assert.equal(listing.reportPending, true);
  assert.equal(listing.items[0].state, 'applied');
  assert.equal(reportAttempts, firstAttempts);

  reportAvailable = true;
  now = 1000;
  await s.reconcile();
  assert.equal(f.getRow().state, 'applied');
  assert.equal((await s.list({ reconcile: false })).reportPending, false);
  assert.ok(reportAttempts > firstAttempts);
});
test('explicit source diagnostics still identify a private override and a stale body', async (t) => {
  const f = catalogFixture(t);
  let observed = {
    state: 'observed',
    path: join(f.home, 'skills/example/SKILL.md'),
    provider: 'filesystem',
    contentDigest: sha(Buffer.from('private')),
  };
  const s = service(f, { host: { observe: async () => observed } });
  await s.apply(action(f));
  f.allow();
  await s.list();
  assert.equal((await s.observe(f.packageId, 'standard')).state, 'overridden');
  assert.equal(
    (await s.list({ reconcile: false })).items[0].state,
    'overridden',
  );
  observed = {
    state: 'observed',
    path: join(f.active, 'example/SKILL.md'),
    provider: 'auriga-shared',
    contentDigest: sha(Buffer.from('stale loaded body')),
  };
  assert.equal(
    (await s.observe(f.packageId, 'standard')).state,
    'pending_restart',
  );
  writeFileSync(join(f.active, 'example/SKILL.md'), 'user edit');
  await assert.rejects(s.observe(f.packageId, 'standard'), {
    code: 'resource.state_conflict',
  });
});
test('tampered original manifest and logout during download never create shared cache or active view', async (t) => {
  const f = catalogFixture(t),
    fetchImpl = async (url, options) =>
      url.pathname.endsWith('/manifest')
        ? new Response(Buffer.concat([f.raw, Buffer.from(' ')]))
        : f.fetchImpl(url, options);
  await assert.rejects(service(f, { fetchImpl }).apply(action(f)), {
    code: 'resource.signature_invalid',
  });
  assert.equal(existsSync(f.directory), false);
  assert.equal(existsSync(f.active), false);
  const fetchLogout = async (url, options) => {
    const result = await f.fetchImpl(url, options);
    if (url.pathname.endsWith('/downloads')) f.setCurrent(undefined);
    return result;
  };
  await assert.rejects(
    service(f, { fetchImpl: fetchLogout }).apply(action(f)),
    { code: 'common.unauthenticated' },
  );
  assert.equal(existsSync(f.active), false);
});
test('cloud selection never calls roots, Desktop writer, manifest or artifact downloads', async (t) => {
  const f = catalogFixture(t);
  f.runtime.resourceIdentity = {
    tenantId: f.who.tenantId,
    ownerId: f.who.ownerId,
    instanceId: '019a0000-0000-7000-8000-000000000021',
  };
  f.setRow({ ...f.getRow(), reportSource: 'node' });
  const options = {
    ...f,
    roots: async () => {
      throw new Error('cloud roots forbidden');
    },
    privateSkills: {},
    host: {},
  };
  Object.defineProperty(options, 'desktop', {
    get() {
      throw new Error('cloud writer forbidden');
    },
  });
  const s = catalogService(options);
  const accepted = await s.apply(action(f));
  assert.equal(accepted.cloud, true);
  assert.equal(accepted.installation.clientId, f.who.hostId);
  assert.equal(accepted.installation.reportSource, 'node');
  assert.deepEqual((await s.list()).items, [accepted.installation]);
  assert.equal(
    f.requests.some((r) => /download|manifest/.test(r.path)),
    false,
  );
  assert.equal(existsSync(f.directory), false);
});
test('disable and remove clear the actual view before terminal reports and need no new downloads', async (t) => {
  const f = catalogFixture(t),
    s = service(f);
  await s.apply(action(f));
  f.allow();
  await s.list();
  const downloads = f.requests.filter((r) => /download/.test(r.path)).length;
  const disabled = await s.apply({
    ...action(f),
    action: 'disable',
    revision: 1,
    key: 'disable',
  });
  assert.equal(disabled.installation.state, 'disabled');
  assert.deepEqual(readdirSync(f.active), []);
  const removed = await s.apply({
    ...action(f),
    action: 'remove',
    revision: 2,
    key: 'remove',
  });
  assert.equal(removed.installation.state, 'removed');
  assert.equal(
    f.requests.filter((r) => /download/.test(r.path)).length,
    downloads,
  );
});

test('each applied skill mutation invalidates the local inventory before returning', async (t) => {
  const f = catalogFixture(t);
  const inventory = inventoryReader(async () => ({
    present: existsSync(join(f.active, 'example/SKILL.md')),
  }));
  let invalidations = 0;
  const s = service(f, {
    async fetchImpl(url, options) {
      const response = await f.fetchImpl(url, options);
      if (
        options.method === 'POST' &&
        url.pathname.endsWith('/member/installations') &&
        JSON.parse(options.body).selection.action === 'enable'
      )
        f.allow();
      return response;
    },
    invalidateInventory() {
      invalidations++;
      inventory.invalidate();
    },
  });
  f.allow();
  assert.equal((await inventory.read()).present, false);
  for (const [operation, revision, present] of [
    ['install', 0, true],
    ['disable', 1, false],
    ['enable', 2, true],
    ['remove', 3, false],
  ]) {
    const before = invalidations;
    const result = await s.apply({
      ...action(f),
      action: operation,
      revision,
      key: 'inventory-' + operation,
    });
    assert.equal(result.accepted, true);
    assert.ok(invalidations > before, operation);
    assert.equal((await inventory.read()).present, present, operation);
  }
});
test('recovers a crash after current rename and before the switched transaction was persisted', async (t) => {
  const f = catalogFixture(t),
    s = service(f);
  const origFinish = f.desktop.finish.bind(f.desktop);
  f.desktop.finish = (who) => f.desktop.read(who);
  await s.apply(action(f));
  f.desktop.finish = origFinish;
  const transaction = readdirSync(join(f.directory, 'transactions'))
    .map((name) => json(join(f.directory, 'transactions', name)))
    .find((tx) => tx.phase === 'prepared');
  mkdirSync(join(f.active, '..'), { recursive: true });
  renameSync(join(f.directory, 'staging', transaction.transactionId), f.active);
  await service(f).list();
  assert.equal(
    json(join(f.directory, 'transactions', transaction.transactionId + '.json'))
      .phase,
    'committed',
  );
  assert.equal(json(join(f.directory, 'ledger.json')).revision, 2);
  assert.match(
    readFileSync(join(f.active, 'example/SKILL.md'), 'utf8'),
    /Verified body/,
  );
});
test(
  'Windows directory occupation retains old bytes and pending_restart, then background refresh completes removal',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const f = catalogFixture(t),
      s = service(f, { now: () => now });
    let now = 0;
    await s.apply(action(f));
    f.allow();
    await s.list();
    const script = join(f.home, 'hold.ps1');
    writeFileSync(
      script,
      `Add-Type @"\nusing System; using System.Runtime.InteropServices; using Microsoft.Win32.SafeHandles;\npublic class HoldDirectory { [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern SafeFileHandle CreateFile(string p,uint a,uint s,IntPtr x,uint c,uint f,IntPtr y); }\n"@\n$h=[HoldDirectory]::CreateFile('${f.active.replace(/'/g, "''")}',2147483648,3,[IntPtr]::Zero,3,33554432,[IntPtr]::Zero)\nif($h.IsInvalid){throw 'directory handle failed'}\nWrite-Output 'READY'\n[Console]::OpenStandardInput().ReadByte() | Out-Null\n$h.Dispose()\n`,
    );
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-File', script],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const exited = once(child, 'exit');
    const lines = createInterface({ input: child.stdout });
    try {
      const [line] = await once(lines, 'line', {
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(line, 'READY');
      const result = await s.apply({
        ...action(f),
        action: 'disable',
        revision: 1,
        key: 'occupied-disable',
      });
      assert.equal(result.installation.state, 'pending_restart');
      assert.match(
        readFileSync(join(f.active, 'example/SKILL.md'), 'utf8'),
        /Verified body/,
      );
      now = 500;
      assert.equal(
        (await s.list({ reconcile: false })).items[0].state,
        'pending_restart',
      );
      child.stdin.end('\n');
      await exited;
      now = 1000;
      await s.reconcile();
      assert.equal(
        (await s.list({ reconcile: false })).items[0].state,
        'disabled',
      );
      assert.deepEqual(readdirSync(f.active), []);
    } finally {
      lines.close();
      if (child.exitCode === null) child.kill();
      await exited;
    }
  },
);
test('identity switch rolls back a legacy prepared removal without moving installed skills', async (t) => {
  const f = catalogFixture(t),
    s = service(f);
  await s.apply(action(f));
  f.allow();
  await s.list();
  const directory = join(f.directory, 'transactions');
  const value = json(join(f.directory, 'ledger.json'));
  const transactionId = '019a0000-0000-7000-8000-000000000051';
  const path = join(directory, transactionId + '.json');
  const tx = {
    schemaVersion: 1,
    ...f.who,
    transactionId,
    writer: 'plugin',
    operation: 'remove',
    phase: 'prepared',
    expectedLedgerRevision: value.revision,
    selectionRevision: value.selectionRevision,
    generation: value.generation,
    receiptId: '019a0000-0000-7000-8000-000000000052',
    recordedAt: new Date().toISOString(),
  };
  writeFileSync(
    path,
    JSON.stringify(requireSchema('UnifiedTransactionFile', tx)),
  );
  const before = readdirSync(directory).sort();
  const next = { ...f.who, ownerId: '019a0000-0000-7000-8000-000000000099' };
  f.desktop.switchIdentity(next);
  f.desktop.switchIdentity(next);
  assert.deepEqual(readdirSync(directory).sort(), before);
  assert.deepEqual(json(path), { ...tx, phase: 'rolled_back' });
  assert.ok(existsSync(join(f.active, 'example/SKILL.md')));
  assert.equal(existsSync(join(f.directory, 'staging', transactionId)), false);
  assert.deepEqual(json(join(f.directory, 'ledger.json')), value);
});

test('resource startup restores the installed view after an interrupted directory swap', async (t) => {
  const f = catalogFixture(t);
  await service(f).apply(action(f));
  const transactionId = '019a0000-0000-7000-8000-000000000050';
  const backup = join(
    f.directory,
    'staging',
    '019a0000-0000-7000-8000-000000000051',
  );
  const journal = join(f.home, 'auriga/guardian/skill-view-swap.json');
  writeFileSync(journal, JSON.stringify({ ...f.who, transactionId }));
  renameSync(f.active, backup);

  f.desktop.switchIdentity(undefined);
  assert.ok(existsSync(join(f.active, 'example/SKILL.md')));
  assert.equal(f.desktop.readSnapshot(f.who).installations[0].state, 'applied');
  assert.equal(existsSync(backup), false);
  assert.equal(existsSync(journal), false);
});

test('desktop listing recovers an installed skill on reopen without selecting or reporting it', async (t) => {
  const f = catalogFixture(t);
  await service(f).apply(action(f));
  const server = f.getRow();
  f.setRow(null);
  const client = service(f);
  const route = catalogRoutes({ ...f, service: () => client });
  const file = join(f.directory, 'ledger.json');
  const before = readFileSync(file);
  const lock = acquireHostLock(f.home, 'E', f.time);
  try {
    const res = {
      writeHead(status) {
        assert.equal(status, 200);
      },
      end(body) {
        this.body = body;
      },
    };
    await route(
      {
        method: 'GET',
        url: '/auriga/resources/catalog/installations',
        headers: {},
      },
      res,
    );
    const { items } = JSON.parse(res.body);
    assert.equal(items.length, 1);
    assert.equal(items[0].resource.identity.packageId, f.packageId);
    assert.equal(items[0].nativeResourceId, 'skill:example');
    assert.equal(items[0].state, 'applied');
    assert.equal(items[0].localOnly, true);
    assert.deepEqual(readFileSync(file), before);
    assert.equal(f.getRow(), null);
  } finally {
    lock.release();
  }
  for (const state of ['revoked', 'expired', 'applying']) {
    const row = { ...server, state };
    assert.deepEqual(client.panelInstallations([row]), [row]);
  }
  const applied = { ...server, state: 'applied' };
  assert.equal(
    client.panelInstallations([applied])[0].skillUnconfirmed,
    undefined,
  );
  assert.equal(client.panelInstallations([applied])[0].localOnly, undefined);
  const alternate = '019a0000-0000-7000-8000-000000000099';
  assert.equal(f.desktop.installedSkills(alternate).size, 0);
  const other = catalogFixture(t, undefined, {
    home: f.home,
    ownerId: alternate,
  });
  other.setRow(null);
  const switched = service(other);
  const [device] = switched.panelInstallations([]);
  assert.equal(device.localOnly, true);
  assert.deepEqual(device.resource.identity, applied.resource.identity);
  assert.equal(device.installationRevision, undefined);
  assert.equal(device.resource.lease, undefined);
  assert.equal(JSON.stringify(device).includes(f.who.ownerId), false);
  assert.equal(JSON.stringify(device).includes(f.who.hostId), false);
  for (const state of ['removed', 'superseded', 'disabled']) {
    const stale = { ...applied, state, installationRevision: 4 };
    assert.deepEqual(switched.panelInstallations([stale]), [
      { ...device, platformRevision: 4 },
    ]);
  }
  const old = {
    ...applied,
    state: 'removed',
    installationRevision: 5,
    resource: {
      ...applied.resource,
      identity: {
        ...applied.resource.identity,
        versionId: alternate,
        version: '0.9.0',
      },
    },
  };
  assert.deepEqual(switched.panelInstallations([old]), [
    { ...device, platformRevision: 5 },
  ]);
  const skillFailure = { reason: 'install_failed', trace_id: 'other-login' };
  for (const row of [applied, old]) {
    const failed = {
      ...row,
      state: 'failed',
      installationRevision: 6,
      skillFailure,
    };
    assert.deepEqual(switched.panelInstallations([failed]), [
      { ...device, platformRevision: 6, lastInstallFailed: true, skillFailure },
    ]);
  }
  assert.equal(other.getRow(), null);
  rmSync(join(f.directory, 'receipts', f.packageId, f.versionId + '.json'));
  assert.deepEqual(switched.panelInstallations([]), [device]);
  rmSync(join(f.active, 'example/SKILL.md'));
  assert.deepEqual(client.panelInstallations([]), []);
  assert.equal(
    client.panelInstallations([applied])[0].skillUnconfirmed,
    'unknown',
  );
  renameSync(join(f.active, 'example'), join(f.active, 'elsewhere'));
  assert.equal(
    client.panelInstallations([applied])[0].skillUnconfirmed,
    'missing',
  );
});

test('legacy desktop installations need matching bytes, newer ones survive an omitted ledger row via exact receipts', async (t) => {
  const f = catalogFixture(t);
  const client = service(f);
  await client.apply(action(f));
  const marker = join(f.active, '.auriga-installations.json');
  const owners = json(marker);
  delete owners.example.version;
  const other = catalogFixture(t, undefined, {
    home: f.home,
    ownerId: '019a0000-0000-7000-8000-000000000099',
  });
  const switched = service(other);
  rmSync(marker);
  assert.equal(switched.panelInstallations([])[0].state, 'applied');
  assert.equal(client.panelInstallations([])[0].state, 'applied');
  writeFileSync(join(f.active, 'example/SKILL.md'), 'unrelated local content');
  assert.deepEqual(client.panelInstallations([]), []);
  writeFileSync(marker, JSON.stringify(owners));
  rmSync(join(f.directory, 'ledger.json'));
  assert.equal(
    switched.panelInstallations([])[0].resource.identity.versionId,
    f.versionId,
  );
  assert.equal(
    client.panelInstallations([])[0].resource.identity.versionId,
    f.versionId,
  );
  owners.example.release = owners.example.release.replace(
    f.versionId,
    '019a0000-0000-7000-8000-000000000099',
  );
  writeFileSync(marker, JSON.stringify(owners));
  assert.deepEqual(client.panelInstallations([]), []);
});

test('empty account selections preserve native installations and a new account can change its own skills', async (t) => {
  const first = catalogFixture(t);
  const original = service(first);
  await original.apply(action(first));
  const file = join(first.active, 'example/SKILL.md');
  writeFileSync(file, 'preserve the installed file including local edits');
  chmodSync(file, 0o444);
  const initialLedger = json(join(first.directory, 'ledger.json'));

  const next = catalogFixture(t, undefined, {
    home: first.home,
    ownerId: '019a0000-0000-7000-8000-000000000099',
    packageId: '019a0000-0000-7000-8000-000000000019',
    versionId: '019a0000-0000-7000-8000-000000000020',
    name: 'another-skill',
  });
  next.setRow(null);
  first.desktop.switchIdentity(undefined);
  first.desktop.switchIdentity(next.who);
  const pluginActions = [];
  const changed = service(next, {
    pluginHost: {
      observe: () => pluginActions.push('observe'),
      disable: () => pluginActions.push('disable'),
      remove: () => pluginActions.push('remove'),
    },
  });
  assert.deepEqual((await changed.list()).items, []);
  assert.deepEqual(pluginActions, []);
  assert.equal(
    readFileSync(file, 'utf8'),
    'preserve the installed file including local edits',
  );
  assert.deepEqual(json(join(first.directory, 'ledger.json')), initialLedger);

  // Simulate the server producing its first row when the new account installs.
  next.setRow({
    clientId: next.who.hostId,
    resource: next.resource,
    installationRevision: 1,
    selectionRevision: 7,
    generation: 9,
    state: 'applying',
    reportSource: 'member',
  });
  assert.equal(
    (await changed.apply(action(next))).installation.state,
    'applied',
  );
  assert.ok(existsSync(join(first.active, 'another-skill/SKILL.md')));
  assert.equal(
    readFileSync(file, 'utf8'),
    'preserve the installed file including local edits',
  );

  assert.equal(statSync(file).mode & 0o222, 0);

  const replaced = join(first.active, 'another-skill/SKILL.md');
  writeFileSync(replaced, 'retain this edit after removal');

  // An explicit cloud removal changes the named skill only.
  const row = next.getRow();
  next.setRow({
    ...row,
    state: 'applying',
    selectionRevision: row.selectionRevision + 1,
    generation: row.generation + 1,
    installationRevision: row.installationRevision + 1,
    resource: {
      ...row.resource,
      enabled: false,
      desiredState: 'REMOVED',
      installationRevision: row.installationRevision + 1,
    },
  });
  await changed.list();
  assert.equal(existsSync(join(first.active, 'another-skill')), false);
  assert.equal(
    readFileSync(file, 'utf8'),
    'preserve the installed file including local edits',
  );
  await changed.apply({
    ...action(next),
    action: 'enable',
    revision: next.getRow().installationRevision,
    key: 'enable-after-removal',
  });
  const staging = join(next.directory, 'staging');
  const conflicts = readdirSync(staging).filter((name) =>
    existsSync(join(staging, name, 'conflict-view')),
  );
  assert.equal(conflicts.length, 1);
  const preserved = join(staging, conflicts[0], 'conflict-view');
  assert.equal(existsSync(join(preserved, 'example')), false);
  assert.equal(
    readFileSync(join(preserved, 'another-skill/SKILL.md'), 'utf8'),
    'retain this edit after removal',
  );
});

test('a second account can update a legacy package and a stale removal retains the newer version', async (t) => {
  const first = catalogFixture(t);
  const original = service(first);
  await original.apply(action(first));
  rmSync(join(first.active, '.auriga-installations.json'));
  const next = catalogFixture(t, undefined, {
    home: first.home,
    ownerId: '019a0000-0000-7000-8000-000000000099',
    versionId: '019a0000-0000-7000-8000-000000000020',
    version: '2.0.0',
    files: { 'references/new.md': 'added in version two' },
  });
  assert.equal(
    (await service(next).apply(action(next))).installation.state,
    'applied',
  );
  assert.equal(
    readFileSync(join(next.active, 'example/references/new.md'), 'utf8'),
    'added in version two',
  );

  const priorRelease = first.getRow();
  first.setRow({
    ...priorRelease,
    selectionRevision: priorRelease.selectionRevision + 1,
    generation: priorRelease.generation + 1,
    installationRevision: priorRelease.installationRevision + 1,
    state: 'applying',
    resource: {
      ...priorRelease.resource,
      enabled: false,
      desiredState: 'REMOVED',
      installationRevision: priorRelease.installationRevision + 1,
    },
  });
  await original.list();
  assert.equal(first.getRow().state, 'removed');
  assert.equal(
    readFileSync(join(next.active, 'example/references/new.md'), 'utf8'),
    'added in version two',
  );
});

test('alternating accounts reclaim superseded verified copies of the same package', (t) => {
  const first = catalogFixture(t);
  const otherOwner = '019a0000-0000-7000-8000-000000000099';
  let otherDirectory;
  for (let i = 0; i < 5; i++) {
    const fixture = catalogFixture(t, undefined, {
      home: first.home,
      ownerId: i % 2 ? otherOwner : first.who.ownerId,
      versionId: '019a0000-0000-7000-8000-00000000009' + i,
      version: i + 1 + '.0.0',
      files: { 'references/release.md': 'release ' + i },
    });
    const revision = i + 1;
    const row = {
      ...fixture.getRow(),
      resource: { ...fixture.resource, installationRevision: revision },
      installationRevision: revision,
      selectionRevision: revision,
      generation: revision,
    };
    fixture.desktop.prepare(
      fixture.who,
      [row],
      [
        {
          manifest: fixture.raw,
          artifacts: [fixture.archive],
          revocations: Buffer.from(JSON.stringify(fixture.revoked)),
        },
      ],
    );
    assert.equal(
      fixture.desktop.finish(fixture.who, () => true).installations[0].state,
      'applied',
    );
    if (i % 2) otherDirectory = fixture.directory;
  }
  assert.equal(
    readFileSync(join(first.active, 'example/references/release.md'), 'utf8'),
    'release 4',
  );
  for (const directory of [first.directory, otherDirectory]) {
    const staging = join(directory, 'staging');
    assert.equal(readdirSync(staging).length, 1);
    assert.equal(
      readdirSync(staging).some((name) =>
        existsSync(join(staging, name, 'conflict-view')),
      ),
      false,
    );
  }
});

test('an explicit E revocation receipt is retained and cleaned exactly once', async (t) => {
  const f = catalogFixture(t),
    s = service(f);
  await s.apply(action(f));
  f.allow();
  await s.list();
  // Simulate E's stopped-process quarantine and receipt.
  const transactionId = '019a0000-0000-7000-8000-000000000051',
    receiptId = '019a0000-0000-7000-8000-000000000052',
    q = join(f.home, 'auriga/skills-active/quarantine', transactionId);
  mkdirSync(join(q, '..'), { recursive: true });
  renameSync(f.active, q);
  const receipts = join(f.home, 'auriga/guardian/disable-receipts');
  mkdirSync(receipts, { recursive: true });
  const receipt = {
    schemaVersion: 1,
    ...f.who,
    recordType: 'disable',
    writer: 'guardian',
    receiptId,
    transactionId,
    selectionRevision: 7,
    generation: 9,
    quarantinePath: 'auriga/skills-active/quarantine/' + transactionId,
    reason: 'revoked',
    processStopped: true,
    viewCleared: true,
    newSessionRequired: true,
    recordedAt: new Date().toISOString(),
  };
  writeFileSync(join(receipts, receiptId + '.json'), JSON.stringify(receipt));
  const first = f.desktop.read(f.who);
  assert.equal(existsSync(q), false);
  assert.ok(first.processedDisableReceiptIds.includes(receiptId));
  const revision = first.revision;
  assert.equal(f.desktop.read(f.who).revision, revision);
  assert.ok(existsSync(join(receipts, receiptId + '.json')));
});

test('expired skill release envelope (>24h old) installs and activates without release_expired error', async (t) => {
  const f = catalogFixture(t, undefined, {
    nowMillis: Date.now() - 48 * 3600 * 1000,
  });
  const s = service(f, {
    roots: async () => ({ releaseKeys: new Map(), revocationKeys: new Map() }),
  });
  const accepted = await s.apply(action(f));
  assert.equal(accepted.accepted, true);
  assert.match(
    readFileSync(join(f.active, 'example/SKILL.md'), 'utf8'),
    /Verified body/,
  );
  assert.equal(accepted.installation.state, 'applied');
});
