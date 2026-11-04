const { test } = require('node:test');
const assert = require('node:assert/strict');
const { objectToolParameters } = require('./response-tools.cjs');

test('projects action unions into legal provider root objects without losing action fields', () => {
  const schema = { oneOf: [
    { type: 'object', properties: { action: { const: 'read' }, path: { type: 'string' } }, required: ['action', 'path'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'write' }, content: { type: 'string' } }, required: ['action', 'content'], additionalProperties: false },
  ] };
  const original = structuredClone(schema);
  const projected = objectToolParameters(schema);
  assert.equal(projected.type, 'object');
  for (const key of ['oneOf', 'anyOf', 'allOf']) assert.equal(projected[key], undefined);
  assert.deepEqual(projected.properties.action.enum, ['read', 'write']);
  assert.deepEqual(projected.required, ['action']);
  assert.deepEqual(projected.properties.path, { type: 'string' });
  assert.deepEqual(projected.properties.content, { type: 'string' });
  assert.deepEqual(schema, original);
  const Ajv = require('ajv');
  const validate = new Ajv({ strict: false }).compile(schema);
  assert.equal(validate({ action: 'write', content: 'demo' }), true);
  assert.equal(validate({ action: 'write', path: 'demo' }), false);
  assert.equal(validate({ action: 'read', path: 'demo', content: 'unexpected' }), false);
});

test('projects nested root constraints and retains nested field alternatives', () => {
  const projected = objectToolParameters({ allOf: [
    { properties: { name: { type: 'string' } }, required: ['name'] },
    { anyOf: [{ properties: { value: { type: 'string' } } }, { properties: { value: { type: 'number' } } }] },
  ] });
  assert.deepEqual(projected.required, ['name']);
  assert.equal(projected.allOf, undefined);
  assert.deepEqual(projected.properties.value, { anyOf: [{ type: 'string' }, { type: 'number' }] });
});
