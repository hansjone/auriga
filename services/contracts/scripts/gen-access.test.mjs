import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { accessProjection, embeddedSchema } from './gen-access.mjs';

const source = readFileSync(new URL('../../../contracts/deployment/access.schema.json', import.meta.url), 'utf8');
const schema = JSON.parse(source);

test('access projection derives model fields and tagged branches without changing the schema', () => {
  const before = JSON.stringify(schema);
  const spec = accessProjection(schema);
  assert.equal(JSON.stringify(schema), before);
  assert.deepEqual(accessProjection(schema), spec);
  const models = spec.components.schemas;
  assert.deepEqual(Object.keys(models.Access.properties), Object.keys(schema.properties));
  assert.deepEqual(models.Access.required, schema.required);
  assert.deepEqual(models.Access.properties.schemaVersion.enum, [1]);
  assert.equal(models.Access.properties.schemaVersion.type, 'integer');
  for (const [field, tag] of [['ingress', 'kind'], ['instances', 'mode']]) {
    const union = models['Access' + field[0].toUpperCase() + field.slice(1)];
    assert.equal(union.oneOf.length, schema.properties[field].oneOf.length);
    for (const branch of schema.properties[field].oneOf) {
      const ref = union.discriminator.mapping[branch.properties[tag].const];
      const model = models[ref.split('/').at(-1)];
      assert.deepEqual(Object.keys(model.properties), Object.keys(branch.properties));
      assert.deepEqual(model.required, branch.required);
      assert.deepEqual(model.properties[tag].enum, [branch.properties[tag].const]);
    }
  }
  assert.deepEqual(
    models.Access.properties.edgeContainer,
    schema.properties.edgeContainer,
  );
  assert.deepEqual(Object.keys(models.AccessListeners.properties), [
    'portal',
    'admin',
  ]);
  // Conditional, not, and narrowed allOf constraints stay in the complete raw
  // schema consumed by Go; they are not claimed as model validation.
  assert.equal(models.Access.allOf, undefined);
  assert(schema.allOf && schema.$defs.DnsName.not);
});

test('embedded schema is reproducible, complete, and preserves backticks safely', () => {
  assert(embeddedSchema(source).includes(source.replaceAll('\r\n', '\n')));
  assert.equal(embeddedSchema(source), embeddedSchema(source.replaceAll('\r\n', '\n')));
  assert(embeddedSchema('{"description":"`"}').includes('` + "`" + `'));
});

test('ordinary Java projection is deterministic and leaves generated Go intact', () => {
  const go = new URL('../../../infra/gen/deployment/', import.meta.url);
  const snapshot = (directory = go, prefix = '') => readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => {
      const name = prefix + entry.name;
      const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory);
      return entry.isDirectory() ? snapshot(url, name + '/') : [[name,
        createHash('sha256').update(readFileSync(url)).digest('hex')]];
    }).sort(([a], [b]) => a.localeCompare(b));
  const before = snapshot();
  const run = () => {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./gen-access.mjs', import.meta.url)), '--java-only']);
    assert.equal(result.status, 0, result.stderr.toString());
    return readFileSync(new URL('../target/bundled/access.json', import.meta.url), 'utf8');
  };
  assert.equal(run(), run());
  assert.deepEqual(snapshot(), before);
});
