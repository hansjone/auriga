import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { resourceFixture, id } from './resource-fixture.mjs';
import { tempBase } from './helpers.mjs';
import { Supervisor } from '../runtime/supervisor.mjs';

test('shell logout, revoked, identity change and transient platform states preserve installed skills without stopping DSH', async (t) => {
  const f = resourceFixture(tempBase(t));
  let stopped = true;
  let stops = 0;
  const tree = {
    record: { launcher: null, root: null, children: [] },
    isStopped: async () => stopped,
    stopTree: async () => {
      stopped = true;
      stops++;
    },
  };
  const supervisor = new Supervisor(f.home, tree, f.trust, {
    now: Date.now,
    time: () => ({ bootId: id(9), monotonicMillis: Date.now() }),
  });
  let shell;
  supervisor.shellSnapshot = () => shell;
  await supervisor.prepare();
  const activeSkill = join(
    f.home,
    'auriga/skills-active/current/example-resource/SKILL.md',
  );
  assert.equal(supervisor.guardian.read().guardian.state, 'active');
  assert.ok(existsSync(activeSkill));

  stopped = false;
  for (const nextShell of [
    undefined,
    { state: 'unreachable' },
    { state: 'reauth_required' },
    { state: 'authenticating' },
    { state: 'signed_out', reason: 'user_logout' },
    { state: 'revoked' },
    {
      state: 'authenticated',
      identity: { tenantId: id(1), memberId: id(8), deviceId: id(3) },
      expiresAt: new Date(Date.now() + 30000).toISOString(),
    },
    {
      state: 'authenticated',
      identity: { tenantId: id(1), memberId: id(5), deviceId: id(3) },
      expiresAt: new Date(Date.now() + 30000).toISOString(),
    },
  ]) {
    shell = nextShell;
    const result = await supervisor.reconcile();
    assert.ok(!result.restart);
    assert.equal(stops, 0);
    assert.equal(supervisor.guardian.read().guardian.state, 'active');
    assert.ok(existsSync(activeSkill));
  }
});
