import type { ExtendedJSONSchema } from '@aglit-ai/types';
import { exposeMcpUnionProperties } from '../utils/mcp-schema-properties';

/** Preserve action requirements and nested alternatives instead of merging their fields. */
export function exactActionSchema(
  actions: string[],
  schemas: Record<string, Record<string, unknown>>,
  decorate: (schema: ExtendedJSONSchema) => ExtendedJSONSchema
): ExtendedJSONSchema {
  const branches = actions.map(action => {
    const schema = schemas[action];
    if (!schema) throw new Error(`Exact MCP schema missing for action ${action}`);
    return decorate(schema as ExtendedJSONSchema);
  });
  if (!branches.length) throw new Error('Exact MCP schema has no permitted actions');
  return branches.length === 1
    ? branches[0]
    : exposeMcpUnionProperties({ type: 'object', oneOf: branches });
}
