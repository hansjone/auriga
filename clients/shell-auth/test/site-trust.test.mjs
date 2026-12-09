import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:https';
import { createServer as createHttpServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL, URLSearchParams } from 'node:url';
import { desktopUpdater } from '../../installer/runtime/desktop-control.mjs';
import { createDesktopSiteFetch } from '../../installer/runtime/desktop-site-fetch.mjs';
import {
  BUILTIN_DEFAULT_PROXY_CONFIG,
  createControlledFetch,
} from '../../installer/runtime/network-proxy.mjs';
import {
  siteTrustPath,
  loadSiteTrust,
} from '../../installer/runtime/platform-site-trust.mjs';
import { buildBroker } from '../build.mjs';
import { command, OWNER } from './fixtures.mjs';

function certificates(dir, name, san) {
  let program = 'openssl';
  if (process.platform === 'win32') {
    const git = spawnSync('git', ['--exec-path'], { encoding: 'utf8' });
    assert.equal(git.status, 0);
    program = resolve(git.stdout.trim(), '../../../usr/bin/openssl.exe');
  }
  const run = (...args) => {
    const result = spawnSync(program, args, { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  };
  const root = name + '-root.pem';
  const leaf = name + '-leaf.pem';
  const leafKey = name + '-leaf.key';
  run(
    'req',
    '-new',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=' + name + '-root',
    '-addext',
    'basicConstraints=critical,CA:TRUE',
    '-keyout',
    name + '-root.key',
    '-out',
    root,
  );
  run(
    'req',
    '-new',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-subj',
    '/CN=test-site',
    '-keyout',
    leafKey,
    '-out',
    name + '.csr',
  );
  writeFileSync(join(dir, name + '.ext'), 'subjectAltName=' + san + '\n');
  run(
    'x509',
    '-req',
    '-in',
    name + '.csr',
    '-CA',
    root,
    '-CAkey',
    name + '-root.key',
    '-CAcreateserial',
    '-days',
    '1',
    '-extfile',
    name + '.ext',
    '-out',
    leaf,
  );
  return {
    caFile: join(dir, root),
    key: readFileSync(join(dir, leafKey)),
    cert: readFileSync(join(dir, leaf)),
  };
}

async function listen(t, server, protocol = 'https:') {
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((done) => server.close(done));
  });
  return protocol + '//127.0.0.1:' + server.address().port;
}

