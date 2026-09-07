import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TOOL_SCHEMAS,
  TOOL_SCHEMAS_BY_PROVIDER,
  getToolSchema,
  getToolSchemasByProvider,
  getToolActionInputSchema,
} from './generated/tool-schemas';

test('provider indexes resolve every tool and action to the canonical schema', () => {
  const indexedIds = new Set<string>();
  for (const [provider, schemas] of Object.entries(TOOL_SCHEMAS_BY_PROVIDER)) {
    assert.equal(getToolSchemasByProvider(provider), schemas);
    for (const [id, schema] of Object.entries(schemas)) {
      assert.equal(schema.provider, provider);
      assert.equal(schema, TOOL_SCHEMAS[id]);
      assert.equal(getToolSchema(id), schema);
      for (const [action, input] of Object.entries(schema.actionInputSchemas ?? {})) {
        assert.equal(getToolActionInputSchema(id, action), input);
      }
      indexedIds.add(id);
    }
  }
  assert.deepEqual([...indexedIds].sort(), Object.keys(TOOL_SCHEMAS).sort());
  assert.equal(getToolSchema('unknown-tool'), undefined);
  assert.equal(getToolSchemasByProvider('unknown-provider'), undefined);
});
