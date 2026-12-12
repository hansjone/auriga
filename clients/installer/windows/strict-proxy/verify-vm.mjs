// Explicit VM-only live check. Requires a separately signed, loaded companion.
// No driver installation, network policy changes, Internet, or desktop data.
import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import http from 'node:http';
import dgram from 'node:dgram';
import { once } from 'node:events';
import net from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { compileWindowsGuard, prepareWindowsCandidate } from './build.mjs';

const here = fileURLToPath(import.meta.url);
const [role, proxy, other, udp, dsh] = process.argv.slice(2);
const ip = '127.0.0.1';
const listen = async (server, port = 0) => {
  server.listen(port, ip);
  await once(server, 'listening');
  return server.address().port;
};

function connect(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(port), ip);
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.setTimeout(2000, () => {
      socket.destroy();
      reject(new Error('indeterminate TCP timeout'));
    });
    socket.on('error', (e) => {
      if (e.code === 'EACCES' || e.code === 'EPERM') resolve(false);
      else reject(e);
    });
  });
}

async function exercise(restricted) {
  assert.equal(await connect(proxy), true);
  assert.equal(await connect(other), !restricted);
  if (restricted) {
    const url = process.env.DSH_TEAM_BASE + '/probe';
    assert.equal(url, 'http://127.0.0.1:' + dsh + '/dsh-team/probe');
    const response = await fetch(url, {
      signal: AbortSignal.timeout(2000),
      headers: { connection: 'close' },
    });
    assert.equal(await response.text(), 'session');
  }
  const socket = dgram.createSocket('udp4');
  try {
    await new Promise((resolve, reject) =>
      socket.send(role, Number(udp), ip, (e) => {
        if (!e || (restricted && ['EPERM', 'EACCES'].includes(e.code)))
          resolve();
        else reject(e);
      }),
    );
  } finally {
    socket.close();
  }
}

const options = {
  stdio: ['ignore', 'inherit', 'inherit', 'ignore', 'ipc'],
  windowsHide: true,
  timeout: 15000,
  env: { SystemRoot: process.env.SystemRoot },
};
function run(plan) {
  const child = spawn(plan.command, plan.args, plan.options);
  return {
    child,
    done: once(child, 'exit').then(([exit]) => assert.equal(exit, 0)),
  };
}

if (role === 'managed') {
  const ui = http.createServer((req, res) => {
    assert.equal(req.url, '/dsh-team/probe');
    res.end('session');
  });
  const task = {
    ...options,
    env: { ...options.env, DSH_TEAM_BASE: process.env.DSH_TEAM_BASE },
  };
  try {
    const browserArrival = once(ui, 'connection');
    process.send({ pid: process.pid, port: await listen(ui, Number(dsh)) });
    await browserArrival;
    await exercise(true);
    await run({
      command: process.execPath,
      args: [here, 'descendant', proxy, other, udp, dsh],
      options: task,
    }).done;
    // Node fork inherits the DSH host's --import check and must still be tagged.
    const forked = fork(here, ['forked', proxy, other, udp, dsh], task);
    const [status] = await once(forked, 'exit');
    assert.equal(status, 0);
  } finally {
    await new Promise((resolve) => ui.close(resolve));
  }
  const reply = once(process, 'message');
  process.send({ released: true });
  const [msg] = await reply;
  assert.equal(msg.rebound, true);
  assert.equal(await connect(dsh), false);
} else if (['forked', 'descendant', 'unrelated'].includes(role)) {
  await exercise(role !== 'unrelated');
} else {
  assert.equal(role, '--isolated-vm');
  assert.equal(process.platform, 'win32');
  const dir = fileURLToPath(
    new URL('../../target/strict-windows/vm', import.meta.url),
  );
  compileWindowsGuard(join(dir, 'auriga/runtime/auriga-strict-guard.exe'));
  const accepted = [];
  const received = [];
  const allowed = net.createServer((s) => s.end());
  const decoy = net.createServer((s) => {
    accepted.push(s.remotePort);
    s.end();
  });
  const listener = dgram.createSocket('udp4');
  listener.on('message', (data) => received.push(data.toString()));
  const replacement = net.createServer((s) => s.end());
  let guard;
  try {
    const port = await listen(allowed);
    const blocked = await listen(decoy);
    listener.bind(0, ip);
    await once(listener, 'listening');
    const dshPort = await listen(replacement);
    await new Promise((resolve) => replacement.close(resolve));
    guard = prepareWindowsCandidate({
      dir,
      port: dshPort,
      localProxy: { url: 'http://' + ip + ':' + port, port },
    });
    const inputs = [port, blocked, listener.address().port, dshPort].map(
      String,
    );
    const unrelated = () =>
      run({
        command: process.execPath,
        args: [here, 'unrelated', ...inputs],
        options,
      }).done;
    const plan = guard.wrap(process.execPath, [here, 'managed', ...inputs], {
      ...options,
      env: {
        ...options.env,
        DSH_TEAM_BASE: 'http://127.0.0.1:' + dshPort + '/dsh-team',
      },
    });
    // Same creator and executable, even between arm and consume.
    await unrelated();
    const { child, done } = run(plan);
    const ui = await Promise.race([
      once(child, 'message').then(([data]) => data),
      done.then(() => {
        throw new Error('no IPC handshake');
      }),
    ]);
    assert.equal(ui.pid, child.pid);
    assert.equal(ui.port, dshPort);
    const released = once(child, 'message');
    assert.equal(await connect(ui.port), true);
    const [msg] = await Promise.race([
      released,
      done.then(() => {
        throw new Error('no close handshake');
      }),
    ]);
    assert.equal(msg.released, true);
    await listen(replacement, dshPort);
    assert.equal(await connect(dshPort), true);
    child.send({ rebound: true });
    await done;
    guard.close();
    await unrelated();
    await wait(250);
    assert.equal(accepted.length, 2);
    assert.deepEqual(received, ['unrelated', 'unrelated']);
    console.log(
      'PASS: scoped TCP/UDP, fd4 IPC, local UI, DSH_TEAM_BASE, fork, port reuse and unrelated processes',
    );
  } finally {
    guard?.close();
    allowed.close();
    decoy.close();
    listener.close();
    if (replacement.listening) replacement.close();
  }
}
