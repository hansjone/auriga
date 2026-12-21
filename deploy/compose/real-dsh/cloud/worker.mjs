import {
  mkdtempSync,
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { frames, send } from './channel.mjs';
import { catalogRelay } from './catalog.mjs';
import { networkRelay } from './network.mjs';
import { idleCollector } from './activity.mjs';

function cloudNetworkDeviceId(scope) {
  const tenantId = process.env.AURIGA_TENANT_ID || '';
  const instanceId = process.env.AURIGA_INSTANCE_ID || '';
  const deploymentId = process.env.AURIGA_CLOUD_DEPLOYMENT_ID || '';
  if (!tenantId || !instanceId || !deploymentId) return '';
  const sum = createHash('sha256')
    .update(
      ['auriga/network/v1', tenantId, instanceId, deploymentId, scope].join('/'),
    )
    .digest();
  sum[6] = (sum[6] & 15) | 0x80;
  sum[8] = (sum[8] & 63) | 0x80;
  return sum
    .toString('hex', 0, 16)
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

const base = '/home/dsh/maintenance';

// The provider name is part of the desktop installation receipt protocol.
// Its root is local to this member, never the maintenance or another user's HOME.
export function workerPatch(home, port) {
  const template = readFileSync(
    new URL('./web.patch.yml', import.meta.url),
    'utf8',
  );
  if (home === base) {
    return (
      template +
      `
- insert:
    - id: auriga-shared-skills
      name: '@deepseek-ai/dsh-skill-filesystem'
      config:
        providerName: auriga-shared
        includeDefaultRoots: false
        customSkillDirs:
          - ${base}/.dsh/auriga/skills-active/current
        watch: true
`
    );
  }
  if (
    !/^\/home\/dsh\/members\/[a-f0-9-]{36}$/.test(home) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw new Error('Invalid member patch');
  return (
    template.replaceAll(base, home).replace('port: 7860', 'port: ' + port) +
    `
- insert:
    - id: auriga-shared-skills
      name: '@deepseek-ai/dsh-skill-filesystem'
      config:
        providerName: auriga-shared
        includeDefaultRoots: false
        customSkillDirs:
          - ${home}/.dsh/auriga/skills-active/current
        watch: true
    - id: auriga-instance-shared-skills
      name: '@deepseek-ai/dsh-skill-filesystem'
      config:
        providerName: auriga-instance-shared
        includeDefaultRoots: false
        customSkillDirs:
          - ${base}/.dsh/auriga/skills-active/current
        watch: true
`
  );
}
async function localPort() {
  const probe = createServer((s) => s.destroy());
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

export async function startWorker(
  start,
  member,
  exit,
  catalog = false,
  { shared = false, paused = false, postgres = null } = {},
) {
  const port = member ? await localPort() : 7860;
  let home = base;
  if (member) {
    const members = '/home/dsh/members';
    mkdirSync(members, { recursive: true, mode: 0o700 });
    if (!lstatSync(members).isDirectory() || !/^[a-f0-9-]{36}$/.test(member))
      throw new Error('Invalid member home');
    home = members + '/' + member;
  }
  const dir = mkdtempSync('/tmp/auriga-');
  const patch = dir + '/web.patch.yml',
    channel = dir + '/control.sock';
  const waiting = Promise.withResolvers(),
    stopped = Promise.withResolvers();
  // An interrupted start may finish after the owner disconnected.
  waiting.promise.catch(() => {});
  let closed = false,
    child,
    control,
    cookie,
    killTimer,
    readyTimer,
    ended = false;
  const fail = () => {
    if (!closed) shutdown();
  };
  const worker = {
    port,
    member,
    ready: waiting.promise,
    stopped: stopped.promise,
    stop: shutdown,
    get cookie() {
      return closed ? undefined : cookie;
    },
    grant: null,
  };
  if (shared) worker.idle = idleCollector(shutdown);
  let sequence = 0,
    transition;
  worker.setMessaging = (paused) => {
    if (member || closed || !cookie || !control || transition)
      throw new Error();
    const change = Promise.withResolvers();
    const timer = setTimeout(
      () => change.reject(new Error('Network control unavailable')),
      4500,
    );
    transition = { ...change, sequence: ++sequence, paused };
    try {
      send(control, { paused, sequence });
    } catch (error) {
      change.reject(error);
    }
    return change.promise.finally(() => {
      clearTimeout(timer);
      transition = undefined;
    });
  };
  const market = dir + '/market.sock';
  if (catalog) worker.catalog = catalogRelay(worker, market, fail);
  const networkSock = dir + '/network.sock';
  worker.network = networkRelay(worker, networkSock, fail);
  const ipc = createServer((client) => {
    client.on('error', () => client.destroy());
    if (closed || control) return client.destroy();
    control = client;
    client.on('close', () => {
      if (control !== client) return;
      control = undefined;
      cookie = undefined;
      fail();
    });
    frames(client, (row) => {
      if (closed) throw new Error();
      if (!cookie) {
        if (
          row?.ready !== true ||
          typeof row.cookie !== 'string' ||
          !/^dsh-auth-[^=;\s]+=[^;\s]{1,4096}$/.test(row.cookie)
        )
          throw new Error();
        cookie = row.cookie;
        clearTimeout(readyTimer);
        waiting.resolve(worker);
        return;
      }
      if (!member && row?.request === undefined) {
        if (
          transition &&
          row?.sequence === transition.sequence &&
          row.failed === true
        ) {
          transition.reject(new Error('Network control rejected'));
          return;
        }
        if (
          transition &&
          row?.sequence === transition.sequence &&
          row.paused === transition.paused
        )
          transition.resolve();
        return;
      }
      const grant = worker.grant;
      if (
        shared &&
        typeof row?.idle === 'boolean' &&
        Object.keys(row).length === 1
      ) {
        worker.idle.sample(grant, row.idle);
        return;
      }
      if (!/^[a-f0-9]{64}$/.test(row?.request)) throw new Error();
      if (!member && (!grant || !grant.active || grant.audience !== 'portal')) {
        // Admin maintenance or unassigned main worker never borrows member credentials.
        send(control, {
          request: row.request,
          state: 'absent',
          expiresAt: Date.now() + 30000,
        });
        return;
      }
      if (
        !grant ||
        !grant.active ||
        grant.requests.size >= 64 ||
        grant.requests.has(row.request)
      )
        throw new Error();
      grant.requests.add(row.request);
      worker.idle?.touch();
      send(grant.socket, { request: row.request });
    });
  });
  worker.answer = (reply) => {
    const activeGrant = worker.grant;
    if (
      !control ||
      closed ||
      activeGrant?.audience !== 'portal' ||
      !activeGrant.requests.delete(reply?.request)
    )
      throw new Error();
    send(control, reply);
  };
  function signal(name) {
    if (!child?.pid || ended) return;
    try {
      process.kill(-child.pid, name);
    } catch (e) {
      if (e.code !== 'ESRCH') throw e;
    }
  }
  function shutdown() {
    if (closed) return stopped.promise;
    closed = true;
    clearTimeout(readyTimer);
    waiting.reject(new Error('Cloud client unavailable'));
    transition?.reject(new Error('Network control stopped'));
    control?.destroy();
    worker.catalog?.close();
    worker.network?.close();
    ipc.close();
    exit(worker);
    if (!child?.pid || ended) cleanup();
    else {
      signal('SIGTERM');
      killTimer = setTimeout(() => signal('SIGKILL'), 3500);
    }
    return stopped.promise;
  }
  function cleanup() {
    clearTimeout(killTimer);
    // Only our fixed transient files, never follow a user-created symlink.
    try {
      unlinkSync(patch);
    } catch {}
    try {
      rmdirSync(dir);
    } catch {}
    stopped.resolve();
  }
  try {
    writeFileSync(patch, workerPatch(home, port), { flag: 'wx', mode: 0o600 });
    ipc.listen(channel);
    await once(ipc, 'listening');
    ipc.on('error', fail);
    chmodSync(channel, 0o600);
    await worker.catalog?.listen();
    await worker.network?.listen();
    let pgEnv = {};
    if (postgres) {
      const targetUser = member || 'maintenance';
      try {
        await postgres.ensureUserDatabase(targetUser);
      } catch (error) {
        console.warn(
          `[auriga-cloud-pg] failed to ensure database for ${targetUser}: ${error.message}`,
        );
      }
      pgEnv = postgres.envFor(targetUser);
    }
    child = start(home, patch, {
      ...pgEnv,
      AURIGA_CLOUD_CHANNEL: channel,
      AURIGA_CLOUD_PORT: String(port),
      AURIGA_CLOUD_MEMBER: member ? '1' : '0',
      AURIGA_CLOUD_SHARED: shared ? '1' : '0',
      AURIGA_CLOUD_NETWORK_PAUSED: paused ? '1' : '0',
      AURIGA_CLOUD_MARKET: worker.catalog ? market : '',
      AURIGA_CLOUD_NETWORK: worker.network ? networkSock : '',
      AURIGA_CLOUD_NETWORK_DEVICE: cloudNetworkDeviceId(member || 'default'),
      AURIGA_CLOUD_OWNER: member || process.env.AURIGA_INSTANCE_ID || '',
    });
    child.once('error', fail);
    child.once('exit', () => {
      signal('SIGKILL');
      ended = true;
      if (!closed) shutdown();
      else cleanup();
    });
    readyTimer = setTimeout(fail, 35000);
    return worker;
  } catch (error) {
    shutdown();
    throw error;
  }
}
