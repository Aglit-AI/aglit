const assert = require('node:assert/strict');
const test = require('node:test');
const { validateGeneratedSchemas } = require('./validate-tool-schemas');
const source = input =>
  `export const TOOL_SCHEMAS: Record<string, unknown> = ${JSON.stringify(input)};`;

test('validates provider schemas without weakening exact execution constraints', () => {
  const tool = {
    inputSchema: { type: 'object' },
    outputSchema: null,
    actionInputSchemas: {
      run: { oneOf: [{ required: ['task_id'] }, { required: ['session_id'] }] },
    },
  };
  assert.deepEqual(validateGeneratedSchemas(source({ p1_task: tool })), []);
  tool.inputSchema = { type: 'object', properties: { target: { anyOf: [{ type: 'string' }] } } };
  assert.deepEqual(validateGeneratedSchemas(source({ p1_task: tool })), []);
  tool.inputSchema = { properties: { target: { $ref: '#/$defs/Target' } } };
  assert.deepEqual(validateGeneratedSchemas(source({ p1_task: tool })), [
    'p1_task.inputSchema.properties.target.$ref',
  ]);
  assert.throws(() => validateGeneratedSchemas('export const UNRELATED = {};'), /missing/);
});
