import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, verify, createPublicKey } from 'node:crypto';
import {
  mkdtempSync,
  rmSync,
  readdirSync,
  writeFileSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Vault } from '../vault.mjs';
import { buildHelper } from '../windows/build.mjs';

test(
  'protected desktop installation signs only the current login and survives logout',
  { skip: !['linux', 'win32'].includes(process.platform) },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'auriga-proof-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const helper =
      process.platform === 'win32'
        ? buildHelper(join(dir, 'helper.exe'))
        : undefined;
    const open = (name = 'vault') => new Vault(join(dir, name), helper);
    const origin = 'https://example.com';
    const scope = {
      tenant: randomUUID(),
      owner: randomUUID(),
      endpoint: randomUUID(),
    };
    const first = open();
    const original = first.networkRegistration(origin, origin, scope);
    await first.save({ manualLoginRequired: true, revocations: [] });
    const file = join(
      first.directory,
      readdirSync(first.directory).find((f) =>
        f.startsWith('network-identity-'),
      ),
    );
    const second = open();
    const next = { ...scope, endpoint: randomUUID() };
    const proof = second.networkRegistration(origin, origin, next);
    assert.equal(proof.publicKey, original.publicKey);
    assert.notEqual(proof.signature, original.signature);
    assert.match(proof.publicKey, /^[A-Za-z0-9_-]{43}$/);
    assert.match(proof.signature, /^[A-Za-z0-9_-]{86}$/);
    const pub = createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: proof.publicKey },
      format: 'jwk',
    });
    assert.ok(
      verify(
        null,
        Buffer.from(
          ['auriga-network-register-v1', scope.tenant, next.endpoint].join(
            '\n',
          ),
        ),
        pub,
        Buffer.from(proof.signature, 'base64url'),
      ),
    );
    for (const other of [
      { ...scope, tenant: randomUUID() },
      { ...scope, owner: randomUUID() },
    ]) {
      assert.notEqual(
        second.networkRegistration(origin, origin, other).publicKey,
        original.publicKey,
      );
    }
    assert.notEqual(
      second.networkRegistration(origin, 'https://other.example', scope)
        .publicKey,
      original.publicKey,
    );
    assert.notEqual(
      open('other').networkRegistration(origin, origin, scope).publicKey,
      original.publicKey,
    );
    assert.deepEqual(
      second.networkRegistration(origin, origin, scope),
      original,
    );
    writeFileSync(file, 'damaged');
    assert.throws(() => second.networkRegistration(origin, origin, scope));
    assert.equal(readFileSync(file, 'utf8'), 'damaged');
  },
);
