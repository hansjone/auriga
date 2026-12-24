import test from 'node:test';
import assert from 'node:assert/strict';
import { createDistributionClaim } from '../runtime/core.mjs';

test('only the authenticated child may claim distribution once across DSH respawns', () => {
  const claim = createDistributionClaim();
  const who = { tenantId: 'tenant', memberId: 'member', deviceId: 'device' };
  const snapshot = { state: 'authenticated', identity: who };
  assert.equal(claim(who, undefined), false);
  assert.equal(claim(who, { ...snapshot, state: 'unreachable' }), false);
  assert.equal(claim({ ...who, deviceId: 'other' }, snapshot), false);
  assert.equal(claim(who, snapshot), true);
  assert.equal(claim(who, snapshot), false);
  const next = { ...who, memberId: 'other' };
  assert.equal(claim(next, { ...snapshot, identity: next }), false);
  assert.equal(
    createDistributionClaim()(next, { ...snapshot, identity: next }),
    true,
  );
});
