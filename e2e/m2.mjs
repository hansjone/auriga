#!/usr/bin/env node
// Platform E2E uses a newly installed, private CI site. Clients are deployed
// separately with the same offline CLI as a production cloud installation.
import { existsSync, readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { setTimeout as sleep } from 'node:timers/promises';
import { CookieJar, jarForHost } from './lib/cookie-jar.mjs';
import {
  assertRevokeSuccess,
  safeSummary,
  assertRevocationClose,
} from './lib/assert.mjs';
import { openWebSocket } from './lib/ws-client.mjs';
import { verifyStaticWeb } from './lib/static-web.mjs';
const ACCESS_FILE = process.env.ACCESS_FILE || 'deploy/compose/var/access.json';
const access = JSON.parse(readFileSync(ACCESS_FILE, 'utf8'));
if (access.mode !== 'domain' || access.instances.mode !== 'subdomain')
  throw new Error(
    'M2 virtual-Host client requires the domain bootstrap fixture',
  );
const origin = (value) =>
  new URL(`${value.scheme}://${value.host}:${value.port}`);
const PORTAL_HOST = origin(access.portalOrigin).host;
const ADMIN_HOST = origin(access.adminOrigin).host;
const instanceAuthority = (id) =>
  origin({
    ...access.instances,
    host: `${id}.${access.instances.parentDomain}`,
  }).host;
const EDGE =
  process.env.EDGE_BASE || `http://127.0.0.1:${access.portalOrigin.port}`;
const ADMIN_EDGE =
  process.env.ADMIN_EDGE_BASE || `http://127.0.0.1:${access.adminOrigin.port}`;
const ENROLLMENT =
  process.env.ENROLLMENT_FILE ||
  'deploy/compose/var/enrollment/emergency-enrollment.json';
if (
  process.argv.length !== 3 ||
  !['--empty', '--agents'].includes(process.argv[2])
)
  throw new Error('Select a fresh CI site with --empty or --agents');
const WS_PATH = '/ws';
const evidence = {
  entryTest: 'domain synthetic HTTP client (virtual Host), not an IP browser',
  status: 'failed',
  checks: [],
};

/** @type {{ admin: CookieJar, portal: CookieJar, instance: CookieJar }} */
const jars = {
  admin: new CookieJar(),
  portal: new CookieJar(),
  instance: new CookieJar(),
};
const hosts = { admin: ADMIN_HOST, portal: PORTAL_HOST };

/** @type {Array<{ close: () => void }>} */
const openSockets = [];

function step(name) {
  evidence.currentStep = name;
  console.log(`\n==> STEP: ${name}`);
}

function fail(stepName, detail, extra) {
  evidence.failedStep = stepName;
  console.error(`FAIL at ${stepName}: ${safeSummary(detail)}`);
  if (extra !== undefined) console.error(safeSummary(extra));
  process.exitCode = 1;
  throw new Error(`FAIL at ${stepName}`);
}

function edgeUrl() {
  return new URL(EDGE);
}

/**
 * HTTP via node:http so Host can be virtual (admin/portal/instance).
 * Each request uses the audience jar for that Host only.
 */
async function req(path, opts = {}) {
  const host = opts.host || PORTAL_HOST;
  const base = new URL(opts.base || (host === ADMIN_HOST ? ADMIN_EDGE : EDGE));
  const u = new URL(path, base);
  const jar = opts.jar || jarForHost(host, hosts, jars);
  /** @type {Record<string, string>} */
  const headers = {
    host,
    ...(opts.headers || {}),
  };
  const method = opts.method || 'GET';
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method))
    headers.origin ??= `${u.protocol}//${host}`;
  const cookie = jar.cookieHeader({
    host,
    path: u.pathname,
    secure: u.protocol === 'https:',
  });
  if (cookie) headers.cookie = cookie;
  const bodyStr =
    opts.json !== undefined
      ? JSON.stringify(opts.json)
      : opts.body !== undefined
        ? String(opts.body)
        : null;
  if (opts.json)
    headers['content-type'] = opts.contentType || 'application/json';
  if (bodyStr !== null)
    headers['content-length'] = String(Buffer.byteLength(bodyStr));

  if (opts.csrf) {
    const csrfHdr = jar.cookieHeader({
      host,
      path: u.pathname,
      secure: u.protocol === 'https:',
    });
    const csrf =
      pickCookie(csrfHdr, 'auriga_csrf') ||
      pickCookie(csrfHdr, '__Host-auriga_csrf');
    if (csrf) headers['X-Auriga-CSRF'] = csrf;
  }

  const lib = u.protocol === 'https:' ? https : http;
  const {
    status,
    headers: rawHeaders,
    text,
  } = await new Promise((resolve, reject) => {
    const r = lib.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        method,
        headers,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    r.on('error', reject);
    r.setTimeout(opts.timeoutMs ?? 15_000, () =>
      r.destroy(new Error('e2e HTTP timeout')),
    );
    if (bodyStr !== null) r.write(bodyStr);
    r.end();
  });

  jar.storeFromResponse(rawHeaders['set-cookie'], {
    host,
    path: u.pathname,
    secure: u.protocol === 'https:',
  });

  let body = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* keep text */
  }
  const headerGet = (name) => {
    const v = rawHeaders[String(name).toLowerCase()];
    return Array.isArray(v) ? v[0] : v || null;
  };
  return {
    res: { status, headers: { get: headerGet } },
    body,
    text,
    status,
  };
}

