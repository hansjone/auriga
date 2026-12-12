import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import net from 'node:net';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { join } from 'node:path';
import {
  prepareLinuxGuard,
  probeLinuxGuard,
} from '../runtime/strict-linux.mjs';

const linux = process.platform === 'linux';

test('strict Linux mode never falls back to the host with missing namespace tools', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auriga-no-runtime-'));
  try {
    assert.equal(probeLinuxGuard({ dir }), false);
    await assert.rejects(prepareLinuxGuard({ dir }), {
      code: 'strict_linux_unavailable',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const listen = async (server) => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
};

const echo = async (port, content) => {
  const socket = net.connect(port, '127.0.0.1');
  try {
    await once(socket, 'connect');
    socket.write(content);
    return String((await once(socket, 'data'))[0]);
  } finally {
    socket.destroy();
  }
};

const sample = `
import { createServer, connect } from 'node:net';
import { Resolver } from 'node:dns/promises';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
const check = async (port) => {
  const socket = connect(port, '127.0.0.1');
  try {
    await once(socket, 'connect');
    socket.write('hello');
    for await (const bytes of socket) return String(bytes);
    return 'blocked';
  } catch (err) {
    return err.code;
  } finally {
    socket.destroy();
  }
};
const server = createServer(socket => {
  socket.on('data', bytes => socket.end('inside:' + bytes));
});
server.listen(Number(process.env.BROWSER_PORT), '127.0.0.1');
await once(server,'listening');
const spawnProbe = '(' + check.toString() + ')(' + process.env.OTHER_PORT + ').then(console.log);';
const script = 'const {connect}=require("node:net"), {once}=require("node:events");' + spawnProbe;
const child = execFileSync(process.execPath, ['-e',script], {encoding:'utf8'}).trim();
const resolver = new Resolver({timeout:300,tries:1});
resolver.setServers(['127.0.0.1:' + process.env.DNS_PORT]);
const dnsBlocked = await resolver.resolve4('fixture.test').then(()=>false,()=>true);
const auth = connect({path:process.env.AUTH_SOCKET});
await once(auth, 'connect');
auth.write('auth');
const authReply = String((await once(auth,'data'))[0]);
auth.destroy();
const route = readFileSync('/proc/self/net/route','utf8').trim().split('\\n');
const status = readFileSync('/proc/self/status','utf8');
const proxy = await check(Number(new URL(process.env.HTTP_PROXY).port));
const direct = await check(Number(process.env.OTHER_PORT));
process.send({pid:process.pid,uid:process.getuid(),gid:process.getgid(),proxy,direct,child,authReply,dnsBlocked,
  loopbackOnly: route.slice(1).every(row=>row.startsWith('lo\\t')),
  dropped: /^CapEff:\\s*0+$/m.test(status) && /^NoNewPrivs:\\s*1$/m.test(status)});
process.on('message', () => process.exit(0));
`;

test(
  'strict Linux proxy and browser bridges survive DSH restarts without changing the host',
  { skip: !linux, timeout: 20_000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'auriga-linux-guard-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, 'auriga/runtime'), { recursive: true });
    mkdirSync(join(dir, 'runtime/python/bin'), { recursive: true });
    symlinkSync('/usr/bin/python3', join(dir, 'runtime/python/bin/python3'));
    copyFileSync(
      new URL('../linux/strict-proxy/guard.py', import.meta.url),
      join(dir, 'auriga/runtime/strict-linux-guard.py'),
    );
    if (!probeLinuxGuard({ dir })) {
      if (process.env.AURIGA_REQUIRE_LINUX_GUARD_TEST === '1')
        assert.fail('the Linux isolation probe failed');
      return t.skip(
        'requires non-root user namespaces, Python 3 and a private network namespace',
      );
    }
    const outside = net.createServer((socket) =>
      socket.once('data', (bytes) => socket.end('outside:' + bytes)),
    );
    t.after(() => outside.close());
    const other = await listen(outside);
    const authPath = join(dir, 'shell.sock');
    const auth = net.createServer((socket) =>
      socket.once('data', (bytes) => socket.end('shell:' + bytes)),
    );
    auth.listen(authPath);
    await once(auth, 'listening');
    t.after(() => auth.close());
    let udpHits = 0;
    const dns = createSocket('udp4');
    dns.on('message', () => udpHits++);
    dns.bind(0, '127.0.0.1');
    await once(dns, 'listening');
    t.after(() => dns.close());
    dns.send('control', dns.address().port, '127.0.0.1');
    await once(dns, 'message');
    const browser = net.createServer();
    const port = await listen(browser);
    const local = net.createServer();
    const proxyPort = await listen(local);
    await Promise.all(
      [browser, local].map(
        (server) => new Promise((resolve) => server.close(resolve)),
      ),
    );
    let routed = 0;
    const localProxy = {
      url: 'http://127.0.0.1:' + proxyPort,
      port: proxyPort,
      env: () => ({ HTTP_PROXY: localProxy.url, HTTPS_PROXY: localProxy.url }),
      acceptSocket(socket) {
        routed++;
        socket.once('data', (bytes) =>
          routed === 3 ? socket.destroy() : socket.end('proxy:' + bytes),
        );
      },
    };
    await assert.rejects(prepareLinuxGuard({ dir, localProxy, port: 0 }));
    await assert.rejects(prepareLinuxGuard({ dir, localProxy, port: other }));
    await assert.rejects(
      prepareLinuxGuard({
        dir,
        localProxy: { ...localProxy, acceptSocket: null },
        port,
      }),
    );
    const guard = await prepareLinuxGuard({ dir, localProxy, port });
    t.after(() => guard.close());
    for (let i = 0; i < 3; i++) {
      const result = guard.wrap(
        process.execPath,
        ['--input-type=module', '-e', sample],
        {
          env: {
            ...localProxy.env(),
            BROWSER_PORT: String(port),
            OTHER_PORT: String(other),
            AUTH_SOCKET: authPath,
            DNS_PORT: String(dns.address().port),
            DBUS_SESSION_BUS_ADDRESS: 'must-be-removed',
            LD_PRELOAD: 'must-be-removed',
            NODE_OPTIONS: 'must-be-removed',
          },
          stdio: ['ignore', 'ignore', 'inherit', 'ignore', 'ipc'],
        },
      );
      assert.equal(result.options.env.LD_PRELOAD, undefined);
      assert.equal(result.options.env.NODE_OPTIONS, undefined);
      assert.equal(result.options.env.DBUS_SESSION_BUS_ADDRESS, undefined);
      const child = spawn(result.command, result.args, result.options);
      const exit = once(child, 'exit');
      try {
        const message = await Promise.race([
          once(child, 'message').then(([message]) => message),
          exit.then(() => null),
        ]);
        assert.deepEqual(message, {
          pid: child.pid,
          uid: process.getuid(),
          gid: process.getgid(),
          proxy: i === 2 ? 'blocked' : 'proxy:hello',
          direct: 'ECONNREFUSED',
          child: 'ECONNREFUSED',
          loopbackOnly: true,
          dropped: true,
          dnsBlocked: true,
          authReply: 'shell:auth',
        });
        assert.equal(await echo(port, 'ui'), 'inside:ui');
        assert.equal(await echo(other, 'ok'), 'outside:ok');
        child.send('shutdown');
        assert.deepEqual(await exit, [0, null]);
      } finally {
        if (child.exitCode === null) child.kill();
      }
    }
    assert.equal(routed, 3);
    assert.equal(udpHits, 1);
    await guard.close();
    assert.throws(() => guard.wrap(process.execPath, [], {}));
    await assert.rejects(echo(port, 'inactive'), { code: 'ECONNREFUSED' });
    assert.equal(await echo(other, 'ok'), 'outside:ok');
  },
);
