#!/usr/bin/env node

/**
 * Generates TypeScript types from the Chat API OpenAPI schemas.
 *
 * Usage: node scripts/sync-chat-api.js
 *
 * Generates:
 *   - packages/types/src/generated/chat-api-types.ts
 *
 * Schemas:
 *   - chat-api.openapi.yaml (base)
 *   - remote-user-api.openapi.yaml (extends base with user-only routes)
 *   - remote-public-api.openapi.yaml (subset for public access)
 */

const fs = require('fs');
const path = require('path');
const yaml = require('yaml');

const rootDir = path.resolve(__dirname, '..');
const schemaDir = path.join(rootDir, 'packages/types/schema');
const typeOutputPath = path.join(rootDir, 'packages/types/src/generated/chat-api-types.ts');

// Schema files
const baseSchemaPath = path.join(schemaDir, 'chat-api.openapi.yaml');
const userSchemaPath = path.join(schemaDir, 'remote-user-api.openapi.yaml');
const publicSchemaPath = path.join(schemaDir, 'remote-public-api.openapi.yaml');

const optional = (property, schema) => !((schema.required || []).includes(property));

/**
 * Decodes JSON Pointer escape sequences
 * ~1 -> / and ~0 -> ~
 * Also handles URL encoding like %7B -> {
 */
const decodeJsonPointer = (pointer) => {
  return decodeURIComponent(pointer)
    .replace(/~1/g, '/')
    .replace(/~0/g, '~');
};

/**
 * Resolves $ref references, including cross-file references
 */
const resolveRef = (ref, schemas, allSpecs) => {
  if (!ref) return null;

  // Cross-file reference like 'chat-api.openapi.yaml#/paths/~1chats~1init'
  if (ref.includes('.yaml#')) {
    const [fileName, pointer] = ref.split('#');
    const specName = fileName.replace('.openapi.yaml', '').replace('.yaml', '');

    // Get the referenced spec
    let targetSpec = allSpecs.base;
    if (specName === 'chat-api') targetSpec = allSpecs.base;
    else if (specName === 'remote-user-api') targetSpec = allSpecs.user;
    else if (specName === 'remote-public-api') targetSpec = allSpecs.public;

    if (!targetSpec) return null;

    // Resolve the pointer (decode each part)
    const parts = pointer.split('/').filter(Boolean);
    let current = targetSpec;
    for (const part of parts) {
      const decodedPart = decodeJsonPointer(part);
      current = current?.[decodedPart];
    }
    return current;
  }

  // Local reference like '#/components/schemas/Agent'
  const name = ref.split('/').pop();
  return schemas[name];
};

