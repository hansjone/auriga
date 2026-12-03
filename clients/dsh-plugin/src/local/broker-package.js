import { createHash } from 'node:crypto';
import {
  readFile,
  lstat,
  readdir,
  realpath,
  mkdir,
  writeFile,
  rename,
  rm,
} from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createShellClientTransport } from './shell-client-transport.js';
import { randomUUID } from 'node:crypto';
import { fstatSync, createReadStream } from 'node:fs';
import { isatty } from 'node:tty';
import { resolve, relative, isAbsolute, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { BrokerStartupError } from './diagnostic.js';

const verifiedBrokerPackages = new Map();

/** Fixed, secret-free reason for a packaged broker attach failure.
 * @param {any} error */
export function brokerConnectFailureReason(error) {
  if (error instanceof BrokerStartupError && error.stage === 'verify_package')
    return 'broker_package_invalid';
  const message = String(error?.message ?? '');
  if (
    /broker incomplete|broker manifest invalid|broker digest|broker unlisted|broker linked|broker path escaped|incomplete broker artifact/i.test(
      message,
    )
  )
    return 'broker_package_invalid';
  if (/broker descriptor invalid/i.test(message)) return 'descriptor_invalid';
  if (/broker helper version mismatch/i.test(message)) return 'helper_mismatch';
  if (/broker startup/i.test(message)) return 'broker_startup_failed';
  if (
    /ERR_MODULE_NOT_FOUND|Cannot find module|component_missing/i.test(
      message,
    ) ||
    error?.code === 'ERR_MODULE_NOT_FOUND'
  )
    return 'component_missing';
  if (/descriptor unavailable/i.test(message)) return 'descriptor_unavailable';
  if (/shell IPC unavailable|shell IPC disconnected/i.test(message))
    return 'ipc_unavailable';
  return 'broker_connect_failed';
}

/** Emit one fixed diagnosis line for field triage; never include secrets.
 * @param {string} reason */
export function reportBrokerConnect(reason) {
  console.error(
    JSON.stringify({
      service: 'dsh-plugin',
      level: 'WARN',
      stage: 'shell_identity',
      phase: 'end',
      result: 'failure',
      state: 'unreachable',
      reason: 'shell_restarted',
      brokerConnect: reason,
      timestamp: new Date().toISOString(),
    }),
  );
}

/** Wait for the IPC handshake so lazy launcher connects surface fixed reasons.
 * @param {any} client */
export async function awaitBrokerHandshake(client) {
  if (client && typeof client.whenReady === 'function')
    await client.whenReady();
  return client;
}

/** Verify all artifact bytes before importing executable code or starting helper.
 * @param {string} directory
 * @param {'desktop'|'managed'|'managed-linux'|'desktop-linux'} target */
export async function verifyBrokerPackage(directory, target = 'desktop') {
  const dirStat = await lstat(directory);
  if (dirStat.isSymbolicLink()) throw new Error('broker linked path rejected');
  const base = await realpath(directory);
  const manifestPath = join(base, 'broker-manifest.json');
  const manifestStat = await lstat(manifestPath);
  if (manifestStat.isSymbolicLink())
    throw new Error('broker linked manifest rejected');
  const cacheable = target === 'desktop' || target === 'desktop-linux';
  const cacheKey = `${target}:${base}:${dirStat.mtimeMs}:${manifestStat.mtimeMs}:${manifestStat.size}`;
  if (cacheable) {
    const cached = verifiedBrokerPackages.get(cacheKey);
    if (cached) return cached;
  }
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const managedLinux = manifest?.target === 'managed-linux';
  const desktopLinux = manifest?.target === 'desktop-linux';
  if (
    manifest?.version !== 1 ||
    (manifest.target !== undefined && !managedLinux && !desktopLinux) ||
    (target === 'desktop' && managedLinux) ||
    (target === 'managed-linux' && !managedLinux) ||
    (target === 'desktop-linux' && !desktopLinux) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length > 10000
  )
    throw new Error('broker manifest invalid');
  const seen = new Set();
  for (const entry of manifest.files) {
    if (
      typeof entry?.path !== 'string' ||
      entry.path.includes('\\') ||
      isAbsolute(entry.path) ||
      entry.path
        .split('/')
        .some((/** @type {string} */ p) => !p || p === '.' || p === '..') ||
      seen.has(entry.path) ||
      typeof entry.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(entry.sha256)
    )
      throw new Error('broker manifest invalid');
    seen.add(entry.path);
  }
  /** @param {{path:string,sha256:string}} entry */
  async function verifyFile(entry) {
    let current = base;
    for (const part of entry.path.split('/')) {
      current = join(current, part);
      if ((await lstat(current)).isSymbolicLink())
        throw new Error('broker linked path rejected');
    }
    const path = await realpath(current),
      rel = relative(base, path);
    if (rel.startsWith('..') || isAbsolute(rel))
      throw new Error('broker path escaped');
    if (
      createHash('sha256')
        .update(await readFile(path))
        .digest('hex') !== entry.sha256
    )
      throw new Error('broker digest mismatch');
  }
  async function walk(/** @type {string} */ dir, prefix = '') {
    for (const row of await readdir(dir, { withFileTypes: true })) {
      const name = prefix + row.name;
      if (row.isSymbolicLink()) throw new Error('broker linked path rejected');
      if (row.isDirectory()) await walk(join(dir, row.name), name + '/');
      else if (name !== 'broker-manifest.json' && !seen.has(name))
        throw new Error('broker unlisted file rejected');
    }
  }
  // Workers keep I/O bounded. Drain all started work and report file failures
  // in manifest order before reporting a directory walk failure.
  let nextFile = 0;
  /** @type {{index:number,error:unknown}|undefined} */ let failure;
  const claimFile = () => (failure ? manifest.files.length : nextFile++);
  async function verifyFiles() {
    for (
      let index = claimFile();
      index < manifest.files.length;
      index = claimFile()
    ) {
      try {
        await verifyFile(manifest.files[index]);
      } catch (error) {
        if (!failure || index < failure.index) failure = { index, error };
      }
    }
  }
  const [listing] = await Promise.allSettled([
    walk(base),
    ...Array.from({ length: Math.min(8, manifest.files.length) }, verifyFiles),
  ]);
  if (failure) throw failure.error;
  if (listing.status === 'rejected') throw listing.reason;
  const required = ['schema.mjs'];
  if (desktopLinux)
    required.push('ipc.mjs', 'linux/ipc-server.mjs', 'linux/peercred');
  else if (!managedLinux) required.push('ipc.mjs', 'windows/shell-helper.exe');
  else if ([...seen].some((name) => name.startsWith('windows/')))
    throw new Error('broker managed-linux contains desktop helper files');
  if (desktopLinux && [...seen].some((name) => name.startsWith('windows/')))
    throw new Error('broker desktop-linux contains windows helper files');
  if (target !== 'desktop')
    required.push(
      'business.mjs',
      'host.mjs',
      'network.mjs',
      'platform.mjs',
      'streams.mjs',
      'team.mjs',
      'vault.mjs',
      'network-core.bundle.mjs',
      'vendor-ajv.cjs',
      ...[
        'identity/steps',
        'auth/uac-login-info',
        'auth/uac-session-binding',
        'auth/uac-control',
        'auth/standard-device',
        'plugin/shell-auth',
        'plugin/shell-auth-control',
        'plugin/shell-business',
        'plugin/local-login',
        'plugin/managed-device',
        'plugin/managed-model',
        'network/register-result',
        'network/address',
        'network/envelope',
        'network/source-control',
        'network/protocol',
        'network/keyset',
        'network/auto-renewal-v2',
        'network/send',
      ].map((name) => 'schemas/' + name + '.schema.json'),
      'schemas/plugin/shell-business-operations.json',
      ...[
        'ajv',
        'fast-deep-equal',
        'fast-uri',
        'json-schema-traverse',
        'require-from-string',
      ].map((name) => 'licenses/' + name + '.txt'),
    );
  for (const name of required)
    if (!seen.has(name)) throw new Error('broker incomplete');
  const verified = { base, manifest };
  if (cacheable) verifiedBrokerPackages.set(cacheKey, verified);
  return verified;
}

/** Only the inherited private descriptor (fd3 or parent control IPC) is accepted.
 * No environment, argv, setting, HTTP header or page may choose a helper or
 * connection capability. */
/** @type {any} */ let descriptorCache;
/** @type {Promise<any>|undefined} */ let descriptorPending;
let fd3Exhausted = false;

/** @param {any} value */
function isDescriptorObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/** @param {number} [timeoutMs] */
async function readFd3Descriptor(timeoutMs = 8000) {
  if (fd3Exhausted) return undefined;
  try {
    const stat = fstatSync(3);
    // Windows inherited anonymous pipes have no POSIX FIFO type. A regular
    // file, terminal, directory or Node's own IPC channel cannot carry this boot descriptor.
    if (
      stat.isFile() ||
      stat.isDirectory() ||
      isatty(3) ||
      /** @type {any} */ (process.channel)?.fd === 3
    ) {
      fd3Exhausted = true;
      return undefined;
    }
    if (process.platform !== 'win32' && !stat.isFIFO() && !stat.isSocket()) {
      fd3Exhausted = true;
      return undefined;
    }
    const parsed = await new Promise((resolve, reject) => {
      const input = createReadStream('', { fd: 3, autoClose: false });
      /** @type {Buffer[]} */ const parts = [];
      let size = 0;
      const timer = setTimeout(() => {
        if (size > 0) fd3Exhausted = true;
        input.destroy();
        reject(
          Object.assign(new Error('broker descriptor timeout'), {
            code: 'ETIMEDOUT',
          }),
        );
      }, timeoutMs);
      timer.unref?.();
      input.on('data', (bytes) => {
        size += bytes.length;
        if (size > 65536) {
          fd3Exhausted = true;
          input.destroy(new Error('broker descriptor limit'));
        } else parts.push(Buffer.from(bytes));
      });
      input.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      input.once('end', () => {
        clearTimeout(timer);
        fd3Exhausted = true;
        try {
          resolve(JSON.parse(Buffer.concat(parts).toString('utf8')));
        } catch (error) {
          reject(error);
        }
      });
    });
    if (isDescriptorObject(parsed)) {
      descriptorCache = parsed;
      return parsed;
    }
    return undefined;
  } catch (error) {
    const code = /** @type {any} */ (error)?.code;
    if (code === 'EBADF' || code === 'ENOENT' || code === 'EINVAL')
      fd3Exhausted = true;
    return undefined;
  }
}

/**
 * Renegotiate the shell-auth descriptor over the private parent Node IPC
 * channel when the one-shot fd3 handoff did not arrive or the plugin reloaded.
 * @param {{channel?:{connected?:boolean,send?:Function,on?:Function,off?:Function},timeoutMs?:number,attempts?:number,manualRetry?:boolean}} [options]
 */
export async function requestControlDescriptor(options = {}) {
  const channel = options.channel ?? process;
  const timeoutMs = options.timeoutMs ?? 5000;
  const attempts = options.attempts ?? 2;
  if (
    typeof channel.send !== 'function' ||
    typeof channel.on !== 'function' ||
    !channel.connected
  )
    return undefined;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (!channel.connected) return undefined;
    const requestId = randomUUID();
    const descriptor = await new Promise((resolve) => {
      let settled = false;
      /** @param {any} value */
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        channel.off?.('message', onMessage);
        channel.off?.('disconnect', onDisconnect);
        resolve(value);
      };
      const onDisconnect = () => finish(undefined);
      /** @param {any} message */
      const onMessage = (message) => {
        if (
          !message ||
          message.aurigaDesktop !== 'shell-descriptor' ||
          message.requestId !== requestId
        )
          return;
        finish(
          isDescriptorObject(message.descriptor)
            ? message.descriptor
            : undefined,
        );
      };
      const timer = setTimeout(() => finish(undefined), timeoutMs);
      timer.unref?.();
      channel.on?.('message', onMessage);
      channel.on?.('disconnect', onDisconnect);
      try {
        channel.send?.(
          {
            aurigaDesktop: 'shell-descriptor-request',
            requestId,
            ...(options.manualRetry === true ? { manualRetry: true } : {}),
          },
          (/** @type {any} */ error) => {
            if (error) finish(undefined);
          },
        );
      } catch {
        finish(undefined);
      }
    });
    if (isDescriptorObject(descriptor)) {
      descriptorCache = descriptor;
      return descriptor;
    }
    if (attempt < attempts && channel.connected) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 300);
        timer.unref?.();
      });
    }
  }
  return undefined;
}

