import { ExtendedJSONSchema } from '@aglit-ai/types';

const DEFAULT_REASON_DESCRIPTION =
  "Spoken aloud in voice mode. Use natural, conversational phrases like 'Alright, let me open the browser' or 'Now I'll check the terminal'. Avoid technical descriptions like 'Navigate to URL' or 'Execute command'.";

/**
 * Returns a copy of the provided schema with `reason` defined and required.
 * If no schema is provided, an object schema shell is created automatically.
 */
export function enforceReasonRequirementOnSchema(
  schema: ExtendedJSONSchema | undefined,
  customDescription?: string
): ExtendedJSONSchema {
  const clonedSchema: ExtendedJSONSchema = schema
    ? (JSON.parse(JSON.stringify(schema)) as ExtendedJSONSchema)
    : ({ type: 'object' } as ExtendedJSONSchema);

  // Always operate on object schemas – fall back to an object wrapper when type is missing
  const normalizedSchema: ExtendedJSONSchema = {
    type: clonedSchema.type ?? 'object',
    ...clonedSchema,
  };

  if (!normalizedSchema.properties || typeof normalizedSchema.properties !== 'object') {
    normalizedSchema.properties = {};
  } else {
    // Clone to avoid mutating shared schema references
    normalizedSchema.properties = { ...normalizedSchema.properties };
  }

  const reasonDescription =
    typeof customDescription === 'string' && customDescription.trim().length > 0
      ? customDescription.trim()
      : DEFAULT_REASON_DESCRIPTION;

  const existingReason = normalizedSchema.properties.x_aglit_tool_reason;
  if (!existingReason || typeof existingReason !== 'object') {
    normalizedSchema.properties.x_aglit_tool_reason = {
      type: 'string',
      description: reasonDescription,
    };
  } else if (
    !existingReason.description ||
    (typeof existingReason.description === 'string' && !existingReason.description.trim())
  ) {
    normalizedSchema.properties.x_aglit_tool_reason = {
      ...existingReason,
      description: reasonDescription,
    };
  }

  const requiredFields = Array.isArray(normalizedSchema.required)
    ? normalizedSchema.required.filter(field => typeof field === 'string')
    : [];

  if (!requiredFields.includes('x_aglit_tool_reason')) {
    requiredFields.push('x_aglit_tool_reason');
  }

  normalizedSchema.required = requiredFields;
  return normalizedSchema;
}
