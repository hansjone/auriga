import { createServer } from 'node:http';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

function normalizeLocaleTag(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().toLowerCase().replaceAll('_', '-');
  if (trimmed === 'zh' || trimmed.startsWith('zh-')) return 'zh';
  if (trimmed === 'en' || trimmed.startsWith('en-')) return 'en';
  return '';
}

function readDshLocaleFromEnv() {
  const home = process.env.DSH_HOME;
  if (!home) return '';
  const file = join(home, 'cordis.patch.yml');
  try {
    if (!existsSync(file)) return '';
    const source = readFileSync(file, 'utf8');
    const trimmed = source.trimStart();
    if (trimmed.startsWith('[')) {
      try {
        const rows = JSON.parse(trimmed);
        if (Array.isArray(rows)) {
          let found = '';
          for (const row of rows) {
            if (
              row?.id === 'locale' &&
              typeof row?.config?.preference === 'string'
            ) {
              const norm = normalizeLocaleTag(row.config.preference);
              if (norm) found = norm;
            }
          }
          if (found) return found;
        }
      } catch {
        // Fall through to YAML line scan.
      }
    }
    let found = '';
    let itemId = '';
    let itemPref = '';
    let inItem = false;
    let inConfig = false;
    let configIndent = 0;
    const commit = () => {
      if (inItem && itemId === 'locale' && itemPref) found = itemPref;
      itemId = '';
      itemPref = '';
      inConfig = false;
    };
    for (const rawLine of source.split(/\r?\n/)) {
      const line = rawLine.replace(/\s+#.*$/, '');
      const t = line.trim();
      if (!t || t === '---' || t === '...') {
        if (t === '...') commit();
        continue;
      }
      const item = /^-\s+(.*)$/.exec(line);
      if (item) {
        commit();
        inItem = true;
        const rest = item[1].trim();
        const idM = /^id\s*:\s*['"]?([^'"]+)['"]?\s*$/.exec(rest);
        if (idM) itemId = idM[1].trim();
        else if (/^config\s*:\s*\{/.test(rest)) {
          const inlineM = /preference\s*:\s*['"]?([A-Za-z0-9_-]+)['"]?/.exec(
            rest,
          );
          if (inlineM) itemPref = normalizeLocaleTag(inlineM[1]);
        } else if (/^config\s*:\s*$/.test(rest)) {
          inConfig = true;
          configIndent = 2;
        }
        continue;
      }
      if (!inItem) continue;
      const indent = /^(\s*)/.exec(line)[1].length;
      if (indent === 0) {
        commit();
        inItem = false;
        continue;
      }
      if (inConfig && indent <= configIndent) inConfig = false;
      if (inConfig) {
        const pref = /^preference\s*:\s*['"]?([A-Za-z0-9_-]+)['"]?\s*$/.exec(t);
        if (pref) {
          const norm = normalizeLocaleTag(pref[1]);
          if (norm) itemPref = norm;
        }
        continue;
      }
      const subId = /^id\s*:\s*['"]?([^'"]+)['"]?\s*$/.exec(t);
      if (subId) {
        itemId = subId[1].trim();
        continue;
      }
      const inline =
        /^config\s*:\s*\{.*preference\s*:\s*['"]?([A-Za-z0-9_-]+)['"]?/.exec(t);
      if (inline) {
        const norm = normalizeLocaleTag(inline[1]);
        if (norm) itemPref = norm;
        continue;
      }
      if (/^config\s*:\s*$/.test(t)) {
        inConfig = true;
        configIndent = indent;
      }
    }
    commit();
    return found;
  } catch {
    return '';
  }
}

const secret = () => randomBytes(32).toString('base64url');
const digest = (s) => createHash('sha256').update(s).digest('hex');
const validSecret = (s) => typeof s === 'string' && /^[\w-]{43}$/.test(s);
const denied = () =>
  Object.assign(new Error('common.forbidden'), { status: 403 });

/** Browser control only. Native clients must use an OS-authenticated transport. */
export async function createLoopback({
  broker,
  validate,
  onSkipLogin = () => {},
  siteLoginOnly = false,
  getLocale = readDshLocaleFromEnv,
  now = () => performance.now(),
}) {
  if (typeof validate !== 'function')
    throw new Error('frozen contract validator required');
  const landing = siteLoginOnly ? '/?login=desktop' : '/';
  const tickets = new Map(),
    sessions = new Map();
  let origin, port;
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    const send = (status, body) => {
      res.writeHead(status, {
        'Content-Type':
          status >= 400 ? 'application/problem+json' : 'application/json',
      });
      res.end(JSON.stringify(body));
    };
    try {
      if (
        req.headers.host !== new URL(origin).host ||
        req.socket.remoteAddress !== '127.0.0.1'
      )
        throw denied();
      if (req.method === 'GET' && [landing, '/page.js'].includes(req.url)) {
        const file = req.url === landing ? 'index.html' : 'page.js';
        res.writeHead(200, {
          'Content-Type': file.endsWith('html')
            ? 'text/html; charset=utf-8'
            : 'text/javascript; charset=utf-8',
        });
        if (file === 'index.html') {
          const locale = normalizeLocaleTag(getLocale?.() ?? '');
          let html = readFileSync(
            new URL('./public/index.html', import.meta.url),
            'utf8',
          );
          if (locale) {
            html = html.replace(
              '<html lang="zh-CN" data-locale="">',
              `<html lang="${locale === 'en' ? 'en' : 'zh-CN'}" data-locale="${locale}">`,
            );
          }
          res.end(html);
        } else {
          res.end(readFileSync(new URL(`./public/${file}`, import.meta.url)));
        }
        return;
      }
      if (
        req.method !== 'POST' ||
        req.headers.origin !== origin ||
        req.headers['content-type'] !== 'application/json' ||
        req.headers['sec-fetch-site'] !== 'same-origin' ||
        req.headers['sec-fetch-mode'] !== 'cors' ||
        req.headers['sec-fetch-dest'] !== 'empty'
      )
        throw denied();
      const localLogin = req.url === '/loopback/messages?auriga=login';
      if (
        !localLogin &&
        !['/loopback/exchange', '/loopback/messages'].includes(req.url)
      )
        throw denied();
      for (const [k, v] of tickets) if (v.until <= now()) tickets.delete(k);
      for (const [k, v] of sessions) if (v.until <= now()) sessions.delete(k);
      const parts = [];
      let size = 0;
      for await (const part of req) {
        size += part.length;
        if (size > 8192) throw denied();
        parts.push(part);
      }
      let body;
      try {
        body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      } catch {
        throw denied();
      }
      if (!body || Array.isArray(body) || typeof body !== 'object')
        throw denied();
      if (req.url === '/loopback/exchange') {
        if (!validate('ShellAuthLoopbackExchange', body)) throw denied();
        const key = digest(body.ticket),
          ticket = tickets.get(key);
        tickets.delete(key); // atomic before any await
        if (!ticket || ticket.until <= now() || ticket.epoch !== broker.epoch)
          throw denied();
        if (sessions.size >= 32) throw denied();
        const pageToken = secret(),
          csrf = secret();
        sessions.set(digest(pageToken), {
          csrf: digest(csrf),
          until: now() + 900000,
          epoch: broker.epoch,
          clientNonce: body.clientNonce,
          owner: randomUUID(),
        });
        send(200, {
          pageToken,
          csrf,
          shellEpoch: broker.epoch,
          origin,
          port,
          clientNonce: body.clientNonce,
          expiresAt: new Date(Date.now() + 900000).toISOString(),
          pageOwner: sessions.get(digest(pageToken)).owner,
        });
        return;
      }
      const token = req.headers['x-auriga-shell-token'],
        csrf = req.headers['x-auriga-shell-csrf'];
      const nonce = req.headers['x-auriga-shell-nonce'];
      if (!validSecret(token) || !validSecret(csrf) || !validSecret(nonce))
        throw denied();
      const session = sessions.get(digest(token));
      if (
        !session ||
        session.csrf !== digest(csrf) ||
        session.clientNonce !== nonce ||
        session.until <= now() ||
        session.epoch !== broker.epoch
      )
        throw denied();
      if (!validate('ShellAuthPageCommand', body)) throw denied();
      if (localLogin && body.action !== 'skip_login') throw denied();
      const result = await broker.pageCommand(body, session.owner);
      if (session.until <= now() || session.epoch !== broker.epoch)
        throw denied();
      if (!validate('ShellAuthEvent', result))
        throw new Error('invalid broker projection');
      if (body.action === 'skip_login') onSkipLogin(localLogin);
      send(200, result);
    } catch (error) {
      const status =
        error.status === 409 ? 409 : error.status === 403 ? 403 : 503;
      send(status, {
        title:
          status === 409
            ? 'Conflict'
            : status === 403
              ? 'Forbidden'
              : 'Unavailable',
        status,
        code:
          status === 409
            ? 'common.conflict'
            : status === 403
              ? 'common.forbidden'
              : 'common.unavailable',
      });
    }
  });
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  server.maxConnections = 32;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(undefined));
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('loopback address unavailable');
  port = address.port;
  origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    issue() {
      for (const [k, v] of tickets) if (v.until <= now()) tickets.delete(k);
      if (tickets.size >= 32) throw denied();
      const ticket = secret();
      tickets.set(digest(ticket), {
        until: now() + 30000,
        epoch: broker.epoch,
        purpose: 'control',
      });
      return `${origin}${landing}#${ticket}`;
    },
    async close() {
      tickets.clear();
      sessions.clear();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
