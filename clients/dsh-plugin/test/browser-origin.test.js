import test from 'node:test';
import assert from 'node:assert/strict';
import { validateBrowserOrigin } from '../src/browser-origin.js';
for (const browserOrigin of [
  undefined,
  null,
  {},
  [],
  { scheme: 'https', host: 'i.example.com' },
  { scheme: 'https', host: 'i.example.com', port: 0 },
  { scheme: 'https', host: 'i.example.com', port: '443' },
  { scheme: 'https', host: 'i.example.com', port: 65536 },
  { scheme: 'ws', host: 'i.example.com', port: 443 },
  ...[
    'I.example.com',
    'i.example.com.',
    '127.1',
    '2130706433',
    '0x7f000001',
    '192.00.2.10',
    'user@i.example.com',
    'i.example.com/x',
    'i..example.com',
    '%69.example.com',
    '*.example.com',
    'é.example.com',
  ].map((host) => ({ scheme: 'https', host, port: 443 })),
  { scheme: 'https', host: 'i.example.com', port: 443, extra: true },
])
  test(`invalid browserOrigin ${JSON.stringify(browserOrigin)}`, () => {
    assert.throws(() => validateBrowserOrigin(browserOrigin), /browserOrigin/);
  });

for (const host of ['i.example.com', '192.0.2.1'])
  test('explicit browser origin ' + host, () => {
    const expected = { scheme: 'https', host, port: 443 };
    const origin = validateBrowserOrigin(expected);
    assert.deepEqual(origin, expected);
    assert.ok(Object.isFrozen(origin));
  });
