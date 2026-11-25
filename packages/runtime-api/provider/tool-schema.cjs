"use strict";
const { HIGH_RISK_SCORE } = require('./approval-policy.cjs');
Object.defineProperty(exports, "__esModule", { value: true });
exports.exposeMcpUnionProperties = exposeMcpUnionProperties;
exports.addOptionalReasonToSchema = addOptionalReasonToSchema;
exports.enforceReasonRequirementOnSchema = enforceReasonRequirementOnSchema;
exports.addFrameworkParamsToSchema = addFrameworkParamsToSchema;
exports.exactActionSchema = exactActionSchema;
exports.projectModelFacingToolSchema = projectModelFacingToolSchema;
/** Expose union fields to MCP clients that discover parameters from root properties.
 * The original alternatives remain authoritative for action-specific validation.
 */
function exposeMcpUnionProperties(schema) {
    const union = (schema.oneOf ?? schema.anyOf);
    if (!union?.length)
        return schema;
    const branches = union.map(exposeMcpUnionProperties);
    const fields = new Map();
    for (const branch of branches) {
        for (const [name, property] of Object.entries(branch.properties ?? {})) {
            const variants = fields.get(name) ?? [];
            if (!variants.some(existing => JSON.stringify(existing) === JSON.stringify(property))) {
                variants.push(property);
            }
            fields.set(name, variants);
        }
    }
    const properties = {};
    for (const [name, variants] of fields) {
        if (variants.length === 1) {
            properties[name] = variants[0];
        }
        else if (variants.every(variant => variant.const !== undefined)) {
            const type = variants[0].type;
            properties[name] = {
                ...(type && variants.every(variant => variant.type === type) ? { type } : {}),
                enum: variants.map(variant => variant.const),
            };
        }
        else {
            const type = variants[0].type;
            properties[name] = {
                ...(type && variants.every(variant => variant.type === type) ? { type } : {}),
                anyOf: variants,
            };
        }
    }
    const commonRequired = (branches[0].required ?? []).filter(name => branches.every(branch => branch.required?.includes(name)));
    return {
        ...schema,
        properties: { ...properties, ...schema.properties },
        required: Array.from(new Set([...(schema.required ?? []), ...commonRequired])),
    };
}
const DEFAULT_REASON_DESCRIPTION = 'Short generic user-facing activity label (2-4 words), such as "Searching files" or "Checking tasks". Describe only the visible action. Never include model reasoning, implementation details, internal architecture, file paths, identifiers, or debugging strategy.';
const DEFAULT_APPROVAL_REQUEST_DESCRIPTION = 'Short user-facing approval request aligned with x_aglit_ai_tool_reason. Write it as a direct permission question (for example, "Can I search Google for OpenClaw feedback?"). Avoid tool IDs (e.g., p1_browser); use a human action or display name instead.';
const DEFAULT_APPROVAL_IMAGE_DESCRIPTION = 'Optional existing /session-assets/<employeeId>/<sessionId>/... image from this exact session. Supply it only when the URI is already available and useful; otherwise omit it. Never invent, reconstruct, search for, or create an image URI just for approval. An invalid optional image is discarded and must not block the normal approval.';
const DEFAULT_RISK_SCORE_DESCRIPTION = `Risk score for the actual consequence and verified destination, from 0 to 100. Use 0-25 for read-only commands (including git grep and git ls-files), drafts, routine authorized actions on the team's own Dev/Staging Consoles (clicks, form fills and test-account verification challenges), messages to verified teammates, test email to the owner's own inbox, owned-file commits through the helper to the configured integration branch, project unregistration that retains local files, and authorized Staging releases. Use 26-${HIGH_RISK_SCORE - 1} for other reversible edits or moderate side effects. Use ${HIGH_RISK_SCORE}-100 for Production mutations including deployment, promotion and rollback; destructive or irreversible actions; payments; sending to external recipients; credential entry on third-party sites; and security or approval-policy changes. Verify environment, recipient, account, branch and ownership before applying a low-risk category. Unknown destinations are not Dev/Staging exemptions. Risk calibration grants no task authorization and never bypasses native credential, security, approval or release gates.`;
const markReasonRequired = (schema) => {
    const properties = schema.properties;
    const reason = properties?.x_aglit_ai_tool_reason;
    if (!properties)
        return;
    if (!reason || typeof reason !== 'object')
        return;
    const description = typeof reason.description === 'string' ? reason.description : DEFAULT_REASON_DESCRIPTION;
    properties.x_aglit_ai_tool_reason = {
        ...reason,
        type: 'string',
        minLength: Math.max(typeof reason.minLength === 'number' ? reason.minLength : 0, 1),
        description: description.startsWith('Required on every tool call.')
            ? description
            : `Required on every tool call. ${description}`,
    };
};
/**
 * Returns a copy of the provided schema with `x_aglit_ai_tool_reason` defined as an OPTIONAL property.
 * Use this for AI-facing schemas where we want the AI to know about the parameter but will
 * inject a default on the server side if not provided.
 */