const buildType = (schema, schemas, allSpecs = {}) => {
  if (!schema) return 'unknown';

  if (schema.$ref) {
    // Handle cross-file references
    if (schema.$ref.includes('.yaml#')) {
      const refName = schema.$ref.split('/').pop();
      return refName;
    }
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
    return `${buildType(schema.items || { type: 'unknown' }, schemas, allSpecs)}[]`;
  }

  if (schema.type === 'object') {
    if (schema.properties) {
      const lines = Object.entries(schema.properties).map(([key, value]) => {
        const desc = value.description ? `  /** ${value.description.split('\n')[0]} */\n` : '';
        const suffix = optional(key, schema) ? '?' : '';
        return `${desc}  ${key}${suffix}: ${buildType(value, schemas, allSpecs)};`;
      }).join('\n');

      const recordType = schema.additionalProperties
        ? schema.additionalProperties === true
          ? 'Record<string, unknown>'
          : `Record<string, ${buildType(schema.additionalProperties, schemas, allSpecs)}>`
        : null;

      if (recordType) {
        return `${recordType} & {\n${lines}\n}`;
      }

      return `{\n${lines}\n}`;
    }
    if (schema.additionalProperties) {
      return `Record<string, ${buildType(schema.additionalProperties, schemas, allSpecs)}>`;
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

const buildInterface = (name, schema, schemas, allSpecs = {}) => {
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
    lines.push(`  ${key}${optional(key, schema) ? '?' : ''}: ${buildType(value, schemas, allSpecs)};`);
  });
  lines.push('}');
  return lines.join('\n');
};

const buildEnumType = (name, schema) => {
  if (!Array.isArray(schema.enum)) return null;
  const values = schema.enum.map(v => JSON.stringify(v)).join(' | ');
  return `export type ${name} = ${values};`;
};

/**
 * Extract operations from paths, resolving $ref to base schema
 */
const extractOperations = (paths, allSpecs, context) => {
  const operations = [];

  for (const [pathPattern, methods] of Object.entries(paths)) {
    // Handle $ref to base paths
    if (methods.$ref) {
      const resolved = resolveRef(methods.$ref, {}, allSpecs);
      if (resolved) {
        for (const [method, operation] of Object.entries(resolved)) {
          if (method === 'parameters') continue;

          operations.push({
            operationId: operation.operationId,
            method: method.toUpperCase(),
            path: pathPattern,
            tags: operation.tags || [],
            summary: operation.summary,
            context,
            parameters: operation.parameters || [],
            requestBody: operation.requestBody,
            responses: operation.responses,
          });
        }
      }
      continue;
    }

    // Direct operation definitions
    for (const [method, operation] of Object.entries(methods)) {
      if (method === 'parameters') continue;

      // Handle $ref for individual operations
      let op = operation;
      if (operation.$ref) {
        op = resolveRef(operation.$ref, {}, allSpecs);
        if (!op) continue;
      }

      operations.push({
        operationId: op.operationId,
        method: method.toUpperCase(),
        path: pathPattern,
        tags: op.tags || [],
        summary: op.summary,
        context,
        parameters: op.parameters || [],
        requestBody: op.requestBody,
        responses: op.responses,
      });
    }
  }

  return operations;
};

const buildOperationTypes = (operations, schemas, allSpecs) => {
  const lines = [];

  lines.push('// =============================================================================');
  lines.push('// Operation Types');
  lines.push('// =============================================================================');
  lines.push('');

  const seen = new Set();

  for (const op of operations) {
    // Skip duplicates (same operationId from different contexts)
    if (seen.has(op.operationId)) continue;
    seen.add(op.operationId);

    // Input type (params + body)
    const inputProps = [];

    // Path and query params
    for (const param of op.parameters) {
      const required = param.required ? '' : '?';
      const type = buildType(param.schema, schemas, allSpecs);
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
          inputProps.push(`  ${key}${required}: ${buildType(value, schemas, allSpecs)};`);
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
        lines.push(`export type ${capitalize(op.operationId)}Output = ${buildType(schema, schemas, allSpecs)};`);
      }
      lines.push('');
    }
  }

  return lines.join('\n');
};

const buildEndpointEnum = (allOperations) => {
  const lines = [];

  // Deduplicate by operationId
  const uniqueOps = new Map();
  for (const op of allOperations) {
    if (!uniqueOps.has(op.operationId)) {
      uniqueOps.set(op.operationId, op);
    }
  }

  lines.push('// =============================================================================');
  lines.push('// Chat Endpoints');
  lines.push('// =============================================================================');
  lines.push('');
  lines.push('export const ChatApiEndpoint = {');

  for (const [opId] of uniqueOps) {
    const key = opId.replace(/([A-Z])/g, '_$1').toUpperCase();
    lines.push(`  ${key}: '${opId}',`);
  }

  lines.push('} as const;');
  lines.push('');
  lines.push('export type ChatApiEndpointType = typeof ChatApiEndpoint[keyof typeof ChatApiEndpoint];');
  lines.push('');

  // Endpoint metadata
  lines.push('export const CHAT_API_ENDPOINTS: Record<ChatApiEndpointType, {');
  lines.push('  method: string;');
  lines.push('  path: string;');
  lines.push('}> = {');

  for (const [, op] of uniqueOps) {
    lines.push(`  ${op.operationId}: {`);
    lines.push(`    method: '${op.method}',`);
    lines.push(`    path: '${op.path}',`);
    lines.push('  },');
  }

  lines.push('};');

  return lines.join('\n');
};

/**
 * Build route lists for each context (for runtime validation)
 */
