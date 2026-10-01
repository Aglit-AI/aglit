const test = require('node:test');
const assert = require('node:assert/strict');
const { buildType } = require('./generate-action-tool-types.ts');

test('open native-result dictionaries preserve arbitrary values rather than claiming strings', () => {
  assert.equal(
    buildType({ type: 'object', additionalProperties: true }, {}),
    'Record<string, unknown>'
  );
  assert.equal(buildType({ type: 'array', items: true }, {}), 'unknown[]');
  assert.equal(buildType(true, {}), 'unknown');
  assert.equal(buildType(false, {}), 'never');
});
test('typed dictionaries retain their declared value contract', () => {
  assert.equal(
    buildType({ type: 'object', additionalProperties: { type: 'string' } }, {}),
    'Record<string, string>'
  );
  assert.equal(
    buildType({ type: 'object', additionalProperties: { type: 'integer' } }, {}),
    'Record<string, number>'
  );
});
