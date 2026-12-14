import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catalogFixture } from './catalog-fixture.js';
import { catalogService } from './broker-fixture.js';
import { installSubmissionTools } from '../../src/resources/submission-tools.js';

const reviewId = '019a0000-0000-7000-8000-000000000777';
const fallbackVersionId = '019a0000-0000-7000-8000-000000000888';
const hexToken = 'a'.repeat(64);

test('catalog service supports author cancel/delete (204) and admin review/publish/withdraw/cleanup without purge', async (t) => {
  const f = catalogFixture(t);
  /** @type {Array<{method:string,path:string,headers:Record<string,string>,body:any}>} */
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const method = options.method ?? 'GET';
    const headers = options.headers ?? {};
    const body =
      typeof options.body === 'string' ? JSON.parse(options.body) : undefined;
    calls.push({ method, path: url.pathname + url.search, headers, body });

    const pkgBase = `/api/resource/v1/catalog/packages/${f.packageId}`;
    const verBase = `${pkgBase}/versions/${f.versionId}`;
    const govBase = '/api/resource/v1/catalog/governance';

    if (url.pathname === pkgBase && method === 'GET')
      return Response.json({
        id: f.packageId,
        name: 'example',
        kind: 'skill',
        ownerId: f.who.ownerId,
        visibility: 'tenant',
        enabled: true,
        archived: false,
        revision: 3,
        defaultVersionId: f.versionId,
      });
    if (url.pathname === `${pkgBase}/versions` && method === 'GET')
      return Response.json({
        items: [
          {
            id: f.versionId,
            version: '1.0.0',
            state: 'pending_review',
            revision: 5,
            digest: 'sha256:' + 'b'.repeat(64),
            reviewId,
            changeNotes: 'initial',
          },
        ],
      });
    if (url.pathname === verBase && method === 'GET')
      return Response.json({
        id: f.versionId,
        packageId: f.packageId,
        version: '1.0.0',
        state: 'pending_review',
        revision: 5,
      });
    if (url.pathname === `${verBase}/submissions/cancel` && method === 'POST') {
      assert.equal(headers['if-match'], '"5"');
      assert.ok(headers['idempotency-key']);
      assert.equal(body.reason, 'need fixes');
      return Response.json({ id: f.versionId, state: 'draft', revision: 6 });
    }
    if (url.pathname === verBase && method === 'DELETE') {
      assert.equal(headers['if-match'], '"5"');
      assert.ok(headers['idempotency-key']);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === pkgBase && method === 'DELETE') {
      assert.equal(headers['if-match'], '"3"');
      assert.ok(headers['idempotency-key']);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === `${govBase}/review` && method === 'GET')
      return Response.json({ items: [{ reviewId, packageId: f.packageId }] });
    if (url.pathname === `${govBase}/reviews/${reviewId}` && method === 'GET')
      return Response.json({
        id: reviewId,
        revision: 2,
        status: 'pending',
        version: {
          id: f.versionId,
          revision: 5,
          digest: 'sha256:' + 'b'.repeat(64),
        },
      });
    if (
      url.pathname === `${govBase}/reviews/${reviewId}/decisions` &&
      method === 'POST'
    ) {
      assert.equal(headers['if-match'], '"2"');
      assert.equal(body.decision, 'approve');
      assert.equal(body.role, 'general');
      assert.equal(body.versionRevision, 5);
      assert.equal(body.digest, 'sha256:' + 'b'.repeat(64));
      return Response.json({ id: reviewId, status: 'approved', revision: 3 });
    }
    if (
      url.pathname === `${govBase}/packages/${f.packageId}` &&
      method === 'GET'
    )
      return Response.json({ id: f.packageId, name: 'example', revision: 3 });
    if (
      url.pathname ===
        `${govBase}/packages/${f.packageId}/versions/${f.versionId}` &&
      method === 'GET'
    )
      return Response.json({
        id: f.versionId,
        packageId: f.packageId,
        version: '1.0.0',
        state: 'approved',
        revision: 5,
      });
    if (
      url.pathname ===
        `${govBase}/packages/${f.packageId}/versions/${f.versionId}/publications` &&
      method === 'POST'
    ) {
      assert.equal(headers['if-match'], '"5"');
      return Response.json({
        id: f.versionId,
        state: 'published',
        revision: 6,
      });
    }
    if (
      url.pathname ===
        `${govBase}/packages/${f.packageId}/versions/${f.versionId}/withdrawals` &&
      method === 'POST'
    ) {
      assert.equal(body.mode, 'withdrawn');
      assert.equal(body.fallbackVersionId, fallbackVersionId);
      return Response.json({
        id: f.versionId,
        state: 'withdrawn',
        revision: 7,
      });
    }
    if (
      url.pathname === `${govBase}/packages/${f.packageId}/cleanup` &&
      method === 'GET'
    )
      return Response.json({ token: hexToken, items: [] });
    if (
      url.pathname === `${govBase}/packages/${f.packageId}/cleanup` &&
      method === 'POST'
    ) {
      assert.equal(headers['if-match'], `"${hexToken}"`);
      assert.deepEqual(body, { ids: [f.versionId], token: hexToken });
      return Response.json({ cleaned: [f.versionId] });
    }
    return Response.json(
      { error: 'unexpected ' + url.pathname },
      { status: 404 },
    );
  };

  const svc = catalogService({
    ...f,
    fetchImpl,
    host: {},
  });

  const detail = await svc.packageVersions(f.packageId);
  assert.equal(detail.name, 'example');
  assert.equal(detail.versions.length, 1);
  assert.equal(detail.versions[0].reviewId, reviewId);

  const cancelled = await svc.cancelSubmission({
    packageId: f.packageId,
    versionId: f.versionId,
    reason: 'need fixes',
    key: '019a0000-0000-7000-8000-000000000101',
  });
  assert.equal(cancelled.state, 'draft');

  const delVer = await svc.deleteVersion({
    packageId: f.packageId,
    versionId: f.versionId,
    key: '019a0000-0000-7000-8000-000000000102',
  });
  assert.equal(delVer.deleted, true);

  const delPkg = await svc.deletePackage({
    packageId: f.packageId,
    key: '019a0000-0000-7000-8000-000000000103',
  });
  assert.equal(delPkg.deleted, true);

  const queue = await svc.adminQuery({ action: 'review_queue', kind: 'skill' });
  assert.equal(queue.items.length, 1);

  const decided = await svc.adminAction({
    action: 'decide_review',
    reviewId,
    decision: 'approve',
    reason: 'looks good',
    key: '019a0000-0000-7000-8000-000000000104',
  });
  assert.equal(decided.status, 'approved');

  const published = await svc.adminAction({
    action: 'publish',
    packageId: f.packageId,
    versionId: f.versionId,
    reason: 'release 1.0.0',
    key: '019a0000-0000-7000-8000-000000000105',
  });
  assert.equal(published.state, 'published');

  const withdrawn = await svc.adminAction({
    action: 'withdraw',
    packageId: f.packageId,
    versionId: f.versionId,
    mode: 'withdrawn',
    fallbackVersionId,
    reason: 'regression',
    key: '019a0000-0000-7000-8000-000000000106',
  });
  assert.equal(withdrawn.state, 'withdrawn');

  const preview = await svc.adminQuery({
    action: 'cleanup_preview',
    packageId: f.packageId,
  });
  assert.equal(preview.token, hexToken);

  const cleaned = await svc.adminAction({
    action: 'cleanup',
    packageId: f.packageId,
    ids: [f.versionId],
    token: hexToken,
    key: '019a0000-0000-7000-8000-000000000107',
  });
  assert.deepEqual(cleaned.cleaned, [f.versionId]);

  await assert.rejects(
    () =>
      svc.adminQuery({
        action: 'purge_preview',
        packageId: f.packageId,
      }),
    (err) => err.code === 'common.validation_failed',
  );
  await assert.rejects(
    () =>
      svc.adminAction({
        action: 'purge',
        packageId: f.packageId,
        name: 'example',
        token: hexToken,
        key: '019a0000-0000-7000-8000-000000000108',
      }),
    (err) => err.code === 'common.validation_failed',
  );
  assert.ok(calls.length >= 10);
});

