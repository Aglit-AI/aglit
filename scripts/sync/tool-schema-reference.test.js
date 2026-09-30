const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveToolSchemaReference } = require('./tool-schema-reference');
test('preserves nested pointer constraints and escaped property names', () => {
  const summary = { type: 'string', minLength: 2 };
  const defs = { Output: { properties: { summary, 'a/b~c': { type: 'integer', minimum: 1 } } } };
  assert.equal(
    resolveToolSchemaReference('#/$defs/Output/properties/summary', defs).schema,
    summary
  );
  assert.deepEqual(resolveToolSchemaReference('#/$defs/Output/properties/a~1b~0c', defs).schema, {
    type: 'integer',
    minimum: 1,
  });
});
test('unknown references and nested properties fail instead of becoming permissive objects', () => {
  const defs = { Output: { properties: {} } };
  assert.throws(
    () => resolveToolSchemaReference('#/$defs/Missing', defs),
    /Unresolved tool schema reference/
  );
  assert.throws(
    () => resolveToolSchemaReference('#/$defs/Output/properties/missing', defs),
    /Unresolved tool schema reference/
  );
});
test('named references retain collected local and imported component definitions', () => {
  const defs = {
    Input: { type: 'string' },
    Tool_Input: { type: 'object' },
    Imported: { enum: ['known'] },
  };
  assert.equal(resolveToolSchemaReference('#/$defs/Input', defs, 'Tool_Input').name, 'Tool_Input');
  assert.deepEqual(
    resolveToolSchemaReference('api.yaml#/components/schemas/Imported', defs).schema,
    defs.Imported
  );
});
