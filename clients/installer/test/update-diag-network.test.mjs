import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import {
  createUpdater,
  describeUpdateError,
  downloadPackage,
  formatErrorChain,
  idleRequest,
  sanitizeDiagnosticText,
  supportsSystemCa,
  updateLogPath,
} from '../runtime/update.mjs';
import {
  parseWindowsProxyOverride,
  parseWindowsProxyServer,
  readSystemProxy,
  resolveProxy,
  validateProxyConfig,
} from '../runtime/network-proxy.mjs';
import { install } from '../runtime/core.mjs';
import { buildPayload, tempBase } from './helpers.mjs';

const keys = generateKeyPairSync('ed25519');

test('sanitizeDiagnosticText & formatErrorChain preserve full cause chain while redacting credentials', () => {
  const leaf = Object.assign(
    new Error(
      'unable to verify leaf certificate for https://alice:s3cr3t@proxy.corp.local:8443?token=abc123',
    ),
    { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' },
  );
  const top = Object.assign(
    new Error('fetch failed Authorization: Bearer tok-sample-hdr.sample.sig'),
    {
      code: 'desktop.update_http_error',
      httpStatus: 502,
      cause: leaf,
      stderr: 'password=my-pass-123 tar: cannot open archive',
    },
  );

  const formatted = formatErrorChain(top);
  assert.match(formatted, /desktop\.update_http_error/);
  assert.match(formatted, /HTTP 502/);
  assert.match(formatted, /UNABLE_TO_VERIFY_LEAF_SIGNATURE/);
  assert.match(formatted, /https:\/\/alice:\*\*\*@proxy\.corp\.local:8443/);
  assert.match(formatted, /tar: cannot open archive/);
  assert.doesNotMatch(formatted, /s3cr3t|abc123|tok-sample-hdr|my-pass-123/);

  const described = describeUpdateError(top);
  assert.equal(described.httpStatus, 502);
  assert.equal(described.causeCode, 'UNABLE_TO_VERIFY_LEAF_SIGNATURE');
  assert.match(described.causeMessage, /unable to verify leaf certificate/);
  assert.match(described.detail, /tar: cannot open archive/);
  assert.doesNotMatch(
    JSON.stringify(described),
    /s3cr3t|abc123|tok-sample-hdr|my-pass-123/,
  );

  const longText = sanitizeDiagnosticText('x'.repeat(1000), 64);
  assert.equal(longText.length, 64);
  assert.ok(longText.endsWith('...'));

  // Regression: JSON/quoted secret fields & non-HTTP scheme URL credentials
  const jsonAndScheme = sanitizeDiagnosticText(
    'proxy socks5://bob:socks-secret@192.0.2.1:1080 body={"access_token": "tok-json-sample", "password": "p 1"} token="quoted-tok" api_key=\'single-key\'',
    512,
  );
  assert.match(jsonAndScheme, /socks5:\/\/bob:\*\*\*@192\.0\.2\.1:1080/);
  assert.doesNotMatch(
    jsonAndScheme,
    /socks-secret|tok-json-sample|p 1|quoted-tok|single-key/,
  );
});

test('supportsSystemCa detects Node 24+ and rejects older majors', () => {
  assert.equal(supportsSystemCa('24.0.0'), true);
  assert.equal(supportsSystemCa('25.1.2'), true);
  if (!process.allowedNodeEnvironmentFlags?.has('--use-system-ca')) {
    assert.equal(supportsSystemCa('22.19.0'), false);
    assert.equal(supportsSystemCa('20.18.0'), false);
  }
});

test('updateLogPath prefers dataHome/auriga/logs and falls back to root when state is missing', (t) => {
  const base = tempBase(t);
  const uninitializedRoot = join(base, 'empty');
  mkdirSync(uninitializedRoot, { recursive: true });
  assert.equal(
    updateLogPath(uninitializedRoot),
    join(uninitializedRoot, 'desktop-update.log'),
  );

  const root = join(base, 'install');
  const dataHome = join(base, 'data');
  const pkg = buildPayload(base, { name: 'pkg-1', pluginVersion: '1.0.0' });
  install({
    root,
    dataHome,
    payload: pkg.dir,
    platformOrigin: 'https://example.com',
    smoke: () => {},
  });
  assert.equal(
    updateLogPath(root),
    join(dataHome, 'auriga', 'logs', 'desktop-update.log'),
  );
});

test('check(), background start(), and downloadPackage() record httpStatus and cause diagnostics', async (t) => {
  const base = tempBase(t);
  const root = join(base, 'install');
  const dataHome = join(base, 'data');
  const pkg = buildPayload(base, { name: 'pkg-1', pluginVersion: '1.0.0' });
  install({
    root,
    dataHome,
    payload: pkg.dir,
    platformOrigin: 'https://example.com',
    smoke: () => {},
  });

  // 1. HTTP 502 on check() throws httpStatus + desktop.update_http_error and logs to dataHome
  const updater502 = createUpdater({
    root,
    origin: 'https://example.com',
    publicKey: keys.publicKey,
    request: async () => new Response('bad gateway', { status: 502 }),
  });
  await assert.rejects(
    () => updater502.check(),
    (err) => {
      assert.equal(err.code, 'desktop.update_http_error');
      assert.equal(err.httpStatus, 502);
      assert.match(err.message, /HTTP 502/);
      return true;
    },
  );

  // 2. Background start() failure logs causeCode/causeMessage instead of silent catch {}
  const updaterBgFail = createUpdater({
    root,
    origin: 'https://example.com',
    publicKey: keys.publicKey,
    schedule: () => ({ unref() {} }),
    unschedule: () => {},
    request: async () => {
      throw Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('self-signed certificate in chain'), {
          code: 'SELF_SIGNED_CERT_IN_CHAIN',
        }),
      });
    },
  });
  const stop = updaterBgFail.start();
  await new Promise((r) => setTimeout(r, 30));
  stop();

  const logFile = updateLogPath(root);
  assert.equal(existsSync(logFile), true);
  const lines = readFileSync(logFile, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.ok(
    lines.some(
      (e) =>
        e.phase === 'check-failed' &&
        e.code === 'desktop.update_http_error' &&
        e.httpStatus === 502,
    ),
    'expected HTTP 502 check-failed entry in desktop-update.log',
  );
  assert.ok(
    lines.some(
      (e) =>
        e.phase === 'background-check-failed' &&
        e.causeCode === 'SELF_SIGNED_CERT_IN_CHAIN' &&
        /self-signed certificate/.test(e.causeMessage ?? ''),
    ),
    'expected background-check-failed entry with cause diagnostics',
  );

  // 3. downloadPackage() attaches httpStatus and code on non-2xx
  const outFile = join(base, 'pkg.bin');
  await assert.rejects(
    () =>
      downloadPackage(
        async () => new Response('forbidden', { status: 403 }),
        'https://example.com/api/resource/v1/desktop/packages/1',
        outFile,
        10,
      ),
    (err) => {
      assert.equal(err.code, 'desktop.update_http_error');
      assert.equal(err.httpStatus, 403);
      return true;
    },
  );
});