const buildContextRoutes = (baseOps, userOps, publicOps) => {
  const lines = [];

  lines.push('');
  lines.push('// =============================================================================');
  lines.push('// Context-Specific Routes (for runtime validation)');
  lines.push('// =============================================================================');
  lines.push('');

  // Base routes (available in all contexts)
  lines.push('/** Routes available in the base Chat API (desktop) */');
  lines.push('export const BASE_ROUTES: Array<{ method: string; path: string }> = [');
  for (const op of baseOps) {
    lines.push(`  { method: '${op.method}', path: '${op.path}' },`);
  }
  lines.push('];');
  lines.push('');

  // User routes (base + user-only)
  lines.push('/** Routes available in the User Remote API (OAuth + 2FA) */');
  lines.push('export const USER_ROUTES: Array<{ method: string; path: string }> = [');
  for (const op of userOps) {
    lines.push(`  { method: '${op.method}', path: '${op.path}' },`);
  }
  lines.push('];');
  lines.push('');

  // Public routes (subset)
  lines.push('/** Routes available in the Public Remote API (API key) */');
  lines.push('export const PUBLIC_ROUTES: Array<{ method: string; path: string }> = [');
  for (const op of publicOps) {
    lines.push(`  { method: '${op.method}', path: '${op.path}' },`);
  }
  lines.push('];');

  return lines.join('\n');
};

const capitalize = (str) => str.charAt(0).toUpperCase() + str.slice(1);

const main = () => {
  console.log('[sync-chat-api] Reading OpenAPI specs...');

  // Read all schema files
  if (!fs.existsSync(baseSchemaPath)) {
    console.error(`[sync-chat-api] Base schema not found: ${baseSchemaPath}`);
    process.exit(1);
  }

  const baseSpec = yaml.parse(fs.readFileSync(baseSchemaPath, 'utf-8'));
  const userSpec = fs.existsSync(userSchemaPath)
    ? yaml.parse(fs.readFileSync(userSchemaPath, 'utf-8'))
    : null;
  const publicSpec = fs.existsSync(publicSchemaPath)
    ? yaml.parse(fs.readFileSync(publicSchemaPath, 'utf-8'))
    : null;

  const allSpecs = { base: baseSpec, user: userSpec, public: publicSpec };

  // Merge schemas from all specs (base takes precedence)
  const schemas = { ...baseSpec.components?.schemas };
  if (userSpec?.components?.schemas) {
    for (const [name, schema] of Object.entries(userSpec.components.schemas)) {
      // Skip $ref schemas that just point to base
      if (!schema.$ref) {
        schemas[name] = schema;
      }
    }
  }
  if (publicSpec?.components?.schemas) {
    for (const [name, schema] of Object.entries(publicSpec.components.schemas)) {
      if (!schema.$ref) {
        schemas[name] = schema;
      }
    }
  }

  // Extract operations from each context
  const baseOps = extractOperations(baseSpec.paths || {}, allSpecs, 'base');
  const userOps = userSpec ? extractOperations(userSpec.paths || {}, allSpecs, 'user') : [];
  const publicOps = publicSpec ? extractOperations(publicSpec.paths || {}, allSpecs, 'public') : [];

  // Combine all operations
  const allOperations = [...baseOps, ...userOps, ...publicOps];

  const output = [];

  output.push('// =============================================================================');
  output.push('// AUTO-GENERATED FILE - DO NOT EDIT');
  output.push('// Generated from:');
  output.push('//   - packages/types/schema/chat-api.openapi.yaml (base)');
  output.push('//   - packages/types/schema/remote-user-api.openapi.yaml (user)');
  output.push('//   - packages/types/schema/remote-public-api.openapi.yaml (public)');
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
      output.push(buildInterface(name, schema, schemas, allSpecs));
      output.push('');
    } else if (schema.type === 'string') {
      output.push(`export type ${name} = string;`);
      output.push('');
    }
  }

  // Generate operation types
  output.push(buildOperationTypes(allOperations, schemas, allSpecs));
  output.push('');

  // Generate endpoint enum and metadata
  output.push(buildEndpointEnum(allOperations));

  // Generate context-specific route lists
  output.push(buildContextRoutes(baseOps, userOps, publicOps));

  // Write output
  const outputDir = path.dirname(typeOutputPath);
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  fs.writeFileSync(typeOutputPath, output.join('\n') + '\n');
  console.log(`[sync-chat-api] Generated types at: ${typeOutputPath}`);
  console.log(`[sync-chat-api] Schemas: ${Object.keys(schemas).length}`);
  console.log(`[sync-chat-api] Base operations: ${baseOps.length}`);
  console.log(`[sync-chat-api] User operations: ${userOps.length}`);
  console.log(`[sync-chat-api] Public operations: ${publicOps.length}`);
};

main();
