import { test } from 'node:test';
/* global fetch */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, webcrypto } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { fixture, command, OWNER } from './fixtures.mjs';
import { createLoopback } from '../loopback.mjs';
import { valid } from '../schema.mjs';

test('control page displays only its own device code, polls across revisions and clears code after skip', async (t) => {
  let release;
  const f = fixture({
    poll: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  const navigations = [];
  const loop = await createLoopback({
    broker: f.broker,
    validate: valid,
    onSkipLogin: (localLogin) => navigations.push(localLogin),
  });
  t.after(async () => {
    await loop.close();
    await f.broker.close();
  });
  const opened = loop.issue();
  class Button {
    disabled = true;
    onclick;
  }
  const nodes = Object.fromEntries(
    ['login', 'cancel', 'skip', 'local-login'].map((id) => [id, new Button()]),
  );
  nodes.status = { textContent: '' };
  nodes.attempt = { textContent: '' };
  let poll, replaced;
  await runInNewContext(
    readFileSync(new URL('../public/page.js', import.meta.url), 'utf8'),
    {
      location: new URL(opened),
      history: {
        replaceState: (_state, _title, path) => {
          replaced = path;
        },
      },
      document: { getElementById: (id) => nodes[id] },
      HTMLButtonElement: Button,
      crypto: webcrypto,
      btoa: (value) => Buffer.from(value, 'binary').toString('base64'),
      setInterval: (callback) => {
        poll = callback;
      },
      fetch: (path, options) =>
        fetch(new URL(path, loop.origin), {
          ...options,
          headers: {
            ...options.headers,
            Origin: loop.origin,
            'Sec-Fetch-Site': 'same-origin',
            'Sec-Fetch-Mode': 'cors',
            'Sec-Fetch-Dest': 'empty',
          },
        }),
    },
  );
  assert.equal(replaced, '/');
  assert.equal(nodes.login.disabled, false);
  await nodes.login.onclick();
  await poll();
  const attempt = f.broker.attempt.display;
  assert.ok(nodes.attempt.textContent.includes(attempt.userCode));
  assert.equal(f.broker.snapshot(OWNER).deviceAttempt, undefined);
  const other = await f.broker.pageCommand(
    {
      ...command(f.broker, 'snapshot'),
      shellEpoch: '00000000-0000-0000-0000-000000000000',
      expectedRevision: 0,
      requestId: randomUUID(),
    },
    OWNER,
  );
  assert.equal(other.snapshot.deviceAttempt, undefined);
  assert.equal(
    new URL(f.opened[0]).pathname,
    '/device/' + attempt.userCode.replaceAll('-', ''),
  );
  await nodes.skip.onclick();
  release(f.tokens);
  await Promise.all([...f.broker.inflight]);
  await poll();
  assert.equal(nodes.attempt.textContent, '');
  assert.equal(f.broker.state, 'signed_out');
  assert.equal(f.broker.record.tokens, undefined);
  await nodes['local-login'].onclick();
  assert.deepEqual(navigations, [false, true]);
  assert.equal(f.broker.state, 'signed_out');
});

test('control page renders English UI when loopback locale is en', async (t) => {
  const f = fixture();
  const loop = await createLoopback({
    broker: f.broker,
    validate: valid,
    getLocale: () => 'en',
  });
  t.after(async () => {
    await loop.close();
    await f.broker.close();
  });
  const html = await (await fetch(loop.origin + '/')).text();
  assert.match(html, /<html lang="en" data-locale="en">/);

  const opened = loop.issue();
  class Button {
    disabled = true;
    textContent = '';
    onclick;
  }
  const nodes = Object.fromEntries(
    ['login', 'cancel', 'skip', 'local-login'].map((id) => [id, new Button()]),
  );
  nodes.status = { textContent: '' };
  nodes.attempt = { textContent: '' };
  nodes.notice = { textContent: '' };
  const docEl = { lang: 'zh-CN', dataset: { locale: 'en' } };
  await runInNewContext(
    readFileSync(new URL('../public/page.js', import.meta.url), 'utf8'),
    {
      location: new URL(opened),
      history: { replaceState: () => {} },
      document: {
        documentElement: docEl,
        getElementById: (id) => nodes[id],
      },
      HTMLButtonElement: Button,
      crypto: webcrypto,
      btoa: (value) => Buffer.from(value, 'binary').toString('base64'),
      setInterval: () => {},
      fetch: (path, options) =>
        fetch(new URL(path, loop.origin), {
          ...options,
          headers: {
            ...options.headers,
            Origin: loop.origin,
            'Sec-Fetch-Site': 'same-origin',
            'Sec-Fetch-Mode': 'cors',
            'Sec-Fetch-Dest': 'empty',
          },
        }),
    },
  );
  assert.equal(docEl.lang, 'en');
  assert.equal(nodes.login.textContent, 'Sign in to platform');
  assert.equal(nodes.skip.textContent, 'Skip and use local DSH');
  assert.match(nodes.status.textContent, /Signed out/);
});

test('loopback reads real DSH_HOME/cordis.patch.yml locale preference', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'auriga-shell-auth-locale-'));
  const prevHome = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  t.after(() => {
    if (prevHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevHome;
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(
    join(dir, 'cordis.patch.yml'),
    '- config:\n    preference: en\n  id: locale\n',
  );
  const f = fixture();
  const loop = await createLoopback({ broker: f.broker, validate: valid });
  t.after(async () => {
    await loop.close();
    await f.broker.close();
  });
  const html = await (await fetch(loop.origin + '/')).text();
  assert.match(html, /<html lang="en" data-locale="en">/);
});
