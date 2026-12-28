/* global structuredClone */
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  existsSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { canonicalize } from '../../src/resources/json.js';
import { catalogApi, catalogService } from './broker-fixture.js';
import { catalogFixture } from './catalog-fixture.js';

// Two independent installation records in the same portal member home.
// Each selection advances only its own generation, as in CatalogDelivery.
function member(t) {
  const a = catalogFixture(t, undefined, { desktop: false });
  const b = catalogFixture(t, undefined, {
    packageId: '019a0000-0000-7000-8000-000000000006',
    versionId: '019a0000-0000-7000-8000-000000000008',
    name: 'another',
  });
  const selected = new Map();
  const state = { visible: true, renewals: 0, ticketsA: 0 };
  a.runtime.catalogSession = {
    ownerId: a.who.ownerId,
    generation: '1'.repeat(64),
  };
  const pathOf = (f) => join(a.active, f.manifest.name, 'SKILL.md');
  const host = {
    async list() {
      return {
        skills: state.visible
          ? [...selected.values()]
              .filter((f) => existsSync(pathOf(f)))
              .map((f) => ({
                name: f.manifest.name,
                provider: 'auriga-shared',
                path: state.wrongRoot
                  ? join(b.active, f.manifest.name, 'SKILL.md')
                  : pathOf(f),
              }))
          : [],
      };
    },
  };
  const fetchImpl = async (url, options) => {
    const body = options.body && JSON.parse(options.body);
    const { pathname } = url;
    const selecting = pathname.endsWith('/installations') && !!body;
    if (pathname.endsWith('/installations') && !body) {
      return Response.json({
        items: [...selected.values()].reverse().map((f) => f.getRow()),
      });
    }
    const id =
      body?.identity?.packageId ?? body?.selection?.identity?.packageId;
    const f =
      id === b.packageId ||
      pathname.includes(b.packageId) ||
      body?.ticket === b.packageId
        ? b
        : a;
    if (selecting) selected.set(f.packageId, f);
    const renew = pathname.endsWith('/renewals');
    if (renew || pathname.endsWith('/download-tickets')) {
      if (f === a) state.ticketsA++;
      if (f === a) state.beforeTicket?.();
      const row = f.getRow();
      if (renew) {
        state.renewals++;
        assert.equal(f, a);
        assert.deepEqual(body, {
          clientId: a.who.hostId,
          identity: row.resource.identity,
          selectionRevision: row.selectionRevision,
          installationRevision: row.installationRevision,
          releaseSequence: row.resource.releaseSequence,
        });
        assert.equal(
          options.headers['if-match'],
          '"' + row.installationRevision + '"',
        );
        if (state.denied) return new Response(null, { status: 404 });
        state.expired = false;
        f.setRow({
          ...row,
          resource: {
            ...row.resource,
            lease: {
              ...row.resource.lease,
              expiresAt: new Date(Date.now() + 600000).toISOString(),
            },
          },
        });
      } else if (f === a && state.expired)
        return new Response(null, { status: 404 });
      const resource = structuredClone(f.getRow().resource);
      if (renew && state.wrongRelease) resource.releaseSequence++;
      if (f === a && state.refreshGrant)
        resource.downgradeAuthorization = state.refreshGrant;
      return Response.json({
        clientId: a.who.hostId,
        ticket: f.packageId,
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        resource,
        revocations: a.revoked,
      });
    }
    if (pathname.endsWith('/downloads') && f === a && state.deprecated)
      return new Response(null, { status: 404 });
    if (pathname.endsWith('/downloads') && f === a && state.update) {
      // Revoke A after its ticket was issued, before committing either file.
      state.onDownload?.();
      return new Response(state.update.archive);
    }
    if (state.update && pathname.includes(state.update.versionId))
      return state.update.fetchImpl(url, options);
    return f.fetchImpl(url, options);
  };
  const start = () =>
    catalogService({ ...a, fetchImpl, host, privateSkills: {} });
  const apply = (s, f, action = 'install') =>
    s.apply({
      packageId: f.packageId,
      versionId: f.versionId,
      action,
      revision: selected.has(f.packageId) ? f.getRow().installationRevision : 0,
      key: action + '-' + f.packageId,
    });
  const api = () => catalogApi({ ...a, fetchImpl });
  return { a, b, state, pathOf, start, apply, api, host };
}
test('a portal skill must be discovered under this exact member root before reporting applied', async (t) => {
  const { a, state, pathOf, start, apply } = member(t);
  state.visible = false;
  const result = await apply(start(), a);
  assert.equal(existsSync(pathOf(a)), true);
  assert.equal(result.installation.state, 'pending_restart');
  assert.equal(a.getRow().report.state, 'pending_restart');
  state.visible = true;
  state.wrongRoot = true;
  const afterRestart = start();
  assert.equal(
    (await afterRestart.list({ reconcile: false })).items[0].state,
    'pending_restart',
  );
  state.wrongRoot = false;
  assert.equal((await afterRestart.list()).items[0].state, 'applied');
  assert.equal(a.getRow().report.state, 'applied');
});
test('portal swaps invalidate discovery before reporting install, removal and reinstall, not on reads', async (t) => {
  const { a, apply, start, host, pathOf } = member(t);
  const original = host.list;
  let cache = await original();
  let invalidations = 0;
  host.list = async () => (cache ??= await original());
  host.directoryChanged = () => {
    invalidations++;
    cache = undefined;
    return true;
  };
  const service = start();
  for (const action of ['install', 'remove', 'install', 'disable', 'enable']) {
    const before = invalidations;
    const result = await apply(service, a, action);
    const expected =
      action === 'remove'
        ? 'removed'
        : action === 'disable'
          ? 'disabled'
          : 'applied';
    assert.equal(result.installation.state, expected, action);
    assert.equal(a.getRow().report.state, expected);
    assert.equal(existsSync(pathOf(a)), expected === 'applied');
    assert.equal(
      (await host.list()).skills.length,
      expected === 'applied' ? 1 : 0,
    );
    assert.equal(invalidations, before + 1);
    await service.list({ reconcile: false });
    await service.list();
    assert.equal(invalidations, before + 1);
  }
});

