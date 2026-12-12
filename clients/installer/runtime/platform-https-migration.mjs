import { createHash, X509Certificate } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  unlinkSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import * as tls from 'node:tls';
import { Buffer } from 'node:buffer';
import { TextDecoder } from 'node:util';
import { assertLocalPath, durableJson, durableWrite } from './host-lock.mjs';
import { parseStrictJson } from './json.mjs';
import {
  bundledDefaultsPath,
  createControlledFetch,
  createProxyConfigStore,
  sessionProxyConfig,
} from './network-proxy.mjs';
import { updateOrigin } from './platform-origin.mjs';
import {
  issuerJwkSha256,
  MIGRATION_FILE,
  verifyMigrationPolicy,
} from './platform-migration-policy.mjs';
import { desktopReleaseKey, loadSiteTrust } from './platform-site-trust.mjs';

export const MIGRATION_JOURNAL = 'desktop-origin-migration.json';
const profileFiles = {
  patch: 'cordis.patch.yml',
  settings: 'auriga-settings/settings.json',
  homePatch: 'cordis.patch.yml',
};
const validId = /^(?!\.{1,2}$)[A-Za-z0-9.+-]{1,200}$/;
const profileLimit = 1024 * 1024;

function migrationError(code, message, cause) {
  return Object.assign(new Error(message, { cause }), { code });
}

export function enableDesktopSystemCa() {
  if (tls.getCACertificates && tls.setDefaultCACertificates) {
    tls.setDefaultCACertificates([
      ...new Set([
        ...tls.getCACertificates('system'),
        ...tls.getCACertificates('default'),
      ]),
    ]);
  }
}

