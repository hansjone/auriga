import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  createHash,
  generateKeyPairSync,
  sign,
  X509Certificate,
} from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as tls from 'node:tls';
import { canonical } from '../runtime/release.mjs';
import {
  issuerJwkSha256,
  MIGRATION_FILE,
  MIGRATION_TYPE,
} from '../runtime/platform-migration-policy.mjs';
import {
  completedPlatformMigration,
  migratePlatformBinding,
  recoverPlatformMigration,
} from '../runtime/platform-https-migration.mjs';
import { SITE_TRUST_FILE } from '../runtime/platform-site-trust.mjs';

const from = 'http://127.0.0.1:3000';
const version = '2.0.0';
const signing = generateKeyPairSync('ed25519');
const wrongSigning = generateKeyPairSync('ed25519');
const encode = (key) => key.export({ type: 'spki', format: 'pem' });
const jwk = {
  ...generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({
    format: 'jwk',
  }),
  kid: 'test-issuer',
};

function fixture(t, savedOrigin = from) {
  const root = mkdtempSync(join(tmpdir(), 'auriga-https-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataHome = join(root, 'data');
  const current = 'candidate';
  const previous = 'previous';
  const dir = join(root, 'versions', current);
  const oldRuntime = join(root, 'versions', previous, 'auriga', 'runtime');
  const newRuntime = join(dir, 'auriga', 'runtime');
  const profile = join(dataHome, 'profiles', 'auriga', 'auriga-settings');
  for (const path of [oldRuntime, newRuntime, profile])
    mkdirSync(path, { recursive: true });
  writeFileSync(
    join(oldRuntime, 'release-public-key.txt'),
    encode(signing.publicKey),
  );
  const bindingFile = join(root, 'desktop-origin.json');
  const settings = join(profile, 'settings.json');
  const journal = join(root, 'desktop-origin-migration.json');
  const json = (path, value) => writeFileSync(path, JSON.stringify(value));
  const get = (path) => JSON.parse(readFileSync(path, 'utf8'));
  const binding = {
    origin: from,
    issuer: from,
    accessMode: 'ip',
    confirmedOrigin: from,
    clientId: 'custom-client',
  };
  const preferences = { platformOrigin: savedOrigin, deployment: 'local' };
  json(bindingFile, binding);
  json(settings, preferences);
  json(join(root, 'install.json'), { dataHome, current, previous });
  json(join(dir, 'manifest.json'), { bundleVersion: version });
  return {
    root,
    dir,
    dataHome,
    bindingFile,
    binding,
    preferences,
    settings,
    get,
    json,
    journal,
    siteTrust(origin, certificate) {
      const privateKey = join(root, 'release-key.pem');
      writeFileSync(
        privateKey,
        signing.privateKey.export({ type: 'pkcs8', format: 'pem' }),
        { mode: 0o600 },
      );
      const roots = join(root, 'site-root.pem');
      writeFileSync(roots, certificate);
      const signed = spawnSync(
        process.execPath,
        [
          fileURLToPath(
            new URL('../scripts/sign-platform-site-trust.mjs', import.meta.url),
          ),
          origin,
          version,
          join(newRuntime, SITE_TRUST_FILE),
          roots,
        ],
        {
          encoding: 'utf8',
          env: { ...process.env, AURIGA_DESKTOP_SIGNING_KEY_FILE: privateKey },
        },
      );
      assert.equal(signed.status, 0, signed.stderr);
    },
    policy(to, certificate, changes = {}, signer = signing) {
      const tlsSpkiSha256 = createHash('sha256')
        .update(
          new X509Certificate(certificate).publicKey.export({
            type: 'spki',
            format: 'der',
          }),
        )
        .digest('hex');
      const body = {
        type: MIGRATION_TYPE,
        from,
        to,
        issuerJwkSha256: issuerJwkSha256(jwk),
        tlsSpkiSha256,
        version,
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        ...changes,
      };
      json(join(newRuntime, MIGRATION_FILE), {
        ...body,
        signature: sign(
          null,
          Buffer.from(canonical(body)),
          signer.privateKey,
        ).toString('base64url'),
      });
    },
  };
}

const discoveryPath = '/.well-known/openid-configuration';
const jwksPath = '/oauth2/jwks';
const anonymousCall = (url) => ({
  url,
  authorization: undefined,
  cookie: undefined,
});

async function endpoint(t, root) {
  const key = join(root, 'key.pem');
  const cert = join(root, 'cert.pem');
  const args = [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=auriga-test',
    '-addext',
    'subjectAltName=IP:127.0.0.1',
    '-addext',
    'basicConstraints=critical,CA:TRUE',
    '-keyout',
    key,
    '-out',
    cert,
  ];
  const spawnOptions = { encoding: 'utf8' };
  let generated = spawnSync('openssl', args, spawnOptions);
  if (process.platform === 'win32' && generated.error?.code === 'ENOENT') {
    const git = spawnSync('git', ['--exec-path'], spawnOptions);
    assert.equal(git.status, 0, 'cannot locate Git for Windows OpenSSL');
    const openssl = resolve(git.stdout.trim(), '../../../usr/bin/openssl.exe');
    generated = spawnSync(openssl, args, spawnOptions);
  }
  assert.equal(
    generated.status,
    0,
    generated.error?.message ?? generated.stderr,
  );
  const certificate = readFileSync(cert);
  const calls = [];
  let discoveryOrigin;
  const server = createServer(
    { key: readFileSync(key), cert: certificate },
    (req, res) => {
      calls.push({
        url: req.url,
        authorization: req.headers.authorization,
        cookie: req.headers.cookie,
      });
      res.setHeader('Connection', 'close');
      res.setHeader('Content-Type', 'application/json');
      if (req.url === discoveryPath)
        res.end(
          JSON.stringify({
            issuer: discoveryOrigin,
            jwks_uri: discoveryOrigin + jwksPath,
            authorization_endpoint: discoveryOrigin + '/oauth2/authorize',
            token_endpoint: discoveryOrigin + '/oauth2/token',
            revocation_endpoint: discoveryOrigin + '/oauth2/revoke',
            device_authorization_endpoint:
              discoveryOrigin + '/oauth2/device_authorization',
          }),
        );
      else res.end(JSON.stringify({ keys: [jwk] }));
    },
  );
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  const to = 'https://127.0.0.1:' + server.address().port;
  discoveryOrigin = to;
  return {
    certificate,
    to,
    calls,
    setDiscoveryOrigin(origin) {
      discoveryOrigin = origin;
    },
  };
}

test('signed site trust lets migration succeed without system trust', async (t) => {
  const f = fixture(t);
  writeFileSync(
    join(f.dir, 'manifest.json'),
    JSON.stringify({ bundleVersion: version }).padEnd(2_098_082, ' '),
  );
  const { to, certificate, calls } = await endpoint(t, f.root);
  f.policy(to, certificate);
  const runtime = join(f.dir, 'auriga', 'runtime');
  cpSync(new URL('../runtime/', import.meta.url), runtime, { recursive: true });
  mkdirSync(join(runtime, 'schemas'), { recursive: true });
  cpSync(
    new URL(
      '../../../contracts/resource/guardian-transitions.json',
      import.meta.url,
    ),
    join(runtime, 'schemas', 'guardian-transitions.json'),
  );
  const { Supervisor } = await import(
    pathToFileURL(join(runtime, 'supervisor.mjs')).href
  );
  const owner = new Supervisor(f.dataHome, { record: {} }, null);
  const reconciled = [];
  const log = [];
  t.mock.method(owner, 'prepareForUpdate', async () => {});
  t.mock.method(owner, 'reconcile', async () =>
    reconciled.push(f.get(f.bindingFile).origin),
  );
  t.mock.method(console, 'error', (line) => log.push(line));
  await owner.prepare();
  assert.deepEqual(reconciled, [from]);
  assert.equal(log[0], '[desktop.https_migration_failed]');
  assert.match(log[1], /站点证书链/);
  assert.deepEqual(f.get(f.bindingFile), f.binding);
  assert.deepEqual(f.get(f.settings), f.preferences);
  assert.deepEqual(calls, []);
  f.siteTrust(to, certificate);
  const committed = () =>
    completedPlatformMigration(f.root, f.dir, f.dataHome, f.get(f.bindingFile));
  assert.equal(
    completedPlatformMigration(f.root, f.dir, f.dataHome, { origin: to }),
    undefined,
  );
  await owner.prepare();
  assert.deepEqual(reconciled, [from, to]);
  const binding = f.get(f.bindingFile);
  const envelope = f.get(join(runtime, MIGRATION_FILE));
  assert.deepEqual(f.get(f.bindingFile), {
    origin: to,
    issuer: to,
    clientId: 'custom-client',
    httpsMigration: {
      policy: envelope,
      completedAt: binding.httpsMigration.completedAt,
      packageId: 'candidate',
    },
  });
  assert.deepEqual(committed(), { from, to });
  assert.deepEqual(f.get(f.settings), {
    platformOrigin: to,
    deployment: 'local',
  });
  assert.equal(await migratePlatformBinding(f.dir, f.dataHome), false);
  assert.deepEqual(calls, [
    anonymousCall(discoveryPath),
    anonymousCall(jwksPath),
  ]);
  assert.equal(existsSync(f.journal), false);
  const clock = t.mock.method(Date, 'now', () =>
    Date.parse(envelope.expiresAt),
  );
  assert.deepEqual(committed(), { from, to });
  const stateFile = join(f.root, 'install.json');
  const state = f.get(stateFile);
  const nextDir = join(f.root, 'versions', 'later');
  const nextRuntime = join(nextDir, 'auriga', 'runtime');
  mkdirSync(nextRuntime, { recursive: true });
  const nextKey = join(nextRuntime, 'release-public-key.txt');
  writeFileSync(nextKey, encode(signing.publicKey));
  // The installer keeps only the active and previous releases. This also
  // covers a later update where the original migration package was pruned.
  const original = join(f.root, 'versions', state.previous);
  const savedOriginal = join(f.root, 'saved-original');
  const savedCandidate = join(f.root, 'saved-candidate');
  renameSync(original, savedOriginal);
  renameSync(f.dir, savedCandidate);
  f.json(stateFile, { ...state, current: 'later', previous: state.current });
  assert.deepEqual(
    completedPlatformMigration(f.root, nextDir, f.dataHome, binding),
    { from, to },
  );
  writeFileSync(nextKey, encode(wrongSigning.publicKey));
  assert.equal(
    completedPlatformMigration(f.root, nextDir, f.dataHome, binding),
    undefined,
  );
  renameSync(savedOriginal, original);
  renameSync(savedCandidate, f.dir);
  f.json(stateFile, state);
  clock.mock.restore();
  f.json(f.bindingFile, {
    ...binding,
    httpsMigration: {
      ...binding.httpsMigration,
      completedAt: Date.parse(envelope.expiresAt),
    },
  });
  assert.equal(committed(), undefined);
  f.policy(to, certificate, {}, wrongSigning);
  f.json(f.bindingFile, {
    ...binding,
    httpsMigration: {
      ...binding.httpsMigration,
      policy: f.get(join(runtime, MIGRATION_FILE)),
    },
  });
  assert.equal(committed(), undefined);
});

test('trusted HTTPS still requires the deployment key and previous Desktop signature; preserves a custom profile', async (t) => {
  const f = fixture(t, 'https://custom.example');
  const { to, certificate, calls, setDiscoveryOrigin } = await endpoint(
    t,
    f.root,
  );
  const original = tls.getCACertificates('default');
  t.after(() => tls.setDefaultCACertificates(original));
  tls.setDefaultCACertificates([...original, certificate.toString()]);
  f.policy(to, certificate, {}, wrongSigning);
  await assert.rejects(
    migratePlatformBinding(f.dir, f.dataHome),
    (error) =>
      error.code === 'desktop.https_migration_failed' &&
      error.cause?.message === 'invalid Desktop HTTPS migration signature',
  );
  f.policy(to, certificate, { tlsSpkiSha256: '0'.repeat(64) });
  await assert.rejects(migratePlatformBinding(f.dir, f.dataHome), {
    code: 'desktop.https_identity_mismatch',
  });
  setDiscoveryOrigin(from);
  f.policy(to, certificate);
  await assert.rejects(migratePlatformBinding(f.dir, f.dataHome), {
    code: 'desktop.https_identity_mismatch',
  });
  setDiscoveryOrigin(to);
  f.policy(to, certificate, { issuerJwkSha256: '0'.repeat(64) });
  await assert.rejects(migratePlatformBinding(f.dir, f.dataHome), {
    code: 'desktop.https_identity_mismatch',
  });
  f.policy(to, certificate, { to: from });
  await assert.rejects(migratePlatformBinding(f.dir, f.dataHome), {
    code: 'desktop.https_migration_failed',
  });
  assert.deepEqual(f.get(f.bindingFile), f.binding);
  assert.deepEqual(calls, [
    anonymousCall(discoveryPath),
    anonymousCall(discoveryPath),
    anonymousCall(jwksPath),
  ]);
  f.policy(to, certificate);
  assert.equal(await migratePlatformBinding(f.dir, f.dataHome), true);
  assert.deepEqual(f.get(f.settings), f.preferences);
});

test('interrupted migration recovers before commit and keeps the profile after commit', (t) => {
  const f = fixture(t);
  const to = 'https://platform.example:8443';
  const before = readFileSync(f.settings, 'utf8');
  const after = JSON.stringify({ ...f.preferences, platformOrigin: to });
  const journal = { from, to, files: [{ name: 'settings', before, after }] };
  f.json(f.journal, journal);
  writeFileSync(f.settings, after);
  assert.equal(recoverPlatformMigration(f.root, f.dataHome), true);
  assert.equal(readFileSync(f.settings, 'utf8'), before);
  f.json(f.journal, journal);
  // The binding can survive a power loss while the profile rename does not.
  writeFileSync(f.settings, before);
  f.json(f.bindingFile, { origin: to });
  assert.equal(recoverPlatformMigration(f.root, f.dataHome), true);
  assert.equal(readFileSync(f.settings, 'utf8'), after);
  assert.equal(existsSync(f.journal), false);
});
