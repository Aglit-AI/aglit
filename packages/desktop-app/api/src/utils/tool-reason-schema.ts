import { ExtendedJSONSchema } from '@aglit-ai/types';
import { exposeMcpUnionProperties } from './mcp-schema-properties';

type ObjectSchemaWithProperties = ExtendedJSONSchema & {
  properties: NonNullable<ExtendedJSONSchema['properties']>;
};

const DEFAULT_REASON_DESCRIPTION =
  'Short generic user-facing activity label (2-4 words), such as "Searching files" or "Checking tasks". Describe only the visible action. Never include model reasoning, implementation details, internal architecture, file paths, identifiers, or debugging strategy.';
const DEFAULT_APPROVAL_REQUEST_DESCRIPTION =
  'Short user-facing approval request aligned with x_aglit_ai_tool_reason. Write it as a direct permission question (for example, "Can I search Google for OpenClaw feedback?"). Avoid tool IDs (e.g., p1_browser); use a human action or display name instead.';
const DEFAULT_APPROVAL_IMAGE_DESCRIPTION =
  'Optional existing /session-assets/<employeeId>/<sessionId>/... image from this exact session. Supply it only when the URI is already available and useful; otherwise omit it. Never invent, reconstruct, search for, or create an image URI just for approval. An invalid optional image is discarded and must not block the normal approval.';
const DEFAULT_RISK_SCORE_DESCRIPTION =
  'Risk score for this action from 0 to 100. Use 0-25 for low-risk reads/drafts/setup-only actions, 26-75 for reversible edits or moderate side effects, and 76-100 for high-risk actions like sending emails, purchases/checkouts, deleting data, publishing, credentials, or security changes.';

const markReasonRequired = (schema: ExtendedJSONSchema): void => {
  const properties = schema.properties;
  const reason = properties?.x_aglit_ai_tool_reason;
  if (!properties) return;
  if (!reason || typeof reason !== 'object') return;
  const description =
    typeof reason.description === 'string' ? reason.description : DEFAULT_REASON_DESCRIPTION;
  properties.x_aglit_ai_tool_reason = {
    ...reason,
    type: 'string',
    minLength: Math.max(typeof reason.minLength === 'number' ? reason.minLength : 0, 1),
    description: description.startsWith('Required on every tool call.')
      ? description
      : `Required on every tool call. ${description}`,
  };
};

interface FrameworkParamSpec {
  name: string;
  description: string;
}

interface FrameworkParamOptions {
  reasonDescription?: string;
  requireAll?: boolean;
  requiredParams?: string[];
  includeApprovalRequest?: boolean;
}

/**
 * Returns a copy of the provided schema with `x_aglit_ai_tool_reason` defined as an OPTIONAL property.
 * Use this for AI-facing schemas where we want the AI to know about the parameter but will
 * inject a default on the server side if not provided.
 */
export function addOptionalReasonToSchema(
  schema: ExtendedJSONSchema | undefined,
  customDescription?: string
): ObjectSchemaWithProperties {
  const clonedSchema: ExtendedJSONSchema = schema
    ? (JSON.parse(JSON.stringify(schema)) as ExtendedJSONSchema)
    : ({ type: 'object' } as ExtendedJSONSchema);
  for (const union of ['oneOf', 'anyOf'] as const) {
    if (Array.isArray(clonedSchema[union])) {
      clonedSchema[union] = clonedSchema[union]!.map(branch =>
        addOptionalReasonToSchema(branch, customDescription)
      );
    }
  }

  const normalizedSchema: ExtendedJSONSchema = {
    type: clonedSchema.type ?? 'object',
    ...clonedSchema,
  };

  if (!normalizedSchema.properties || typeof normalizedSchema.properties !== 'object') {
    normalizedSchema.properties = {};
  } else {
    normalizedSchema.properties = { ...normalizedSchema.properties };
  }

  const reasonDescription =
    typeof customDescription === 'string' && customDescription.trim().length > 0
      ? customDescription.trim()
      : DEFAULT_REASON_DESCRIPTION;

  // Add as optional property (don't add to required array)
  const existingReason = normalizedSchema.properties.x_aglit_ai_tool_reason;
  if (!existingReason || typeof existingReason !== 'object') {
    normalizedSchema.properties.x_aglit_ai_tool_reason = {
      type: 'string',
      description: reasonDescription,
    };
  }

  if (!normalizedSchema.properties.x_aglit_ai_risk_score) {
    normalizedSchema.properties.x_aglit_ai_risk_score = {
      type: 'integer',
      minimum: 0,
      maximum: 100,
      description: DEFAULT_RISK_SCORE_DESCRIPTION,
    };
  }

  if (normalizedSchema.required?.includes('x_aglit_ai_tool_reason')) {
    markReasonRequired(normalizedSchema);
  }
  return normalizedSchema as ObjectSchemaWithProperties;
}

/**
 * Returns a copy of the provided schema with `reason` defined and required.
 * If no schema is provided, an object schema shell is created automatically.
 */
