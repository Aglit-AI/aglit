"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectInputIssues = collectInputIssues;
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const matchesType = (value, type) => {
    switch (type) {
        case 'object':
            return isRecord(value);
        case 'array':
            return Array.isArray(value);
        case 'string':
            return typeof value === 'string';
        case 'number':
            return typeof value === 'number' && Number.isFinite(value);
        case 'integer':
            return typeof value === 'number' && Number.isInteger(value);
        case 'boolean':
            return typeof value === 'boolean';
        case 'null':
            return value === null;
        default:
            return false;
    }
};
const childPath = (path, key) => (path === '$' ? key : `${path}.${key}`);
function collectInputIssues(schema, value, options = {}) {
    const validateValue = (schema, value, path, issues, depth = 0) => {
        if (depth > (options.maxDepth ?? 64)) {
            issues.push({ path, code: 'invalid_value', message: 'input exceeds validation depth limit' });
            return;
        }
        if (schema === true)
            return;
        if (schema === false || !schema || typeof schema !== 'object') {
            issues.push({ path, code: 'invalid_value', message: 'input is not permitted' });
            return;
        }
        if (typeof schema.$ref === 'string') {
            const reference = schema.$ref;
            const name = reference.split('/').pop();
            const resolved = options.references?.[name];
            if (!reference.startsWith('#/components/schemas/') || !resolved) {
                issues.push({ path, code: 'schema_missing', message: 'unknown input schema reference' });
                return;
            }
            validateValue(resolved, value, path, issues, depth + 1);
            return;
        }
        if (schema.const !== undefined && value !== schema.const) {
            issues.push({
                path,
                code: 'invalid_value',
                message: `must equal ${JSON.stringify(schema.const)}`,
            });
            return;
        }
        if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
            issues.push({
                path,
                code: 'invalid_value',
                message: `must be one of ${schema.enum.map(entry => JSON.stringify(entry)).join(', ')}`,
            });
            return;
        }
        const schemaType = schema.type;
        if (typeof schemaType === 'string' && !matchesType(value, schemaType)) {
            issues.push({ path, code: 'invalid_type', message: `must be ${schemaType}` });
            return;
        }
        if (Array.isArray(schemaType) &&
            !schemaType.some(type => typeof type === 'string' && matchesType(value, type))) {
            issues.push({
                path,
                code: 'invalid_type',
                message: `must match one of ${schemaType.join(', ')}`,
            });
            return;
        }
        for (const keyword of ['allOf']) {
            const branches = schema[keyword];
            if (Array.isArray(branches)) {
                for (const branch of branches) {
                    validateValue(branch, value, path, issues, depth + 1);
                }
            }
        }
        for (const keyword of ['oneOf', 'anyOf']) {
            const branches = schema[keyword];
            if (!Array.isArray(branches))
                continue;
            const branchResults = branches.map(branch => {
                const branchIssues = [];
                validateValue(branch, value, path, branchIssues, depth + 1);
                return branchIssues;
            });
            const matchCount = branchResults.filter(result => result.length === 0).length;
            const matched = keyword === 'oneOf' ? matchCount === 1 : matchCount > 0;
            if (!matched) {
                const best = branchResults.sort((a, b) => a.length - b.length)[0] ?? [];
                issues.push(...(best.length > 0
                    ? best
                    : [
                        {
                            path,
                            code: 'invalid_value',
                            message: `must match ${keyword} generated schema branch`,
                        },
                    ]));
            }
        }
        const constraint = (invalid, message) => {
            if (invalid)
                issues.push({ path, code: 'invalid_value', message });
        };
        if (typeof value === 'number') {
            if (typeof schema.minimum === 'number')
                constraint(value < schema.minimum, `must be >= ${schema.minimum}`);
            if (typeof schema.maximum === 'number')
                constraint(value > schema.maximum, `must be <= ${schema.maximum}`);
            if (typeof schema.exclusiveMinimum === 'number')
                constraint(value <= schema.exclusiveMinimum, `must be > ${schema.exclusiveMinimum}`);
            if (typeof schema.exclusiveMaximum === 'number')
                constraint(value >= schema.exclusiveMaximum, `must be < ${schema.exclusiveMaximum}`);
        }
        if (value === null && (schemaType === 'null' || Array.isArray(schemaType) && schemaType.includes('null')))
            return;
        if (typeof value === 'string') {
            if (schema.format === 'uuid')
                constraint(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value), 'must be a UUID');
            if (typeof schema.minLength === 'number')
                constraint([...value].length < schema.minLength, `must have at least ${schema.minLength} characters`);
            if (typeof schema.maxLength === 'number')
                constraint([...value].length > schema.maxLength, `must have at most ${schema.maxLength} characters`);
            if (typeof schema.pattern === 'string') {
                try {
                    constraint(!new RegExp(schema.pattern, 'u').test(value), 'does not match the required pattern');
                }
                catch {
                    issues.push({ path, code: 'schema_missing', message: 'invalid schema pattern' });
                }
            }
        }
        if (Array.isArray(value)) {
            if (typeof options.maxArrayItems === 'number')
                constraint(value.length > options.maxArrayItems, 'array exceeds input limit');
            if (typeof schema.minItems === 'number')
                constraint(value.length < schema.minItems, `must contain at least ${schema.minItems} items`);
            if (typeof schema.maxItems === 'number')
                constraint(value.length > schema.maxItems, `must contain at most ${schema.maxItems} items`);
        }
        const properties = isRecord(schema.properties) ? schema.properties : {};
        const required = Array.isArray(schema.required)
            ? schema.required.filter((key) => typeof key === 'string')
            : [];
        const isObjectSchema = schemaType === 'object' ||
            Object.keys(properties).length > 0 ||
            required.length > 0 ||
            schema.additionalProperties === false || isRecord(schema.additionalProperties);
        if (isObjectSchema) {
            if (!isRecord(value)) {
                if (schemaType !== 'object') {
                    issues.push({ path, code: 'invalid_type', message: 'must be object' });
                }
                return;
            }
            for (const key of required) {
                if (value[key] === undefined) {
                    issues.push({
                        path: childPath(path, key),
                        code: 'missing_required',
                        message: 'is required',
                    });
                }
            }
            for (const [key, entry] of Object.entries(value)) {
                const propertySchema = properties[key];
                if (isRecord(propertySchema) || typeof propertySchema === 'boolean') {
                    validateValue(propertySchema, entry, childPath(path, key), issues, depth + 1);
                }
                else if (isRecord(schema.additionalProperties)) {
                    validateValue(schema.additionalProperties, entry, childPath(path, key), issues, depth + 1);
                }
                else if (schema.additionalProperties === false) {
                    issues.push({
                        path: childPath(path, key),
                        code: 'unknown_field',
                        message: 'is not allowed',
                    });
                }
            }
        }
        if ((schemaType === 'array' || isRecord(schema.items)) && Array.isArray(value)) {
            const itemSchema = isRecord(schema.items) || typeof schema.items === 'boolean' ? schema.items : null;
            if (itemSchema !== null) {
                value.forEach((entry, index) => validateValue(itemSchema, entry, `${path}[${index}]`, issues, depth + 1));
            }
        }
    };
    const issues = [];
    validateValue(schema, value, '$', issues);
    return issues;
}