/** @internal */
export function resetDescriptorState() {
  descriptorCache = undefined;
  descriptorPending = undefined;
  fd3Exhausted = false;
  verifiedBrokerPackages.clear();
}

async function inheritedDescriptor() {
  if (descriptorCache) return descriptorCache;
  if (descriptorPending) return descriptorPending;
  descriptorPending = (async () => {
    // Prefer the live parent Node control IPC when available to avoid waiting
    // on Windows anonymous-pipe fd3 timing races (5-8s timeouts).
    let triedControl = false;
    if (process.connected && typeof process.send === 'function') {
      triedControl = true;
      const fromControl = await requestControlDescriptor();
      if (fromControl) return fromControl;
    }
    const fromFd3 = await readFd3Descriptor(3000);
    if (fromFd3) return fromFd3;
    if (!triedControl) {
      const fromControl = await requestControlDescriptor();
      if (fromControl) return fromControl;
    }
    return undefined;
  })();
  try {
    return await descriptorPending;
  } finally {
    descriptorPending = undefined;
  }
}

/** Safely read an installation-level desktop-origin.json for binding metadata.
 * @param {string|undefined} root */
async function readVerifiedBinding(root) {
  if (!root || !isAbsolute(root)) return undefined;
  try {
    const rootStat = await lstat(root);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return undefined;
    const file = join(root, 'desktop-origin.json');
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536)
      return undefined;
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

/** Preserve installation-owned raw-credential policy and confirmed IP/HTTP
 * binding across plugin restarts. Invalid or linked prior configuration fails
 * closed rather than resetting a previously disabled policy to its permissive
 * default.
 * @param {string} root @param {any} config @param {{desktopRoot?:string}} [options] */
export async function writeBrokerInstallation(root, config, options = {}) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  if ((await lstat(root)).isSymbolicLink())
    throw new Error('broker linked installation rejected');
  const file = join(root, 'desktop-origin.json'),
    temp = join(root, randomUUID() + '.tmp');
  let previous;
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536)
      throw new Error('broker installation invalid');
    previous = JSON.parse(await readFile(file, 'utf8'));
    if (
      !previous ||
      typeof previous !== 'object' ||
      Array.isArray(previous) ||
      (Object.hasOwn(previous, 'allowRawAgentToken') &&
        typeof previous.allowRawAgentToken !== 'boolean')
    )
      throw new Error('broker installation invalid');
  } catch (error) {
    if (/** @type {any} */ (error).code !== 'ENOENT') throw error;
  }
  const desktopBinding = await readVerifiedBinding(
    options.desktopRoot ?? process.env.AURIGA_DESKTOP_ROOT,
  );
  const matchingDesktop =
    desktopBinding?.origin === config.platformOrigin
      ? desktopBinding
      : undefined;
  const matchingPrevious =
    previous?.origin === config.platformOrigin ? previous : undefined;
  const bindingSource =
    typeof config.accessMode === 'string' ||
    typeof config.confirmedOrigin === 'string'
      ? config
      : matchingDesktop &&
          (typeof matchingDesktop.accessMode === 'string' ||
            typeof matchingDesktop.confirmedOrigin === 'string')
        ? matchingDesktop
        : matchingPrevious;
  const accessMode =
    typeof bindingSource?.accessMode === 'string'
      ? bindingSource.accessMode
      : undefined;
  const confirmedOrigin =
    typeof bindingSource?.confirmedOrigin === 'string'
      ? bindingSource.confirmedOrigin
      : undefined;
  try {
    await writeFile(
      temp,
      JSON.stringify({
        origin: config.platformOrigin,
        issuer: config.issuer ?? config.platformOrigin,
        clientId: config.clientId ?? 'auriga-dsh',
        ...(accessMode ? { accessMode } : {}),
        ...(confirmedOrigin ? { confirmedOrigin } : {}),
        ...(config.network ? { network: config.network } : {}),
        ...(previous?.allowRawAgentToken !== undefined
          ? { allowRawAgentToken: previous.allowRawAgentToken }
          : {}),
      }),
      { flag: 'wx', mode: 0o600 },
    );
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

/** @param {{directory?:string,config?:any,dataHome?:string}} [options] */
export async function connectPackagedBroker(options = {}) {
  const launcherOwned =
    process.env.AURIGA_DESKTOP_AUTH_OWNER_PID === String(process.ppid);
  let descriptor = launcherOwned ? undefined : await inheritedDescriptor();
  // Older desktop launchers pass the descriptor on fd3. Only a genuinely
  // standalone Windows installation owns a separate plugin vault.
  const standalone =
    !launcherOwned &&
    !process.env.AURIGA_DESKTOP_ROOT &&
    !process.env.AURIGA_DESKTOP_AUTH_OWNER_PID &&
    process.platform === 'win32' &&
    options.config?.platformOrigin &&
    options.dataHome;
  if (!launcherOwned && !descriptor && !standalone) return undefined;
  const directory =
    options.directory ??
    fileURLToPath(new URL('../../shell-auth/', import.meta.url));
  const artifact = await verifyBrokerPackage(directory).catch((error) => {
    throw BrokerStartupError.classify('verify_package', error);
  });
  const { connectIpc } = await import(
    pathToFileURL(resolve(artifact.base, 'ipc.mjs')).href
  );
  const { requireValid } = await import(
    pathToFileURL(resolve(artifact.base, 'schema.mjs')).href
  );
  const openDescriptor = async (/** @type {any} */ descriptor) => {
    const unix =
      descriptor.transport === 'unix' || process.platform === 'linux';
    if (
      descriptor.protocolVersion !== 1 ||
      typeof descriptor.pipe !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(descriptor.capability)
    )
      throw new Error('broker descriptor invalid');
    if (unix) {
      if (
        !/[/\\]auriga-shell-[a-f0-9]{32}\.sock$/.test(descriptor.pipe) ||
        (descriptor.helperPath != null &&
          typeof descriptor.helperPath !== 'string')
      )
        throw new Error('broker descriptor invalid');
    } else {
      const helper = artifact.manifest.files.find(
        (/** @type {any} */ e) => e.path === 'windows/shell-helper.exe',
      );
      if (
        !/^auriga-shell-[a-f0-9]{32}$/.test(descriptor.pipe) ||
        typeof descriptor.helperPath !== 'string'
      )
        throw new Error('broker descriptor invalid');
      const actual = await realpath(descriptor.helperPath);
      if (
        createHash('sha256')
          .update(await readFile(actual))
          .digest('hex') !== helper.sha256
      )
        throw new Error('broker helper version mismatch');
    }
    return connectIpc(descriptor);
  };
  /** @type {import('node:child_process').ChildProcess|undefined} */ let child;
  const stop = () => {
    if (!child || child.exitCode !== null) return;
    const owned = child;
    if (owned.connected) owned.send({ action: 'close' }, () => {});
    const timer = setTimeout(() => {
      owned.kill();
    }, 5000);
    timer.unref();
    owned.once('exit', () => clearTimeout(timer));
  };
  try {
    if (!descriptor && standalone && options.dataHome) {
      const root = join(options.dataHome, 'broker-installation');
      await writeBrokerInstallation(root, options.config).catch((error) => {
        throw BrokerStartupError.classify('validate_args', error);
      });
      // Spawn only our packaged entry, with public storage paths on argv. The
      // descriptor arrives exclusively on the inherited Node IPC pipe.
      child = spawn(
        process.execPath,
        [
          fileURLToPath(new URL('./broker-launcher.js', import.meta.url)),
          root,
          options.dataHome,
        ],
        {
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        },
      );
      descriptor = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          cleanup();
          reject(new BrokerStartupError('attach_ipc', 'timeout'));
        }, 15000);
        const failed = (/** @type {unknown} */ error) => {
          cleanup();
          reject(BrokerStartupError.classify('attach_ipc', error));
        };
        const received = (/** @type {any} */ message) => {
          cleanup();
          if (message?.unavailable === true)
            reject(new BrokerStartupError(message.stage, message.reason));
          else if (message?.descriptor) resolve(message.descriptor);
          else
            reject(new BrokerStartupError('attach_ipc', 'ipc_attach_failed'));
        };
        const cleanup = () => {
          clearTimeout(timer);
          child?.off('error', failed);
          child?.off('exit', failed);
          child?.off('message', received);
        };
        child?.once('error', failed);
        child?.once('exit', failed);
        child?.once('message', received);
      });
    }
    const ipc = launcherOwned
      ? createShellClientTransport(
          async (manualRetry) => {
            // Keep a single attempt here: requestControlDescriptor()'s inter-attempt
            // sleep is unref'd, which can let a stdio-ignore IPC child exit before
            // the first snapshot settles (installer shell-owner windows coverage).
            const next = await requestControlDescriptor({
              attempts: 1,
              manualRetry,
            });
            // Lazy connect runs on the first snapshot; report here so field
            // triage is not limited to connectPackagedBroker()'s own throw path.
            if (!next) reportBrokerConnect('descriptor_unavailable');
            return next;
          },
          async (next) => {
            let client;
            try {
              client = await openDescriptor(next);
              return await awaitBrokerHandshake(client);
            } catch (error) {
              reportBrokerConnect(brokerConnectFailureReason(error));
              try {
                client?.close?.();
              } catch {
                /* best effort */
              }
              throw error;
            }
          },
        )
      : await openDescriptor(descriptor);
    if (child) {
      const close = ipc.close.bind(ipc);
      ipc.close = () => {
        close();
        stop();
      };
      child.once('exit', close);
      child.on('error', close);
    }
    return {
      ipc,
      validate: requireValid,
      operations: JSON.parse(
        await readFile(
          join(artifact.base, 'schemas/plugin/shell-business-operations.json'),
          'utf8',
        ),
      ).operations,
    };
  } catch (error) {
    stop();
    throw error;
  }
}
