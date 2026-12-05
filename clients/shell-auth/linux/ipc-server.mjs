import { listenForStream, trackStream } from '../ipc-stream.mjs';
/** In-process Unix domain socket IPC for Desktop shell-auth (linux-x64). */
import { createServer, createConnection } from 'node:net';
import { writeDescriptorChannel } from '../ipc-stream.mjs';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { randomBytes, randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { HostChannel } from '../host.mjs';
import { requireValid } from '../schema.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PEERCRED_HELPER = join(HERE, 'peercred');
const BUNDLED_PYTHON = join(
  HERE,
  '..',
  '..',
  '..',
  'upstream',
  'python',
  'bin',
  'python3',
);

const PEERCRED_PYTHON = [
  '-c',
  'import os,socket,struct\n' +
    's=socket.fromfd(3,socket.AF_UNIX,socket.SOCK_STREAM)\n' +
    'c=s.getsockopt(socket.SOL_SOCKET,getattr(socket,"SO_PEERCRED",17),struct.calcsize("3i"))\n' +
    'pid,uid,gid=struct.unpack("3i",c)\n' +
    'print(pid,uid,gid)\n' +
    'os.close(s.fileno())\n',
];

const HANDSHAKE_REASONS = new Set([
  'peercred_unavailable',
  'capability_mismatch',
  'uid_mismatch',
  'pid_not_controlled',
  'pid_mismatch',
  'invalid_handshake',
]);

function ensureOwnedRuntimeDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid())
    throw new Error('runtime directory owner mismatch');
  chmodSync(dir, 0o700);
  return dir;
}

function runtimeDir() {
  const uid = process.getuid();
  const candidates = [];
  if (process.env.XDG_RUNTIME_DIR)
    candidates.push(join(process.env.XDG_RUNTIME_DIR, `auriga-shell-auth-${uid}`));
  candidates.push(join(tmpdir(), `auriga-shell-auth-${uid}`));
  let lastError;
  for (const dir of candidates) {
    try {
      return ensureOwnedRuntimeDir(dir);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('runtime directory owner mismatch');
}

function peerUid(pid) {
  const status = readFileSync(`/proc/${pid}/status`, 'utf8');
  const line = status.split('\n').find((row) => row.startsWith('Uid:'));
  if (!line) return null;
  const uid = Number(line.split(/\s+/)[1]);
  return Number.isSafeInteger(uid) ? uid : null;
}

function procStat(pid) {
  const raw = readFileSync(`/proc/${pid}/stat`, 'utf8');
  const close = raw.lastIndexOf(')');
  if (close < 0) return null;
  const fields = raw.slice(close + 2).split(' ');
  const ppid = Number(fields[1]);
  const ticks = fields[19];
  if (!Number.isSafeInteger(ppid) || !ticks || !/^\d+$/.test(ticks)) return null;
  return { ppid, ticks };
}

function startTicks(pid) {
  const stat = procStat(pid);
  if (!stat) throw new Error('proc stat unavailable');
  return stat.ticks;
}

function controlled(children, pid) {
  const expectedUid = process.getuid();
  let current = pid;
  let descendantTicks = null;
  for (let depth = 0; depth < 32 && Number.isSafeInteger(current) && current > 0; depth += 1) {
    try {
      if (peerUid(current) !== expectedUid) return false;
      const stat = procStat(current);
      if (!stat) return false;
      const currentTicks = BigInt(stat.ticks);
      if (descendantTicks !== null && currentTicks > descendantTicks) return false;
      if (children.has(current)) return children.get(current) === stat.ticks;
      descendantTicks = currentTicks;
      if (stat.ppid <= 1 || stat.ppid === current) return false;
      current = stat.ppid;
    } catch {
      return false;
    }
  }
  return false;
}

function parsePeercred(stdout) {
  const [pidText, uidText, gidText] = String(stdout || '')
    .trim()
    .split(/\s+/);
  const pid = Number(pidText),
    uid = Number(uidText),
    gid = Number(gidText);
  if (
    !Number.isSafeInteger(pid) ||
    pid < 1 ||
    !Number.isSafeInteger(uid) ||
    !Number.isSafeInteger(gid)
  )
    return null;
  return { pid, uid, gid };
}

function readPeercredVia(command, args, fd) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 3000,
    stdio: ['ignore', 'pipe', 'pipe', fd],
  });
  if (result.status !== 0) return null;
  return parsePeercred(result.stdout);
}

