export type InputIssue = { path: string; code: 'invalid_type' | 'invalid_value' | 'missing_required' | 'unknown_field' | 'schema_missing'; message: string };
export function collectInputIssues(schema: Record<string, unknown> | boolean, value: unknown, options?: {references?: Record<string, Record<string, unknown> | boolean>; maxDepth?: number; maxArrayItems?: number}): InputIssue[];
