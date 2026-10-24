import { RUNTIME_API_COMPONENT_SCHEMAS } from '@aglit-ai/types/generated/runtime-api-types';
type Schema = Record<string, unknown>;

/** Validate the authoritative generated schema before native effects. */
export function validateNativeInput(schema: Schema | boolean, value: unknown, depth = 0): void {
  if (depth > 32) throw new Error('Input nesting limit exceeded');
  if (schema === true) return;
  if (schema === false) throw new Error('Input is not permitted');
  const validate = (node: Schema | boolean, item: unknown) => validateNativeInput(node, item, depth + 1);
  const matches = (node: Schema | boolean) => { try { validate(node, value); return true; } catch { return false; } };
  if (typeof schema.$ref === 'string') {
    const key = schema.$ref.split('/').pop()!;
    const resolved = RUNTIME_API_COMPONENT_SCHEMAS[key];
    if (!resolved) throw new Error('Unknown input schema reference');
    validate(resolved, value); return;
  }
  if (Array.isArray(schema.allOf)) for (const node of schema.allOf) validate(node, value);
  if (Array.isArray(schema.oneOf)) {
    if (schema.oneOf.filter(matches).length !== 1) throw new Error('Invalid input or unknown fields');
    return;
  }
  if (Array.isArray(schema.anyOf)) {
    if (!schema.anyOf.some(matches)) throw new Error('Invalid input');
    return;
  }
  if ('const' in schema && value !== schema.const) throw new Error('Unexpected constant');
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) throw new Error('Unsupported value');
  if (Array.isArray(schema.type)) {
    if (!schema.type.some(type => matches({ ...schema, type }))) throw new Error('Unexpected input type');
    return;
  }
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object');
    const fields = schema.properties as Record<string, Schema> ?? {};
    const input = value as Record<string, unknown>;
    if (schema.additionalProperties === false && Object.keys(input).some(key => !Object.hasOwn(fields, key))) throw new Error('Unknown input field');
    for (const key of schema.required as string[] ?? []) if (!Object.hasOwn(input, key)) throw new Error(`Missing ${key}`);
    for (const [key, item] of Object.entries(input)) {
      if (fields[key]) validate(fields[key], item);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') validate(schema.additionalProperties as Schema, item);
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length < (schema.minItems as number ?? 0) || value.length > (schema.maxItems as number ?? 10000)) throw new Error('Invalid array');
    if (schema.items) for (const item of value) validate(schema.items as Schema, item);
  } else if (schema.type === 'string') {
    if (typeof value !== 'string' || value.length < (schema.minLength as number ?? 0) || value.length > (schema.maxLength as number ?? Infinity)) throw new Error('Invalid text length');
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(value)) throw new Error('Invalid text format');
    if (schema.format === 'uuid' && !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)) throw new Error('Invalid identifier');
  } else if (schema.type === 'integer' || schema.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value)) || value < (schema.minimum as number ?? -Infinity) || value > (schema.maximum as number ?? Infinity)) throw new Error('Invalid number');
  } else if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error('Expected a boolean');
  } else if (schema.type === 'null') {
    if (value !== null) throw new Error('Expected null');
  } else if (schema.type !== undefined) throw new Error('Unsupported native input schema');
}
