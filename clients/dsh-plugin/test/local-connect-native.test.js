import { nativeEntry, installToken } from './native-entry.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import * as Plugin from '../src/plugin.js';
import { registerTeamTools } from '../src/local/team.js';

test(
  '0.3 native owner keeps local access without a platform session',
  { skip: !process.env.AURIGA_DESKTOP_DSH_ROOT, timeout: 60000 },
  async () => {
    const req = createRequire(
      pathToFileURL(join(process.env.AURIGA_DESKTOP_DSH_ROOT, 'package.json')),
    );
    const load = (name) =>
      import(pathToFileURL(req.resolve('@deepseek-ai/' + name)).href);
    const [
      { boot, initProfile, readProfilePatches },
      Web,
      Credentials,
      Connection,
      Prompt,
      Tools,
      Projections,
      Sessions,
      { Service },
    ] = await Promise.all([
      load('dsh-app-boot'),
      load('dsh-host-webserver'),
      load('dsh-credentials-local'),
      load('dsh-client-connection'),
      load('dsh-system-prompt'),
      load('dsh-tools'),
      load('dsh-session-projection'),
      load('dsh-session-store'),
      load('cordis'),
    ]);
    assert.equal(
      JSON.parse(
        await readFile(
          req.resolve('@deepseek-ai/dsh-client-connection/package.json'),
          'utf8',
        ),
      ).version,
      '0.3.0-rc.3',
    );
    const home = await mkdtemp(join(tmpdir(), 'auriga-localconnect-native-')),
      dir = join(home, 'profile');
    let ctx;
    console.log('ISOLATED_PROFILE', home);
    try {
      initProfile(dir, []);
      await writeFile(join(dir, 'cordis.yml'), '[]\n');
      const profile = {
        name: 'localconnect',
        dir,
        home,
        cwd: home,
        installAnchor: join(home, 'package.json'),
        patchPath: join(dir, 'cordis.patch.yml'),
        overlayPaths: [],
        startedBundles: [],
      };
      await writeFile(
        profile.installAnchor,
        '{"name":"isolated-localconnect","dependencies":{}}',
      );
      ctx = await boot(
        'localconnect',
        join(dir, 'cordis.yml'),
        readProfilePatches('localconnect', profile),
        (root) => {
          root.provide('profileContext', profile);
          root.provide('appReady', {
            onReady(fn) {
              fn();
              return () => {};
            },
          });
        },
      );
      await ctx.plugin(Web.default, { host: '127.0.0.1', port: 0 });
      await ctx.plugin(Credentials.default, {
        path: join(home, 'credentials.yaml'),
        watch: false,
      });
      await ctx.plugin(Connection);
      await installToken(ctx, load);
      await ctx.plugin((await load('dsh-session-data-persisted')).default);
      await ctx.plugin(Projections.default);
      await ctx.plugin(Prompt.default);
      await ctx.plugin(Tools.default);
      await ctx.plugin(await load('dsh-tool-registry-native'));
      await ctx.plugin(Sessions.default);
      const { buildSessionHeader } = await load('dsh-session');
      const data = await ctx.sessionData.create(
        buildSessionHeader('native-persistence-negative'),
      );
      const memorySession = ctx.sessions.prepare(data, { mode: 'create' });
      const detach = ctx.sessions.enter(memorySession);
      ctx.sessions.announce(memorySession);
      assert.equal(await ctx.sessions.flush(memorySession), false);
      detach();
      console.log(
        'DSH030_PERSISTENCE_FENCE_PASS: actual session store flush returns false with no durable provider; ACK adapter must reject it',
      );
      const unregisterTools = registerTeamTools(
        ctx.tools,
        [
          {
            name: 'auriga_read_thread',
            description: 'Native adapter contract probe',
            inputSchema: {
              type: 'object',
              additionalProperties: false,
              properties: {
                threadId: { type: 'string' },
                limit: { type: 'integer' },
              },
              required: ['threadId', 'limit'],
            },
          },
        ],
        async (name, args, exec) => {
          assert.equal(name, 'auriga_read_thread');
          assert.equal(args.limit, 1);
          assert.equal(exec.callId, 'native-probe');
          assert.equal(exec.rootCallId, 'native-probe');
          return {
            structuredContent: { page: { items: [] } },
            content: [{ type: 'text', text: 'native-output-rendered' }],
          };
        },
      );
      const batch = await ctx.tools.execute({
        calls: [
          {
            type: 'tool-call',
            name: 'auriga_read_thread',
            id: 'native-probe',
            arguments: JSON.stringify({ threadId: 'schema-probe', limit: 1 }),
          },
        ],
        signal: new AbortController().signal,
      });
      assert.equal(batch.results.length, 1);
      assert.equal(batch.results[0].callId, 'native-probe');
      const output = batch.results[0].result;
      assert.equal(output.isError, false);
      assert.deepEqual(output.content, [
        { type: 'text', text: 'native-output-rendered' },
      ]);
      unregisterTools();
      console.log(
        'DSH030_TOOLS_ADAPTER_PASS: actual registry/schema/execute/output signature, no IAM or remote Team success claimed',
      );
      const base = 'http://127.0.0.1:' + ctx.webServer.port;
      const stop = ctx.webServer.register({
        kind: 'exact',
        path: '/',
        handler(request, response) {
          response.end('native app');
        },
      });
      await ctx.plugin(Plugin, {
        connect: {
          platformOrigin: 'https://portal.example.com',
          issuer: 'https://portal.example.com',
          clientId: 'auriga-dsh',
          providerId: 'team',
        },
      });
      assert.ok(
        !ctx.webServer
          .collectIndexInjections()
          .some(
            (row) =>
              row.kind === 'script' &&
              row.text.includes("location.replace('/auriga/local-login')"),
          ),
        'native owner access must not redirect to retired local login',
      );
      const exchange = await fetch(nativeEntry(ctx, base), {
        redirect: 'manual',
      });
      assert.equal(exchange.status, 303);
      const nativeCookie = exchange.headers.get('set-cookie').split(';')[0];
      const nativeLoginPath = '/auriga-native/aurigaAuth/status';
      for (const headers of [
        { 'content-type': 'application/json' },
        { 'content-type': 'application/json', 'x-auriga-native': 'true' },
      ]) {
        const rejected = await fetch(base + nativeLoginPath, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            type: 'client-request',
            rpcId: 'forged-native',
            method: 'aurigaAuth/status',
            payload: { args: {} },
          }),
        });
        assert.equal(rejected.status, 401);
        await rejected.arrayBuffer();
      }
      const mismatch = await fetch(base + nativeLoginPath, {
        method: 'POST',
        headers: { cookie: nativeCookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'client-request',
          rpcId: 'mismatch-native',
          method: 'session/create',
          payload: { args: {} },
        }),
      });
      assert.equal(
        (await mismatch.json()).result.error.code,
        'gateway/bad-request',
      );
      const index = await fetch(base + '/', {
        headers: { cookie: nativeCookie },
        redirect: 'manual',
      });
      assert.equal(index.status, 200);
      assert.equal(await index.text(), 'native app');
      ctx.connection.fetch.register({
        path: '/api/test-owner',
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: async () => new Response('owner'),
      });
      assert.equal((await fetch(base + '/api/test-owner')).status, 401);
      assert.equal(
        (
          await fetch(base + '/api/test-owner', {
            headers: { cookie: nativeCookie },
          })
        ).status,
        200,
      );
      const login = await fetch(base + '/auriga/shell/status', {
        headers: { cookie: nativeCookie },
      });
      assert.equal(login.status, 503);
      await login.arrayBuffer();
      // Dependency capability only: no successful controller business is
      // simulated by this native admission/Desk probe.
      class ControllerCapabilities extends Service {
        constructor(owner) {
          super(owner, 'sessionController');
        }
        create() {
          throw new Error('controller calls outside admission probe');
        }
        prompt() {
          throw new Error('controller calls outside admission probe');
        }
      }
      await ctx.plugin(ControllerCapabilities);
      const deadline = Date.now() + 5000;
      for (;;) {
        const ready = await fetch(base + '/auriga/shell/status', {
          headers: { cookie: nativeCookie },
        });
        const text = await ready.text();
        if (ready.status === 200) {
          assert.equal(JSON.parse(text).configured, true);
          break;
        }
        assert.equal(ready.status, 503);
        assert.ok(
          Date.now() < deadline,
          'injected login route did not become ready',
        );
        await delay(10);
      }
      for (const file of ['overview.js', 'icons.js', 'mail.js'])
        assert.equal(
          (
            await fetch(base + '/auriga/shell-ui/' + file, {
              headers: { cookie: nativeCookie },
            })
          ).status,
          200,
        );
      const status = await fetch(base + '/auriga/shell/status', {
          headers: { cookie: nativeCookie },
        }),
        state = await status.json();
      assert.equal(state.loggedIn, false);
      assert.equal(state.connected, false);
      assert.equal(typeof state.csrf, 'string');
      assert.equal(
        (
          await fetch(base + '/auriga/shell/status', {
            headers: {
              cookie: nativeCookie,
              origin: 'https://other.example.com',
            },
          })
        ).status,
        403,
      );
      const cookie = nativeCookie;
      assert.equal(status.headers.has('set-cookie'), false);
      const noCsrf = await fetch(base + '/auriga/shell/command', {
        method: 'POST',
        headers: { cookie, origin: base, 'content-type': 'application/json' },
        body: '{"action":"open_login"}',
      });
      assert.equal(noCsrf.status, 403);
      const forged = await fetch(base + '/auriga/shell/command', {
        method: 'POST',
        headers: {
          cookie,
          origin: base,
          'content-type': 'application/json',
          'X-Auriga-CSRF': state.csrf,
        },
        body: '{"action":"complete","actor":"alice"}',
      });
      assert.equal(forged.status, 400);
      const still = await fetch(base + '/auriga/shell/status', {
        headers: { cookie },
      });
      assert.equal(still.status, 200);
      assert.equal((await still.json()).loggedIn, false);
      assert.equal(
        (await fetch(base + '/api/test-owner', { headers: { cookie } })).status,
        200,
      );
      stop();
      console.log(
        'DSH030_NATIVE_GATE_PASS: real native cookie + Desk HTTP/assets/CSRF/forged complete denied; no IAM success simulated',
      );
    } finally {
      await ctx?.fiber.dispose();
      console.log('PROFILE_EVIDENCE_RETAINED', home);
    }
  },
);
