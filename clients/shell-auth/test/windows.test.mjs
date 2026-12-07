import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { once } from 'node:events';
import { Buffer } from 'node:buffer';
import { buildHelper } from '../windows/build.mjs';
import { Vault, privateDirectory, resolvePrivateDirectory } from '../vault.mjs';
import { createInterface } from 'node:readline';
import { BusinessProxy } from '../business.mjs';
import { startIpc, connectIpc } from '../ipc.mjs';
import { fixture, command, login } from './fixtures.mjs';

for (const shutdown of ['close', 'helper-exit', 'stdin-ended', 'stdin-error']) {
  test(
    `server shutdown ignores late publisher writes (${shutdown})`,
    { skip: process.platform !== 'win32', timeout: 20000 },
    async (t) => {
      const directory = mkdtempSync(join(tmpdir(), 'auriga-ipc-shutdown-'));
      const helper = buildHelper(join(directory, 'helper.exe'));
      const f = fixture();
      let publish,
        stopped = 0;
      const subscribe = f.broker.subscribe.bind(f.broker);
      f.broker.subscribe = (request, owner, send) => {
        publish = send;
        const stop = subscribe(request, owner, send);
        return () => {
          stopped++;
          stop();
        };
      };
      let helperChild;
      const originalSpawn = childProcess.spawn;
      const intercepted = t.mock.method(childProcess, 'spawn', (...args) => {
        helperChild = originalSpawn(...args);
        return helperChild;
      });
      syncBuiltinESMExports();
      let ipc;
      try {
        ipc = await startIpc({ helper, broker: f.broker, business: {} });
      } finally {
        intercepted.mock.restore();
        syncBuiltinESMExports();
      }
      const script = `import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline'; import {once} from 'node:events';
import {connectIpc} from ${JSON.stringify(new URL('../ipc.mjs', import.meta.url).href)};
const input=createReadStream('',{fd:3}); const lines=createInterface({input});
const [line]=await once(lines,'line'); const descriptor=JSON.parse(line); lines.close(); input.destroy();
const client=connectIpc(descriptor);
const result=await client.call(${JSON.stringify({ ...command(f.broker, 'snapshot'), shellEpoch: '00000000-0000-0000-0000-000000000000' })});
await client.subscribe({...${JSON.stringify(command(f.broker, 'subscribe'))},shellEpoch:result.snapshot.shellEpoch,expectedRevision:result.snapshot.revision},()=>console.log('subscribed'));
process.stdin.resume(); process.stdin.once('end',()=>client.close());`;
      const child = spawn(
        process.execPath,
        ['--input-type=module', '-e', script],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] },
      );
      const exited = once(child, 'exit');
      let stderr = '';
      child.stderr.on('data', (bytes) => (stderr += bytes));
      try {
        await ipc.attach(child);
        await once(child.stdout, 'data');
        let closing;
        if (shutdown === 'close') closing = ipc.close();
        else if (shutdown === 'helper-exit') {
          const stopped = once(helperChild, 'exit');
          helperChild.kill();
          await stopped;
        } else if (shutdown === 'stdin-ended') helperChild.stdin.end();
        else helperChild.stdin.emit('error', new Error('isolated pipe error'));
        for (let i = 0; i < 20; i++) publish({ type: 'changed' });
        await (closing ?? ipc.close());
        assert.ok(
          helperChild.exitCode !== null || helperChild.signalCode !== null,
        );
        assert.equal(stopped, 1);
        await ipc.close();
        await assert.rejects(ipc.attach(child), /unavailable/);
      } finally {
        child.stdin.end();
        await exited;
        await ipc.close();
        await f.broker.close();
        rmSync(directory, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        });
      }
      assert.doesNotMatch(stderr, /ERR_STREAM_WRITE_AFTER_END|Unhandled/);
    },
  );
}

