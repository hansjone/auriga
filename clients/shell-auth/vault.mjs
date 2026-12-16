import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  chmodSync,
} from 'node:fs';
import { basename, dirname, resolve, parse, join } from 'node:path';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  randomUUID,
} from 'node:crypto';

export function safePath(path) {
  path = resolve(path);
  const root = parse(path).root;
  let current = root;
  for (const part of path.slice(root.length).split(/[\\/]/).filter(Boolean)) {
    current = join(current, part);
    if (existsSync(current) && lstatSync(current).isSymbolicLink())
      throw new Error('reparse path rejected');
  }
  return path;
}
function secureHelperCode(error) {
  const stderr =
    typeof error?.stderr === 'string'
      ? error.stderr
      : Buffer.isBuffer(error?.stderr)
        ? error.stderr.toString('utf8')
        : '';
  const match = /\b(secure:[a-z_]+)\b/.exec(stderr);
  return match ? match[1] : null;
}

export function privateDirectory(path, helper) {
  safePath(path);
  const existed = existsSync(path);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  safePath(path);
  try {
    if (process.platform === 'win32') {
      if (!helper || !existsSync(helper))
        throw new Error('Windows shell helper required');
      try {
        execFileSync(helper, ['secure', path], {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (error) {
        const code = secureHelperCode(error);
        if (code === 'secure:reparse') throw new Error('reparse path rejected');
        if (code) throw new Error(`secure failed (${code})`);
        throw error;
      }
    } else if (process.platform === 'linux') {
      chmodSync(path, 0o700);
      if (lstatSync(path).uid !== process.getuid())
        throw new Error('wrong directory owner');
    } else {
      chmodSync(path, 0o700);
      if (lstatSync(path).uid !== process.getuid())
        throw new Error('wrong directory owner');
    }
  } catch (error) {
    // Never leave a freshly created half-hardened directory behind to poison later launches.
    if (
      !existed &&
      !/reparse path rejected/.test(String(error?.message ?? ''))
    ) {
      try {
        if (existsSync(path) && readdirSync(path).length === 0) rmdirSync(path);
      } catch {
        /* Keep the original hardening error. */
      }
    }
    throw error;
  }
  return path;
}

function quarantineBrokenDirectory(target) {
  safePath(target);
  if (!existsSync(target)) return true;
  if (!lstatSync(target).isDirectory()) return false;
  try {
    if (readdirSync(target).length === 0) {
      rmdirSync(target);
      return !existsSync(target);
    }
  } catch {
    /* Fall through to rename quarantine when unreadable or non-empty. */
  }
  const broken = join(
    dirname(target),
    `.broken-${basename(target)}-${randomUUID().slice(0, 8)}`,
  );
  renameSync(target, broken);
  return !existsSync(target);
}

const RECOVERABLE_ACL_ERROR_RE =
  /\bsecure:(?:owner_mismatch|acl_unprotected|acl_inherited|acl_deny|acl_extra_sid|acl_missing_user|access_denied|privilege_denied)\b|wrong directory owner/;

function ensurePrivateWithRecovery(target, helper) {
  try {
    return privateDirectory(target, helper);
  } catch (error) {
    const message = String(error?.message ?? '');
    // Only quarantine and recreate when the failure explicitly points to
    // directory ACL/ownership corruption — never discard a healthy vault on
    // transient helper crashes, timeouts, or AV blocks.
    if (!RECOVERABLE_ACL_ERROR_RE.test(message) || !existsSync(target))
      throw error;
    try {
      if (quarantineBrokenDirectory(target))
        return privateDirectory(target, helper);
    } catch {
      /* Preserve the initial hardening failure below. */
    }
    throw error;
  }
}

/**
 * Harden the primary private directory; if that location cannot be protected
 * (for example, non-NTFS volume, OneDrive reparse point, or admin-owned folder
 * on a custom drive), quarantine any broken local directory and fall back to a
 * per-user local NTFS directory that still passes the exact same fail-closed ACL hardening.
 */
export function resolvePrivateDirectory(primaryPath, helper, fallbackPaths) {
  const primary = resolve(primaryPath);
  try {
    return ensurePrivateWithRecovery(primary, helper);
  } catch (error) {
    if (/Windows shell helper required/.test(String(error?.message ?? '')))
      throw error;
    const candidates = (
      Array.isArray(fallbackPaths) ? fallbackPaths : [fallbackPaths]
    )
      .filter(Boolean)
      .map((candidate) => resolve(candidate))
      .filter((candidate) => candidate !== primary);
    let lastFallbackError = null;
    for (const candidate of candidates) {
      try {
        return ensurePrivateWithRecovery(candidate, helper);
      } catch (candidateError) {
        lastFallbackError = candidateError;
      }
    }
    if (lastFallbackError) {
      const primaryMessage = String(error?.message ?? '');
      const fallbackMessage = String(lastFallbackError?.message ?? '');
      if (
        !/\bsecure:[a-z_]+\b/.test(primaryMessage) &&
        /\bsecure:[a-z_]+\b/.test(fallbackMessage)
      )
        throw lastFallbackError;
      if (error && typeof error === 'object')
        error.fallbackError = lastFallbackError;
    }
    throw error;
  }
}

const LINUX_SEAL_PREFIX = Buffer.from('auriga.shell-auth.aes.v1\0');

/** AES-256-GCM seal for Linux: key lives in a 0600 file under the vault dir. */
export function linuxSeal(key, plaintext) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([LINUX_SEAL_PREFIX, iv, tag, body]);
}

export function linuxUnseal(key, sealed) {
  if (
    sealed.length < LINUX_SEAL_PREFIX.length + 12 + 16 + 1 ||
    !sealed.subarray(0, LINUX_SEAL_PREFIX.length).equals(LINUX_SEAL_PREFIX)
  )
    throw new Error('invalid sealed credentials');
  const iv = sealed.subarray(
    LINUX_SEAL_PREFIX.length,
    LINUX_SEAL_PREFIX.length + 12,
  );
  const tag = sealed.subarray(
    LINUX_SEAL_PREFIX.length + 12,
    LINUX_SEAL_PREFIX.length + 28,
  );
  const body = sealed.subarray(LINUX_SEAL_PREFIX.length + 28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

export class Vault {
  constructor(directory, helper, { alreadySecured = false } = {}) {
    const resolved = resolve(directory);
    this.directory = alreadySecured
      ? safePath(resolved)
      : privateDirectory(resolved, helper);
    this.helper = helper;
    this.file =
      process.platform === 'win32'
        ? join(this.directory, 'credentials.dpapi')
        : join(this.directory, 'credentials.sealed');
    this.keyFile = join(this.directory, 'credentials.key');
  }
  linuxKey() {
    safePath(this.keyFile);
    if (existsSync(this.keyFile)) {
      const key = readFileSync(this.keyFile);
      if (key.length !== 32) throw new Error('invalid vault key');
      const st = lstatSync(this.keyFile);
      if (st.uid !== process.getuid() || (st.mode & 0o077) !== 0)
        throw new Error('vault key permissions');
      return key;
    }
    const key = randomBytes(32);
    const temp = join(this.directory, randomUUID() + '.key.tmp');
    try {
      writeFileSync(temp, key, { flag: 'wx', mode: 0o600 });
      renameSync(temp, this.keyFile);
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
    }
    return key;
  }
  crypt(mode, value) {
    if (process.platform === 'linux') {
      const key = this.linuxKey();
      return mode === 'protect'
        ? linuxSeal(key, value)
        : linuxUnseal(key, value);
    }
    if (process.platform !== 'win32')
      throw new Error('protected credential storage unavailable on this OS');
    return Buffer.from(
      execFileSync(this.helper, [mode], {
        input: value.toString('base64') + '\n',
        windowsHide: true,
        maxBuffer: 2097152,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
        .toString()
        .trim(),
      'base64',
    );
  }
  // Keep the installation key independent of logout and credential recovery.
  networkRegistration(origin, issuer, { tenant, owner, endpoint }) {
    if (
      ![tenant, owner, endpoint].every(
        (id) =>
          typeof id === 'string' &&
          /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id),
      )
    )
      throw new Error('invalid registration scope');
    const scope = createHash('sha256')
      .update(JSON.stringify([origin, issuer, tenant, owner]))
      .digest('hex');
    const file = safePath(
      join(this.directory, 'network-identity-' + scope + '.sealed'),
    );
    if (!existsSync(file)) {
      const { privateKey } = generateKeyPairSync('ed25519');
      const record = Buffer.concat([
        Buffer.from(scope, 'hex'),
        privateKey.export({ type: 'pkcs8', format: 'der' }),
      ]);
      const temp = join(this.directory, randomUUID() + '.tmp');
      try {
        writeFileSync(temp, this.crypt('protect', record), {
          flag: 'wx',
          mode: 0o600,
          flush: true,
        });
        try {
          linkSync(temp, file);
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
        }
      } finally {
        if (existsSync(temp)) unlinkSync(temp);
      }
    }
    const stat = lstatSync(safePath(file));
    if (!stat.isFile() || stat.size > 16384)
      throw new Error('invalid installation record');
    const record = this.crypt('unprotect', readFileSync(file));
    if (record.subarray(0, 32).toString('hex') !== scope)
      throw new Error('installation scope mismatch');
    const der = record.subarray(32);
    const privateKey = createPrivateKey({
      key: der,
      type: 'pkcs8',
      format: 'der',
    });
    if (
      privateKey.asymmetricKeyType !== 'ed25519' ||
      !privateKey.export({ type: 'pkcs8', format: 'der' }).equals(der)
    )
      throw new Error('invalid installation key');
    const publicKey = createPublicKey(privateKey).export({ format: 'jwk' }).x;
    const signature = sign(
      null,
      Buffer.from(['auriga-network-register-v1', tenant, endpoint].join('\n')),
      privateKey,
    ).toString('base64url');
    return { publicKey, signature };
  }
  async load() {
    safePath(this.file);
    if (!existsSync(this.file)) return null;
    if (lstatSync(this.file).size > 1048576) throw new Error('vault limit');
    const encrypted = readFileSync(this.file);
    let plaintext;
    try {
      plaintext = this.crypt('unprotect', encrypted);
    } catch (error) {
      if (process.platform !== 'win32' || error.status !== 3) throw error;
      // Only discard rejected DPAPI data if CurrentUser storage itself works.
      const probe = randomBytes(32);
      if (!this.crypt('unprotect', this.crypt('protect', probe)).equals(probe))
        throw new Error('protected credential storage unavailable');
      try {
        plaintext = this.crypt('unprotect', encrypted);
      } catch (retryError) {
        if (retryError.status !== 3) throw retryError;
        safePath(this.file);
        if (!readFileSync(this.file).equals(encrypted))
          throw new Error('vault changed');
        // The unreadable record could be an explicit logout. Restore the
        // existing signed-out state atomically, including across restarts.
        const recovered = { manualLoginRequired: true, revocations: [] };
        await this.save(recovered);
        return recovered;
      }
    }
    return JSON.parse(plaintext.toString('utf8'));
  }
  async save(value) {
    safePath(this.directory);
    safePath(this.file);
    const encrypted = this.crypt('protect', Buffer.from(JSON.stringify(value)));
    const temp = join(dirname(this.file), randomUUID() + '.tmp');
    try {
      writeFileSync(temp, encrypted, { flag: 'wx', mode: 0o600 });
      renameSync(temp, this.file);
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
    }
  }
}