test(
  'installed broker logs in over scoped private TLS and keeps the platform URL out of the system browser',
  { timeout: 45_000 },
  async (t) => {
    const base = mkdtempSync(join(tmpdir(), 'auriga-site-trust-'));
    t.after(() =>
      rmSync(base, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      }),
    );
    const root = join(base, 'install');
    const dir = join(root, 'versions', 'candidate');
    const dataHome = join(base, 'data');
    mkdirSync(root);
    const runtime = join(dir, 'auriga/runtime');
    cpSync(new URL('../../installer/runtime/', import.meta.url), runtime, {
      recursive: true,
    });
    const shell = join(dir, 'auriga/shell-auth');
    buildBroker(shell, { skipWindowsHelper: process.platform === 'linux' });
    const release = generateKeyPairSync('ed25519');
    const privateKey = join(base, 'release.key');
    writeFileSync(
      privateKey,
      release.privateKey.export({ type: 'pkcs8', format: 'pem' }),
      { mode: 0o600 },
    );
    writeFileSync(
      join(runtime, 'release-public-key.txt'),
      release.publicKey.export({ type: 'spki', format: 'pem' }),
    );
    const version = '2.0.0';
    writeFileSync(
      join(dir, 'manifest.json'),
      JSON.stringify({ bundleVersion: version }),
    );
    const certificatesA = certificates(base, 'first', 'IP:127.0.0.1');
    const certificatesB = certificates(base, 'next', 'IP:127.0.0.1');
    const badName = certificates(base, 'bad', 'DNS:example.invalid');
    const iam = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = {
      ...iam.publicKey.export({ format: 'jwk' }),
      kid: 'test-issuer',
    };
    const [
      accountId,
      tenantId,
      memberId,
      deviceId,
      providerId,
      tx,
      deviceCode,
    ] = Array.from({ length: 7 }, () => randomUUID());
    const iat = Math.floor(Date.now() / 1000);
    const expiresAt = new Date((iat + 600) * 1000).toISOString();
    let origin, challenge, accessToken;
    const seen = [];
    const server = createServer(certificatesA, async (req, res) => {
      seen.push(req.url);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString();
      const send = (value) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(value));
      };
      if (req.url === '/api/iam/v1/login/providers') {
        send({
          items: [
            {
              id: providerId,
              connectorType: 'team-account',
              displayName: { en: 'Team' },
            },
          ],
        });
      } else if (req.url === '/api/iam/v1/login/transactions') {
        assert.equal(req.headers.origin, origin);
        const { nativeConnect } = JSON.parse(body);
        assert.equal(nativeConnect.clientId, 'auriga-dsh-native');
        assert.equal(nativeConnect.codeChallengeMethod, 'S256');
        challenge = nativeConnect.codeChallenge;
        res.setHeader(
          'Set-Cookie',
          '__Host-auriga_portal_login_tx=bound; Secure; HttpOnly; Path=/',
        );
        send({
          id: tx,
          status: 'pending',
          step: {
            type: 'form',
            formId: 'password',
            fields: [{ name: 'password', kind: 'password' }],
          },
          nativeDevice: { deviceCode, expiresAt },
        });
      } else if (
        req.url ===
        '/api/iam/v1/login/transactions/' + tx + '/advance'
      ) {
        assert.equal(req.headers.cookie, '__Host-auriga_portal_login_tx=bound');
        assert.equal(JSON.parse(body).values.password, 'test-password');
        send({
          id: tx,
          status: 'completed',
          step: { type: 'complete', redirectTo: '/' },
        });
      } else if (req.url === '/oauth2/token') {
        const input = new URLSearchParams(body);
        assert.equal(input.get('device_code'), deviceCode);
        assert.equal(
          createHash('sha256')
            .update(input.get('code_verifier'))
            .digest('base64url'),
          challenge,
        );
        send({
          access_token: accessToken,
          refresh_token: randomUUID(),
          token_type: 'Bearer',
          scope: 'auriga.connect',
        });
      } else if (req.url === '/oauth2/jwks') {
        send({ keys: [jwk] });
      } else if (req.url === '/api/iam/v1/me/device-session') {
        assert.equal(req.headers.authorization, 'Bearer ' + accessToken);
        send({
          accountId,
          tenantId,
          memberId,
          deviceId,
          providerId,
          clientId: 'auriga-dsh-native',
          authorizationMode: 'native_tx',
          expiresAt,
        });
      } else if (req.url === '/ai/v1/chat/completions') {
        assert.equal(req.headers['proxy-authorization'], undefined);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n');
        res.end('data: [DONE]\n\n');
      } else if (req.url === '/redirect') {
        res.writeHead(302, {
          Location: new URL('/ai/v1/chat/completions', origin).href,
        });
        res.end();
      } else {
        res.writeHead(404).end();
      }
    });
    origin = await listen(t, server);
    writeFileSync(
      join(root, 'desktop-origin.json'),
      JSON.stringify({ origin }),
    );
    const body = [
      { alg: 'ES256', kid: jwk.kid },
      {
        iss: origin,
        sub: accountId,
        tid: tenantId,
        did: deviceId,
        aud: 'auriga',
        ptyp: 'device',
        ctx: 'device',
        scope: 'auriga.connect',
        iat,
        exp: iat + 600,
      },
    ]
      .map((item) => Buffer.from(JSON.stringify(item)).toString('base64url'))
      .join('.');
    accessToken =
      body +
      '.' +
      sign('sha256', Buffer.from(body), {
        key: iam.privateKey,
        dsaEncoding: 'ieee-p1363',
      }).toString('base64url');
    const siteFile = siteTrustPath(dir);
    const signer = fileURLToPath(
      new URL(
        '../../installer/scripts/sign-platform-site-trust.mjs',
        import.meta.url,
      ),
    );
    const signTrust = (...roots) => {
      rmSync(siteFile, { force: true });
      const result = spawnSync(
        process.execPath,
        [signer, origin, version, siteFile, ...roots],
        {
          encoding: 'utf8',
          env: { ...process.env, AURIGA_DESKTOP_SIGNING_KEY_FILE: privateKey },
        },
      );
      assert.equal(result.status, 0, result.stderr);
      return loadSiteTrust(dir);
    };
    await assert.rejects(globalThis.fetch(origin));
    const noProxy = () => BUILTIN_DEFAULT_PROXY_CONFIG;
    const initial = signTrust(certificatesA.caFile);
    const overlap = signTrust(
      certificatesA.caFile,
      certificatesB.caFile,
      badName.caFile,
    );
    const installed = await import(
      pathToFileURL(join(shell, 'desktop.mjs')).href
    );
    const opened = [];
    const desktop = await installed.startDesktopAuth({
      root,
      dataHome,
      openBrowser: async (url) => opened.push(new URL(url)),
    });
    try {
      const run = (action, input) =>
        desktop.broker.command(
          {
            ...command(desktop.broker, action),
            ...(input ? { input } : {}),
          },
          OWNER,
        );
      await assert.rejects(run('open_login'), { code: 'common.forbidden' });
      await desktop.openLoginFallback();
      assert.equal(opened.length, 1);
      assert.equal(opened[0].hostname, '127.0.0.1');
      assert.equal(opened[0].protocol, 'http:');
      assert.equal(opened[0].searchParams.get('login'), 'desktop');
      const page = await globalThis.fetch(opened[0]);
      assert.equal(page.status, 200);
      assert.match(await page.text(), /<script src="\/page\.js"><\/script>/);
      await run('inline_login');
      assert.equal(
        desktop.broker.snapshot(OWNER).inlineLogin.step.formId,
        'password',
      );
      await run('inline_advance', {
        operation: 'submit',
        formId: 'password',
        values: { password: 'test-password' },
      });
      assert.equal(desktop.snapshot().state, 'authenticated');
      assert.equal(desktop.snapshot().identity.memberId, memberId);
      assert.deepEqual(seen, [
        '/api/iam/v1/login/providers',
        '/api/iam/v1/login/transactions',
        '/api/iam/v1/login/transactions/' + tx + '/advance',
        '/oauth2/token',
        '/oauth2/jwks',
        '/api/iam/v1/me/device-session',
      ]);
    } finally {
      await desktop.close();
    }
    writeFileSync(
      join(root, 'install.json'),
      JSON.stringify({ current: 'candidate', previous: null, dataHome }),
    );
    const checked = await desktopUpdater(root).check();
    assert.equal(checked.available, null);
    assert.match(seen.at(-1), /^\/api\/resource\/v1\/desktop\/latest\?/);
    const other = await listen(
      t,
      createServer(certificatesA, (_req, res) => res.end()),
    );
    const scoped = createControlledFetch(noProxy, {}, overlap);
    await assert.rejects(scoped(other), {
      code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    });
    const undici = createRequire(
      new URL('../../dsh-plugin/package.json', import.meta.url),
    )('undici');
    const nativeFetch = createDesktopSiteFetch({
      trust: overlap,
      getProxyConfig: noProxy,
      undici,
    });
    const response = await nativeFetch(
      new globalThis.Request(origin + '/ai/v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({ stream: true }),
      }),
    );
    assert.match(response.headers.get('content-type'), /^text\/event-stream/);
    assert.match(await response.text(), /data: \[DONE\]/);
    await assert.rejects(nativeFetch(other));
    await assert.rejects(nativeFetch(origin + '/redirect'));
    server.setSecureContext(certificatesB);
    await assert.rejects(createControlledFetch(noProxy, {}, initial)(origin), {
      code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    });
    const rotated = await scoped(origin);
    assert.equal(rotated.status, 404);
    await rotated.body.cancel();
    server.setSecureContext(badName);
    await assert.rejects(createControlledFetch(noProxy, {}, overlap)(origin), {
      code: 'ERR_TLS_CERT_ALTNAME_INVALID',
    });
    const proxy = createHttpServer();
    const proxySockets = new Set();
    t.after(() => {
      for (const socket of proxySockets) socket.destroy();
    });
    const proxyAddress = await listen(t, proxy, 'http:');
    const proxyUrl = new URL(proxyAddress);
    proxyUrl.username = 'fixture-user';
    const target = new URL(origin);
    target.hostname = 'example.invalid';
    const basic = 'Basic ' + Buffer.from('fixture-user:').toString('base64');
    proxy.on('connect', (req, socket, head) => {
      if (
        req.url !== target.host ||
        req.headers['proxy-authorization'] !== basic
      ) {
        socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
        return;
      }
      proxySockets.add(socket);
      const upstream = connect(server.address().port, '127.0.0.1', () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        socket.pipe(upstream).pipe(socket);
      });
      upstream.on('error', () => socket.destroy());
      socket.on('close', () => {
        proxySockets.delete(socket);
        upstream.destroy();
      });
    });
    const proxiedFetch = createDesktopSiteFetch({
      trust: { origin: target.origin, ca: overlap.ca },
      getProxyConfig: () => ({
        ...BUILTIN_DEFAULT_PROXY_CONFIG,
        mode: 'proxy',
        globalProxy: proxyUrl.href,
      }),
      undici,
    });
    const proxied = await proxiedFetch(
      new URL('/ai/v1/chat/completions', target),
    );
    assert.equal(proxied.status, 200);
    assert.match(await proxied.text(), /data: \[DONE\]/);
    const tampered = JSON.parse(readFileSync(siteFile, 'utf8'));
    tampered.origin = other;
    writeFileSync(siteFile, JSON.stringify(tampered));
    assert.throws(
      () => loadSiteTrust(dir),
      /invalid Desktop site trust signature/,
    );
  },
);
