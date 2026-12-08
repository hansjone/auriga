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
} from './network-proxy.mjs';
import { updateOrigin } from './platform-origin.mjs';
import {
  issuerJwkSha256,
  MIGRATION_FILE,
  verifyMigrationPolicy,
} from './platform-migration-policy.mjs';

const journalName = 'desktop-origin-migration.json';
const profileFiles = {
  patch: 'cordis.patch.yml',
  settings: 'auriga-settings/settings.json',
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

function profileFile(dataHome, name) {
  return join(dataHome, 'profiles', 'auriga', profileFiles[name]);
}

// Edit only the literal scalars on the Auriga row, preserving user YAML, comments,
// ordering, custom tags and all other plugin configuration.
export function migrateProfilePatch(source, from, to, yaml) {
  const doc = yaml.parseDocument(source, {
    uniqueKeys: true,
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value) => value }],
  });
  if (doc.errors.length || !yaml.isSeq(doc.contents))
    throw new Error('invalid Desktop Cordis patch');
  const rows = doc.contents.items.filter(
    (row) => yaml.isMap(row) && row.get('id') === 'auriga-dsh',
  );
  const changes = [];
  for (const row of rows) {
    const config = row.getIn(['config', 'connect'], true);
    if (
      !yaml.isMap(config) ||
      ![from, from + '/'].includes(config.get('platformOrigin')) ||
      ![from, from + '/'].includes(config.get('issuer'))
    )
      continue;
    for (const [key, value] of [
      ['platformOrigin', to],
      ['issuer', to],
      ['allowLocalHttp', false],
    ]) {
      const item = config.get(key, true);
      if (!item && key === 'allowLocalHttp') continue;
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
  const journal = join(root, journalName);
  const saved = optionalJson(journal, 8 * profileLimit);
  if (!saved) return false;
  if (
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
  if (binding.origin === saved.from) {
    for (const { name, before, after } of saved.files) {
      const file = profileFile(dataHome, name);
      const current = optionalText(file, 2 * profileLimit);
      if (current === after) durableWrite(file, before);
      // Preserve a user edit made after an interrupted migration.
    }
  }
  unlinkSync(journal);
  return true;
}

async function preflight(policy, dir, dataHome) {
  const store = createProxyConfigStore({
    dataHome,
    defaultsFile: bundledDefaultsPath(dir),
  });
  const request = createControlledFetch(() => store.get().config, {
    checkServerIdentity(host, certificate) {
      const hostnameError = tls.checkServerIdentity(host, certificate);
      if (hostnameError) return hostnameError;
      const publicKey = new X509Certificate(certificate.raw).publicKey.export({
        type: 'spki',
        format: 'der',
      });
      if (
        createHash('sha256').update(publicKey).digest('hex') !==
        policy.tlsSpkiSha256
      )
        return migrationError(
          'desktop.https_identity_mismatch',
          'HTTPS endpoint key differs from the signed migration policy',
        );
    },
  });
  const response = await request(policy.to + '/oauth2/jwks', {
    redirect: 'manual',
    signal: globalThis.AbortSignal.timeout(10_000),
  });
  if (
    response.status !== 200 ||
    !/^application\/(?:jwk-set\+)?json\b/i.test(
      response.headers.get('content-type') ?? '',
    )
  ) {
    await response.body?.cancel();
    throw new Error('HTTPS endpoint did not return the platform signing keys');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('HTTPS platform returned an empty key set');
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 32768) {
      await reader.cancel();
      throw new Error('HTTPS platform signing key response exceeds its limit');
    }
    chunks.push(value);
  }
  const jwks = parseStrictJson(Buffer.concat(chunks));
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
  let journalStarted = false;
  try {
    recoverPlatformMigration(root, dataHome);
    enableDesktopSystemCa();
    const policyFile = join(dir, 'auriga', 'runtime', MIGRATION_FILE);
    const envelope = optionalJson(policyFile, 8192);
    if (!envelope) return false;
    const bindingFile = join(root, 'desktop-origin.json');
    const binding = optionalJson(bindingFile);
    if (!binding?.origin?.startsWith('http://')) return false;
    const state = optionalJson(join(root, 'install.json'));
    if (
      state?.current !== basename(dir) ||
      !validId.test(state.previous ?? '') ||
      !validId.test(state.current) ||
      state.previous === state.current ||
      resolve(dataHome) !== resolve(state.dataHome)
    )
      return false;
    const publicKey = optionalText(
      join(
        root,
        'versions',
        state.previous,
        'auriga',
        'runtime',
        'release-public-key.txt',
      ),
      4096,
    );
    if (!publicKey)
      throw new Error('previous Desktop release has no signing key');
    const { bundleVersion: version } = optionalJson(
      join(dir, 'manifest.json'),
      4 * profileLimit,
    );
    const policy = verifyMigrationPolicy(envelope, { publicKey, version });
    if (policy.from !== binding.origin) return false;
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
    const patch = optionalText(profileFile(dataHome, 'patch'), profileLimit);
    if (patch !== undefined) {
      const yaml = createRequire(join(dir, 'upstream', 'app', 'package.json'))(
        'yaml',
      );
      const after = migrateProfilePatch(patch, policy.from, policy.to, yaml);
      if (after !== patch) files.push({ name: 'patch', before: patch, after });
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

    await preflight(policy, dir, dataHome);
    for (const { name, before } of files)
      if (optionalText(profileFile(dataHome, name), profileLimit) !== before)
        throw new Error('Desktop profile changed during HTTPS preflight');
    assertLocalPath(bindingFile);
    if (
      !lstatSync(bindingFile).isFile() ||
      optionalJson(bindingFile).origin !== policy.from
    )
      throw new Error('Desktop binding changed during HTTPS preflight');
    const journal = join(root, journalName);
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
      'Desktop HTTPS migration could not complete. Check the signed site policy, endpoint and OS/browser CA trust, then restart Desktop.',
      cause,
    );
  }
}