function optionalText(file, limit) {
  let fd;
  try {
    assertLocalPath(file);
    const before = lstatSync(file, { bigint: true });
    if (!before.isFile() || before.size > BigInt(limit))
      throw new Error('invalid Desktop migration file');
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = fstatSync(fd, { bigint: true });
    if (
      !opened.isFile() ||
      before.dev !== opened.dev ||
      before.ino !== opened.ino
    )
      throw new Error('Desktop migration file changed while opening');
    const buffer = Buffer.allocUnsafe(limit + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (count === 0) break;
      offset += count;
    }
    if (offset > limit)
      throw new Error('Desktop migration file exceeds its limit');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      buffer.subarray(0, offset),
    );
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const optionalJson = (file, limit = profileLimit) => {
  const text = optionalText(file, limit);
  return text === undefined ? undefined : parseStrictJson(Buffer.from(text));
};

export function readMigrationPolicy(dir) {
  return optionalJson(join(dir, 'auriga', 'runtime', MIGRATION_FILE), 8192);
}

function installedRelease(root, dir, dataHome) {
  const state = optionalJson(join(root, 'install.json'));
  if (
    state?.current !== basename(dir) ||
    !validId.test(state.current) ||
    resolve(dataHome) !== resolve(state.dataHome)
  )
    return undefined;
  return state;
}

function signedMigration(dir, previous, envelope, now) {
  const publicKey = desktopReleaseKey(previous);
  if (!publicKey)
    throw new Error('previous Desktop release has no signing key');
  const manifest = optionalText(join(dir, 'manifest.json'), 4 * profileLimit);
  if (manifest === undefined) throw new Error('manifest.json missing');
  const { bundleVersion: version } = JSON.parse(manifest);
  return {
    policy: verifyMigrationPolicy(envelope, { publicKey, version, now }),
    publicKey,
    version,
  };
}

/** The launcher commits the signed policy with the binding after preflight.
 * Later releases revalidate it with their installed key after old versions are pruned. */
export function completedPlatformMigration(root, dir, dataHome, binding) {
  const receipt = binding.httpsMigration;
  if (
    typeof receipt?.policy?.signature !== 'string' ||
    !Number.isSafeInteger(receipt.completedAt) ||
    receipt.completedAt <= 0 ||
    typeof receipt.packageId !== 'string' ||
    !validId.test(receipt.packageId)
  )
    return undefined;
  if (resolve(dirname(dir)) !== resolve(root, 'versions')) return undefined;
  try {
    const state = installedRelease(root, dir, dataHome);
    if (!state) return undefined;
    // Expiry fences new cutovers. A committed cutover survives a restart after
    // the authorization window has closed.
    let policy;
    if (state.current === receipt.packageId) {
      const envelope = readMigrationPolicy(dir);
      if (
        !validId.test(state.previous ?? '') ||
        state.previous === state.current ||
        envelope?.signature !== receipt.policy.signature
      )
        return undefined;
      ({ policy } = signedMigration(
        dir,
        join(root, 'versions', state.previous),
        envelope,
        receipt.completedAt,
      ));
    } else {
      // The committing launcher checked the exact version. The original signed
      // policy remains verifiable after a subsequent release prunes that package.
      policy = verifyMigrationPolicy(receipt.policy, {
        publicKey: desktopReleaseKey(dir),
        version: receipt.policy.version,
        now: receipt.completedAt,
      });
    }
    if (binding.origin === policy.to)
      return { from: policy.from, to: policy.to };
  } catch {
    // Keep ordinary sign-in available if the receipt cannot be validated.
  }
}

function profileFile(dataHome, name) {
  return name === 'homePatch'
    ? join(dataHome, profileFiles[name])
    : join(dataHome, 'profiles', 'auriga', profileFiles[name]);
}

// Edit only the literal scalars on the Auriga row, preserving user YAML, comments,
// ordering, custom tags and all other plugin configuration.
export function migrateProfilePatch(source, from, to, yaml) {
  const doc = yaml.parseDocument(source, {
    uniqueKeys: true,
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value) => value }],
  });
  if (doc.errors.length) throw new Error('invalid Desktop Cordis patch');
  if (doc.contents === null) return source;
  if (!yaml.isSeq(doc.contents))
    throw new Error('invalid Desktop Cordis patch');
  const rows = doc.contents.items
    .flatMap((row) => {
      const inserted = yaml.isMap(row) ? row.get('insert', true) : undefined;
      return yaml.isSeq(inserted) ? [row, ...inserted.items] : [row];
    })
    .filter((row) => yaml.isMap(row) && row.get('id') === 'auriga-dsh');
  const changes = [];
  for (const row of rows) {
    const config = row.getIn(['config', 'connect'], true);
    if (!yaml.isMap(config)) continue;
    const origins = ['platformOrigin', 'issuer']
      .filter((key) => config.has(key))
      .map((key) => config.get(key));
    if (
      !origins.length ||
      origins.some((origin) => ![from, from + '/'].includes(origin))
    )
      continue;
    for (const [key, value] of [
      ['platformOrigin', to],
      ['issuer', to],
      ['allowLocalHttp', false],
    ]) {
      const item = config.get(key, true);
      if (!config.has(key)) continue;
      if (!yaml.isScalar(item) || !item.range)
        throw new Error('invalid Desktop platform configuration scalar');
      changes.push([item.range[0], item.range[1], JSON.stringify(value)]);
    }
  }
  for (const [start, end, value] of changes.sort(([a], [b]) => b - a))
    source = source.slice(0, start) + value + source.slice(end);
  return source;
}

/** Recover with the binding as the durable commit marker. The caller owns the
 * installation and data writer locks. Only restore files this migration wrote. */