/** Kernel SO_PEERCRED identity for an accepted Unix-domain connection. */
export function peerCredentials(socket) {
  if (typeof socket?.getPeerCredentials === 'function') {
    const creds = socket.getPeerCredentials();
    if (
      creds &&
      Number.isSafeInteger(creds.pid) &&
      creds.pid >= 1 &&
      Number.isSafeInteger(creds.uid)
    )
      return creds;
  }
  const handle = socket?._handle;
  if (handle && typeof handle.getPeerCredentials === 'function') {
    const creds = handle.getPeerCredentials();
    if (
      creds &&
      Number.isSafeInteger(creds.pid) &&
      creds.pid >= 1 &&
      Number.isSafeInteger(creds.uid)
    )
      return creds;
  }
  const fd = handle?.fd;
  if (!Number.isInteger(fd) || fd < 0)
    throw Object.assign(new Error('peer credentials unavailable'), {
      code: 'peercred_unavailable',
    });
  // Prefer the packaged helper, but fall back to python3 when the binary is
  // missing, not executable, or returns a non-zero status on this host.
  if (existsSync(PEERCRED_HELPER)) {
    const fromHelper = readPeercredVia(PEERCRED_HELPER, [], fd);
    if (fromHelper) return fromHelper;
  }
  if (existsSync(BUNDLED_PYTHON)) {
    const fromBundled = readPeercredVia(BUNDLED_PYTHON, PEERCRED_PYTHON, fd);
    if (fromBundled) return fromBundled;
  }
  const fromPython = readPeercredVia('python3', PEERCRED_PYTHON, fd);
  if (fromPython) return fromPython;
  throw Object.assign(new Error('peer credentials unavailable'), {
    code: 'peercred_unavailable',
  });
}

/** @returns {string|null} fixed reject reason, or null when the handshake may proceed */
function handshakeRejectReason(message, creds, capability, children) {
  if (!creds) return 'peercred_unavailable';
  if (
    typeof message?.capability !== 'string' ||
    message.capability !== capability
  )
    return 'capability_mismatch';
  if (creds.uid !== process.getuid()) return 'uid_mismatch';
  if (Number.isSafeInteger(message.pid) && message.pid !== creds.pid)
    return 'pid_mismatch';
  if (!controlled(children, creds.pid)) return 'pid_not_controlled';
  return null;
}

function reportHandshakeReject(reason, onReject) {
  const code = HANDSHAKE_REASONS.has(reason) ? reason : 'invalid_handshake';
  try {
    onReject?.(code);
  } catch {
    /* Diagnosis must not break the accept loop. */
  }
  console.error(
    JSON.stringify({
      service: 'shell-auth',
      level: 'WARN',
      stage: 'shell_identity',
      phase: 'end',
      result: 'failure',
      state: 'unreachable',
      reason: 'shell_restarted',
      handshakeReject: code,
      timestamp: new Date().toISOString(),
    }),
  );
}

