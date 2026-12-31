import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import {
  deployment,
  publicKeys,
  authenticate,
  send,
  frames,
} from './channel.mjs';
import { clearStaleSocket } from './readiness.mjs';
import { startWorker } from './worker.mjs';
import { messagingGuard } from './messaging.mjs';

export function grantID(actor) {
  return [
    actor.audience,
    actor.route,
    actor.member,
    actor.session,
    actor.revision,
  ].join('/');
}

export function controller(
  start,
  shutdown,
  messaging,
  spawn = startWorker,
  postgres = null,
) {
  const workers = new Map(),
    grants = new Map();
  // Keep the main profile, but never allow an old task to outlive a
  // browser identity change and spend the replacement user's quota.
  let mainQueue = Promise.resolve();
  let replacing;
  // null reserves the main profile and excludes all incoming leases while
  // it is rebuilt. A member restart reserves only its own profile.
  const restarting = new Set();
  const admitting = new Set();
  let closing = false;
  function release(grant) {
    if (!grant.active) return;
    grant.active = false;
    grants.delete(grant.key);
    grant.socket.destroy();
    for (const stream of grant.streams) stream.destroy();
    for (const stream of grant.catalogStreams) stream.destroy();
    for (const stream of grant.networkStreams) stream.destroy();
    if (grant.worker?.grant === grant) {
      grant.worker.grant = null;
      if (grant.worker.member) grant.worker.stop();
    }
  }
  function onExit(worker) {
    for (const grant of grants.values())
      if (grant.worker === worker) release(grant);
    if (
      !worker.member &&
      !closing &&
      replacing !== worker &&
      !restarting.has(null)
    )
      shutdown();
  }
  function create(member, catalog = false, shared = false) {
    const entry = spawn(start, member, onExit, catalog, {
      shared,
      paused: messaging.paused,
      postgres,
    });
    workers.set(member, entry);
    const clear = () => {
      if (workers.get(member) === entry) workers.delete(member);
    };
    entry.then((w) => w.stopped.then(clear), clear);
    return entry;
  }
  async function acquire(actor, socket) {
    const key = grantID(actor);
    const member = actor.operation === 'SHARED' ? actor.member : null;
    if (
      closing ||
      restarting.has(null) ||
      restarting.has(member) ||
      grants.has(key) ||
      socket.destroyed ||
      !messaging.admits(actor)
    )
      throw new Error();
    const grant = {
      key,
      member,
      audience: actor.audience,
      catalog: actor.catalog === true,
      network: actor.network === true,
      revision: actor.revision,
      socket,
      active: true,
      worker: null,
      streams: new Set(),
      catalogStreams: new Set(),
      networkStreams: new Set(),
      requests: new Set(),
    };
    grants.set(key, grant);
    socket.once('close', () => release(grant));
    socket.once('end', () => release(grant));
    frames(socket, (reply) => {
      if (
        !grant.active ||
        grant.audience !== 'portal' ||
        grant.worker?.grant !== grant
      )
        throw new Error();
      grant.worker.answer(reply);
    });
    // ADR 0026: exclusive (LEASE) and admin maintenance share the resident main
    // worker with single-active-grant mutual exclusion so tokens and credentials
    // can never cross between sessions; only multi-user SHARED spawns a member worker.
    admitting.add(grant);
    let worker;
    try {
      // Single writer per persistent profile. A new platform session can
      // replace the previous one only after its process group has exited.
      while (workers.has(member)) {
        worker = await workers.get(member);
        if (closing || !grant.active) throw new Error();
        if (!member) break;
        if (worker.grant) {
          if (BigInt(worker.grant.revision) > BigInt(actor.revision))
            throw new Error();
          release(worker.grant);
        }
        await worker.stop();
      }
      if (closing || !grant.active || !messaging.admits(actor))
        throw new Error();
      if (member)
        worker = await create(
          member,
          actor.catalog,
          actor.operation === 'SHARED',
        );
      // A replacement can fail to start (e.g. a broken plugin). A later
      // authorized entry may retry without restarting the container.
      if (!member && !worker) {
        restarting.add(null);
        try {
          worker = await replaceMain();
        } finally {
          restarting.delete(null);
        }
      }
      if (!member && worker.grant) {
        if (
          worker.grant.audience === 'portal' &&
          actor.audience === 'portal' &&
          BigInt(worker.grant.revision) > BigInt(actor.revision)
        )
          throw new Error();
        release(worker.grant);
      }
      if (!member) {
        const owner = [actor.audience, actor.member, actor.session].join('/');
        if (worker.modelOwner && worker.modelOwner !== owner) {
          replacing = worker;
          try {
            await worker.stop();
          } finally {
            replacing = undefined;
          }
          if (closing) throw new Error();
          worker = await create(null, true);
        }
        worker.modelOwner = owner;
        if (!grant.active || closing || !messaging.admits(actor))
          throw new Error();
      }
      grant.worker = worker;
      worker.grant = grant;
      if (!grant.active || closing) {
        if (member) worker.stop();
        throw new Error();
      }
      await worker.ready;
      if (!grant.active || closing || !worker.cookie) throw new Error();
      send(socket, { ready: true });
      grant.ready = true;
    } catch (error) {
      release(grant);
      throw error;
    } finally {
      admitting.delete(grant);
    }
  }
  async function replaceMain() {
    const worker = await create(null, true);
    try {
      await worker.ready;
      if (closing || !worker.cookie) throw new Error();
      return worker;
    } catch (error) {
      await worker.stop();
      throw error;
    }
  }
  async function restart(actor, socket) {
    const all = actor.operation === 'RESTART_ALL';
    if (
      closing ||
      socket.destroyed ||
      actor.audience !== (all ? 'admin' : 'portal')
    )
      throw new Error();
    const busy = () => {
      send(socket, { ready: false, busy: true });
      socket.end();
    };
    if (
      restarting.has(null) ||
      restarting.has(actor.member) ||
      messaging.changing ||
      messaging.uncertain
    )
      return busy();
    // A self request has no target field. Resolve the current signed lease
    // before the first await and never fall back to the main worker.
    const grant = grants.get(grantID(actor));
    if (
      !all &&
      (!grant?.ready ||
        !grant.active ||
        grant.socket.destroyed ||
        grant.worker?.grant !== grant ||
        !grant.worker.cookie ||
        grant.worker.member !== grant.member ||
        (grant.member !== null && grant.member !== actor.member) ||
        !messaging.admits(actor))
    )
      throw new Error();
    const member = all ? null : grant.member;
    if (
      (!member && (restarting.size || admitting.size)) ||
      (member && Array.from(admitting).some((g) => g.member === member))
    )
      return busy();
    restarting.add(member);
    try {
      if (member) {
        // release initiates shutdown. A future SHARED lease starts a new
        // worker on demand, only after this process group has exited.
        release(grant);
        await grant.worker.stopped;
      } else {
        const targets = all ? [...workers.values()] : [workers.get(null)];
        if (all) {
          for (const g of grants.values()) release(g);
        } else release(grant);
        await Promise.all(targets.map(async (entry) => (await entry).stop()));
        if (closing) throw new Error();
        await replaceMain();
      }
      if (closing) throw new Error();
      send(socket, { ready: true, restarted: true });
      socket.end();
    } finally {
      restarting.delete(member);
    }
  }
  async function changeMessaging(actor, socket) {
    const grant = grants.get(grantID(actor));
    // The signed command must refer to a live maintenance worker. A revoked
    // member's process group must finish exiting before the transition.
    if (
      closing ||
      actor.audience !== 'admin' ||
      !grant?.ready ||
      !grant.active ||
      grant.worker.member ||
      !grant.worker.cookie ||
      socket.destroyed
    )
      throw new Error();
    if (workers.size !== 1 || messaging.changing) {
      send(socket, { ready: false, busy: true });
    } else {
      await messaging.set(
        actor.operation === 'PAUSE',
        actor.accessRevision,
        grant.worker.setMessaging,
      );
      if (closing || !grant.active || socket.destroyed) throw new Error();
      send(socket, { ready: true, paused: messaging.paused });
    }
    socket.end();
  }
  async function proxy(actor, socket) {
    const grant = grants.get(grantID(actor));
    const worker = grant?.worker;
    if (closing || !grant?.active || !worker?.cookie || socket.destroyed)
      throw new Error();
    const target = connect({ host: '127.0.0.1', port: worker.port });
    grant.streams.add(socket);
    worker.idle?.touch();
    const close = () => {
      grant.streams.delete(socket);
      target.destroy();
      socket.destroy();
    };
    socket.once('close', close);
    target.on('error', close).once('close', close);
    await once(target, 'connect');
    if (!grant.active || !worker.cookie || socket.destroyed) return close();
    send(socket, { ready: true, cookie: worker.cookie, port: worker.port });
    target.pipe(socket).pipe(target);
    socket.resume();
  }
  return {
    async boot() {
      const w = await create(null, true);
      await w.ready;
    },
    async stop() {
      closing = true;
      for (const g of grants.values()) release(g);
      await Promise.allSettled(
        Array.from(workers.values(), async (entry) => (await entry).stop()),
      );
    },
    handle(actor, socket) {
      if (
        actor.operation === 'RESTART_SELF' ||
        actor.operation === 'RESTART_ALL'
      )
        return restart(actor, socket);
      if (actor.operation === 'PAUSE' || actor.operation === 'RESUME')
        return changeMessaging(actor, socket);
      if (actor.operation === 'CATALOG') {
        const grant = grants.get(grantID(actor));
        if (
          closing ||
          (actor.audience !== 'portal' && actor.audience !== 'admin') ||
          !grant?.ready ||
          !grant.worker?.catalog
        )
          throw new Error('Catalog lease unavailable');
        return grant.worker.catalog.attach(actor.nonce, grant, socket);
      }
      if (actor.operation === 'NETWORK') {
        const grant = grants.get(grantID(actor));
        if (
          closing ||
          (actor.audience !== 'portal' && actor.audience !== 'admin') ||
          !grant?.ready ||
          !grant.network ||
          !grant.worker?.network
        )
          throw new Error('Network lease unavailable');
        return grant.worker.network.attach(actor.nonce, grant, socket);
      }
      if (actor.operation === 'LEASE') {
        const pending = mainQueue.then(() => acquire(actor, socket));
        mainQueue = pending.catch(() => {});
        return pending;
      }
      return actor.operation === 'SHARED'
        ? acquire(actor, socket)
        : proxy(actor, socket);
    },
  };
}

