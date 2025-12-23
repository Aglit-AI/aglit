#!/usr/bin/env node

/**
 * Generates TypeScript types from the Chat API OpenAPI schema.
 *
 * Usage: node scripts/sync-chat-api.js
 *
 * Generates:
 *   - packages/types/src/generated/chat-api-types.ts
 */

const fs = require('fs');
const path = require('path');
const yaml = require('yaml');

const rootDir = path.resolve(__dirname, '..');
const openApiPath = path.join(rootDir, 'packages/types/schema/chat-api.openapi.yaml');
const typeOutputPath = path.join(rootDir, 'packages/types/src/generated/chat-api-types.ts');

const optional = (property, schema) => !((schema.required || []).includes(property));

const buildType = (schema, schemas) => {
  if (!schema) return 'unknown';
  if (schema.$ref) {
    const name = schema.$ref.split('/').pop();
    if (schemas[name]) {
      return name;
    }
    return 'unknown';
  }
  if (schema.const) {
    return JSON.stringify(schema.const);
  }
  if (Array.isArray(schema.enum)) {
    return schema.enum.map(v => JSON.stringify(v)).join(' | ');
  }
  if (schema.type === 'array') {
    return `${buildType(schema.items || { type: 'unknown' }, schemas)}[]`;
  }
  if (schema.type === 'object') {
    if (schema.properties) {
      const lines = Object.entries(schema.properties).map(([key, value]) => {
        const desc = value.description ? `  /** ${value.description.split('\n')[0]} */\n` : '';
        const suffix = optional(key, schema) ? '?' : '';
        return `${desc}  ${key}${suffix}: ${buildType(value, schemas)};`;
      }).join('\n');

      const recordType = schema.additionalProperties
        ? schema.additionalProperties === true
          ? 'Record<string, unknown>'
          : `Record<string, ${buildType(schema.additionalProperties, schemas)}>`
        : null;

      if (recordType) {
        return `${recordType} & {\n${lines}\n}`;
      }

      return `{\n${lines}\n}`;
    }
    if (schema.additionalProperties) {
      return `Record<string, ${buildType(schema.additionalProperties, schemas)}>`;
    }
    return 'Record<string, unknown>';
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    return 'number';
  }
  if (schema.type === 'boolean') {
    return 'boolean';
  }
  return 'string';
};

const buildInterface = (name, schema, schemas) => {
  const lines = [];
  if (schema.description) {
    lines.push('/**');
    schema.description.split('\n').forEach(line => {
      lines.push(` * ${line}`);
    });
    lines.push(' */');
  }
  lines.push(`export interface ${name} {`);
  const props = schema.properties || {};
  Object.entries(props).forEach(([key, value]) => {
    if (value.description) {
      lines.push(`  /** ${value.description.split('\n')[0]} */`);
    }
    lines.push(`  ${key}${optional(key, schema) ? '?' : ''}: ${buildType(value, schemas)};`);
  });
  lines.push('}');
  return lines.join('\n');
};

const buildEnumType = (name, schema) => {
  if (!Array.isArray(schema.enum)) return null;
  const values = schema.enum.map(v => JSON.stringify(v)).join(' | ');
  return `export type ${name} = ${values};`;
};

const extractOperations = (paths) => {
  const operations = [];

  for (const [pathPattern, methods] of Object.entries(paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      if (method === 'parameters') continue;

      const op = {
        operationId: operation.operationId,
        method: method.toUpperCase(),
        path: pathPattern,
        tags: operation.tags || [],
        summary: operation.summary,
        userRemoteOnly: operation['x-user-remote-only'] === true,
        publicOnly: operation['x-public-only'] === true,
        parameters: operation.parameters || [],
        requestBody: operation.requestBody,
        responses: operation.responses,
      };
      operations.push(op);
    }
  }

  return operations;
};

