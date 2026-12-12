import { createPublicKey, verify, X509Certificate } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TextDecoder } from 'node:util';
import { assertLocalPath } from './host-lock.mjs';
import { parseStrictJson } from './json.mjs';
import { updateOrigin } from './platform-origin.mjs';
import { canonical } from './release.mjs';
import { compare } from './semver-lite.mjs';

export const SITE_TRUST_FILE = 'platform-site-trust.json';
export const SITE_TRUST_TYPE = 'auriga-desktop-site-trust-v1';
export const SITE_TRUST_LIMIT = 32 * 1024;

export function siteRootPem(pem) {
  if (
    typeof pem !== 'string' ||
    pem.length > 8192 ||
    !/^-----BEGIN CERTIFICATE-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END CERTIFICATE-----\s*$/.test(
      pem,
    )
  )
    throw new Error('each site CA must be a single PEM certificate');
  const cert = new X509Certificate(pem);
  if (!cert.ca || !cert.checkIssued(cert) || !cert.verify(cert.publicKey))
    throw new Error('site CA must be a self-signed CA certificate');
  return cert.toString();
}

export function validateSiteTrust(body) {
  if (
    !body ||
    Object.keys(body).sort().join(',') !== 'origin,roots,type,version' ||
    body.type !== SITE_TRUST_TYPE ||
    typeof body.origin !== 'string' ||
    !body.origin.startsWith('https://') ||
    typeof body.version !== 'string' ||
    !Array.isArray(body.roots) ||
    body.roots.length < 1 ||
    body.roots.length > 3
  )
    throw new Error('invalid Desktop site trust policy');
  updateOrigin(body.origin);
  compare(body.version, body.version);
  const ca = body.roots.map(siteRootPem);
  if (new Set(ca).size !== ca.length)
    throw new Error('duplicate Desktop site CA');
  return { origin: body.origin, ca };
}

export function verifySiteTrust(envelope, { publicKey, version }) {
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
    throw new Error('invalid Desktop site trust signature');
  if (body.version !== version)
    throw new Error('Desktop site trust version does not match this release');
  return validateSiteTrust(body);
}

function optionalFile(file, limit) {
  try {
    assertLocalPath(file);
    const info = lstatSync(file);
    if (!info.isFile() || info.size > limit)
      throw new Error('invalid Desktop site trust input');
    const bytes = readFileSync(file);
    if (bytes.length > limit)
      throw new Error('Desktop site trust input too large');
    return bytes;
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

export function siteTrustPath(dir) {
  return join(dir, 'auriga', 'runtime', SITE_TRUST_FILE);
}

export function desktopReleaseKey(dir) {
  return optionalFile(
    join(dir, 'auriga', 'runtime', 'release-public-key.txt'),
    4096,
  );
}

function installedBundleVersion(dir) {
  const bytes = optionalFile(join(dir, 'manifest.json'), 4 * 1024 * 1024);
  if (!bytes) throw new Error('manifest.json missing');
  // This is local package metadata. The signed policy below still uses the
  // strict parser with its smaller resource-document limits.
  const text = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  return JSON.parse(text).bundleVersion;
}

export function loadSiteTrust(dir, { publicKey, version } = {}) {
  const signed = optionalFile(siteTrustPath(dir), SITE_TRUST_LIMIT);
  if (!signed) return undefined;
  return verifySiteTrust(parseStrictJson(signed), {
    publicKey: publicKey ?? desktopReleaseKey(dir),
    version: version ?? installedBundleVersion(dir),
  });
}

export function boundSiteTrust(root, dir, version) {
  const trust = loadSiteTrust(dir, { version });
  if (!trust) return undefined;
  const file = optionalFile(join(root, 'desktop-origin.json'), 32 * 1024);
  return file && parseStrictJson(file).origin === trust.origin
    ? trust
    : undefined;
}

export function siteCaFor(url, trust) {
  if (!trust || url.username || url.password) return undefined;
  if (!['https:', 'wss:'].includes(url.protocol)) return undefined;
  const origin = 'https://' + url.host;
  return origin === trust.origin ? trust.ca : undefined;
}