export function enforceReasonRequirementOnSchema(
  schema: ExtendedJSONSchema | undefined,
  customDescription?: string
): ObjectSchemaWithProperties {
  const clonedSchema: ExtendedJSONSchema = schema
    ? (JSON.parse(JSON.stringify(schema)) as ExtendedJSONSchema)
    : ({ type: 'object' } as ExtendedJSONSchema);
  for (const union of ['oneOf', 'anyOf'] as const) {
    if (Array.isArray(clonedSchema[union])) {
      clonedSchema[union] = clonedSchema[union]!.map(branch =>
        enforceReasonRequirementOnSchema(branch, customDescription)
      );
    }
  }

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

  const existingReason = normalizedSchema.properties.x_aglit_ai_tool_reason;
  if (!existingReason || typeof existingReason !== 'object') {
    normalizedSchema.properties.x_aglit_ai_tool_reason = {
      type: 'string',
      description: reasonDescription,
    };
  } else if (
    !existingReason.description ||
    (typeof existingReason.description === 'string' && !existingReason.description.trim())
  ) {
    normalizedSchema.properties.x_aglit_ai_tool_reason = {
      ...existingReason,
      description: reasonDescription,
    };
  }

  const existingRiskScore = normalizedSchema.properties.x_aglit_ai_risk_score;
  if (!existingRiskScore || typeof existingRiskScore !== 'object') {
    normalizedSchema.properties.x_aglit_ai_risk_score = {
      type: 'integer',
      minimum: 0,
      maximum: 100,
      description: DEFAULT_RISK_SCORE_DESCRIPTION,
    };
  } else if (
    !existingRiskScore.description ||
    (typeof existingRiskScore.description === 'string' && !existingRiskScore.description.trim())
  ) {
    normalizedSchema.properties.x_aglit_ai_risk_score = {
      ...existingRiskScore,
      description: DEFAULT_RISK_SCORE_DESCRIPTION,
    };
  }

  const requiredFields = Array.isArray(normalizedSchema.required)
    ? normalizedSchema.required.filter(field => typeof field === 'string')
    : [];

  if (!requiredFields.includes('x_aglit_ai_tool_reason')) {
    requiredFields.push('x_aglit_ai_tool_reason');
  }

  normalizedSchema.required = requiredFields;
  markReasonRequired(normalizedSchema);
  if (normalizedSchema.required?.includes('x_aglit_ai_tool_reason')) {
    markReasonRequired(normalizedSchema);
  }
  return normalizedSchema as ObjectSchemaWithProperties;
}

/**
 * Returns a copy of the provided schema with x_aglit_ai framework parameters added.
 * Use this for AI-facing schemas so the model always sees the parameters.
 */
export function addFrameworkParamsToSchema(
  schema: ExtendedJSONSchema | undefined,
  options: FrameworkParamOptions = {}
): ObjectSchemaWithProperties {
  const clonedSchema: ExtendedJSONSchema = schema
    ? (JSON.parse(JSON.stringify(schema)) as ExtendedJSONSchema)
    : ({ type: 'object' } as ExtendedJSONSchema);

  for (const union of ['oneOf', 'anyOf'] as const) {
    const branches = clonedSchema[union];
    if (Array.isArray(branches)) {
      clonedSchema[union] = branches.map(branch => addFrameworkParamsToSchema(branch, options));
    }
  }

  const normalizedSchema: ExtendedJSONSchema = {
    type: clonedSchema.type ?? 'object',
    ...clonedSchema,
  };

  if (!normalizedSchema.properties || typeof normalizedSchema.properties !== 'object') {
    normalizedSchema.properties = {};
  } else {
    normalizedSchema.properties = { ...normalizedSchema.properties };
  }

  const reasonDescription =
    typeof options.reasonDescription === 'string' && options.reasonDescription.trim().length > 0
      ? options.reasonDescription.trim()
      : DEFAULT_REASON_DESCRIPTION;

  const includeApprovalRequest = options.includeApprovalRequest !== false;
  const params: FrameworkParamSpec[] = [
    { name: 'x_aglit_ai_tool_reason', description: reasonDescription },
    { name: 'x_aglit_ai_risk_score', description: DEFAULT_RISK_SCORE_DESCRIPTION },
  ];
  if (includeApprovalRequest) {
    params.splice(
      1,
      0,
      {
        name: 'x_aglit_ai_approval_request',
        description: DEFAULT_APPROVAL_REQUEST_DESCRIPTION,
      },
      {
        name: 'x_aglit_ai_tool_approval_image',
        description: DEFAULT_APPROVAL_IMAGE_DESCRIPTION,
      }
    );
  }

  for (const param of params) {
    const existing = normalizedSchema.properties[param.name];
    if (!existing || typeof existing !== 'object') {
      normalizedSchema.properties[param.name] = {
        type: param.name === 'x_aglit_ai_risk_score' ? 'integer' : 'string',
        ...(param.name === 'x_aglit_ai_risk_score' ? { minimum: 0, maximum: 100 } : {}),
        description: param.description,
      };
    } else if (
      !existing.description ||
      (typeof existing.description === 'string' && !existing.description.trim())
    ) {
      normalizedSchema.properties[param.name] = {
        ...existing,
        description: param.description,
      };
    }
  }

  const allowedRequiredParamNames = new Set(params.map(param => param.name));
  const requiredParamNames = options.requireAll
    ? params.map(param => param.name)
    : (options.requiredParams?.filter(
        name => typeof name === 'string' && allowedRequiredParamNames.has(name)
      ) ?? []);

  if (requiredParamNames.length > 0) {
    const requiredFields = Array.isArray(normalizedSchema.required)
      ? normalizedSchema.required.filter(field => typeof field === 'string')
      : [];
    for (const paramName of requiredParamNames) {
      if (!requiredFields.includes(paramName)) {
        requiredFields.push(paramName);
      }
    }
    normalizedSchema.required = requiredFields;
  }

  if (normalizedSchema.required?.includes('x_aglit_ai_tool_reason')) {
    markReasonRequired(normalizedSchema);
  }
  return exposeMcpUnionProperties(normalizedSchema) as ObjectSchemaWithProperties;
}