export function recoverPlatformMigration(root, dataHome) {
  const journal = join(root, MIGRATION_JOURNAL);
  const saved = optionalJson(journal, 32 * profileLimit);
  if (saved === undefined) return false;
  if (
    !saved ||
    !dataHome ||
    !saved.from?.startsWith('http://') ||
    !saved.to?.startsWith('https://') ||
    !Array.isArray(saved.files) ||
    saved.files.length > Object.keys(profileFiles).length ||
    new Set(saved.files.map((row) => row.name)).size !== saved.files.length ||
    saved.files.some(
      (row) =>
        !Object.hasOwn(profileFiles, row.name) ||
        typeof row.before !== 'string' ||
        typeof row.after !== 'string',
    )
  )
    throw new Error('invalid Desktop HTTPS migration journal');
  const binding = optionalJson(join(root, 'desktop-origin.json'));
  if (!binding || ![saved.from, saved.to].includes(binding.origin))
    throw new Error('Desktop binding changed during HTTPS migration');
  const profiles = saved.files.map(({ name, before, after }) => {
    const file = profileFile(dataHome, name);
    const current = optionalText(file, 2 * profileLimit);
    if (current !== before && current !== after)
      throw new Error(
        'Desktop profile changed during HTTPS migration recovery',
      );
    return {
      file,
      current,
      desired: binding.origin === saved.from ? before : after,
    };
  });
  for (const { file, current, desired } of profiles)
    if (current !== desired) durableWrite(file, desired);
  unlinkSync(journal);
  return true;
}

async function preflightJson(request, url, signal) {
  const response = await request(url, { redirect: 'manual', signal });
  if (
    response.status !== 200 ||
    !/^application\/(?:jwk-set\+)?json\b/i.test(
      response.headers.get('content-type') ?? '',
    )
  ) {
    await response.body?.cancel();
    throw new Error('HTTPS platform metadata endpoint did not return JSON');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('HTTPS platform returned empty metadata');
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 32768) {
      await reader.cancel();
      throw new Error('HTTPS platform metadata response exceeds its limit');
    }
    chunks.push(value);
  }
  return parseStrictJson(Buffer.concat(chunks));
}

async function preflight(policy, dir, dataHome, siteTrust) {
  const store = createProxyConfigStore({
    dataHome,
    defaultsFile: bundledDefaultsPath(dir),
  });
  const request = createControlledFetch(
    sessionProxyConfig(store),
    {
      checkServerIdentity(host, certificate) {
        const hostnameError = tls.checkServerIdentity(host, certificate);
        if (hostnameError) return hostnameError;
        const publicKey = new X509Certificate(certificate.raw).publicKey.export(
          {
            type: 'spki',
            format: 'der',
          },
        );
        if (
          createHash('sha256').update(publicKey).digest('hex') !==
          policy.tlsSpkiSha256
        )
          return migrationError(
            'desktop.https_identity_mismatch',
            'HTTPS endpoint key differs from the signed migration policy',
          );
      },
    },
    siteTrust,
  );
  const signal = globalThis.AbortSignal.timeout(10_000);
  const issuer = await preflightJson(
    request,
    policy.to + '/.well-known/openid-configuration',
    signal,
  );
  const routes = {
    issuer: '',
    jwks_uri: '/oauth2/jwks',
    authorization_endpoint: '/oauth2/authorize',
    token_endpoint: '/oauth2/token',
    revocation_endpoint: '/oauth2/revoke',
    device_authorization_endpoint: '/oauth2/device_authorization',
  };
  if (
    Object.entries(routes).some(
      ([key, path]) => issuer?.[key] !== policy.to + path,
    )
  )
    throw migrationError(
      'desktop.https_identity_mismatch',
      'HTTPS platform issuer or authentication endpoints differ from the signed origin',
    );
  const jwks = await preflightJson(
    request,
    policy.to + routes.jwks_uri,
    signal,
  );
  if (
    !Array.isArray(jwks?.keys) ||
    !jwks.keys.some((key) => issuerJwkSha256(key) === policy.issuerJwkSha256)
  )
    throw migrationError(
      'desktop.https_identity_mismatch',
      'HTTPS platform signing key differs from the signed migration policy',
    );
}

/** Called by the active packaged launcher after it stops the previous DSH
 * writers. The earlier launcher already loads the new Supervisor on upgrade. */
