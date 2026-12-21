import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cloudNetworkDeviceId,
  cloudNetworkScope,
} from '../../src/network/cloud-provider.js';

const tenantId = '00000000-0000-0000-0000-000000000001';
const instanceId = '019c8000-0000-7000-8000-000000000041';
const deploymentId = 'd'.repeat(64);
const memberA = '019c8000-0000-7000-8000-000000000042';
const memberB = '019c8000-0000-7000-8000-000000000043';

test('1+N cloud network device IDs are deterministic and isolated across default and members', () => {
  const def = cloudNetworkDeviceId({
    tenantId,
    instanceId,
    deploymentId,
    scope: 'default',
  });
  const a = cloudNetworkDeviceId({
    tenantId,
    instanceId,
    deploymentId,
    scope: memberA,
  });
  const b = cloudNetworkDeviceId({
    tenantId,
    instanceId,
    deploymentId,
    scope: memberB,
  });
  assert.notEqual(def, a);
  assert.notEqual(def, b);
  assert.notEqual(a, b);
  assert.equal(
    def,
    cloudNetworkDeviceId({
      tenantId,
      instanceId,
      deploymentId,
      scope: 'default',
    }),
  );
});

test('cloudNetworkScope validates main and shared member scopes and rejects tampering', () => {
  const mainDevice = cloudNetworkDeviceId({
    tenantId,
    instanceId,
    deploymentId,
    scope: 'default',
  });
  const memberDevice = cloudNetworkDeviceId({
    tenantId,
    instanceId,
    deploymentId,
    scope: memberA,
  });
  const baseEnv = {
    AURIGA_TENANT_ID: tenantId,
    AURIGA_INSTANCE_ID: instanceId,
    AURIGA_CLOUD_DEPLOYMENT_ID: deploymentId,
    AURIGA_CLOUD_CHANNEL: '/tmp/auriga-Ab1234/control.sock',
    AURIGA_CLOUD_NETWORK: '/tmp/auriga-Ab1234/network.sock',
    AURIGA_CLOUD_NETWORK_DEVICE: mainDevice,
    AURIGA_CLOUD_MEMBER: '0',
    AURIGA_CLOUD_SHARED: '0',
    AURIGA_CLOUD_OWNER: instanceId,
  };
  assert.equal(cloudNetworkScope(baseEnv, 'win32'), undefined);
  assert.equal(
    cloudNetworkScope({ ...baseEnv, AURIGA_CLOUD_NETWORK: '' }, 'linux'),
    undefined,
  );
  const mainScope = cloudNetworkScope(baseEnv, 'linux');
  assert.equal(mainScope?.scope, 'default');
  assert.equal(mainScope?.deviceId, mainDevice);

  const memberScope = cloudNetworkScope(
    {
      ...baseEnv,
      AURIGA_CLOUD_MEMBER: '1',
      AURIGA_CLOUD_SHARED: '1',
      AURIGA_CLOUD_OWNER: memberA,
      AURIGA_CLOUD_NETWORK_DEVICE: memberDevice,
    },
    'linux',
  );
  assert.equal(memberScope?.scope, memberA);
  assert.equal(memberScope?.deviceId, memberDevice);

  assert.throws(
    () =>
      cloudNetworkScope(
        {
          ...baseEnv,
          AURIGA_CLOUD_NETWORK_DEVICE: memberDevice,
        },
        'linux',
      ),
    /identity mismatch/,
  );
  assert.throws(
    () =>
      cloudNetworkScope(
        {
          ...baseEnv,
          AURIGA_CLOUD_NETWORK: '/tmp/auriga-OTHER1/network.sock',
        },
        'linux',
      ),
    /Invalid cloud network scope/,
  );
});
