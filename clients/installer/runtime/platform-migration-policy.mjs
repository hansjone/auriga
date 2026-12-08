import { createHash, createPublicKey, verify } from 'node:crypto';
import { canonical } from './release.mjs';
import { updateOrigin } from './platform-origin.mjs';
import { compare } from './semver-lite.mjs';
import { Buffer } from 'node:buffer';

export const MIGRATION_FILE = 'platform-https-migration.json';
export const MIGRATION_TYPE = 'auriga-desktop-http-to-https-v1';

export function issuerJwkSha256(key) {
  if (
    key?.kty === 'EC' &&
    key.crv === 'P-256' &&
    typeof key.x === 'string' &&
    typeof key.y === 'string' &&
    /^[A-Za-z0-9_-]{43}$/.test(key.x) &&
    /^[A-Za-z0-9_-]{43}$/.test(key.y) &&
    !Object.hasOwn(key, 'd')
  )
    return createHash('sha256')
      .update(canonical({ crv: key.crv, kty: key.kty, x: key.x, y: key.y }))
      .digest('hex');
}

export function validateMigrationPolicy(body, { now = Date.now() } = {}) {
  if (
    !body ||
    Object.keys(body).sort().join(',') !==
      'expiresAt,from,issuerJwkSha256,tlsSpkiSha256,to,type,version' ||
    body.type !== MIGRATION_TYPE ||
    typeof body.from !== 'string' ||
    typeof body.to !== 'string' ||
    typeof body.version !== 'string' ||
    typeof body.issuerJwkSha256 !== 'string' ||
    typeof body.tlsSpkiSha256 !== 'string' ||
    !/^http:\/\//.test(body.from) ||
    !/^https:\/\//.test(body.to) ||
    !/^[a-f0-9]{64}$/.test(body.tlsSpkiSha256) ||
    !/^[a-f0-9]{64}$/.test(body.issuerJwkSha256) ||
    typeof body.expiresAt !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(
      body.expiresAt,
    ) ||
    !(Date.parse(body.expiresAt) > now)
  )
    throw new Error('invalid or expired Desktop HTTPS migration policy');
  updateOrigin(body.from, { accessMode: 'ip', confirmedOrigin: body.from });
  updateOrigin(body.to);
  compare(body.version, body.version);
  return body;
}

export function verifyMigrationPolicy(envelope, { publicKey, version, now }) {
  const { signature, ...body } = envelope ?? {};
  const key =
    publicKey?.type === 'public' ? publicKey : createPublicKey(publicKey);
  if (
    key.asymmetricKeyType !== 'ed25519' ||
    typeof signature !== 'string' ||
    !/^[A-Za-z0-9_-]{86}$/.test(signature) ||
    !verify(
      null,
      Buffer.from(canonical(body)),
      key,
      Buffer.from(signature, 'base64url'),
    )
  )
    throw new Error('invalid Desktop HTTPS migration signature');
  if (body.version !== version)
    throw new Error(
      'Desktop HTTPS migration version does not match this release',
    );
  return validateMigrationPolicy(body, { now });
}
