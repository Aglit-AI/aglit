import { getToolActionInputSchema } from '@aglit-ai/types';
import type { GeneratedToolInputValidation } from './tool-input-schema-validation';
import { addFrameworkParamsToSchema } from '../../utils/tool-reason-schema';

/** Report schema failures without repeating caller values or accepting guessed aliases. */
export function buildGeneratedToolInputError(
  failure: Extract<GeneratedToolInputValidation, { ok: false }>
) {
  const schema = failure.action
    ? getToolActionInputSchema(failure.toolId, failure.action)
    : undefined;
  const callableSchema = schema
    ? addFrameworkParamsToSchema(schema, {
        requiredParams: ['x_aglit_ai_tool_reason'],
      })
    : undefined;
  const schemaLookup = {
    tool: 'p1_system',
    arguments: {
      action: 'view_action_input_schema',
      tool_name: failure.toolId,
      ...(schema ? { tool_action: failure.action } : {}),
      x_aglit_ai_tool_reason: 'Checking tool inputs',
      x_aglit_ai_risk_score: 0,
    },
  };
  const details = failure.issues.slice(0, 12).map(issue => `${issue.path} ${issue.message}`);
  if (failure.issues.length > 12) details.push(`${failure.issues.length - 12} more issues`);
  return {
    code: -32602,
    message:
      `Invalid arguments for ${failure.toolId}${failure.action ? ` action ${JSON.stringify(failure.action)}` : ''}: ` +
      `${details.join('; ')}. Use the exact schema field names; aliases are not accepted. ` +
      'Call p1_system action="view_action_input_schema" with the schemaLookup arguments below before retrying.',
    data: {
      action: failure.action,
      issues: failure.issues,
      unknownFields: failure.unknownFields,
      ...(callableSchema
        ? {
            requiredFields: callableSchema.required ?? [],
            allowedFields: Object.keys(callableSchema.properties ?? {}),
          }
        : {}),
      schemaLookup,
    },
  };
}