export async function supervise(start, { postgres = null } = {}) {
  const site = deployment(process.env);
  const path = '/run/auriga/cloud/gateway.sock';
  const messaging = messagingGuard(site.deploymentId);
  const admitted = controller(
    start,
    () => void shutdown(1),
    messaging,
    startWorker,
    postgres,
  );
  const sockets = new Set();
  let closing = false;
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setTimeout(5000, () => socket.destroy());
    const keys = publicKeys();
    if (closing || !keys.length) return socket.destroy();
    const challenge = randomBytes(32).toString('hex');
    try {
      send(socket, {
        ...site,
        challenge,
        keys: keys.map((k) => k.x),
        sharing: 'v1',
        restart: 'v1',
        network: 'v1',
        paused: messaging.paused,
        uncertain: messaging.uncertain,
      });
      frames(
        socket,
        ({ proof, catalog, network }) => {
          const actor = authenticate(proof, site, challenge, keys);
          actor.catalog =
            catalog === 'v1' &&
            (actor.operation === 'LEASE' || actor.operation === 'SHARED') &&
            (actor.audience === 'portal' || actor.audience === 'admin');
          actor.network =
            network === 'v1' &&
            (actor.operation === 'LEASE' || actor.operation === 'SHARED') &&
            (actor.audience === 'portal' || actor.audience === 'admin');
          socket.setTimeout(0);
          return admitted.handle(actor, socket);
        },
        true,
      );
    } catch {
      socket.destroy();
    }
  });
  server.maxConnections = 2048;
  let pgWatchdogTimer = null;
  if (postgres?.owned && typeof postgres.ensureRunning === 'function') {
    pgWatchdogTimer = setInterval(() => {
      if (closing) return;
      void postgres.ensureRunning().catch((error) => {
        console.warn(
          `[auriga-cloud-pg] embedded PostgreSQL recovery failed: ${error?.message ?? error}`,
        );
      });
    }, 15_000);
    pgWatchdogTimer.unref();
  }
  async function shutdown(code) {
    if (closing) return;
    closing = true;
    clearInterval(pgWatchdogTimer);
    process.exitCode = code;
    server.close();
    for (const socket of sockets) socket.destroy();
    await admitted.stop();
    await postgres?.stop();
  }
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.once(signal, () => void shutdown(0));
  try {
    await clearStaleSocket(path);
    await admitted.boot();
    if (closing) return;
    server.listen(path);
    await once(server, 'listening');
    server.on('error', () => void shutdown(1));
    // Only the platform Edge receives this directory, read-only. A signed
    // challenge is still mandatory, even from another local DSH process.
    chmodSync(path, 0o666);
    console.log('Auriga cloud DSH ready on private socket');
  } catch {
    console.error('Auriga cloud DSH could not open private entry');
    await shutdown(1);
  }
}