test(
  'closing the real helper before handshake settles late calls without unhandled errors',
  { skip: process.platform !== 'win32', timeout: 15000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'auriga-shell-early-close-'));
    t.after(() =>
      rmSync(directory, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      }),
    );
    const helper = buildHelper(join(directory, 'helper.exe'));
    const client = connectIpc({
      helperPath: helper,
      pipe: 'auriga-shell-' + randomBytes(16).toString('hex'),
      capability: randomBytes(32).toString('base64url'),
    });
    client.close();
    client.close();
    await assert.rejects(
      client.call({ requestId: randomUUID() }),
      /disconnected/,
    );
    await assert.rejects(
      client.subscribe({ requestId: randomUUID() }, () =>
        assert.fail('closed subscriber'),
      ),
      /disconnected/,
    );
  },
);

test(
  'real Windows DPAPI roundtrip and protected current-user ACL; ciphertext contains no token',
  { skip: process.platform !== 'win32', timeout: 15000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'auriga-shell-win-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const helper = buildHelper(join(directory, 'helper.exe')),
      data = join(directory, 'private');
    const vault = new Vault(data, helper),
      token = randomUUID();
    await vault.save({ token });
    assert.deepEqual(await vault.load(), { token });
    assert.ok(!readFileSync(vault.file).includes(Buffer.from(token)));
    const acl = JSON.parse(
      execFileSync(helper, ['secure', data], { encoding: 'utf8' }),
    );
    assert.equal(acl.protectedAcl, true);
    assert.match(acl.sid, /^S-1-/);
  },
);
test(
  'secure succeeds under a Modify-only parent grant without widening the private ACL',
  { skip: process.platform !== 'win32', timeout: 15000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'auriga-shell-acl-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const helper = buildHelper(join(directory, 'helper.exe'));
    const system = (name) =>
      join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', name);
    const sid = execFileSync(system('whoami.exe'), ['/user', '/fo', 'csv'], {
      encoding: 'utf8',
    }).match(/S-1-5-[0-9-]+/)[0];
    // Typical non-profile drive: the user may create and modify, but holds no WRITE_OWNER.
    const parent = join(directory, 'modify-only');
    mkdirSync(parent);
    execFileSync(system('icacls.exe'), [
      parent,
      '/inheritance:r',
      '/grant:r',
      `*${sid}:(OI)(CI)M`,
    ]);
    const data = join(parent, 'private');
    mkdirSync(data);
    const acl = JSON.parse(
      execFileSync(helper, ['secure', data], { encoding: 'utf8' }),
    );
    assert.equal(acl.protectedAcl, true);
    const aces = execFileSync(system('icacls.exe'), [data], {
      encoding: 'utf8',
    })
      .slice(data.length)
      .split('\n')
      .filter((line) => line.includes('('));
    // Exactly one explicit full-control ACE for the user, nothing inherited.
    assert.equal(aces.length, 1);
    assert.match(aces[0], /:\(OI\)\(CI\)\(F\)/);
    assert.doesNotMatch(aces[0], /\(I\)/);
    // Repeated secure calls on an already-hardened directory stay idempotent.
    const second = JSON.parse(
      execFileSync(helper, ['secure', data], { encoding: 'utf8' }),
    );
    assert.equal(second.protectedAcl, true);
  },
);
test(
  'resolvePrivateDirectory quarantines and recreates a broken directory and cleans up failed fresh dirs',
  { skip: process.platform !== 'win32', timeout: 15000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'auriga-shell-recover-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const helper = buildHelper(join(directory, 'helper.exe'));
    const badPrimary = join(directory, 'primary');
    mkdirSync(badPrimary);
    writeFileSync(join(badPrimary, 'stale.txt'), 'old');
    // A fake helper that fails once on the original directory (simulating an
    // unrecoverable existing ACL) and succeeds after quarantine/recreate.
    const csc = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'Microsoft.NET/Framework64/v4.0.30319/csc.exe',
    );
    const compileStub = (name, body) => {
      const src = join(directory, `${name}.cs`);
      const out = join(directory, `${name}.exe`);
      writeFileSync(src, body);
      execFileSync(csc, ['/nologo', '/target:exe', `/out:${out}`, src], {
        windowsHide: true,
        stdio: 'pipe',
      });
      return out;
    };
    const marker = join(directory, 'once.flag');
    const fakeHelper = compileStub(
      'fake-helper',
      `using System;using System.Diagnostics;using System.IO;class F{static int Main(string[] a){var m=${JSON.stringify(marker)};if(!File.Exists(m)){File.WriteAllText(m,"1");Console.Error.WriteLine("secure:access_denied");return 1;}var p=Process.Start(new ProcessStartInfo(${JSON.stringify(helper)},a[0]+" \\""+a[1]+"\\""){UseShellExecute=false});p.WaitForExit();return p.ExitCode;}}`,
    );
    const resolved = resolvePrivateDirectory(badPrimary, fakeHelper, [
      join(directory, 'fallback'),
    ]);
    assert.equal(resolved, badPrimary);
    assert.ok(existsSync(badPrimary));
    const broken = readdirSync(directory).filter((name) =>
      name.startsWith('.broken-primary-'),
    );
    assert.equal(broken.length, 1);
    assert.equal(readFileSync(join(directory, broken[0], 'stale.txt'), 'utf8'), 'old');
    // When privateDirectory fails on a freshly created directory, it must not
    // leave an empty half-hardened directory behind.
    const fresh = join(directory, 'fresh-fail');
    const alwaysFail = compileStub(
      'fail-helper',
      'using System;class F{static int Main(){Console.Error.WriteLine("secure:access_denied");return 1;}}',
    );
    assert.throws(
      () => privateDirectory(fresh, alwaysFail),
      /secure failed \(secure:access_denied\)/,
    );
    assert.equal(existsSync(fresh), false);
  },
);
test(
  'real named-pipe helper accepts registered child through inherited capability',
  { skip: process.platform !== 'win32', timeout: 15000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'auriga-shell-ipc-'));
    const helper = buildHelper(join(directory, 'helper.exe')),
      f = fixture();
    const ipc = await startIpc({
      helper,
      broker: f.broker,
      business: {
        call: async () => {
          throw new Error();
        },
      },
    });
    t.after(async () => {
      await ipc.close();
      await f.broker.close();
      rmSync(directory, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    });
    // A real controlled child receives the descriptor only through fd3; stdout
    // below deliberately returns no descriptor or capability.
    const script = `import {createReadStream} from 'node:fs';import {createInterface} from 'node:readline';import {once} from 'node:events';import {connectIpc} from ${JSON.stringify(new URL('../ipc.mjs', import.meta.url).href)};const input=createReadStream('',{fd:3});const lines=createInterface({input});const [line]=await once(lines,'line');const d=JSON.parse(line);lines.close();input.destroy();const c=connectIpc(d);const r=await c.call(${JSON.stringify({ ...command(f.broker, 'snapshot'), shellEpoch: '00000000-0000-0000-0000-000000000000' })});console.log(JSON.stringify(r));c.close();`;
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', script],
      { stdio: ['ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true },
    );
    t.after(() => child.kill());
    let output = '';
    child.stdout.on('data', (b) => {
      output += b;
    });
    const exited = once(child, 'exit');
    await ipc.attach(child);
    const [code] = await exited;
    assert.equal(code, 0);
    assert.equal(JSON.parse(output).snapshot.state, 'signed_out');
  },
);