test('idleRequest allows controlled HTTPS/same-origin redirects up to 5 hops and rejects downgrade or excess hops', async () => {
  // 1. Cross-origin HTTPS redirect strips Authorization and succeeds
  const seen = [];
  const req = idleRequest('https://platform.example.com', {
    fetcher: async (url, init) => {
      seen.push({ url, headers: init.headers, redirect: init.redirect });
      if (
        url ===
        'https://platform.example.com/api/resource/v1/desktop/packages/1'
      ) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://cdn.example.net/files/pkg.exe' },
        });
      }
      return new Response('payload-ok', { status: 200 });
    },
  });
  const res = await req(
    'https://platform.example.com/api/resource/v1/desktop/packages/1',
    { headers: { Authorization: 'Bearer should-not-leak' } },
  );
  assert.equal(res.status, 200);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].redirect, 'manual');
  assert.equal(seen[1].url, 'https://cdn.example.net/files/pkg.exe');
  assert.equal(seen[1].headers.Authorization, undefined);
  await res.cancel();

  // 2. Reject HTTPS -> HTTP downgrade
  const reqDowngrade = idleRequest('https://platform.example.com', {
    fetcher: async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'http://cdn.example.net/files/pkg.exe' },
      }),
  });
  await assert.rejects(() => reqDowngrade('https://platform.example.com/pkg'), {
    code: 'desktop.update_redirect_insecure',
  });

  // 3. Reject HTTP cross-origin HTTP redirect
  const reqHttpCross = idleRequest('http://192.0.2.5:8080', {
    fetcher: async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'http://192.0.2.6:8080/pkg' },
      }),
  });
  await assert.rejects(() => reqHttpCross('http://192.0.2.5:8080/pkg'), {
    code: 'desktop.update_redirect_insecure',
  });

  // 4. Reject > 5 redirects
  let hop = 0;
  const reqLoop = idleRequest('https://platform.example.com', {
    fetcher: async () =>
      new Response(null, {
        status: 302,
        headers: { location: `https://platform.example.com/hop/${++hop}` },
      }),
  });
  await assert.rejects(() => reqLoop('https://platform.example.com/hop/0'), {
    code: 'desktop.update_redirect_limit',
  });
  assert.equal(hop, 6);
});