const buildOperationTypes = (operations, schemas) => {
  const lines = [];

  lines.push('// =============================================================================');
  lines.push('// Operation Types');
  lines.push('// =============================================================================');
  lines.push('');

  for (const op of operations) {
    // Input type (params + body)
    const inputProps = [];

    // Path and query params
    for (const param of op.parameters) {
      const required = param.required ? '' : '?';
      const type = buildType(param.schema, schemas);
      inputProps.push(`  /** ${param.description || param.name} */`);
      inputProps.push(`  ${param.name}${required}: ${type};`);
    }

    // Request body
    if (op.requestBody?.content?.['application/json']?.schema) {
      const bodySchema = op.requestBody.content['application/json'].schema;
      if (bodySchema.$ref) {
        const refName = bodySchema.$ref.split('/').pop();
        inputProps.push(`  /** Request body */`);
        inputProps.push(`  body?: ${refName};`);
      } else if (bodySchema.properties) {
        for (const [key, value] of Object.entries(bodySchema.properties)) {
          const required = (bodySchema.required || []).includes(key) ? '' : '?';
          inputProps.push(`  ${key}${required}: ${buildType(value, schemas)};`);
        }
      }
    }

    if (inputProps.length > 0) {
      lines.push(`export interface ${capitalize(op.operationId)}Input {`);
      lines.push(inputProps.join('\n'));
      lines.push('}');
      lines.push('');
    }

    // Output type
    const successResponse = op.responses?.['200'];
    if (successResponse?.content?.['application/json']?.schema) {
      const schema = successResponse.content['application/json'].schema;
      if (schema.$ref) {
        const refName = schema.$ref.split('/').pop();
        lines.push(`export type ${capitalize(op.operationId)}Output = ${refName};`);
      } else {
        lines.push(`export type ${capitalize(op.operationId)}Output = ${buildType(schema, schemas)};`);
      }
      lines.push('');
    }
  }

  return lines.join('\n');
};

const buildEndpointEnum = (operations) => {
  const lines = [];

  lines.push('// =============================================================================');
  lines.push('// Chat Endpoints');
  lines.push('// =============================================================================');
  lines.push('');
  lines.push('export const ChatApiEndpoint = {');

  for (const op of operations) {
    const key = op.operationId.replace(/([A-Z])/g, '_$1').toUpperCase();
    lines.push(`  ${key}: '${op.operationId}',`);
  }

  lines.push('} as const;');
  lines.push('');
  lines.push('export type ChatApiEndpointType = typeof ChatApiEndpoint[keyof typeof ChatApiEndpoint];');
  lines.push('');

  // Endpoint metadata
  lines.push('export const CHAT_API_ENDPOINTS: Record<ChatApiEndpointType, {');
  lines.push('  method: string;');
  lines.push('  path: string;');
  lines.push('  userRemoteOnly: boolean;');
  lines.push('  publicOnly: boolean;');
  lines.push('}> = {');

  for (const op of operations) {
    lines.push(`  ${op.operationId}: {`);
    lines.push(`    method: '${op.method}',`);
    lines.push(`    path: '${op.path}',`);
    lines.push(`    userRemoteOnly: ${op.userRemoteOnly},`);
    lines.push(`    publicOnly: ${op.publicOnly},`);
    lines.push('  },');
  }

  lines.push('};');

  return lines.join('\n');
};

const capitalize = (str) => str.charAt(0).toUpperCase() + str.slice(1);

const main = () => {
  console.log('[sync-chat-api] Reading OpenAPI spec...');

  if (!fs.existsSync(openApiPath)) {
    console.error(`[sync-chat-api] OpenAPI spec not found: ${openApiPath}`);
    process.exit(1);
  }

  const specContent = fs.readFileSync(openApiPath, 'utf-8');
  const spec = yaml.parse(specContent);

  const schemas = spec.components?.schemas || {};
  const paths = spec.paths || {};

  const output = [];

  output.push('// =============================================================================');
  output.push('// AUTO-GENERATED FILE - DO NOT EDIT');
  output.push('// Generated from: packages/types/schema/chat-api.openapi.yaml');
  output.push('// Run: node scripts/sync-chat-api.js');
  output.push('// =============================================================================');
  output.push('');

  // Generate schema types
  output.push('// =============================================================================');
  output.push('// Schema Types');
  output.push('// =============================================================================');
  output.push('');

  for (const [name, schema] of Object.entries(schemas)) {
    if (Array.isArray(schema.enum)) {
      const enumType = buildEnumType(name, schema);
      if (enumType) {
        output.push(enumType);
        output.push('');
      }
    } else if (schema.type === 'object' || schema.properties) {
      output.push(buildInterface(name, schema, schemas));
      output.push('');
    } else if (schema.type === 'string') {
      output.push(`export type ${name} = string;`);
      output.push('');
    }
  }

  // Extract and generate operation types
  const operations = extractOperations(paths);
  output.push(buildOperationTypes(operations, schemas));
  output.push('');

  // Generate endpoint enum and metadata
  output.push(buildEndpointEnum(operations));

  // Write output
  const outputDir = path.dirname(typeOutputPath);
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  fs.writeFileSync(typeOutputPath, output.join('\n') + '\n');
  console.log(`[sync-chat-api] Generated types at: ${typeOutputPath}`);
  console.log(`[sync-chat-api] Generated ${Object.keys(schemas).length} schemas, ${operations.length} operations`);
};

main();