test(
  'real pipe rejects unregistered process and wrong capability',
  { skip: process.platform !== 'win32', timeout: 15000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'auriga-shell-deny-'));
    const helper = buildHelper(join(directory, 'helper.exe')),
      pipe = 'auriga-test-' + randomUUID(),
      capability = randomUUID().replaceAll('-', '') + '12345678901';
    const server = spawn(helper, ['server', pipe], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const serverExited = once(server, 'exit');
    server.stderr.resume();
    const lines = createInterface({ input: server.stdout });
    t.after(async () => {
      if (server.exitCode === null && server.signalCode === null) server.kill();
      await serverExited;
      lines.close();
      rmSync(directory, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    });
    const listening = Promise.race([
      once(lines, 'line'),
      serverExited.then(([code, signal]) => {
        throw new Error(
          `owning server exited before listening: ${code ?? signal}`,
        );
      }),
    ]);
    server.stdin.write(JSON.stringify({ capability }) + '\n');
    const [ready] = await listening;
    assert.equal(JSON.parse(ready).listening, pipe);
    // stdin reaches EOF immediately after spawnSync sends the setup line.
    const duplicate = spawnSync(helper, ['server', pipe], {
      input: JSON.stringify({ capability }) + '\n',
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    assert.equal(
      duplicate.status,
      1,
      'first pipe instance must reject a second server',
    );
    assert.equal(duplicate.stdout.trim(), '');
    assert.equal(duplicate.stderr.trim(), 'shell helper unavailable');
    let client = connectIpc({ helperPath: helper, pipe, capability });
    await assert.rejects(
      client.call(command(fixture().broker, 'snapshot')),
      /disconnected/,
    );
    client.close();
    const registered = once(lines, 'line');
    server.stdin.write(JSON.stringify({ register: process.pid }) + '\n');
    await registered;
    client = connectIpc({
      helperPath: helper,
      pipe,
      capability: 'x'.repeat(43),
    });
    await assert.rejects(
      client.call(command(fixture().broker, 'snapshot')),
      /disconnected/,
    );
    client.close();
    server.stdin.end();
    assert.deepEqual(await serverExited, [0, null]);
  },
);

test(
  'pipe client uses Identification and rejects an untrusted same-user server before sending its capability',
  { skip: process.platform !== 'win32', timeout: 15000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'auriga-pipe-server-auth-'));
    let fake, client;
    t.after(async () => {
      for (const child of [client, fake])
        if (child?.exitCode === null) {
          const ended = once(child, 'exit');
          child.kill();
          await ended;
        }
      rmSync(directory, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    });
    const helper = buildHelper(join(directory, 'helper.exe')),
      fakePath = join(directory, 'fake.exe'),
      source = join(directory, 'fake.cs');
    // Same real SID, but a different executable. A squatter must not receive the
    // capability. Querying the real pipe token also proves Identification QoS.
    writeFileSync(
      source,
      `using System;using System.IO;using System.IO.Pipes;using System.Security.Principal;class Fake{static void Main(string[] args){using(var pipe=new NamedPipeServerStream(args[0],PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.None)){Console.WriteLine("listening");pipe.WaitForConnection();string level="none";pipe.RunAsClient(()=>{level=WindowsIdentity.GetCurrent().ImpersonationLevel.ToString();});var line=new StreamReader(pipe).ReadLine();Console.WriteLine(level);Console.WriteLine(line==null?"empty":"received");}}}`,
    );
    execFileSync(
      join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'Microsoft.NET/Framework64/v4.0.30319/csc.exe',
      ),
      ['/nologo', '/target:exe', '/out:' + fakePath, source],
      { windowsHide: true, stdio: 'pipe' },
    );
    const pipe = 'auriga-fake-' + randomUUID();
    fake = spawn(fakePath, [pipe], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const lines = createInterface({ input: fake.stdout });
    t.after(() => lines.close());
    const [ready] = await once(lines, 'line');
    assert.equal(ready, 'listening');
    const output = [];
    lines.on('line', (line) => output.push(line));
    const fakeExited = once(fake, 'exit');
    client = spawn(helper, ['client', pipe], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const clientExited = once(client, 'exit');
    client.stdout.resume();
    client.stderr.resume();
    client.stdin.end(
      JSON.stringify({ capability: randomBytes(32).toString('base64url') }) +
        '\n',
    );
    assert.equal((await clientExited)[0], 1);
    assert.equal((await fakeExited)[0], 0);
    assert.deepEqual(output, ['Identification', 'empty']);
  },
);

test(
  'real Windows K2 host context and current enterprise credential exchange',
  { skip: process.platform !== 'win32', timeout: 20000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'auriga-k2-ipc-')),
      helper = buildHelper(join(directory, 'helper.exe')),
      f = fixture();
    await login(f);
    const business = new BusinessProxy(f.broker);
    const ipc = await startIpc({ helper, broker: f.broker, business });
    t.after(async () => {
      await ipc.close();
      business.close();
      await f.broker.close();
      rmSync(directory, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    });
    const script = `import{createReadStream}from'node:fs';import{createInterface}from'node:readline';import{once}from'node:events';import{randomUUID}from'node:crypto';import{connectIpc}from ${JSON.stringify(new URL('../ipc.mjs', import.meta.url).href)};const input=createReadStream('',{fd:3}),lines=createInterface({input});const[line]=await once(lines,'line');lines.close();input.destroy();const client=connectIpc(JSON.parse(line));const state=(await client.call({protocolVersion:1,requestId:randomUUID(),shellEpoch:'00000000-0000-0000-0000-000000000000',expectedRevision:0,action:'snapshot'})).snapshot;const envelope=()=>({protocolVersion:1,requestId:randomUUID(),shellEpoch:state.shellEpoch,expectedRevision:state.revision,expiresAt:new Date(Date.now()+25000).toISOString()});const result=await client.hostContext({...envelope(),action:'register',context:{kind:'session',hostSessionId:'native-host-session',expiresAt:new Date(Date.now()+600000).toISOString()}});if(!result.context)throw new Error('host register failed');const credentials=await client.enterprise({...envelope(),executionContextId:result.context.executionContextId,purpose:'raw'});if(!credentials.credentials)throw new Error('credential read failed');await client.hostContext({...envelope(),action:'revoke',executionContextId:result.context.executionContextId});const rejected=await client.enterprise({...envelope(),executionContextId:result.context.executionContextId,purpose:'raw'});console.log(JSON.stringify({version:credentials.credentials.credentialVersion,revoked:rejected.error?.reason==='context_revoked'}));client.close();`;
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', script],
      { stdio: ['ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true },
    );
    t.after(() => child.kill());
    let stdout = '',
      stderr = '';
    child.stdout.on('data', (b) => {
      stdout += b;
    });
    child.stderr.on('data', (b) => {
      stderr += b;
    });
    const exited = once(child, 'exit');
    await ipc.attach(child);
    const [code] = await exited;
    assert.equal(code, 0, stderr);
    assert.deepEqual(JSON.parse(stdout), { version: 1, revoked: true });
  },
);

test(
  'eight simultaneous authenticated pipe connections keep the listener and existing peers alive',
  { skip: process.platform !== 'win32', timeout: 25000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'auriga-pipe-capacity-'));
    const helper = buildHelper(join(directory, 'helper.exe')),
      f = fixture();
    const business = new BusinessProxy(f.broker),
      ipc = await startIpc({ helper, broker: f.broker, business });
    let child;
    t.after(async () => {
      child?.kill();
      await ipc.close();
      business.close();
      await f.broker.close();
      rmSync(directory, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    });
    const script = `import{createReadStream}from'node:fs';import{createInterface}from'node:readline';import{once}from'node:events';import{randomUUID}from'node:crypto';import{connectIpc}from ${JSON.stringify(new URL('../ipc.mjs', import.meta.url).href)};const input=createReadStream('',{fd:3}),lines=createInterface({input});const[line]=await once(lines,'line');lines.close();input.destroy();const descriptor=JSON.parse(line),clients=[];const query=()=>({protocolVersion:1,requestId:randomUUID(),shellEpoch:'00000000-0000-0000-0000-000000000000',expectedRevision:0,action:'snapshot'});try{for(let i=0;i<8;i++){const client=connectIpc(descriptor);clients.push(client);if((await client.call(query())).snapshot.state!=='signed_out')throw Error('snapshot failed');}const excess=connectIpc(descriptor);let denied=false;try{await excess.call(query());}catch{denied=true;}finally{excess.close();}for(const client of clients)if((await client.call(query())).snapshot.state!=='signed_out')throw Error('peer lost');console.log(JSON.stringify({connected:clients.length,excessRejected:denied,live:true}));}finally{for(const client of clients)client.close();}`;
    child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    });
    let output = '',
      errors = '';
    child.stdout.on('data', (b) => {
      output += b;
    });
    child.stderr.on('data', (b) => {
      errors += b;
    });
    const exited = once(child, 'exit');
    await ipc.attach(child);
    assert.equal((await exited)[0], 0, errors);
    assert.deepEqual(JSON.parse(output), {
      connected: 8,
      excessRejected: true,
      live: true,
    });
  },
);
