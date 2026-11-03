import { RUNTIME_API_COMPONENT_SCHEMAS } from '@aglit-ai/types/generated/runtime-api-types';
import { collectInputIssues } from '@aglit-ai/runtime-api/provider/input-schema';

/** Validate the shared generated contract before platform effects. */
export function validateNativeInput(schema: Record<string, unknown> | boolean, value: unknown): void {
  const issues = collectInputIssues(schema, value, { references: RUNTIME_API_COMPONENT_SCHEMAS, maxDepth: 32, maxArrayItems: 10000 });
  if (issues.length) throw new Error(issues.map(issue => `${issue.path}: ${issue.message}`).join('; '));
}