test('a change signal cannot attest an unknown or different source', async (t) => {
  const { a, apply, host, start, state } = member(t);
  state.wrongRoot = true;
  host.directoryChanged = () => true;
  const entry = await apply(start(), a);
  assert.equal(entry.installation.state, 'pending_restart');
  assert.equal(a.getRow().report.state, 'pending_restart');
});

test('a required portal skill can recover missing or damaged files without changing selection on reads', async (t) => {
  const { a, apply, pathOf, start, state } = member(t);
  a.resource.installationMode = 'required';
  const service = start();
  const file = pathOf(a);
  await apply(service, a);
  const original = readFileSync(file);
  const panel = async () => {
    const { items } = await service.list({ reconcile: false });
    return service.panelInstallations(items)[0];
  };
  state.visible = false;
  const waiting = await panel();
  assert.equal(waiting.state, 'pending_restart');
  assert.equal(waiting.skillUnconfirmed, undefined);
  assert.equal(waiting.nativeResourceId, undefined);
  for (const field of [
    'selectionRevision',
    'installationRevision',
    'generation',
  ]) {
    const stale = { ...waiting, [field]: waiting[field] + 1 };
    assert.equal(
      service.panelInstallations([stale])[0].skillUnconfirmed,
      'unknown',
    );
  }
  for (const change of ['file', 'directory', 'contents']) {
    const revision = a.getRow().installationRevision;
    const tickets = state.ticketsA;
    if (change === 'contents') writeFileSync(file, 'broken');
    else {
      unlinkSync(file);
      if (change === 'directory') rmdirSync(dirname(file));
    }
    const row = await panel();
    assert.equal(row.resource.installationMode, 'required');
    assert.equal(row.state, 'pending_restart');
    assert.equal(
      row.skillUnconfirmed,
      change === 'directory' ? 'missing' : 'unknown',
      change,
    );
    assert.equal(row.nativeResourceId, undefined);
    assert.equal(row.installationRevision, revision);
    assert.equal(a.getRow().installationRevision, revision);
    assert.equal(state.ticketsA, tickets);
    state.visible = true;
    const repaired = await apply(service, a);
    assert.equal(repaired.installation.state, 'applied');
    assert.equal(repaired.installation.installationRevision, revision + 1);
    assert.deepEqual(readFileSync(file), original);
    assert.equal((await panel()).skillUnconfirmed, undefined);
    state.visible = false;
  }
});