test('network-proxy parses Windows registry settings, falls back to env, and resolves system mode cleanly', () => {
  assert.deepEqual(parseWindowsProxyServer('proxy.corp.local:8080'), {
    httpProxy: 'http://proxy.corp.local:8080',
    httpsProxy: 'http://proxy.corp.local:8080',
    globalProxy: 'http://proxy.corp.local:8080',
  });
  assert.deepEqual(
    parseWindowsProxyServer(
      'http=http-proxy.corp:8080;https=https-proxy.corp:8443;ftp=ftp:21',
    ),
    {
      httpProxy: 'http://http-proxy.corp:8080',
      httpsProxy: 'http://https-proxy.corp:8443',
      globalProxy: 'http://https-proxy.corp:8443',
    },
  );

  const override = parseWindowsProxyOverride(
    '*.corp.local;198.51.100.0/24;<local>;bad://ignored',
  );
  assert.equal(override.bypassLocal, true);
  assert.deepEqual(override.noProxy, ['*.corp.local', '198.51.100.0/24']);

  // Windows registry enabled
  const winSys = readSystemProxy({
    platform: 'win32',
    env: {},
    readRegistry: () => ({
      proxyEnable: true,
      proxyServer: 'http=203.0.113.1:8080;https=203.0.113.2:8443',
      proxyOverride: '*.internal.corp;<local>',
    }),
  });
  assert.equal(winSys.enabled, true);
  assert.equal(winSys.source, 'windows_registry');
  assert.equal(winSys.httpsProxy, 'http://203.0.113.2:8443');
  assert.equal(winSys.httpProxy, 'http://203.0.113.1:8080');
  assert.equal(winSys.bypassLocal, true);

  // Env fallback when registry disabled
  const envSys = readSystemProxy({
    platform: 'win32',
    env: {
      HTTPS_PROXY: 'http://env-proxy.corp:3128',
      NO_PROXY: '*.local.corp',
    },
    readRegistry: () => ({
      proxyEnable: false,
      proxyServer: '203.0.113.1:8080',
      proxyOverride: '',
    }),
  });
  assert.equal(envSys.enabled, true);
  assert.equal(envSys.source, 'env');
  assert.equal(envSys.httpsProxy, 'http://env-proxy.corp:3128');

  // validateProxyConfig accepts mode: 'system'
  const cfg = validateProxyConfig({
    schemaVersion: 1,
    mode: 'system',
    globalProxy: '',
    noProxy: ['direct.example.com'],
    rules: [
      {
        id: 'override-rule',
        enabled: true,
        pattern: 'special.internal.corp',
        action: 'proxy',
        proxy: 'http://custom.proxy:9090',
      },
    ],
  });
  assert.equal(cfg.mode, 'system');

  // Loopback always direct
  assert.equal(
    resolveProxy('127.0.0.1', 8080, cfg, { systemProxy: winSys }).action,
    'direct',
  );
  // Explicit user rule beats system noProxy
  assert.deepEqual(
    resolveProxy('special.internal.corp', 443, cfg, { systemProxy: winSys }),
    {
      action: 'proxy',
      proxy: 'http://custom.proxy:9090',
      matchedBy: 'rule:special.internal.corp',
      ruleId: 'override-rule',
    },
  );
  // System ProxyOverride matches -> direct
  assert.equal(
    resolveProxy('git.internal.corp', 443, cfg, { systemProxy: winSys }).action,
    'direct',
  );
  // <local> single-label intranet host -> direct
  assert.equal(
    resolveProxy('intranet', 443, cfg, { systemProxy: winSys }).matchedBy,
    'system_bypass_local',
  );
  // HTTPS vs HTTP protocol selection
  assert.equal(
    resolveProxy('github.com', 443, cfg, {
      protocol: 'https:',
      systemProxy: winSys,
    }).proxy,
    'http://203.0.113.2:8443',
  );
  assert.equal(
    resolveProxy('github.com', 80, cfg, {
      protocol: 'http:',
      systemProxy: winSys,
    }).proxy,
    'http://203.0.113.1:8080',
  );
});