export async function startUnixIpc({
  broker,
  business,
  directory,
  onReject,
} = {}) {
  const capability = randomBytes(32).toString('base64url');
  const dir = directory ?? runtimeDir();
  const pipe = join(
    dir,
    'auriga-shell-' + randomBytes(16).toString('hex') + '.sock',
  );
  if (existsSync(pipe)) unlinkSync(pipe);
  const host = business.host ?? new HostChannel(broker, business.streams);
  const peers = new Map();
  const subscriptions = new Map();
  const children = new Map();
  const sockets = new Set();
  let closed = false;
  let active = 0;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    for (const peer of peers.values()) host.disconnect(peer);
    peers.clear();
    if (!business.host) host.close();
    for (const stop of subscriptions.values()) stop();
    subscriptions.clear();
    for (const socket of sockets) {
      try {
        socket.destroy();
      } catch {
        /* best effort */
      }
    }
    sockets.clear();
    try {
      server.close();
    } catch {
      /* already closed */
    }
    try {
      if (existsSync(pipe)) unlinkSync(pipe);
    } catch {
      /* best effort */
    }
  };

  const sendPayload = (socket, value) => {
    if (closed || socket.destroyed || !socket.writable) return;
    try {
      socket.write(JSON.stringify(value) + '\n');
    } catch {
      /* drop */
    }
  };

  const handleRequest = async (socket, connectionId, payload) => {
    const peer = peers.get(connectionId);
    host.checkPeer(peer);
    const owner = peer.id;
    const id = randomUUID();
    if (payload.path === '/host/local-uac') {
      sendPayload(socket, {
        requestId: payload.requestId,
        body: await host.localUac(payload.body, peer),
      });
      return;
    }
    if (payload.path === '/host/contexts') {
      sendPayload(socket, {
        requestId: payload.requestId,
        body: await host.command(payload.body, peer),
      });
      return;
    }
    if (payload.path === '/host/model-key') {
      sendPayload(socket, {
        requestId: payload.requestId,
        body: await host.modelKey(payload.body, peer),
      });
      return;
    }
    if (payload.path === '/host/credentials') {
      sendPayload(socket, {
        requestId: payload.requestId,
        body: await host.credentials(payload.body, peer),
      });
      return;
    }
    if (payload.path === '/business/events') {
      const onClose = () => {
        subscriptions.get(id)?.();
        subscriptions.delete(id);
      };
      const stop = trackStream(
        business.streams,
        payload.body,
        owner,
        (event, keep) =>
          sendPayload(socket, {
            requestId: payload.requestId,
            body: event,
            keep,
          }),
        () => {
          subscriptions.delete(id);
          socket.off('close', onClose);
        },
      );
      if (stop) {
        if (closed || socket.destroyed) stop();
        else {
          subscriptions.set(id, stop);
          socket.once('close', onClose);
        }
      }
      return;
    }
    if (payload.path === '/business/streams') {
      sendPayload(socket, {
        requestId: payload.requestId,
        body: await business.streams.command(payload.body, owner),
      });
      return;
    }
    if (payload.action === 'subscribe') {
      const stop = broker.subscribe(payload, owner, (event) =>
        sendPayload(socket, event),
      );
      if (closed) stop();
      else {
        subscriptions.set(id, stop);
        socket.once('close', () => {
          subscriptions.get(id)?.();
          subscriptions.delete(id);
        });
      }
      return;
    }
    sendPayload(
      socket,
      payload.call
        ? await business.call(payload, owner)
        : await broker.command(payload, owner),
    );
  };

  const server = createServer((socket) => {
    if (closed || active >= 8) {
      socket.destroy();
      return;
    }
    active += 1;
    sockets.add(socket);
    let connectionId = null;
    let peerPid = null;
    const lines = createInterface({ input: socket });
    const lease = setInterval(() => {
      if (peerPid == null || controlled(children, peerPid)) return;
      reportHandshakeReject('pid_not_controlled', onReject);
      socket.destroy();
    }, 500);
    lease.unref?.();
    const finish = () => {
      clearInterval(lease);
      active -= 1;
      sockets.delete(socket);
      lines.close();
      if (connectionId) {
        host.disconnect(peers.get(connectionId));
        peers.delete(connectionId);
      }
    };
    socket.on('close', finish);
    socket.on('error', () => {});
    lines.on('line', async (line) => {
      if (line.length > 4194304) {
        reportHandshakeReject('invalid_handshake', onReject);
        socket.destroy();
        return;
      }
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        reportHandshakeReject('invalid_handshake', onReject);
        socket.destroy();
        return;
      }
      try {
        if (!connectionId) {
          let creds;
          try {
            creds = peerCredentials(socket);
          } catch {
            reportHandshakeReject('peercred_unavailable', onReject);
            socket.destroy();
            return;
          }
          const reject = handshakeRejectReason(
            message,
            creds,
            capability,
            children,
          );
          if (reject) {
            reportHandshakeReject(reject, onReject);
            socket.destroy();
            return;
          }
          peerPid = creds.pid;
          connectionId = randomUUID();
          peers.set(
            connectionId,
            host.connect({
              verified: true,
              connectionId,
              sid: String(creds.uid),
              processStart: children.get(peerPid) ?? startTicks(peerPid),
              role: 'plugin-backend',
            }),
          );
          sendPayload(socket, { ready: true });
          return;
        }
        if (!controlled(children, peerPid)) {
          reportHandshakeReject('pid_not_controlled', onReject);
          socket.destroy();
          return;
        }
        await handleRequest(socket, connectionId, message);
      } catch (error) {
        if (message?.requestId)
          sendPayload(socket, {
            protocolVersion: 1,
            requestId: message.requestId,
            type: 'error',
            code: [
              'common.conflict',
              'common.forbidden',
              'common.unauthenticated',
              'common.validation_failed',
            ].includes(error.code)
              ? error.code
              : 'common.unavailable',
          });
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(pipe, () => {
      try {
        chmodSync(pipe, 0o600);
        resolve();
      } catch (error) {
        reject(error);
      }
    });
  });

  async function issueDescriptor(dsh) {
    if (closed) throw new Error('shell IPC unavailable');
    try {
      children.set(dsh.pid, startTicks(dsh.pid));
    } catch {
      throw new Error('controlled child registration failed');
    }
    return {
      protocolVersion: 1,
      pipe,
      capability,
      helperPath: null,
      transport: 'unix',
    };
  }

  return {
    issueDescriptor,
    async attach(dsh) {
      const descriptor = await issueDescriptor(dsh);
      const channel = dsh.stdio?.[3];
      if (!channel || channel.destroyed || channel.writableEnded)
        throw new Error('private inherited shell channel required');
      await writeDescriptorChannel(channel, descriptor);
    },
    async close() {
      cleanup();
    },
  };
}

export function connectUnixIpc(descriptor) {
  const pending = new Map();
  let readyResolve,
    readyReject,
    closed = false,
    disposed = false;
  const ready = new Promise((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  void ready.catch(() => {});
  const socket = createConnection({ path: descriptor.pipe });
  const lines = createInterface({ input: socket });
  const handshakeTimer = setTimeout(() => disconnect(), 5000);
  handshakeTimer.unref?.();
  const disconnect = () => {
    if (closed) return;
    const error = new Error('shell IPC disconnected');
    closed = true;
    clearTimeout(handshakeTimer);
    try {
      lines.close();
    } catch {
      /* best effort */
    }
    socket.destroy();
    readyReject(error);
    const entries = [...pending.values()];
    pending.clear();
    for (const entry of entries) entry.reject?.(error);
  };
  socket.on('error', disconnect);
  socket.on('close', () => disconnect(new Error('shell IPC disconnected')));
  // Without a listener, readline rethrows stream errors and can exit the process
  // before whenReady/brokerConnect diagnosis runs on a missing socket endpoint.
  lines.on('error', () => disconnect(new Error('shell IPC disconnected')));
  lines.on('line', (line) => {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      socket.destroy();
      return;
    }
    if (closed) return;
    if (event.ready) {
      clearTimeout(handshakeTimer);
      readyResolve(undefined);
      return;
    }
    const entry = pending.get(event.requestId);
    if (!entry) return;
    if (entry.listener) entry.listener(event);
    else {
      pending.delete(event.requestId);
      entry.resolve(event);
    }
  });
  socket.write(
    JSON.stringify({
      capability: descriptor.capability,
      pid: process.pid,
    }) + '\n',
  );
  return {
    whenReady: () => ready,
    async call(command) {
      await ready;
      if (closed) throw new Error('shell IPC disconnected');
      return new Promise((resolve, reject) => {
        pending.set(command.requestId, { resolve, reject });
        socket.write(JSON.stringify(command) + '\n');
      });
    },
    async hostContext(message) {
      const result = await this.call({
        requestId: randomUUID(),
        path: '/host/contexts',
        body: message,
      });
      return requireValid('ShellAuthHostContextResult', result.body);
    },
    async modelKey(message) {
      const result = await this.call({
        requestId: randomUUID(),
        path: '/host/model-key',
        body: message,
      });
      return requireValid('ShellAuthModelKeyResult', result.body);
    },
    async enterprise(message) {
      const result = await this.call({
        requestId: randomUUID(),
        path: '/host/credentials',
        body: message,
      });
      return requireValid('ShellAuthHostCredentialsResult', result.body);
    },
    async streamCommand(command) {
      const result = await this.call({
        requestId: randomUUID(),
        path: '/business/streams',
        body: command,
      });
      if (result.type === 'error')
        throw new Error('stream control unavailable');
      return result.body;
    },
    async subscribeStream(command, listener) {
      const requestId = randomUUID();
      await this.subscribe(
        { requestId, path: '/business/events', body: command },
        listenForStream(pending, requestId, listener),
      );
    },
    async subscribe(command, listener) {
      await ready;
      if (closed) throw new Error('shell IPC disconnected');
      pending.set(command.requestId, {
        listener,
        reject: () => listener(null),
      });
      socket.write(JSON.stringify(command) + '\n');
    },
    close() {
      if (disposed) return;
      disposed = true;
      disconnect(new Error('shell IPC disconnected'));
      socket.end();
      socket.destroy();
      lines.close();
    },
  };
}