export async function migratePlatformBinding(dir, dataHome) {
  if (basename(dirname(dir)) !== 'versions') return false;
  const root = dirname(dirname(dir));
  // A malformed or unrecoverable journal must stop startup. Only errors from
  // a clean or successfully recovered attempt are safe for the old binding.
  recoverPlatformMigration(root, dataHome);
  let journalStarted = false;
  try {
    enableDesktopSystemCa();
    const envelope = readMigrationPolicy(dir);
    if (!envelope) return false;
    const bindingFile = join(root, 'desktop-origin.json');
    const binding = optionalJson(bindingFile);
    if (
      !binding?.origin?.startsWith('http://') ||
      envelope.from !== binding.origin
    )
      return false;
    const state = installedRelease(root, dir, dataHome);
    if (
      !state ||
      !validId.test(state.previous ?? '') ||
      state.previous === state.current
    )
      return false;
    const previous = join(root, 'versions', state.previous);
    const { policy, publicKey, version } = signedMigration(
      dir,
      previous,
      envelope,
    );
    const siteTrust = loadSiteTrust(dir, { publicKey, version });
    if (siteTrust && siteTrust.origin !== policy.to)
      throw new Error('Desktop site trust and migration target differ');
    if (updateOrigin(binding.origin, binding) !== binding.confirmedOrigin)
      throw new Error('existing HTTP platform binding is not confirmed');
    const next = { ...binding, origin: policy.to };
    delete next.accessMode;
    delete next.confirmedOrigin;
    if (next.issuer !== undefined) {
      if (next.issuer !== policy.from && next.issuer !== policy.from + '/')
        throw new Error(
          'custom installation issuer requires an approved configuration',
        );
      next.issuer = policy.to;
    }
    if (
      next.network &&
      next.network.wssUrl !== policy.to.replace('https:', 'wss:') + '/net/v1/ws'
    )
      throw new Error(
        'custom installation network pins require an approved configuration',
      );

    const files = [];
    for (const name of ['patch', 'homePatch']) {
      const patch = optionalText(profileFile(dataHome, name), profileLimit);
      if (patch === undefined || patch.trim() === '') continue;
      const yaml = createRequire(join(dir, 'upstream', 'app', 'package.json'))(
        'yaml',
      );
      const after = migrateProfilePatch(patch, policy.from, policy.to, yaml);
      if (after !== patch) files.push({ name, before: patch, after });
    }
    const settings = optionalText(
      profileFile(dataHome, 'settings'),
      profileLimit,
    );
    if (settings !== undefined) {
      const value = parseStrictJson(Buffer.from(settings));
      if (value.platformOrigin === policy.from)
        files.push({
          name: 'settings',
          before: settings,
          after: JSON.stringify({ ...value, platformOrigin: policy.to }) + '\n',
        });
    }

    await preflight(policy, dir, dataHome, siteTrust);
    for (const { name, before } of files)
      if (optionalText(profileFile(dataHome, name), profileLimit) !== before)
        throw new Error('Desktop profile changed during HTTPS preflight');
    assertLocalPath(bindingFile);
    if (
      !lstatSync(bindingFile).isFile() ||
      optionalJson(bindingFile).origin !== policy.from
    )
      throw new Error('Desktop binding changed during HTTPS preflight');
    const completedAt = Date.now();
    if (completedAt >= Date.parse(policy.expiresAt))
      throw new Error(
        'Desktop HTTPS migration policy expired during preflight',
      );
    next.httpsMigration = {
      policy: envelope,
      completedAt,
      packageId: state.current,
    };
    const journal = join(root, MIGRATION_JOURNAL);
    journalStarted = true;
    durableJson(journal, { from: policy.from, to: policy.to, files });
    for (const { name, after } of files)
      durableWrite(profileFile(dataHome, name), after);
    durableJson(bindingFile, next);
    unlinkSync(journal);
    return true;
  } catch (cause) {
    if (journalStarted) recoverPlatformMigration(root, dataHome);
    throw migrationError(
      cause?.code === 'desktop.https_identity_mismatch'
        ? cause.code
        : 'desktop.https_migration_failed',
      'Desktop HTTPS migration could not complete. Check the signed site policy, endpoint and certificate chain, then restart Desktop.',
      cause,
    );
  }
}
