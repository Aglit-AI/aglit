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

test('shared runtime contracts preserve action-specific requirements', () => {
  for (const [id, action, required] of [
    ['p1_file', 'search_paths', 'file_pattern'],
    ['p1_system', 'view_tool_result', 'toolExecutionId'],
  ]) {
    const schema = getToolSchema(id)!.inputSchema!;
    const branch = schema.oneOf.find((entry: any) => entry.properties?.action?.const === action);
    assert.ok(branch, `${id}/${action} must retain its own branch`);
    assert.ok(branch.required.includes(required));
    assert.equal(branch.additionalProperties, false);
    assert.deepEqual(branch, getToolActionInputSchema(id, action));
  }
});

test('file view exposes the canonical Read File action label', () => {
  const schema = getToolActionInputSchema('p1_file', 'view') as any;
  assert.equal(
    schema.properties?.action?.x_aglit_ai_action_presentation?.view?.actionLabel,
    'Read File'
  );
});

test('browser scroll exposes viewport coordinates for nested containers', () => {
  const schema = getToolActionInputSchema('p1_browser', 'scroll') as any;
  assert.equal(schema.properties?.x?.type, 'number');
  assert.equal(schema.properties?.y?.type, 'number');
  assert.ok(schema.required.includes('tabId'));
});
