import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import {
  findMaintenanceDiagnostic,
  pluginMaintenanceError,
  recentMaintenanceDiagnostics,
} from '../runtime/plugin-maintenance-error.mjs';
import { mergeSkillPatch, SHARED_ROW } from '../runtime/skill-config.mjs';
import { Supervisor } from '../runtime/supervisor.mjs';

test('plugin maintenance emits bounded diagnostics, never raw child output', () => {
  for (const [result, reason] of [
    [
      { status: 1, stderr: "SECRET Unknown option: 'ignore-pnpmfile'" },
      'pnpm_option_incompatible',
    ],
    [
      { status: null, error: { code: 'ETIMEDOUT', message: 'SECRET' } },
      'timeout',
    ],
    [
      { status: null, error: { code: 'ENOENT', message: 'SECRET' } },
      'spawn_failed',
    ],
    [{ status: 7, stdout: 'SECRET' }, 'command_failed'],
  ]) {
    const error = pluginMaintenanceError(result);
    assert.equal(error.code, 'desktop.plugin_maintenance_failed');
    assert.equal(error.diagnostic.reason, reason);
    assert.match(error.diagnostic.operationId, /^[a-f0-9-]{36}$/);
    assert.ok(!JSON.stringify(error).includes('SECRET'));
    assert.ok(!error.message.includes('SECRET'));
    const recorded = findMaintenanceDiagnostic(error.diagnostic.operationId);
    assert.equal(recorded?.reason, reason);
    assert.ok(!JSON.stringify(recorded).includes('SECRET'));
  }
  assert.ok(recentMaintenanceDiagnostics(10).length >= 4);
});

test('mergeSkillPatch upgrades shared provider with comments or whitespace variations', () => {
  const commented = SHARED_ROW.replace('watch: true', 'watch: true # keep');
  const parse = (src) => [
    {
      insert: [
        {
          id: 'auriga-shared-skills',
          name: '@deepseek-ai/dsh-skill-filesystem',
          config: {
            providerName: 'auriga-shared',
            includeDefaultRoots: false,
            customSkillDirs: [
              "process.getBuiltinModule('node:path').join(process.env.DSH_HOME, 'auriga', 'skills-active', 'current')",
            ],
            watch: true,
            ...(src.includes('watchUsePolling: true')
              ? { watchUsePolling: true }
              : {}),
          },
        },
      ],
    },
  ];
  const upgraded = mergeSkillPatch(commented, parse, resolve('dsh'), {
    polling: true,
  });
  assert.ok(upgraded.includes('watchUsePolling: true'));
});

test('update preparation never touches broken plugin isolation', async () => {
  const calls = [];
  let stopped = false;
  const fake = {
    async recoverLock() {
      calls.push('lock');
    },
    tree: {
      async isStopped() {
        return stopped;
      },
      async stopTree() {
        calls.push('stop');
        stopped = true;
      },
    },
    guardian: {
      read() {
        throw new Error('must not read isolation');
      },
    },
  };
  await Supervisor.prototype.prepareForUpdate.call(fake);
  assert.deepEqual(calls, ['lock', 'stop']);
  stopped = false;
  fake.tree.stopTree = async () => {};
  await assert.rejects(
    Supervisor.prototype.prepareForUpdate.call(fake),
    /writers remain alive/,
  );
  fake.recoverLock = async () => {
    throw new Error('unknown lock');
  };
  await assert.rejects(
    Supervisor.prototype.prepareForUpdate.call(fake),
    /unknown lock/,
  );
});
