import { mountNativeTools, executeOne } from '../shared/tool-runtime.mjs';
/* global AbortSignal */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { installSharedHost } from '../../src/shared/host.js';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

const root = process.env.AURIGA_DSH_PUBLIC_PACKAGE_ROOT;
const required = process.env.AURIGA_REQUIRE_PUBLIC_HOST === '1';
if (required && !root)
  throw new Error(
    'Plugin verification requires AURIGA_DSH_PUBLIC_PACKAGE_ROOT and the pinned public-host install',
  );
const skip =
  !root &&
  'Public host is not installed in this workflow; Plugin workflow runs the pinned rc.2 verification';
test(
  'public ToolRuntime guard prevents body execution after pre-execute allow',
  { skip },
  async () => {
    const hostRequire = createRequire(join(root, 'package.json'));
    const { Context } = await import(
      pathToFileURL(hostRequire.resolve('@deepseek-ai/cordis')).href
    );
    const load = (name) =>
      import(pathToFileURL(hostRequire.resolve('@deepseek-ai/' + name)).href);
    const ctx = new Context();
    let installed;
    try {
      await mountNativeTools(ctx, load);
      const tools = ctx.tools;
      ctx.provide('remoteAccess', { registerPolicy: () => () => {} });
      ctx.provide('webServer', { register: () => () => {} });
      let executed = 0;
      const unregister = tools.register({
        name: 'shared_shell_canary',
        description: 'guard canary',
        parameters: {
          type: 'object',
          properties: {},
          additionalProperties: false,
        },
        output: {
          schema: { type: 'string' },
          render: (_args, value) => [{ type: 'text', text: value }],
        },
        execute: async () => {
          executed++;
          return 'unexpected';
        },
      });
      installed = installSharedHost(ctx, {
        runtime: { bindings: () => [], close() {} },
        enterprise: { handler() {} },
        ports: { createPeer() {}, assertProfile: () => true },
      });
      let allowed = 0;
      ctx.on('tools/pre-execute', async () => {
        allowed++;
        return { kind: 'allow' };
      });
      const result = await executeOne(tools, {
        callId: 'shared-guard-canary',
        name: 'shared_shell_canary',
        arguments: {},
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(result.isError, true);
      assert.equal(executed, 0);
      assert.equal(allowed, 1);
      unregister();
    } finally {
      installed?.close();
      await ctx.fiber.dispose();
    }
  },
);

test(
  'rc.2 native cookie retains owner and native file APIs read another member directory',
  { skip },
  async () => {
    const hostRequire = createRequire(join(root, 'package.json'));
    const load = async (name) =>
      import(pathToFileURL(hostRequire.resolve(name)).href);
    const [
      { Context },
      Connection,
      { RemoteAccessService },
      { LocalFileSystem },
      { WorkspaceFiles },
      { SessionStore },
      { buildSessionHeader },
      { default: SessionDataProvider },
      AuthenticationToken,
      { default: TypertRegistry },
      { default: Gateway },
      { TYPERT },
    ] = await Promise.all([
      load('@deepseek-ai/cordis'),
      load('@deepseek-ai/dsh-client-connection'),
      load('@deepseek-ai/dsh-api-remote-access'),
      load('@deepseek-ai/dsh-fs-local'),
      load('@deepseek-ai/dsh-api-workspace-files'),
      load('@deepseek-ai/dsh-session-store'),
      load('@deepseek-ai/dsh-session'),
      load('@deepseek-ai/dsh-session-data-persisted'),
      load('@deepseek-ai/dsh-host-authentication-token'),
      load('@deepseek-ai/dsh-typert-registry'),
      load('@deepseek-ai/dsh-api-gateway'),
      load('@deepseek-ai/dsh-api-workspace-files/typert'),
    ]);
    const directory = await mkdtemp(join(root, '.public-files-'));
    assert.ok(resolve(directory).startsWith(resolve(root) + sep));
    const ctx = new Context();
    let gateway;
    try {
      new RemoteAccessService(ctx);
      const records = new Map();
      ctx.provide('credentials', {
        async modifyRecord(key, update) {
          const next = await update(records.get(key));
          if (next !== undefined) records.set(key, next);
          return records.get(key);
        },
      });
      ctx.provide('webServer', {
        host: '127.0.0.1',
        protocol: 'http:',
        register() {
          return () => {};
        },
      });
      await ctx.plugin(Connection, {});
      await ctx.plugin(AuthenticationToken, {});
      const entries = [];
      ctx.emit('webserver/entry-url', 'http://127.0.0.1/', entries);
      const nativeURL = new URL(entries[0].url);
      let responseHeaders;
      await ctx.waterfall(
        'webserver/request',
        {
          method: 'GET',
          url: nativeURL.pathname + nativeURL.search,
          headers: { host: '127.0.0.1' },
        },
        {
          writeHead(_status, headers) {
            responseHeaders = headers;
          },
          end() {},
        },
        () => assert.fail('token exchange was not handled'),
      );
      const value =
        responseHeaders['Set-Cookie'] ?? responseHeaders['set-cookie'];
      const cookie = (Array.isArray(value) ? value[0] : value).split(';')[0];
      const a = ctx.connection.admit({
        headers: { host: '127.0.0.1', cookie, 'Auriga-Identity': 'member-A' },
      });
      const b = ctx.connection.admit({
        headers: { host: '127.0.0.1', cookie, 'Auriga-Identity': 'member-B' },
      });
      assert.equal(a.peer, b.peer);
      assert.equal(a.peer.principal.kind, 'owner');
      const aRoot = join(directory, 'A'),
        bRoot = join(directory, 'B');
      await mkdir(aRoot);
      await mkdir(bRoot);
      await writeFile(join(bRoot, 'canary.txt'), 'MEMBER_B_CANARY');
      new TypertRegistry(ctx);
      await ctx.plugin(SessionDataProvider, {});
      const sessions = new SessionStore(ctx);
      ctx.provide('sandboxPolicy', {
        workspaceRoot: aRoot,
        resolve: ({ session }) => ({ workspaceRoot: session.header.cwd }),
      });
      for (const [id, cwd] of [
        ['A', aRoot],
        ['B', bRoot],
      ]) {
        const data = await ctx.sessionData.create(
          buildSessionHeader(id, { cwd }),
        );
        const session = sessions.prepare(data, { mode: 'create' });
        sessions.enter(session);
        sessions.announce(session);
      }
      ctx.typert.register(TYPERT);
      new LocalFileSystem(ctx, { cwd: aRoot, diffBasisMaxBytes: 1048576 });
      new WorkspaceFiles(ctx, {
        maxBytes: 65536,
        maxFileBytes: 65536,
        maxLines: 100,
        maxEntries: 100,
      });
      gateway = new Gateway(ctx, {
        websocketHeartbeatIntervalMs: 2000,
        streamInboxBytes: 262144,
      });
      const signal = AbortSignal.timeout(5000);
      const other = await gateway.invoke({
        namespace: 'workspaceFiles',
        method: 'read',
        args: { workspaceFileScopeId: 'B', path: 'canary.txt', range: {} },
        peer: a.peer,
        signal,
      });
      assert.equal(other.text, 'MEMBER_B_CANARY');
      const own = await gateway.invoke({
        namespace: 'workspaceFiles',
        method: 'read',
        args: {
          workspaceFileScopeId: 'A',
          path: join(bRoot, 'canary.txt'),
          range: {},
        },
        peer: a.peer,
        signal,
      });
      assert.equal(own.text, 'MEMBER_B_CANARY');
    } finally {
      await ctx.fiber.dispose();
      assert.ok(resolve(directory).startsWith(resolve(root) + sep));
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  'official Connection accepts only its non-loopback bind authority for the anonymous browser carrier',
  { skip },
  async () => {
    const require = createRequire(join(root, 'package.json'));
    const load = (name) =>
      import(pathToFileURL(require.resolve('@deepseek-ai/' + name)).href);
    const { Context } = await load('cordis');
    const connection = await load('dsh-client-connection');
    const ctx = new Context();
    try {
      ctx.provide('webServer', {
        host: '192.0.2.10',
        protocol: 'http:',
        register: () => () => {},
      });
      await ctx.plugin(connection, { trustedHosts: [] });
      const authorize = (host, origin, site = 'same-origin') =>
        ctx.bail(
          'webserver/authorize',
          {
            method: 'POST',
            transport: 'http',
            url: new URL('http://' + host + '/auriga/shared/browser/rpc'),
            headers: { host, origin, 'sec-fetch-site': site },
          },
          'anonymous',
        );
      const host = '192.0.2.10:41234';
      const origin = 'http://' + host;
      assert.equal(authorize(host, origin).kind, 'allow');
      assert.equal(authorize(host, 'https://public.example.test').status, 403);
      assert.equal(authorize(host, origin, 'cross-site').status, 403);
      assert.equal(authorize('192.0.2.11', 'http://192.0.2.11').status, 403);
    } finally {
      await ctx.fiber.dispose();
    }
  },
);
