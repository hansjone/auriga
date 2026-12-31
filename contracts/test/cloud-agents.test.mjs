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
  ...['open', 'access', 'sharing', 'members', 'name', 'restart'].map(
    (action) => '/admin/agents/{instanceId}/' + action,
  ),
];
const portal = ['/me/agents', '/me/agents/{instanceId}/open'];

test('admin restart accepts only the access version and requires a completed restart', () => {
  const op = api.paths['/admin/agents/{instanceId}/restart'].post;
  const input = op.requestBody.content['application/json'].schema;
  assert.equal(op.requestBody.required, true);
  assert.equal(input.$ref, '#/components/schemas/CloudAccessVersion');
  const request = api.components.schemas.CloudAccessVersion;
  assert.equal(request.additionalProperties, false);
  assert.deepEqual(Object.keys(request.properties), ['accessVersion']);
  assert.deepEqual(request.required, ['accessVersion']);
  const result = op.responses['200'].content['application/json'].schema;
  assert.equal(result.additionalProperties, false);
  assert.deepEqual(result.required, ['restarted']);
  assert.deepEqual(result.properties, { restarted: { type: 'boolean', const: true } });
  for (const status of [400, 401, 403, 404, 409, 412, 503])
    assert.ok(op.responses[status]);
});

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