function pickCookie(header, name) {
  if (!header) return null;
  for (const part of header.split('; ')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return null;
}

/** Last emergency TOTP time-step consumed (replay rejected via lastCounter). */
let lastTotpStep =
  process.argv[2] === '--agents' ? Math.floor(Date.now() / 30000) : -1;

function totpAt(secretB32, step, stepSec = 30) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of String(secretB32).replace(/=+$/, '').toUpperCase()) {
    const v = alphabet.indexOf(c);
    if (v < 0) continue;
    bits += v.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  const key = Buffer.from(bytes);
  const counter = Buffer.alloc(8);
  counter.writeUInt32BE(step >>> 0, 4);
  const hmac = createHmac('sha1', key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

async function nextTotp(secretB32, stepSec = 30) {
  let step = Math.floor(Date.now() / 1000 / stepSec);
  if (step <= lastTotpStep) {
    const waitMs = Math.ceil(
      (stepSec - ((Date.now() / 1000) % stepSec) + 0.25) * 1000,
    );
    console.log(`waiting ${waitMs}ms for fresh TOTP step`);
    await sleep(waitMs);
    step = Math.floor(Date.now() / 1000 / stepSec);
  }
  lastTotpStep = step;
  return totpAt(secretB32, step, stepSec);
}

function sessionCookieName(host) {
  return host === ADMIN_HOST ? 'auriga_admin_session' : 'auriga_session';
}

/**
 * @param {string} host
 * @param {CookieJar} [jar]
 */
async function loginEmergency(host, jar) {
  step(`login emergency (${host})`);
  const useJar = jar || jarForHost(host, hosts, jars);
  const sessionName = sessionCookieName(host);
  if (useJar.wouldSend(sessionName, { host, path: '/' })) {
    const me = await req('/api/iam/v1/me', { host, jar: useJar });
    if (me.status === 200) {
      console.log('reuse session for', host);
      return;
    }
    console.log('session expired (status', me.status + '); logging in again');
    useJar.deleteByName(sessionName);
    useJar.deleteByName('__Host-' + sessionName);
  }
  if (!existsSync(ENROLLMENT)) fail('login', `missing ${ENROLLMENT}`);
  const enr = JSON.parse(readFileSync(ENROLLMENT, 'utf8'));
  const providerId = enr.providerId;
  const username = enr.username;
  const password = enr.password;
  const totpSecret = enr.totpSecret;
  if (!providerId || !username || !password || !totpSecret) {
    fail('login', 'enrollment incomplete', Object.keys(enr));
  }

  useJar.deleteByName(sessionName);
  useJar.deleteByName('__Host-' + sessionName);
  const txCookie =
    host === ADMIN_HOST ? 'auriga_admin_login_tx' : 'auriga_portal_login_tx';
  useJar.deleteByName(txCookie);
  useJar.deleteByName('__Host-' + txCookie);
  useJar.deleteByName('auriga_csrf');
  useJar.deleteByName('__Host-auriga_csrf');

  const start = await req('/api/iam/v1/login/transactions', {
    host,
    jar: useJar,
    method: 'POST',
    json: { providerId, returnTo: '/' },
  });
  if (start.status !== 201 && start.status !== 200) {
    fail('login', `begin ${start.status}`, start.body);
  }
  const txId = start.body?.id;
  if (!txId) fail('login', 'no tx id', start.body);

  const otp = await nextTotp(totpSecret);
  const advance = await req(`/api/iam/v1/login/transactions/${txId}/advance`, {
    host,
    jar: useJar,
    method: 'POST',
    json: {
      type: 'form',
      formId: 'emergency',
      values: { username, password, otp },
    },
  });
  if (advance.status !== 200)
    fail('login', `advance ${advance.status}`, advance.body);
  if (advance.body?.status !== 'completed') {
    fail('login', `tx status ${advance.body.status}`, advance.body);
  }
  const names = useJar.names().filter((k) => k.includes('session'));
  if (!names.length) fail('login', 'no session cookie', useJar.names());
  const me = await req('/api/iam/v1/me', { host, jar: useJar });
  if (me.status !== 200) fail('login-me', `status ${me.status}`, me.body);
  console.log('login ok cookieNames=', names.join(','));
}

const adminPath = '/api/workspace/v1/admin/agents';
const memberPath = '/api/workspace/v1/me/agents';

function expectStatus(result, expected, label) {
  if (result.status !== expected)
    fail(label, 'expected ' + expected + ', got ' + result.status, {
      code: result.body?.code,
    });
  return result.body;
}

async function directory(host, jar, count) {
  const path = host === ADMIN_HOST ? adminPath : memberPath;
  const body = expectStatus(await req(path, { host, jar }), 200, 'directory');
  if (!Array.isArray(body?.items) || body.items.length !== count)
    fail('directory', 'unexpected number of agents for ' + host, {
      expected: count,
      actual: body?.items?.length,
    });
  return body.items;
}

function expectMode(result, mode) {
  // ADR 0026 (3A): exclusive (personal) portal access shares the resident main
  // worker (data-mode="maintenance") with admin maintenance.
  const expectedMode = mode === 'personal' ? 'maintenance' : mode;
  if (
    result.status !== 200 ||
    !result.text.includes('__DSH_BOOT__') ||
    !result.text.includes('data-mode="' + expectedMode + '"') ||
    (mode === 'shared' && !result.text.includes('data-network="paused"'))
  )
    fail(
      'agent page',
      mode + ' unavailable or wrong worker, HTTP ' + result.status,
    );
}

function assertInstanceUnauthorized(page) {
  if (
    page.status !== 401 ||
    page.body?.code !== 'common.unauthenticated' ||
    page.text.includes('__DSH_BOOT__')
  )
    throw new Error('expected unauthenticated client, got ' + page.status);
}

async function action(
  card,
  operation,
  payload,
  host = ADMIN_HOST,
  jar = jars.admin,
) {
  const base = host === ADMIN_HOST ? adminPath : memberPath;
  const result = await req(base + '/' + card.instanceId + '/' + operation, {
    host,
    jar,
    method: 'POST',
    csrf: true,
    json: { accessVersion: card.accessVersion, ...payload },
  });
  return expectStatus(result, 200, operation);
}

async function openAgent(card, source, sourceJar, jar, mode) {
  const opened = await action(card, 'open', {}, source, sourceJar);
  const target = new URL(opened.exchangeUrl);
  const route = target.hostname.split('.')[0];
  const host = instanceAuthority(route);
  if (
    !/^ffffa7[\da-f-]{30}$/.test(route) ||
    target.host !== host ||
    target.protocol !== edgeUrl().protocol ||
    target.pathname !== '/_auriga/cloud-ticket' ||
    target.username ||
    target.password ||
    target.search ||
    target.hash ||
    !opened.ticket
  )
    fail('ticket', 'invalid client exchange destination');
  const exchange = () =>
    req(target.pathname, {
      host,
      jar,
      headers: { origin: target.protocol + '//' + source },
      method: 'POST',
      json: { ticket: opened.ticket },
      timeoutMs: 45_000,
    });
  expectStatus(await exchange(), 204, 'exchange');
  expectMode(await req('/', { host, jar }), mode);
  const replay = expectStatus(await exchange(), 403, 'ticket replay');
  if (replay?.code !== 'common.forbidden')
    fail('ticket', 'unexpected rejection on second exchange');
  expectMode(await req('/', { host, jar }), mode);
  return { route, host, jar };
}

async function verifyDirectory() {
  await loginEmergency(ADMIN_HOST);
  await loginEmergency(PORTAL_HOST);
  const me = expectStatus(
    await req('/api/iam/v1/me', { host: PORTAL_HOST }),
    200,
    'portal profile',
  );
  const admin = expectStatus(
    await req('/api/iam/v1/me', { host: ADMIN_HOST }),
    200,
    'admin profile',
  );
  if (
    !me.account?.id ||
    me.session?.audience !== 'portal' ||
    me.account.id !== admin.account?.id ||
    admin.session?.audience !== 'admin'
  )
    fail(
      'audience',
      'expected one account with distinct admin and portal sessions',
    );
  await directory(PORTAL_HOST, jars.portal, 0);
  expectStatus(
    await req(adminPath, { host: PORTAL_HOST }),
    403,
    'portal is not an administrator',
  );
  expectStatus(
    await req(memberPath, { host: ADMIN_HOST }),
    403,
    'admin is not a portal session',
  );
  expectStatus(
    await req(memberPath, { host: PORTAL_HOST, jar: new CookieJar() }),
    401,
    'anonymous directory',
  );
  const empty = process.argv[2] === '--empty';
  const cards = await directory(ADMIN_HOST, jars.admin, empty ? 0 : 2);
  if (empty) return;

  step('independent deployment does not grant the deployer access');
  const personal = cards.find((card) => card.name === 'E2E personal');
  const shared = cards.find((card) => card.name === 'E2E shared');
  if (
    !personal ||
    !shared ||
    cards.some((card) => card.mode !== 'unpublished' || card.status !== 'ready')
  )
    fail('registration', 'expected two healthy, unpublished clients');
  const memberId = me.account.id;
  const management = await openAgent(
    shared,
    ADMIN_HOST,
    jars.admin,
    new CookieJar(),
    'maintenance',
  );
  await action(personal, 'access', { memberId });
  const [first] = await directory(PORTAL_HOST, jars.portal, 1);
  if (first.instanceId !== personal.instanceId || first.mode !== 'personal')
    fail('personal', 'assigned agent missing');

  step('enable sharing from a live maintenance session, then grant one member');
  const enabled = await action(shared, 'sharing', { action: 'enable' });
  await directory(PORTAL_HOST, jars.portal, 1);
  const granted = await action(
    { ...shared, accessVersion: enabled.accessVersion },
    'members',
    { action: 'add', memberId },
  );
  const allowed = await directory(PORTAL_HOST, jars.portal, 2);
  if (
    !allowed.some(
      (card) => card.mode === 'shared' && card.instanceId === shared.instanceId,
    ) ||
    allowed.some(
      (card) =>
        card.status !== 'ready' ||
        card.imageId ||
        card.memberId ||
        card.sharedMemberIds,
    )
  )
    fail('grant', 'missing ready agent or leaked administrative metadata');

  const { survivor, live } = await revokeDualSession(
    personal.instanceId,
    shared.instanceId,
  );
  expectMode(await req('/', management), 'maintenance');
  await action({ ...shared, accessVersion: granted.accessVersion }, 'members', {
    action: 'remove',
    memberId,
  });
  await directory(PORTAL_HOST, survivor, 1);
  const denied = await req('/', live);
  if (
    ![401, 403, 404].includes(denied.status) ||
    denied.text.includes('__DSH_BOOT__')
  )
    fail('withdraw', 'withdrawn shared entry still accessible');
  expectMode(await req('/', management), 'maintenance');
}

/** Send each actual audience session to the instance Host, bypassing jar routing. */
async function rejectAudienceCookies(instanceId, portalJar = jars.portal) {
  const host = instanceAuthority(instanceId);
  for (const [audience, source, sourceHost] of [
    ['portal', portalJar, PORTAL_HOST],
    ['admin', jars.admin, ADMIN_HOST],
  ]) {
    const sourceHeader = source.cookieHeader({
      host: sourceHost,
      path: '/',
      secure: edgeUrl().protocol === 'https:',
    });
    const name = sessionCookieName(sourceHost);
    const cookie = sourceHeader
      .split('; ')
      .filter(
        (part) =>
          part.startsWith(name + '=') ||
          part.startsWith('__Host-' + name + '='),
      )
      .join('; ');
    if (!cookie) fail('audience-probe', `no actual ${audience} session cookie`);
    const response = await req('/', {
      host,
      jar: new CookieJar(),
      headers: { Cookie: cookie },
    });
    try {
      assertInstanceUnauthorized(response);
    } catch (error) {
      fail('audience-probe', `${audience}: ${error.message}`);
    }
  }
  evidence.checks.push('actual-portal-and-admin-cookies-rejected-at-instance');
}

/** Dual sessions retain independent instance HTTP and WS access. */
async function revokeDualSession(personal, shared) {
  step('iam dual-session revoke (A HTTP+WS, B deletes A)');
  const portalA = jars.portal;
  const instanceA = new CookieJar();
  const portalB = new CookieJar();
  const instanceB = new CookieJar();
  // Use distinct agents: two live sessions must not compete for one member profile.
  await loginEmergency(PORTAL_HOST, portalB);
  const listA = await req('/api/iam/v1/me/sessions', {
    host: PORTAL_HOST,
    jar: portalA,
  });
  if (listA.status !== 200)
    fail('revoke-A-list', `status ${listA.status}`, listA.body);
  const sessionIdA = (listA.body?.items || []).find(
    (session) => session?.current,
  )?.id;
  if (!sessionIdA) fail('revoke-A-list', 'no current session id for A');
  const listB = await req('/api/iam/v1/me/sessions', {
    host: PORTAL_HOST,
    jar: portalB,
  });
  const sessionIdB = (listB.body?.items || []).find(
    (session) => session?.current,
  )?.id;
  if (listB.status !== 200 || !sessionIdB || sessionIdB === sessionIdA)
    fail('revoke-B-list', 'B must be a distinct active session');
  const [cardsA, cardsB] = await Promise.all([
    directory(PORTAL_HOST, portalA, 2),
    directory(PORTAL_HOST, portalB, 2),
  ]);
  const entryA = await openAgent(
    cardsA.find((x) => x.instanceId === personal),
    PORTAL_HOST,
    portalA,
    instanceA,
    'personal',
  );
  const entryB = await openAgent(
    cardsB.find((x) => x.instanceId === shared),
    PORTAL_HOST,
    portalB,
    instanceB,
    'shared',
  );
  await rejectAudienceCookies(entryA.route, portalA);
  await rejectAudienceCookies(entryB.route, portalB);
  const edge = edgeUrl();
  const socketOptions = ({ host, jar }) => ({
    hostname: edge.hostname,
    port: Number(edge.port || (edge.protocol === 'https:' ? 443 : 80)),
    path: WS_PATH,
    hostHeader: host,
    headers: {
      Origin: `${edge.protocol}//${host}`,
      Cookie: jar.cookieHeader({
        host,
        path: WS_PATH,
        secure: edge.protocol === 'https:',
      }),
    },
    timeoutMs: 20_000,
    keepAliveMs: 1000,
  });
  const oldOptionsA = socketOptions(entryA);
  const wsA = await openWebSocket(oldOptionsA);
  openSockets.push(wsA);
  const wsB = await openWebSocket(socketOptions(entryB));
  openSockets.push(wsB);
  async function probe(ws, label) {
    if (ws.closedInfo())
      fail(label, 'transport already closed before liveness probe');
    return ws.probe(10_000);
  }
  await probe(wsA, 'revoke-A-initial-ws');
  await probe(wsB, 'revoke-B-initial-ws');
  // Exercise a full idle timer tick before attributing closure to DELETE.
  await sleep(oldOptionsA.keepAliveMs + 100);
  // B is the positive control, then A is checked immediately before DELETE.
  expectMode(await req('/', entryB), 'shared');
  await probe(wsB, 'revoke-B-before-ws');
  expectMode(await req('/', entryA), 'personal');
  const lastAliveA = await probe(wsA, 'revoke-A-before-ws');
  if (wsA.closedInfo() || wsB.closedInfo())
    fail('revoke-before', 'a transport closed before DELETE');
  const deleteSentAt = Date.now();
  const del = await req(`/api/iam/v1/me/sessions/${sessionIdA}`, {
    host: PORTAL_HOST,
    jar: portalB,
    method: 'DELETE',
    csrf: true,
  });
  try {
    assertRevokeSuccess(del.status, del.body);
  } catch (error) {
    fail('revoke', error.message, del.body);
  }
  if (!(await wsA.waitClosed(30_000)))
    fail('revoke-ws', 'A did not close within 30s');
  evidence.revokeClose = {
    lastAliveA,
    deleteSentAt,
    closed: wsA.closedInfo(),
    peerClose: wsA.peerClose(),
  };
  try {
    assertRevocationClose(wsA.closedInfo(), deleteSentAt, wsA.peerClose());
  } catch (error) {
    fail('revoke-ws-cause', error.message);
  }
  console.log('A transport closed after DELETE', evidence.revokeClose);
  const pageAfter = await req('/', entryA);
  try {
    assertInstanceUnauthorized(pageAfter);
  } catch (error) {
    fail('revoke-http', error.message);
  }
  // Reuse the exact pre-revoke instance cookie for a new handshake; a deleted
  // cookie from the HTTP rejection must not turn this into a missing-cookie test.
  let rejection;
  try {
    const unexpected = await openWebSocket(oldOptionsA);
    unexpected.close();
    fail('revoke-new-ws', 'revoked cookie opened a new transport');
  } catch (error) {
    rejection = error;
  }
  if (rejection?.status !== 401)
    fail(
      'revoke-new-ws',
      `expected 401, got ${rejection?.status ?? 'transport error'}`,
    );
  const meA = await req('/api/iam/v1/me', { host: PORTAL_HOST, jar: portalA });
  if (meA.status !== 401)
    fail('revoke-A-me', `expected 401, got ${meA.status}`);
  const meB = await req('/api/iam/v1/me', { host: PORTAL_HOST, jar: portalB });
  const pageB2 = await req('/', entryB);
  expectMode(pageB2, 'shared');
  expectStatus(meB, 200, 'revoke-B-alive');
  const aliveB = await probe(wsB, 'revoke-B-after-ws');
  const sessions = await req('/api/iam/v1/me/sessions', {
    host: PORTAL_HOST,
    jar: portalB,
  });
  if (
    sessions.status !== 200 ||
    !Array.isArray(sessions.body?.items) ||
    sessions.body.items.some((session) => session.id === sessionIdA) ||
    !sessions.body.items.some(
      (session) => session.id === sessionIdB && session.current,
    )
  )
    fail('revoke-B-sessions', 'A still listed or current B missing');
  evidence.revoke = {
    status: del.status,
    aHttpStatus: pageAfter.status,
    aNewWsStatus: rejection.status,
    aPortalStatus: meA.status,
    bPortalStatus: meB.status,
    bHttpStatus: pageB2.status,
    bWsAlive: aliveB,
    aAbsentFromSessions: true,
  };
  wsA.close();
  wsB.close();
  return { survivor: portalB, live: entryB };
}

function cleanup() {
  for (const s of openSockets) {
    try {
      s.close();
    } catch {
      /* ignore */
    }
  }
  openSockets.length = 0;
}

async function main() {
  console.log('M2 cloud E2E', process.argv[2]);
  try {
    step('portal/admin HTML and built JS/CSS');
    for (const [audience, host] of Object.entries(hosts)) {
      const assets = await verifyStaticWeb(
        (path) => req(path, { host, jar: new CookieJar() }),
        audience,
      );
      console.log(
        `${audience} entry and ${assets.length} built assets verified`,
      );
    }
    evidence.checks.push('portal-admin-html-js-css');
    await verifyDirectory();
    console.log('M2 cloud E2E passed', process.argv[2], evidence.checks);
  } finally {
    cleanup();
  }
}
main().catch((e) => {
  cleanup();
  if (process.exitCode !== 1) {
    console.error(safeSummary(e && e.stack ? e.stack : e));
    process.exitCode = 1;
  }
});