test('installSubmissionTools registers all 7 author and admin lifecycle tools with validation', async (t) => {
  const f = catalogFixture(t);
  /** @type {Map<string, any>} */
  const tools = new Map();
  const runtime = {
    catalogGeneration: () => 1,
    broker: { state: { current: () => ({ state: 'connected' }) } },
    credentials: {
      tenantId: f.who.tenantId,
      ownerId: f.who.ownerId,
      deviceId: f.who.hostId,
    },
  };
  const sessionId = 'session-1';
  const session = {
    id: sessionId,
    parentSessionId: null,
    cwd: f.home,
    workspaceId: 'ws-1',
    agentId: 'agent-1',
  };
  const host = {
    tools: {
      register(tool) {
        tools.set(tool.name, tool);
        return () => tools.delete(tool.name);
      },
    },
    sessions: new Map([[sessionId, session]]),
    sessionController: {
      get: (id) => (id === sessionId ? session : undefined),
    },
    agents: {
      get: (id) => (id === 'agent-1' ? { id, isSubagent: false } : undefined),
    },
    sessionPersistence: {
      getSession: async (id) =>
        id === sessionId ? { id, parentSessionId: null } : undefined,
    },
    workspaceRegistry: {
      get: (id) => (id === 'ws-1' ? { id, rootPath: f.home } : undefined),
    },
    effect(fn) {
      const dispose = fn();
      t.after(() => dispose?.());
    },
  };
  const ctx = {
    inject(_deps, fn) {
      fn(host);
    },
  };

  /** @type {Array<{op:string,arg:any}>} */
  const invoked = [];
  const fakeService = {
    async packageVersions(packageId) {
      invoked.push({ op: 'packageVersions', arg: packageId });
      return { packageId, versions: [] };
    },
    async cancelSubmission(input) {
      invoked.push({ op: 'cancelSubmission', arg: input });
      return { state: 'draft' };
    },
    async deleteVersion(input) {
      invoked.push({ op: 'deleteVersion', arg: input });
      return { deleted: true };
    },
    async deletePackage(input) {
      invoked.push({ op: 'deletePackage', arg: input });
      return { deleted: true };
    },
    async adminQuery(input) {
      invoked.push({ op: 'adminQuery', arg: input });
      return { ok: true };
    },
    async adminAction(input) {
      invoked.push({ op: 'adminAction', arg: input });
      return { ok: true };
    },
  };

  installSubmissionTools(ctx, {
    current: () => runtime,
    service: () => fakeService,
    prepare: async () => {
      throw new Error('not called');
    },
  });

  for (const name of [
    'auriga_resource_list',
    'auriga_resource_prepare',
    'auriga_resource_submit',
    'auriga_resource_versions',
    'auriga_resource_manage',
    'auriga_resource_admin_query',
    'auriga_resource_admin_action',
  ]) {
    assert.ok(tools.has(name), `missing tool ${name}`);
  }

  const execution = { sessionId };
  await assert.rejects(
    () =>
      tools
        .get('auriga_resource_versions')
        .execute({ packageId: 'bad-id' }, execution),
    (err) => err.code === 'common.validation_failed',
  );
  await assert.rejects(
    () =>
      tools.get('auriga_resource_manage').execute(
        {
          action: 'cancel_submission',
          packageId: f.packageId,
          versionId: f.versionId,
        },
        execution,
      ),
    (err) => err.code === 'common.validation_failed',
  );
  await assert.rejects(
    () =>
      tools
        .get('auriga_resource_admin_query')
        .execute(
          { action: 'purge_preview', packageId: f.packageId },
          execution,
        ),
    (err) => err.code === 'common.validation_failed',
  );
  await assert.rejects(
    () =>
      tools.get('auriga_resource_admin_action').execute(
        {
          action: 'purge',
          packageId: f.packageId,
          name: 'example',
          token: hexToken,
        },
        execution,
      ),
    (err) => err.code === 'common.validation_failed',
  );
});