function addOptionalReasonToSchema(schema, customDescription) {
    const clonedSchema = schema
        ? JSON.parse(JSON.stringify(schema))
        : { type: 'object' };
    for (const union of ['oneOf', 'anyOf']) {
        if (Array.isArray(clonedSchema[union])) {
            clonedSchema[union] = clonedSchema[union].map(branch => addOptionalReasonToSchema(branch, customDescription));
        }
    }
    const normalizedSchema = {
        type: clonedSchema.type ?? 'object',
        ...clonedSchema,
    };
    if (!normalizedSchema.properties || typeof normalizedSchema.properties !== 'object') {
        normalizedSchema.properties = {};
    }
    else {
        normalizedSchema.properties = { ...normalizedSchema.properties };
    }
    const reasonDescription = typeof customDescription === 'string' && customDescription.trim().length > 0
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
    return normalizedSchema;
}
/**
 * Returns a copy of the provided schema with `reason` defined and required.
 * If no schema is provided, an object schema shell is created automatically.
 */
function enforceReasonRequirementOnSchema(schema, customDescription) {
    const clonedSchema = schema
        ? JSON.parse(JSON.stringify(schema))
        : { type: 'object' };
    for (const union of ['oneOf', 'anyOf']) {
        if (Array.isArray(clonedSchema[union])) {
            clonedSchema[union] = clonedSchema[union].map(branch => enforceReasonRequirementOnSchema(branch, customDescription));
        }
    }
    // Always operate on object schemas – fall back to an object wrapper when type is missing
    const normalizedSchema = {
        type: clonedSchema.type ?? 'object',
        ...clonedSchema,
    };
    if (!normalizedSchema.properties || typeof normalizedSchema.properties !== 'object') {
        normalizedSchema.properties = {};
    }
    else {
        // Clone to avoid mutating shared schema references
        normalizedSchema.properties = { ...normalizedSchema.properties };
    }
    const reasonDescription = typeof customDescription === 'string' && customDescription.trim().length > 0
        ? customDescription.trim()
        : DEFAULT_REASON_DESCRIPTION;
    const existingReason = normalizedSchema.properties.x_aglit_ai_tool_reason;
    if (!existingReason || typeof existingReason !== 'object') {
        normalizedSchema.properties.x_aglit_ai_tool_reason = {
            type: 'string',
            description: reasonDescription,
        };
    }
    else if (!existingReason.description ||
        (typeof existingReason.description === 'string' && !existingReason.description.trim())) {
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
    }
    else {
        // Framework risk guidance is canonical, including schemas generated before calibration.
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
    return normalizedSchema;
}
/**
 * Returns a copy of the provided schema with x_aglit_ai framework parameters added.
 * Use this for AI-facing schemas so the model always sees the parameters.
 */
function addFrameworkParamsToSchema(schema, options = {}) {
    const clonedSchema = schema
        ? JSON.parse(JSON.stringify(schema))
        : { type: 'object' };
    for (const union of ['oneOf', 'anyOf']) {
        const branches = clonedSchema[union];
        if (Array.isArray(branches)) {
            clonedSchema[union] = branches.map(branch => addFrameworkParamsToSchema(branch, options));
        }
    }
    const normalizedSchema = {
        type: clonedSchema.type ?? 'object',
        ...clonedSchema,
    };
    if (!normalizedSchema.properties || typeof normalizedSchema.properties !== 'object') {
        normalizedSchema.properties = {};
    }
    else {
        normalizedSchema.properties = { ...normalizedSchema.properties };
    }
    const reasonDescription = typeof options.reasonDescription === 'string' && options.reasonDescription.trim().length > 0
        ? options.reasonDescription.trim()
        : DEFAULT_REASON_DESCRIPTION;
    const includeApprovalRequest = options.includeApprovalRequest !== false;
    const params = [
        { name: 'x_aglit_ai_tool_reason', description: reasonDescription },
        { name: 'x_aglit_ai_risk_score', description: DEFAULT_RISK_SCORE_DESCRIPTION },
    ];
    if (includeApprovalRequest) {
        params.splice(1, 0, {
            name: 'x_aglit_ai_approval_request',
            description: DEFAULT_APPROVAL_REQUEST_DESCRIPTION,
        }, {
            name: 'x_aglit_ai_tool_approval_image',
            description: DEFAULT_APPROVAL_IMAGE_DESCRIPTION,
        });
    }
    for (const param of params) {
        const existing = normalizedSchema.properties[param.name];
        if (!existing || typeof existing !== 'object') {
            normalizedSchema.properties[param.name] = {
                type: param.name === 'x_aglit_ai_risk_score' ? 'integer' : 'string',
                ...(param.name === 'x_aglit_ai_risk_score' ? { minimum: 0, maximum: 100 } : {}),
                description: param.description,
            };
        }
        else if (param.name === 'x_aglit_ai_risk_score' || !existing.description ||
            (typeof existing.description === 'string' && !existing.description.trim())) {
            normalizedSchema.properties[param.name] = {
                ...existing,
                description: param.description,
            };
        }
    }
    if (includeApprovalRequest) {
        normalizedSchema.properties.x_aglit_ai_approval_resource = {
            type: 'object',
            description: 'Optional review action. Use a tool-returned session resource or asset URI. Opening it does not approve the tool.',
            properties: {
                uri: { type: 'string', maxLength: 1024 },
                label: { type: 'string', maxLength: 64, description: 'Short action label, such as Focus Login Screen.' },
            },
            required: ['uri'],
            additionalProperties: false,
        };
    }
    const allowedRequiredParamNames = new Set(params.map(param => param.name));
    const requiredParamNames = options.requireAll
        ? params.map(param => param.name)
        : (options.requiredParams?.filter(name => typeof name === 'string' && allowedRequiredParamNames.has(name)) ?? []);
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
    return exposeMcpUnionProperties(normalizedSchema);
}
/** Preserve action requirements and nested alternatives instead of merging their fields. */
function exactActionSchema(actions, schemas, decorate) {
    const branches = actions.map(action => {
        const schema = schemas[action];
        if (!schema)
            throw new Error(`Exact MCP schema missing for action ${action}`);
        return decorate(schema);
    });
    if (!branches.length)
        throw new Error('Exact MCP schema has no permitted actions');
    return branches.length === 1
        ? branches[0]
        : exposeMcpUnionProperties({ type: 'object', oneOf: branches });
}
/** Hosts choose tools, actions and approval policy; this only projects their callable schemas. */
function projectModelFacingToolSchema(options) {
    const decorate = (schema) => addFrameworkParamsToSchema(schema, options.frameworkParams ?? { requiredParams: ["x_aglit_ai_tool_reason"] });
    return options.actionInputSchemas ? exactActionSchema(options.actions ?? [], options.actionInputSchemas, decorate) : decorate(options.inputSchema ?? { type: "object" });
}