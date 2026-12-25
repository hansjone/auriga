import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../../services/contracts/node_modules/yaml/dist/index.js';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const api = parse(read('../openapi/workspace.yaml'));
const catalog = JSON.parse(read('../catalog/m3.json'));
const permission = 'workspace.agents.write';
const admin = [
  '/admin/agents',
  ...['open', 'access', 'sharing', 'members', 'name'].map(
    (action) => '/admin/agents/{instanceId}/' + action,
  ),
];
const portal = ['/me/agents', '/me/agents/{instanceId}/open'];

test('workspace publishes only registered agents and current operations', () => {
  const ops = parse(read('../openapi/ops-runtime.yaml'));
  assert.deepEqual(
    Object.keys(api.paths).sort(),
    [...admin, ...portal, ...Object.keys(ops.paths)].sort(),
  );
  for (const path of Object.keys(ops.paths))
    assert.equal(
      api.paths[path].$ref,
      'ops-runtime.yaml#/paths/' + path.replaceAll('/', '~1'),
    );
});

test('maintenance and portal use distinct sessions on the same agent', () => {
  const grant = catalog.permissions[permission];
  assert.equal(grant.adminOnly, true);
  assert.equal(grant.sensitive, true);
  assert.deepEqual(grant.builtinRoles, ['owner', 'admin']);
  const schemes = api.components.securitySchemes;
  assert.equal(schemes.adminSessionCookie.name, 'auriga_admin_session');
  const common = parse(read('../openapi/common.yaml'));
  assert.equal(schemes.sessionCookie.$ref, 'common.yaml#/components/securitySchemes/sessionCookie');
  assert.equal(common.components.securitySchemes.sessionCookie.name, 'auriga_session');
  for (const path of [...admin, ...portal]) {
    const privileged = admin.includes(path);
    const method = path.endsWith('/agents') ? 'get' : 'post';
    assert.deepEqual(Object.keys(api.paths[path]), [method]);
    const operation = api.paths[path][method];
    assert.deepEqual(operation.security, [
      privileged ? { adminSessionCookie: [] } : { sessionCookie: [] },
    ]);
    assert.equal(operation['x-admin-only'] === true, privileged);
    assert.equal(operation['x-permission'], privileged ? permission : undefined);
    if (method === 'post')
      assert(operation.parameters.some((p) => p.$ref === '#/components/parameters/CloudCsrf'));
  }
});
