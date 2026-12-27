import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

function resolveCordis() {
  const host = process.env.AURIGA_DSH_PUBLIC_PACKAGE_ROOT;
  const required = process.env.AURIGA_REQUIRE_PUBLIC_HOST === '1';
  const explicit = process.env.AURIGA_CORDIS_MODULE;
  if (!required && explicit) return explicit;
  if (!host) {
    if (required) throw new Error('Pinned public host is required');
    return;
  }
  const req = createRequire(join(host, 'package.json'));
  const entry = req.resolve('@deepseek-ai/cordis');
  if (required) {
    // Node resolution may also find a package in an ancestor directory.
    const pkg = 'node_modules/@deepseek-ai/cordis';
    const lock = createRequire(import.meta.url)(
      './public-host/package-lock.json',
    );
    if (
      !realpathSync(entry).startsWith(realpathSync(join(host, pkg)) + sep) ||
      req('./' + pkg + '/package.json').version !== lock.packages[pkg].version
    )
      throw new Error('Expected Cordis from the pinned public host');
  }
  return entry;
}

const modulePath = resolveCordis();

test(
  'public Cordis writes full error details and stack frames to the bounded file, never stderr',
  { skip: !modulePath && 'Requires Cordis from the pinned public host' },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'auriga-obs-cordis-'));
    const source = new URL('../src/observability/index.js', import.meta.url)
      .href;
    const diagnostics = new URL(
      '../src/resources/diagnostics.js',
      import.meta.url,
    ).href;
    const cordis = pathToFileURL(modulePath).href;
    const expected =
      process.platform === 'darwin'
        ? join(directory, 'Library', 'Logs', 'Auriga', 'logs')
        : join(directory, 'Auriga', 'logs');
    // Local diagnostics keep the original message. Use a non-sensitive fixture.
    const failureText = 'Catalog update failed (example package, EIO)';
    const code = `
    import { Context } from ${JSON.stringify(cordis)};
    import { installObservability, logEvent, logDirectory } from ${JSON.stringify(source)};
    import { diagnoseResource } from ${JSON.stringify(diagnostics)};
    import { homedir } from 'node:os';
    // Fail before the sink can open or rotate any file outside this fixture.
    if (homedir() !== ${JSON.stringify(directory)} || logDirectory() !== ${JSON.stringify(expected)})
      throw new Error('Expected an isolated home and log directory');
    const ctx = new Context();
    installObservability(ctx);
    process.on('message', async () => {
      await ctx.fiber.dispose();
      process.stdout.write(JSON.stringify({directory: logDirectory(), trace: failure.body.trace_id}));
      process.disconnect();
    });
    logEvent('ERROR', 'fixture failed', { trace_id:'4bf92f3577b34da6a3ce929d0e0e4736', account_id:'alice' }, new Error(${JSON.stringify(failureText)}));
    const failure = diagnoseResource(Object.assign(new Error('private resource body'), {code:'common.validation_failed'}), 'catalog');
    process.send('ready');
  `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
      env: {
        SystemRoot: process.env.SystemRoot,
        HOME: directory,
        USERPROFILE: directory,
        LOCALAPPDATA: directory,
        XDG_STATE_HOME: directory,
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
      shell: false,
    });
    try {
      let stderr = '',
        stdout = '';
      const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.once('message', () => child.send('close'));
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      const result = await new Promise((resolve, reject) => {
        child.once('close', resolve);
        child.once('error', reject);
      });
      clearTimeout(timer);
      assert.equal(result, 0, stderr);
      assert.equal(stderr, '');
      const { directory: logs, trace } = JSON.parse(stdout);
      assert.equal(logs, expected);
      const names = await readdir(logs);
      assert.deepEqual(names, ['auriga-dsh-0.jsonl']);
      const file = await readFile(join(logs, names[0]), 'utf8');
      const records = file.trim().split('\n').map(JSON.parse);
      assert.equal(records.length, 2);
      const [event, diagnostic] = records;
      assert.equal(diagnostic.trace_id, trace);
      assert.equal(diagnostic.level, 'WARN');
      assert.equal(diagnostic.code, 'common.validation_failed');
      assert.equal(diagnostic.reason, 'validation_failed');
      assert.equal(diagnostic.stage, 'catalog');
      assert.ok(file.includes('private resource body'));
      assert.equal(event.trace_id, '4bf92f3577b34da6a3ce929d0e0e4736');
      assert.equal(event.service, 'dsh-plugin');
      assert.equal(event.account_id, 'alice');
      assert.equal(event.level, 'ERROR');
      assert.equal(event.message, 'fixture failed');
      assert.equal(event.error_message, failureText);
      assert.equal(event.exception.split('\n')[0], 'Error: ' + failureText);
      assert.match(event.exception, /\n\s+at /);
    } finally {
      child.kill('SIGKILL');
      await rm(directory, { recursive: true, force: true });
    }
  },
);