test('per-package portal revisions survive disable, enable, removal and stale replay', async (t) => {
  const { a, b, pathOf, start, apply } = member(t);
  const s = start();
  await apply(s, a);
  await apply(s, b);
  const stale = structuredClone(a.getRow());
  const before = readFileSync(pathOf(b), 'utf8');
  await apply(s, a, 'disable');
  assert.equal(a.getRow().report.state, 'disabled');
  assert.equal(existsSync(pathOf(a)), false);
  assert.equal(b.getRow().report.state, 'applied');
  assert.equal(readFileSync(pathOf(b), 'utf8'), before);
  const fresh = a.getRow();
  a.setRow(stale);
  await assert.rejects(start().list(), { code: 'common.conflict' });
  assert.equal(existsSync(pathOf(a)), false);
  a.setRow(fresh);
  await apply(s, a, 'enable');
  assert.equal(existsSync(pathOf(a)), true);
  await apply(s, a, 'remove');
  assert.equal(a.getRow().report.state, 'removed');
  assert.equal(existsSync(pathOf(a)), false);
  assert.equal(readFileSync(pathOf(b), 'utf8'), before);
  assert.equal(b.getRow().installationRevision, 1);
  await start().list();
  assert.equal(existsSync(pathOf(a)), false);
});
test('an assigned single-package update and concurrent removal keep the second skill intact', async (t) => {
  const { a, b, state, pathOf, start, apply } = member(t);
  const s = start();
  await apply(s, a);
  await apply(s, b);
  const before = readFileSync(pathOf(b), 'utf8');
  state.update = catalogFixture(t, undefined, {
    version: '1.1.0',
    releaseSequence: 8,
    versionId: '019a0000-0000-7000-8000-000000000014',
    files: { 'references/note.md': 'updated content' },
  });
  function assign(resource) {
    const prior = a.getRow(),
      revision = prior.installationRevision + 1;
    a.setRow({
      clientId: prior.clientId,
      state: 'applying',
      reportSource: 'member',
      installationRevision: revision,
      generation: prior.generation + 1,
      selectionRevision: prior.selectionRevision + 1,
      resource: { ...resource, installationRevision: revision },
    });
  }
  assign(state.update.resource);
  await s.list();
  assert.equal(a.getRow().report.identity.version, '1.1.0');
  assert.equal(
    readFileSync(join(a.active, 'example/references/note.md'), 'utf8'),
    'updated content',
  );
  const remove = () =>
    assign({ ...a.getRow().resource, desiredState: 'REMOVED', enabled: false });
  assign(state.update.resource);
  state.beforeTicket = remove;
  await assert.rejects(start().list(), { code: 'resource.signature_invalid' });
  state.beforeTicket = undefined;
  assign(state.update.resource);
  state.onDownload = remove;
  await assert.rejects(start().list(), { code: 'common.conflict' });
  state.onDownload = undefined;
  await start().list();
  assert.equal(a.getRow().report.state, 'removed');
  assert.equal(existsSync(pathOf(a)), false);
  assert.equal(readFileSync(pathOf(b), 'utf8'), before);
  assert.equal(b.getRow().installationRevision, 1);
});

test('a portal install renews the exact earlier skill and recovers from a refused renewal', async (t) => {
  const { a, b, state, start, apply, pathOf } = member(t);
  const s = start();
  await apply(s, a);
  // Force a real download after loss of the local payload cache.
  unlinkSync(
    join(
      a.directory,
      'cache',
      a.resource.artifacts[0].digest.slice(7),
      'bytes',
    ),
  );
  state.expired = true;
  state.denied = true;
  await assert.rejects(apply(s, b), { code: 'common.not_found' });
  assert.equal(state.renewals, 1);
  assert.equal(b.getRow().report.state, 'failed');
  assert.equal(existsSync(pathOf(b)), false);
  assert.equal(existsSync(pathOf(a)), true);
  state.denied = false;
  state.wrongRelease = true;
  await assert.rejects(start().list(), { code: 'resource.signature_invalid' });
  assert.equal(existsSync(pathOf(b)), false);
  state.wrongRelease = false;
  state.expired = true;
  await apply(s, b);
  assert.equal(state.renewals, 3);
  assert.equal(b.getRow().report.state, 'applied');
  assert.equal(existsSync(pathOf(b)), true);
  assert.equal(a.getRow().installationRevision, 1);
});

