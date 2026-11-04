import { getToolSchema } from '@aglit-ai/types';

type SchemaIssue = {
  path: string;
  message: string;
};

const isRecord = (value: unknown): value is Record<string, any> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const matchesPrimitiveType = (value: unknown, schemaType: string): boolean => {
  switch (schemaType) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'object':
      return isRecord(value);
    case 'null':
      return value === null;
    default:
      return true;
  }
};

const validateSchemaValue = (
  schema: Record<string, any> | null | undefined,
  value: unknown,
  path: string,
  issues: SchemaIssue[],
  depth = 0,
  options?: { allowUnknownProperties?: boolean }
): void => {
  if (!schema || depth > 8) {
    return;
  }

  if (schema.const !== undefined && value !== schema.const) {
    issues.push({ path, message: `must equal ${JSON.stringify(schema.const)}` });
    return;
  }

  if (Array.isArray(schema.enum) && schema.enum.length > 0 && !schema.enum.includes(value)) {
    issues.push({
      path,
      message: `must be one of ${schema.enum.map((entry: unknown) => JSON.stringify(entry)).join(', ')}`,
    });
    return;
  }

  if (Array.isArray(schema.oneOf) || Array.isArray(schema.anyOf)) {
    const discriminator = isRecord(schema.discriminator) ? schema.discriminator : null;
    const discriminatorProperty =
      typeof discriminator?.propertyName === 'string' ? discriminator.propertyName : null;
    const discriminatorMapping = isRecord(discriminator?.mapping) ? discriminator.mapping : null;
    if (discriminatorProperty && isRecord(value)) {
      const discriminatorValue = value[discriminatorProperty];
      if (typeof discriminatorValue !== 'string' || discriminatorValue.trim().length === 0) {
        issues.push({
          path: path === '$' ? discriminatorProperty : `${path}.${discriminatorProperty}`,
          message: 'is required',
        });
        return;
      }
      if (discriminatorMapping && discriminatorMapping[discriminatorValue] === undefined) {
        issues.push({
          path: path === '$' ? discriminatorProperty : `${path}.${discriminatorProperty}`,
          message: `must be one of ${Object.keys(discriminatorMapping).join(', ')}`,
        });
        return;
      }
    }
    const branches = Array.isArray(schema.oneOf) ? schema.oneOf : schema.anyOf;
    const branchMatched = branches.some((branch: unknown) => {
      const branchIssues: SchemaIssue[] = [];
      validateSchemaValue(
        isRecord(branch) ? branch : null,
        value,
        path,
        branchIssues,
        depth + 1,
        options
      );
      return branchIssues.length === 0;
    });
    if (!branchMatched) {
      issues.push({ path, message: 'does not match any allowed schema variant' });
    }
    return;
  }

  const schemaType = schema.type;
  if (Array.isArray(schemaType)) {
    const matched = schemaType.some((entry: unknown) =>
      typeof entry === 'string' ? matchesPrimitiveType(value, entry) : false
    );
    if (!matched) {
      issues.push({ path, message: `must match one of: ${schemaType.join(', ')}` });
      return;
    }
  } else if (typeof schemaType === 'string' && !matchesPrimitiveType(value, schemaType)) {
    issues.push({ path, message: `must be ${schemaType}` });
    return;
  }

  if (schemaType === 'object' || (schema.properties && isRecord(value))) {
    if (!isRecord(value)) {
      issues.push({ path, message: 'must be an object' });
      return;
    }
    const properties = isRecord(schema.properties) ? schema.properties : {};
    const required = Array.isArray(schema.required)
      ? schema.required.filter((key: unknown): key is string => typeof key === 'string')
      : [];
    for (const requiredKey of required) {
      if (value[requiredKey] === undefined) {
        issues.push({
          path: path === '$' ? requiredKey : `${path}.${requiredKey}`,
          message: 'is required',
        });
      }
    }
    for (const [propertyName, propertyValue] of Object.entries(value)) {
      const propertySchema = isRecord(properties[propertyName]) ? properties[propertyName] : null;
      if (propertySchema) {
        validateSchemaValue(
          propertySchema,
          propertyValue,
          path === '$' ? propertyName : `${path}.${propertyName}`,
          issues,
          depth + 1,
          options
        );
        continue;
      }
      if (schema.additionalProperties === false && options?.allowUnknownProperties !== true) {
        issues.push({
          path: path === '$' ? propertyName : `${path}.${propertyName}`,
          message: 'is not allowed',
        });
      }
    }
    return;
  }

  if (schemaType === 'array' || (schema.items && Array.isArray(value))) {
    if (!Array.isArray(value)) {
      issues.push({ path, message: 'must be an array' });
      return;
    }
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      issues.push({ path, message: `must contain at least ${schema.minItems} item(s)` });
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      issues.push({ path, message: `must contain at most ${schema.maxItems} item(s)` });
    }
    const itemSchema = isRecord(schema.items) ? schema.items : null;
    if (itemSchema) {
      value.forEach((entry, index) => {
        validateSchemaValue(itemSchema, entry, `${path}[${index}]`, issues, depth + 1, options);
      });
    }
  }
};

export const validateToolInputArgs = (
  toolName: string,
  args: Record<string, any>
): { ok: true } | { ok: false; error: string } => {
  const schema = getToolSchema(toolName)?.inputSchema;
  const inputSchema = isRecord(schema) ? schema : null;
  if (!inputSchema) {
    return { ok: true };
  }

  const issues: SchemaIssue[] = [];
  validateSchemaValue(inputSchema, args, '$', issues, 0, { allowUnknownProperties: true });
  if (issues.length === 0) {
    return { ok: true };
  }

  const summary = issues
    .slice(0, 4)
    .map(issue => `${issue.path} ${issue.message}`)
    .join('; ');
  return {
    ok: false,
    error: `Input does not match ${toolName} schema: ${summary}`,
  };
};
