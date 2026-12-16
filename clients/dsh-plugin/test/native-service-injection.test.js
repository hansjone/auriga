import { nativeEntry, installToken } from './native-entry.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { ReadableStream } from 'node:stream/web';
import { createVault } from '../src/local/vault.js';
import { teamRuntimePeer } from './team-runtime-peer.js';

test(
  '0.3 conditional providers fence platform access while the native owner and local streams remain available',
  { skip: !process.env.AURIGA_DESKTOP_DSH_ROOT, timeout: 30000 },
  async (t) => {
    const req = createRequire(
        pathToFileURL(
          join(process.env.AURIGA_DESKTOP_DSH_ROOT, 'package.json'),
        ),
      ),
      load = (name) =>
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
    const Plugin = await import(
      process.env.AURIGA_TEST_PLUGIN_ENTRY ??
        new URL('../src/plugin.js', import.meta.url)
    );
    assert.deepEqual(Plugin.inject, [
      'webServer',
      'connection',
      'connection.authentication',
    ]);
    const home = await mkdtemp(join(tmpdir(), 'auriga-injection-native-')),
      dir = join(home, 'profile'),
      names = [
        'auriga_list_endpoints',
        'auriga_open_thread',
        'auriga_reply_thread',
        'auriga_read_thread',
      ];
    const revoked = [];
    const refreshToken = randomBytes(32).toString('base64url');
    const remote = createServer(async (request, response) => {
      if (request.method !== 'POST' || request.url !== '/oauth2/revoke') {
        response.writeHead(404);
        return response.end();
      }
      let text = '';
      for await (const chunk of request) text += chunk;
      revoked.push(new URLSearchParams(text).get('token') === refreshToken);
      response.writeHead(200);
      response.end();
    });
    await new Promise((resolve) => remote.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + remote.address().port;
    let ctx,
      plugin,
      provider,
      streamReader,
      streamController,
      aborted = false;
    const streamAborted = Promise.withResolvers();
    console.log('ISOLATED_INJECTION_PROFILE', home);
    try {
      initProfile(dir, []);
      await writeFile(join(dir, 'cordis.yml'), '[]\n');
      const profile = {
        name: 'injection-test',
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
        '{"name":"isolated-injection","dependencies":{}}',
      );
      ctx = await boot(
        'injection-test',
        join(dir, 'cordis.yml'),
        readProfilePatches('injection-test', profile),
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
      // A real Cordis Service supplies dependency capabilities only. Neither
      // method is a fake successful session controller operation.
      class ControllerCapabilities extends Service {
        constructor(owner) {
          super(owner, 'sessionController');
        }
        create() {
          throw new Error('controller calls outside injection probe');
        }
        prompt() {
          throw new Error('controller calls outside injection probe');
        }
      }
      const base = 'http://127.0.0.1:' + ctx.webServer.port;
      ctx.webServer.register({
        kind: 'exact',
        path: '/',
        handler(request, response) {
          response.end('native app');
        },
      });
      const launch = await fetch(nativeEntry(ctx, base), {
        redirect: 'manual',
      });
      assert.equal(launch.status, 303);
      const nativeCookie = launch.headers.get('set-cookie').split(';')[0];
      ctx.connection.fetch.register({
        path: '/api/injection-stream',
        methods: ['GET'],
        requestBody: 'buffered',
        fetch(request) {
          return new Response(
            new ReadableStream({
              start(controller) {
                streamController = controller;
                controller.enqueue(new TextEncoder().encode('ready'));
                request.signal.addEventListener(
                  'abort',
                  () => {
                    aborted = true;
                    streamAborted.resolve();
                    try {
                      controller.close();
                    } catch {
                      /* Closed stream. */
                    }
                  },
                  { once: true },
                );
              },
            }),
          );
        },
      });
      const config = {
        connect: {
          platformOrigin: origin,
          issuer: origin,
          clientId: 'test-native-client',
          providerId: 'team',
          allowLocalHttp: true,
        },
      };
      // R2 revokes a pre-broker credential. It must never resume an old session.
      const vault = await createVault(join(dir, 'auriga-connect'));
      await vault.update((s) => {
        s.credential = {
          refreshToken,
          platformOrigin: origin,
          clientId: config.connect.clientId,
        };
      });
      await vault.close();
      if (process.env.AURIGA_TEST_PLUGIN_ENTRY)
        provider = await ctx.plugin(ControllerCapabilities);
      plugin = await ctx.plugin(Plugin, config);
      async function status(cookieValue, expected) {
        const deadline = Date.now() + 5000;
        for (;;) {
          const response = await fetch(base + '/auriga/shell/status', {
            headers: { cookie: cookieValue },
          });
          if (response.status === expected) return response;
          await response.arrayBuffer();
          if (Date.now() > deadline)
            assert.fail('conditional runtime did not reach status ' + expected);
          await delay(10);
        }
      }
      if (!process.env.AURIGA_TEST_PLUGIN_ENTRY) {
        const pending = await status(nativeCookie, 503);
        assert.equal(pending.status, 503);
        assert.equal((await fetch(base + '/api/injection-stream')).status, 401);
        for (const name of names) assert.equal(ctx.tools.get(name), undefined);
        assert.equal(
          (
            await fetch(base + '/', {
              headers: { cookie: nativeCookie },
              redirect: 'manual',
            })
          ).status,
          200,
          'the native shell boots while business providers remain unavailable',
        );
        assert.deepEqual(revoked, []);
        provider = await ctx.plugin(ControllerCapabilities);
      }
      await ctx.plugin({
        name: 'injection-red-control',
        inject: ['connection'],
        apply(owner) {
          assert.equal(typeof ctx.get('tools').register, 'function');
          assert.equal(typeof ctx.get('sessions').flush, 'function');
          assert.equal(typeof ctx.get('sessionController').prompt, 'function');
          for (const name of ['tools', 'sessions', 'sessionController']) {
            let value;
            try {
              value = owner[name];
            } catch (error) {
              assert.match(error.message, /without inject/);
            }
            assert.equal(value, undefined);
          }
        },
      });
      const ready = await status(nativeCookie, 200);
      const state = await ready.json();
      assert.equal(state.loggedIn, false);
      assert.equal(state.migrationRequired, true);
      assert.equal(typeof state.csrf, 'string');
      assert.deepEqual(revoked, [true]);
      assert.equal(ready.headers.has('set-cookie'), false);
      const resumed = await fetch(base + '/auriga/shell/command', {
        method: 'POST',
        headers: {
          cookie: nativeCookie,
          origin: base,
          'content-type': 'application/json',
          'X-Auriga-CSRF': state.csrf,
        },
        body: '{"action":"resume"}',
      });
      assert.equal(resumed.status, 400);
      assert.equal(
        (await (await status(nativeCookie, 200)).json()).loggedIn,
        false,
      );
      for (const name of names) assert.equal(ctx.tools.get(name), undefined);
      const client = new AbortController();
      const stream = await fetch(base + '/api/injection-stream', {
        signal: client.signal,
        headers: { cookie: nativeCookie, origin: base },
      });
      assert.equal(stream.status, 200);
      streamReader = stream.body.getReader();
      assert.equal((await streamReader.read()).done, false);

      // Independently exercise the current broker contract with the native
      // registry. This fixture does not sign the plugin's owner into Auriga.
      const registered = Promise.withResolvers();
      const ownerProbe = await ctx.plugin({
        name: 'injection-team-owner',
        inject: ['tools', 'sessions', 'sessionController'],
        async apply(scoped) {
          // Cordis resolves injected services dynamically. Pass them explicitly
          // so the fixture's default in-memory registry is never substituted.
          const team = await teamRuntimePeer(t, {
            ctx: {
              tools: scoped.tools,
              sessions: scoped.sessions,
              sessionController: scoped.sessionController,
              logger: scoped.logger,
            },
          });
          scoped.effect(() => () => team.runtime.close());
          registered.resolve(team);
        },
      });
      const team = await registered.promise;
      const deadline = Date.now() + 5000;
      while (names.some((name) => !ctx.tools.get(name))) {
        assert.ok(Date.now() < deadline, 'injected Team tools did not appear');
        await delay(10);
      }
      assert.ok(
        team.connection.calls.some(
          (msg) => msg.call?.operation === 'team_initialize',
        ),
      );
      assert.ok(
        team.connection.calls.some(
          (msg) => msg.call?.operation === 'team_list_tools',
        ),
      );
      for (const name of names)
        assert.equal(typeof ctx.tools.get(name).execute, 'function');

      await provider.dispose();
      provider = undefined;
      await status(nativeCookie, 503);
      for (const name of names) assert.equal(ctx.tools.get(name), undefined);
      await ownerProbe.dispose();
      assert.equal(
        aborted,
        false,
        'losing platform providers revoked a native DSH stream',
      );
      streamController.enqueue(new TextEncoder().encode('still-open'));
      assert.equal(
        Buffer.from((await streamReader.read()).value).toString(),
        'still-open',
      );
      client.abort();
      await Promise.race([
        streamAborted.promise,
        delay(2000, undefined, { ref: false }).then(() => {
          assert.fail(
            'native stream request did not abort after client disconnect',
          );
        }),
      ]);
      assert.equal(aborted, true);
      provider = await ctx.plugin(ControllerCapabilities);
      const restored = await status(nativeCookie, 200);
      const after = await restored.json();
      assert.equal(after.loggedIn, false);
      assert.equal(after.migrationRequired, false);
      assert.notEqual(after.csrf, state.csrf);
      const stale = await fetch(base + '/auriga/shell/command', {
        method: 'POST',
        headers: {
          cookie: nativeCookie,
          origin: base,
          'content-type': 'application/json',
          'X-Auriga-CSRF': state.csrf,
        },
        body: '{"action":"logout"}',
      });
      assert.equal(stale.status, 403);
      for (const name of names)
        assert.equal(
          ctx.tools.get(name),
          undefined,
          'restoring providers must not auto-register Team tools before sign-in',
        );
      await plugin.dispose();
      plugin = undefined;
      await provider.dispose();
      provider = undefined;
      const standalone = await ctx.plugin(Plugin);
      const standaloneIndex = await fetch(base + '/', {
        headers: { cookie: nativeCookie },
        redirect: 'manual',
      });
      assert.equal(standaloneIndex.status, 200);
      assert.equal(await standaloneIndex.text(), 'native app');
      await standalone.dispose();
      console.log(
        'DSH030_CONDITIONAL_OWNER_PASS: local owner, migration, native registry with broker fixture and provider restart',
      );
    } finally {
      await streamReader?.cancel().catch(() => {});
      await plugin?.dispose();
      await provider?.dispose();
      await ctx?.fiber.dispose();
      await new Promise((resolve) => remote.close(resolve));
      console.log('INJECTION_PROFILE_EVIDENCE_RETAINED', home);
    }
  },
);