test('a retained deprecated skill needs no new ticket when an unrelated skill changes', async (t) => {
  const { a, b, state, start, apply, pathOf } = member(t);
  const s = start();
  await apply(s, a);
  const bytes = readFileSync(pathOf(a));
  state.deprecated = true;
  await apply(s, b);
  assert.equal(b.getRow().report.state, 'applied');
  await apply(start(), b, 'disable');
  assert.equal(b.getRow().report.state, 'disabled');
  assert.deepEqual(readFileSync(pathOf(a)), bytes);
  assert.equal(state.ticketsA, 1);
  assert.equal(a.getRow().report.state, 'applied');
});

test('a host discovery gap cannot block a second skill behind a deprecated first one', async (t) => {
  const { a, b, state, start, apply, pathOf } = member(t);
  await apply(start(), a);
  const bytes = readFileSync(pathOf(a));
  state.deprecated = true;
  state.visible = false;
  const restarted = start();
  await restarted.list();
  assert.equal(a.getRow().report.state, 'pending_restart');
  state.visible = true;
  const visible = await restarted.list({ reconcile: false });
  assert.equal(visible.items[0].state, 'applied');
  assert.equal(a.getRow().report.state, 'pending_restart');
  await apply(restarted, b);
  assert.equal(b.getRow().report.state, 'applied');
  await start().list();
  assert.equal(a.getRow().report.state, 'applied');
  assert.equal(state.ticketsA, 1);
  assert.deepEqual(readFileSync(pathOf(a)), bytes);
  assert.equal(existsSync(pathOf(b)), true);
});

test('a pending receipt cannot make a changed skill cache reusable', async (t) => {
  const { a, b, state, start, apply, pathOf } = member(t);
  state.visible = false;
  const s = start();
  await apply(s, a);
  assert.equal(a.getRow().report.state, 'pending_restart');
  const bytes = readFileSync(pathOf(a));
  const cached = join(
    a.directory,
    'cache',
    a.resource.artifacts[0].digest.slice(7),
    'bytes',
  );
  writeFileSync(cached, 'changed');
  state.visible = true;
  await assert.rejects(apply(s, b), { code: 'resource.digest_mismatch' });
  assert.equal(state.ticketsA, 1);
  assert.equal(existsSync(pathOf(b)), false);
  assert.deepEqual(readFileSync(pathOf(a)), bytes);
});

test('ticket refresh may re-sign only the same downgrade authorization, including on renewal', async (t) => {
  const { a, b, state, api } = member(t);
  const { privateKey } = generateKeyPairSync('ed25519');
  const now = Date.now();
  function grant(at, fields = {}) {
    const body = {
      schemaVersion: 2,
      purpose: 'downgrade',
      authorizationId: '019a0000-0000-7000-8000-000000000017',
      instanceId: a.who.hostId,
      ownerId: a.who.ownerId,
      identity: a.resource.identity,
      fromReleaseSequence: 9,
      toReleaseSequence: a.resource.releaseSequence,
      reason: 'revocation',
      issuedAt: new Date(at).toISOString(),
      expiresAt: new Date(at + 600000).toISOString(),
      ...fields,
    };
    return {
      ...body,
      signature: {
        alg: 'Ed25519',
        kid: 'test',
        value: sign(null, Buffer.from(canonicalize(body)), privateKey).toString(
          'base64url',
        ),
      },
    };
  }
  const old = grant(now - 610000);
  a.getRow().resource.downgradeAuthorization = old;
  const client = api();
  for (const expired of [false, true]) {
    state.expired = expired;
    state.refreshGrant = grant(now);
    const row = structuredClone(a.getRow());
    const download = await client.download(row);
    assert.deepEqual(download.artifacts[0], a.archive);
    assert.deepEqual(row.resource.downgradeAuthorization, old);
    for (const changed of [
      { authorizationId: b.packageId },
      { instanceId: b.versionId },
      { ownerId: b.packageId },
      { identity: b.resource.identity },
      { fromReleaseSequence: 10 },
      { toReleaseSequence: 3 },
      { reason: 'other' },
    ]) {
      state.expired = expired;
      state.refreshGrant = grant(now, changed);
      await assert.rejects(client.download(structuredClone(a.getRow())), {
        code: 'resource.signature_invalid',
      });
    }
  }
});
