"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.classifyProviderPolicyRejection = classifyProviderPolicyRejection;
exports.sanitizeProviderPolicyFailure = sanitizeProviderPolicyFailure;
exports.serializeCodexProtocolOutput = serializeCodexProtocolOutput;
const MESSAGES = {
    cybersecurity: 'The provider declined this request because it was flagged for possible cybersecurity risk. Aglit has stopped this request.',
    safety: 'The provider declined this request for safety reasons. Aglit has stopped this request.',
    policy: 'The provider declined this request under its content policy. Aglit has stopped this request.',
};
const CODES = {
    cybersecurity_risk: 'cybersecurity',
    safety_rejection: 'safety',
    content_filter: 'policy',
    content_policy_violation: 'policy',
    policy_violation: 'policy',
};
// Inspect only provider failure fields, never prompts, output, tokens or arbitrary metadata.
// HTTP status alone is not evidence of a policy refusal.
function classifyProviderPolicyRejection(value, depth = 0) {
    if (depth > 4 || value == null)
        return null;
    if (typeof value === 'string') {
        // Some providers wrap the error object in a JSON detail string.
        if (value.trim().startsWith('{')) {
            try {
                return classifyProviderPolicyRejection(JSON.parse(value), depth + 1);
            }
            catch {
                /* Not a structured provider error. */
            }
        }
        if (/\bThis content was flagged for possible cybersecurity risk\./i.test(value)) {
            return 'cybersecurity';
        }
        if (/\bThis request was rejected for safety reasons\./i.test(value))
            return 'safety';
        if (/\bThis request violates our content policy\./i.test(value))
            return 'policy';
        return null;
    }
    if (typeof value !== 'object' || Array.isArray(value))
        return null;
    const record = value;
    if (record.nonRetryable === true &&
        (record.policyCategory === 'cybersecurity' ||
            record.policyCategory === 'safety' ||
            record.policyCategory === 'policy'))
        return record.policyCategory;
    for (const key of ['code', 'type']) {
        const code = record[key];
        if (typeof code === 'string' && Object.prototype.hasOwnProperty.call(CODES, code)) {
            return CODES[code];
        }
    }
    for (const key of ['error', 'message', 'detail', 'details', 'reason', 'errorMessage']) {
        const category = classifyProviderPolicyRejection(record[key], depth + 1);
        if (category)
            return category;
    }
    return null;
}
// Correlation IDs are optional. Retain only opaque UUIDs from known fields; arbitrary
// strings in those fields can contain credentials or prompt text and must be discarded.
function correlationIds(value, depth = 0) {
    if (depth > 4 || !value || typeof value !== 'object' || Array.isArray(value))
        return {};
    const record = value;
    const result = {};
    for (const key of [
        'requestId',
        'request_id',
        'responseId',
        'response_id',
        'correlationId',
        'correlation_id',
    ]) {
        const id = record[key];
        if (typeof id === 'string' &&
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
            result[key] = id;
        }
    }
    for (const key of ['error', 'details'])
        Object.assign(result, correlationIds(record[key], depth + 1));
    return result;
}
function sanitizeProviderPolicyFailure(value) {
    const category = classifyProviderPolicyRejection(value);
    if (!category)
        return null;
    return {
        type: 'provider_error',
        message: MESSAGES[category],
        details: { policyCategory: category, nonRetryable: true, ...correlationIds(value) },
    };
}
// Called only after native JSON framing has completed, so a chunk boundary cannot
// expose half of a rejection payload before its category is known.
function serializeCodexProtocolOutput(event) {
    if (event.type === 'turn.failed' || event.type === 'error') {
        const failure = sanitizeProviderPolicyFailure(event);
        return failure ? `${JSON.stringify(failure)}\n` : null;
    }
    return `${JSON.stringify(event)}\n`;
}
