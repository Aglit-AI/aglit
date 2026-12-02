#!/usr/bin/env node

/**
 * Generates TypeScript types from the Runtime API OpenAPI schemas.
 *
 * Usage: node scripts/sync/sync-runtime-api.js
 *
 * Generates:
 *   - packages/types/src/generated/runtime-api-types.ts
 *
 * Schemas:
 *   - runtime-api.openapi.yaml (base)
 *   - remote-api.openapi.yaml (unified browser remote access)
 */

const fs = require('fs');
const { booleanSchemaType } = require('./boolean-schema-type');
const path = require('path');
const yaml = require('./types-tooling.cjs').load('yaml');
const { writeFileIfChanged } = require('./write-file-if-changed');

const rootDir = path.resolve(__dirname, '..', '..');
const schemaDir = path.join(rootDir, 'packages/types/schema');
const typeOutputPath = path.join(rootDir, 'packages/types/src/generated/runtime-api-types.ts');

// Schema files
const apiSchemaPath = path.join(schemaDir, 'api.openapi.yaml');
const baseSchemaPath = path.join(schemaDir, 'runtime-api.openapi.yaml');
const remoteSchemaPath = path.join(schemaDir, 'remote-api.openapi.yaml');

const optional = (property, schema) => !(schema.required || []).includes(property);

/**
 * Decodes JSON Pointer escape sequences
 * ~1 -> / and ~0 -> ~
 * Also handles URL encoding like %7B -> {
 */
const decodeJsonPointer = pointer => {
  return decodeURIComponent(pointer).replace(/~1/g, '/').replace(/~0/g, '~');
};

/**
 * Resolves $ref references, including cross-file references
 */
const resolveRef = (ref, schemas, allSpecs) => {
  if (!ref) return null;

  // Cross-file reference like 'runtime-api.openapi.yaml#/paths/~1chats~1init'
  if (ref.includes('.yaml#')) {
    const [fileName, pointer] = ref.split('#');
    const specName = fileName.replace('.openapi.yaml', '').replace('.yaml', '');

    // Get the referenced spec
    let targetSpec = allSpecs.base;
    if (specName === 'runtime-api') targetSpec = allSpecs.base;
    else if (specName === 'remote-api') targetSpec = allSpecs.remote;
    else if (specName === 'api') targetSpec = allSpecs.api;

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

const resolveRefNode = (node, schemas, allSpecs, seenRefs = new Set()) => {
  let current = node;
  while (current && typeof current === 'object' && typeof current.$ref === 'string') {
    const ref = current.$ref;
    if (seenRefs.has(ref)) {
      break;
    }
    seenRefs.add(ref);
    current = resolveRef(ref, schemas, allSpecs);
  }
  return current;
};

const buildType = (schema, schemas, allSpecs = {}) => {
  const booleanType = booleanSchemaType(schema);
  if (booleanType) return booleanType;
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

  if (Array.isArray(schema.oneOf)) {
    return schema.oneOf.map(entry => buildType(entry, schemas, allSpecs)).join(' | ');
  }

  if (Array.isArray(schema.anyOf)) {
    return schema.anyOf.map(entry => buildType(entry, schemas, allSpecs)).join(' | ');
  }

  if (Array.isArray(schema.allOf)) {
    return schema.allOf.map(entry => buildType(entry, schemas, allSpecs)).join(' & ');
  }

  if (Array.isArray(schema.type)) {
    return schema.type.map(type => buildType({ ...schema, type }, schemas, allSpecs)).join(' | ');
  }
  if (schema.type === 'null') return 'null';

  if (Object.prototype.hasOwnProperty.call(schema, 'const')) {
    return JSON.stringify(schema.const);
  }

  if (Array.isArray(schema.enum)) {
    return schema.enum.map(v => JSON.stringify(v)).join(' | ');
  }

  if (schema.type === 'array') {
    // Array<T> preserves precedence for enum/union item types.
    return `Array<${buildType(schema.items || { type: 'unknown' }, schemas, allSpecs)}>`;
  }

  if (schema.type === 'object') {
    if (schema.properties) {
      const lines = Object.entries(schema.properties)
        .map(([key, value]) => {
          const desc = value.description ? `  /** ${value.description.split('\n')[0]} */\n` : '';
          const suffix = optional(key, schema) ? '?' : '';
          return `${desc}  ${JSON.stringify(key)}${suffix}: ${buildType(value, schemas, allSpecs)};`;
        })
        .join('\n');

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

const buildUnionType = (name, schema, schemas, allSpecs = {}) => {
  const entries = schema.oneOf ?? schema.anyOf;
  if (!Array.isArray(entries) || entries.length === 0) return null;
  const union = entries.map(entry => buildType(entry, schemas, allSpecs)).join(' | ');
  return `export type ${name} = ${union};`;
};

const buildIntersectionType = (name, schema, schemas, allSpecs = {}) => {
  if (!Array.isArray(schema.allOf) || schema.allOf.length === 0) return null;
  const intersection = schema.allOf.map(entry => buildType(entry, schemas, allSpecs)).join(' & ');
  return `export type ${name} = ${intersection};`;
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
  if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
    lines.push(`  [key: string]: ${buildType(schema.additionalProperties, schemas, allSpecs)};`);
  }
  const props = schema.properties || {};
  Object.entries(props).forEach(([key, value]) => {
    if (value.description) {
      lines.push(`  /** ${value.description.split('\n')[0]} */`);
    }
    lines.push(
      `  ${JSON.stringify(key)}${optional(key, schema) ? '?' : ''}: ${buildType(value, schemas, allSpecs)};`
    );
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
  const defaultSecurity = allSpecs[context]?.security || [];

  for (const [pathPattern, methods] of Object.entries(paths)) {
    // Handle $ref to base paths
    if (methods.$ref) {
      const resolved = resolveRefNode(methods, {}, allSpecs);
      if (resolved) {
        for (const [method, operation] of Object.entries(resolved)) {
          if (method === 'parameters') continue;

          const resolvedOperation = resolveRefNode(operation, {}, allSpecs);
          if (!resolvedOperation) continue;

          operations.push({
            operationId: resolvedOperation.operationId,
            method: method.toUpperCase(),
            path: pathPattern,
            tags: resolvedOperation.tags || [],
            summary: resolvedOperation.summary,
            context,
            remoteEnabled:
              resolvedOperation['x-remote-access'] === true || methods['x-remote-access'] === true,
            localSdkAlternative: resolvedOperation['x-aglit-local-sdk-alternative'] === true,
            nativeMainOnly: resolvedOperation['x-aglit-native-main-only'] === true,
            desktopSettingsOnly: resolvedOperation['x-aglit-desktop-settings-only'] === true,
            security: (resolvedOperation.security || methods.security || defaultSecurity).flatMap(requirement =>
              Object.keys(requirement || {})
            ),
            rejectUnknownQuery: resolvedOperation['x-aglit-reject-unknown-query'] === true,
            parameters: resolvedOperation.parameters || [],
            requestBody: resolvedOperation.requestBody,
            responses: resolvedOperation.responses,
          });
        }
      }
      continue;
    }

    // Direct operation definitions
    for (const [method, operation] of Object.entries(methods)) {
      if (method === 'parameters') continue;

      // Handle $ref for individual operations
      const op = resolveRefNode(operation, {}, allSpecs);
      if (!op) continue;

      operations.push({
        operationId: op.operationId,
        method: method.toUpperCase(),
        path: pathPattern,
        tags: op.tags || [],
        summary: op.summary,
        context,
        remoteEnabled: op['x-remote-access'] === true || methods['x-remote-access'] === true,
        localSdkAlternative: op['x-aglit-local-sdk-alternative'] === true,
        nativeMainOnly: op['x-aglit-native-main-only'] === true,
        desktopSettingsOnly: op['x-aglit-desktop-settings-only'] === true,
        security: (op.security || methods.security || defaultSecurity).flatMap(requirement =>
          Object.keys(requirement || {})
        ),
        rejectUnknownQuery: op['x-aglit-reject-unknown-query'] === true,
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
    const seenInputPropNames = new Set();

    // Path and query params
    for (const param of op.parameters) {
      if (seenInputPropNames.has(param.name)) continue;
      seenInputPropNames.add(param.name);
      const bodySchema = op.requestBody?.content?.['application/json']?.schema;
      const requiredInBody = !bodySchema?.$ref && (bodySchema?.required || []).includes(param.name);
      const required = param.required || requiredInBody ? '' : '?';
      const type = buildType(param.schema, schemas, allSpecs);
      const propertyName = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(param.name)
        ? param.name
        : JSON.stringify(param.name);
      inputProps.push(`  /** ${param.description || param.name} */`);
      inputProps.push(`  ${propertyName}${required}: ${type};`);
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
          if (seenInputPropNames.has(key)) continue;
          seenInputPropNames.add(key);
          const required = (bodySchema.required || []).includes(key) ? '' : '?';
          inputProps.push(`  ${JSON.stringify(key)}${required}: ${buildType(value, schemas, allSpecs)};`);
        }
      }
    }

    if (inputProps.length > 0) {
      lines.push(`export interface ${capitalize(op.operationId)}Input {`);
      lines.push(inputProps.join('\n'));
      lines.push('}');
      lines.push('');
    } else if (op.requestBody?.content?.['application/json']?.schema) {
      const bodySchema = op.requestBody.content['application/json'].schema;
      const closedEmptyObject = bodySchema.type === 'object' &&
        bodySchema.additionalProperties === false &&
        Object.keys(bodySchema.properties || {}).length === 0;
      lines.push(`export type ${capitalize(op.operationId)}Input = ${closedEmptyObject
        ? 'Record<string, never>' : buildType(bodySchema, schemas, allSpecs)};`);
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
        lines.push(
          `export type ${capitalize(op.operationId)}Output = ${buildType(schema, schemas, allSpecs)};`
        );
      }
      lines.push('');
    }
  }

  return lines.join('\n');
};

const getOperationInputTypeName = op => {
  const hasRequestBody = Boolean(op.requestBody?.content?.['application/json']?.schema);
  const hasParameters = Array.isArray(op.parameters) && op.parameters.length > 0;
  return hasRequestBody || hasParameters
    ? `${capitalize(op.operationId)}Input`
    : 'Record<string, never>';
};

const getOperationOutputTypeName = op => {
  const successResponse = op.responses?.['200'];
  if (!successResponse?.content?.['application/json']?.schema) {
    return 'unknown';
  }
  return `${capitalize(op.operationId)}Output`;
};

const buildOperationTypeMaps = operations => {
  const lines = [];
  const uniqueOps = new Map();
  for (const op of operations) {
    if (!uniqueOps.has(op.operationId)) {
      uniqueOps.set(op.operationId, op);
    }
  }

  lines.push('// =============================================================================');
  lines.push('// Operation Contracts');
  lines.push('// =============================================================================');
  lines.push('');
  lines.push('/** Strongly typed request payload per Runtime API operation. */');
  lines.push('export interface RuntimeApiInputMap {');
  for (const [opId, op] of uniqueOps) {
    lines.push(`  ${opId}: ${getOperationInputTypeName(op)};`);
  }
  lines.push('}');
  lines.push('');
  lines.push('/** Strongly typed response payload per Runtime API operation. */');
  lines.push('export interface RuntimeApiOutputMap {');
  for (const [opId, op] of uniqueOps) {
    lines.push(`  ${opId}: ${getOperationOutputTypeName(op)};`);
  }
  lines.push('}');
  lines.push('');
  lines.push(
    'export type RuntimeApiInput<K extends RuntimeApiEndpointType> = RuntimeApiInputMap[K];'
  );
  lines.push(
    'export type RuntimeApiOutput<K extends RuntimeApiEndpointType> = RuntimeApiOutputMap[K];'
  );
  lines.push('');

  return lines.join('\n');
};

const buildEndpointEnum = allOperations => {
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
  lines.push('export const RuntimeApiEndpoint = {');

  for (const [opId] of uniqueOps) {
    const key = opId.replace(/([A-Z])/g, '_$1').toUpperCase();
    lines.push(`  ${key}: '${opId}',`);
  }

  lines.push('} as const;');
  lines.push('');
  lines.push(
    'export type RuntimeApiEndpointType = typeof RuntimeApiEndpoint[keyof typeof RuntimeApiEndpoint];'
  );
  lines.push('');

  // Endpoint metadata
  lines.push('export const RUNTIME_API_ENDPOINTS: Record<RuntimeApiEndpointType, {');
  lines.push('  method: string;');
  lines.push('  path: string;');
  lines.push('  security: readonly string[];');
  lines.push('  /** Native SDK alternative only; ordinary and remote authentication remain independently authoritative. */');
  lines.push('  localSdkAlternative: boolean;');
  lines.push('  nativeMainOnly: boolean;');
  lines.push('  desktopSettingsOnly?: boolean;');
  lines.push('}> = {');

  for (const [, op] of uniqueOps) {
    lines.push(`  ${op.operationId}: {`);
    lines.push(`    method: '${op.method}',`);
    lines.push(`    path: '${op.path}',`);
    lines.push(`    security: [${op.security.map(value => `'${value}'`).join(', ')}] as const,`);
    lines.push(`    localSdkAlternative: ${op.localSdkAlternative === true},`);
    lines.push(`    nativeMainOnly: ${op.nativeMainOnly === true},`);
    if (op.desktopSettingsOnly) lines.push('    desktopSettingsOnly: true,');
    lines.push('  },');
  }

  lines.push('};');

  return lines.join('\n');
};

/**
 * Convert OpenAPI path (e.g., /chats/{sessionId}) to Express path (e.g., /chats/:sessionId)
 */
const toExpressPath = openApiPath => {
  return openApiPath.replace(/\{([^}]+)\}/g, ':$1');
};

/**
 * Extract parameter names from OpenAPI path
 */
const extractParams = path => {
  const matches = path.match(/\{([^}]+)\}/g) || [];
  return matches.map(m => m.slice(1, -1));
};

const extractQueryParams = (parameters = []) => {
  return parameters
    .filter(param => param && param.in === 'query' && typeof param.name === 'string')
    .map(param => param.name);
};

const buildRemoteBrowserRoutes = remoteSpec => {
  const lines = [];
  const browserRoutes = remoteSpec?.['x-aglit-browser-routes'];
  if (!browserRoutes || typeof browserRoutes !== 'object') {
    return '';
  }

  const routeEntries = Object.entries(browserRoutes)
    .map(([routeId, config]) => {
      const normalized = config && typeof config === 'object' ? config : {};
      const path = typeof normalized.path === 'string' ? normalized.path.trim() : '';
      const page = typeof normalized.page === 'string' ? normalized.page.trim() : '';
      if (!path || !page) {
        return null;
      }
      const expressPath = toExpressPath(path);
      return {
        routeId,
        page,
        openApiPath: path,
        expressPath,
        params: extractParams(path),
        queryParams: Array.isArray(normalized.queryParams) ? normalized.queryParams : [],
      };
    })
    .filter(Boolean);

  if (routeEntries.length === 0) {
    return '';
  }

  const pages = [...new Set(routeEntries.map(route => route.page))];

  lines.push('');
  lines.push('// =============================================================================');
  lines.push('// Browser Remote Routes');
  lines.push('// =============================================================================');
  lines.push('');
  lines.push(
    `export type RemoteBrowserRoutePage = ${pages.map(page => JSON.stringify(page)).join(' | ')};`
  );
  lines.push('');
  lines.push('export const REMOTE_ROUTE_PATTERNS = {');
  for (const route of routeEntries) {
    lines.push(`  ${route.routeId}: '${route.expressPath}',`);
  }
  lines.push('} as const;');
  lines.push('');
  lines.push('export type RemoteBrowserRouteId = keyof typeof REMOTE_ROUTE_PATTERNS;');
  lines.push('');
  lines.push('export interface RemoteBrowserRouteDefinition {');
  lines.push('  page: RemoteBrowserRoutePage;');
  lines.push('  openApiPath: string;');
  lines.push('  expressPath: string;');
  lines.push('  params: readonly string[];');
  lines.push('  queryParams: readonly string[];');
  lines.push('}');
  lines.push('');
  lines.push(
    'export const REMOTE_BROWSER_ROUTE_DEFS: Record<RemoteBrowserRouteId, RemoteBrowserRouteDefinition> = {'
  );
  for (const route of routeEntries) {
    lines.push(`  ${route.routeId}: {`);
    lines.push(`    page: ${JSON.stringify(route.page)},`);
    lines.push(`    openApiPath: ${JSON.stringify(route.openApiPath)},`);
    lines.push(`    expressPath: ${JSON.stringify(route.expressPath)},`);
    lines.push(
      `    params: [${route.params.map(param => JSON.stringify(param)).join(', ')}] as const,`
    );
    lines.push(`    queryParams: ${JSON.stringify(route.queryParams)} as const,`);
    lines.push('  },');
  }
  lines.push('};');
  lines.push('');
  lines.push('export interface RemoteBrowserRouteParamsMap {');
  for (const route of routeEntries) {
    if (route.params.length === 0 && route.queryParams.length === 0) {
      lines.push(`  ${route.routeId}: Record<string, never>;`);
      continue;
    }
    lines.push(
      `  ${route.routeId}: { ${[...route.params.map(param => `${param}: string`), ...route.queryParams.map(param => `${param}?: string`)].join('; ')} };`
    );
  }
  lines.push('}');
  lines.push('');
  lines.push(
    'export interface MatchedRemoteBrowserRoute<K extends RemoteBrowserRouteId = RemoteBrowserRouteId> {'
  );
  lines.push('  routeId: K;');
  lines.push('  page: RemoteBrowserRoutePage;');
  lines.push('  params: RemoteBrowserRouteParamsMap[K];');
  lines.push('}');
  lines.push('');
  lines.push(
    'const matchExpressStylePath = (expressPath: string, pathname: string): Record<string, string> | null => {'
  );
  lines.push("  const normalizedPath = pathname.trim() || '/';");
  lines.push('  const regexStr = expressPath');
  lines.push("    .replace(/:[^/]+/g, '([^/]+)')");
  lines.push("    .replace(/\\//g, '\\\\/');");
  lines.push('  const regex = new RegExp(`^${regexStr}$`);');
  lines.push('  const match = normalizedPath.match(regex);');
  lines.push('  if (!match) {');
  lines.push('    return null;');
  lines.push('  }');
  lines.push('  const routeDef = Object.values(REMOTE_BROWSER_ROUTE_DEFS).find(');
  lines.push('    def => def.expressPath === expressPath');
  lines.push('  );');
  lines.push('  if (!routeDef) {');
  lines.push('    return null;');
  lines.push('  }');
  lines.push('  const params: Record<string, string> = {};');
  lines.push('  try {');
  lines.push('    routeDef.params.forEach((param, index) => {');
  lines.push("      params[param] = decodeURIComponent(match[index + 1] || '');");
  lines.push('    });');
  lines.push('  } catch {');
  lines.push('    return null;');
  lines.push('  }');
  lines.push('  return params;');
  lines.push('};');
  lines.push('');
  lines.push('export function matchRemoteBrowserRoute(');
  lines.push("  pathname: string, search: string | Pick<URLSearchParams, 'get'> = ''");
  lines.push('): MatchedRemoteBrowserRoute | null {');
  lines.push("  const normalizedPath = pathname.replace(/\\/+$/, '') || '/';");
  lines.push("  const query = typeof search === 'string' ? new URLSearchParams(search) : search;");
  lines.push('  for (const [routeId, def] of Object.entries(REMOTE_BROWSER_ROUTE_DEFS) as Array<');
  lines.push('    [RemoteBrowserRouteId, RemoteBrowserRouteDefinition]');
  lines.push('  >) {');
  lines.push('    const params = matchExpressStylePath(def.expressPath, normalizedPath);');
  lines.push('    if (params) {');
  lines.push('      for (const key of def.queryParams) {');
  lines.push('        const value = query.get(key)?.trim();');
  lines.push('        if (value) params[key] = value;');
  lines.push('      }');
  lines.push('      return {');
  lines.push('        routeId,');
  lines.push('        page: def.page,');
  lines.push('        params: params as RemoteBrowserRouteParamsMap[typeof routeId],');
  lines.push('      };');
  lines.push('    }');
  lines.push('  }');
  lines.push('  return null;');
  lines.push('}');
  lines.push('');
  lines.push('export function buildRemoteBrowserRoutePath<K extends RemoteBrowserRouteId>(');
  lines.push('  routeId: K,');
  lines.push('  params: RemoteBrowserRouteParamsMap[K]');
  lines.push('): string {');
  lines.push('  const def = REMOTE_BROWSER_ROUTE_DEFS[routeId];');
  lines.push('  let path = def.expressPath;');
  lines.push('  for (const key of def.params) {');
  lines.push('    const value = (params as Record<string, string>)[key];');
  lines.push("    if (value === undefined || value === null || value === '') {");
  lines.push(
    "      throw new Error(`Missing required browser route parameter '${key}' for route '${routeId}'`);"
  );
  lines.push('    }');
  lines.push('    path = path.replace(`:${key}`, encodeURIComponent(String(value)));');
  lines.push('  }');
  lines.push('  const query = new URLSearchParams();');
  lines.push('  for (const key of def.queryParams) {');
  lines.push('    const value = (params as Record<string, string | undefined>)[key];');
  lines.push('    if (value) query.set(key, value);');
  lines.push('  }');
  lines.push('  const search = query.toString();');
  lines.push('  return search ? `${path}?${search}` : path;');
  lines.push('}');

  return lines.join('\n');
};

const buildContextRoutes = (baseOps, remoteOps, schemas, allSpecs) => {
  const lines = [];

  lines.push('');
  lines.push('// =============================================================================');
  lines.push('// Remote Access Prefixes');
  lines.push('// =============================================================================');
  lines.push('');
  lines.push('/** Base path for all remote access routes */');
  lines.push("export const REMOTE_ACCESS_BASE_PATH = '/remote-access';");
  lines.push('');
  lines.push('/** Prefix for browser remote access routes */');
  lines.push("export const REMOTE_ACCESS_API_PREFIX = '/remote-access/api';");
  lines.push('');
  lines.push('export const REMOTE_ACCESS_PREFIXES = {');
  lines.push('  remote: REMOTE_ACCESS_API_PREFIX,');
  lines.push('} as const;');
  lines.push('');
  lines.push("export type RemoteAccessContext = 'remote';");
  lines.push('');

  lines.push('// =============================================================================');
  lines.push('// Context-Specific Routes (for runtime validation)');
  lines.push('// =============================================================================');
  lines.push('');

  // Base routes (available in all contexts)
  lines.push('/** Routes available in the base Runtime API (desktop) */');
  lines.push('export const BASE_ROUTES: Array<{ method: string; path: string }> = [');
  for (const op of baseOps) {
    lines.push(`  { method: '${op.method}', path: '${op.path}' },`);
  }
  lines.push('];');
  lines.push('');

  lines.push('/** Routes available in the browser Remote API */');
  lines.push('export const REMOTE_ROUTES: Array<{ method: string; path: string }> = [');
  for (const op of remoteOps) {
    lines.push(`  { method: '${op.method}', path: '${op.path}' },`);
  }
  lines.push('];');
  lines.push('');

  // Build route definitions with full path info
  lines.push('// =============================================================================');
  lines.push('// Route Definitions (with full path info)');
  lines.push('// =============================================================================');
  lines.push('');

  // Create user ops map for checking availability
  const remoteOpIds = new Set([
    ...remoteOps.map(o => o.operationId),
    ...baseOps.filter(op => op.remoteEnabled).map(op => op.operationId),
  ]);

  // Combine all unique operations
  const uniqueOps = new Map();
  for (const op of [...baseOps, ...remoteOps]) {
    if (!uniqueOps.has(op.operationId)) {
      uniqueOps.set(op.operationId, op);
    }
  }

  lines.push('export interface RouteDefinition {');
  lines.push("  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';");
  lines.push('  /** OpenAPI path format: /chats/{sessionId} */');
  lines.push('  openApiPath: string;');
  lines.push('  /** Express path format: /chats/:sessionId */');
  lines.push('  expressPath: string;');
  lines.push('  /** Path parameter names */');
  lines.push('  params: readonly string[];');
  lines.push('  /** Query parameter names */');
  lines.push('  queryParams: readonly string[];');
  lines.push('  rejectUnknownQuery: boolean;');
  lines.push('  /** OpenAPI security scheme names required by this operation */');
  lines.push('  security: readonly string[];');
  lines.push('  /** Native SDK alternative only; ordinary and remote authentication remain independently authoritative. */');
  lines.push('  localSdkAlternative: boolean;');
  lines.push('  nativeMainOnly: boolean;');
  lines.push('  desktopSettingsOnly?: boolean;');
  lines.push('  /** Authoritative inline JSON request schema for private transport validation. */');
  lines.push('  requestBodySchema?: Readonly<Record<string, unknown>>;');
  lines.push('  /** Full path for browser remote access */');
  lines.push('  remotePath: string | null;');
  lines.push('}');
  lines.push('');

  lines.push('/** Route definitions for all Runtime API endpoints */');
  lines.push(
    'export const RUNTIME_API_ROUTE_DEFS: Record<RuntimeApiEndpointType, RouteDefinition> = {'
  );

  for (const [opId, op] of uniqueOps) {
    const expressPath = toExpressPath(op.path);
    const params = extractParams(op.path);
    const queryParams = extractQueryParams(op.parameters);
    const inRemote = remoteOpIds.has(opId);

    lines.push(`  ${opId}: {`);
    lines.push(`    method: '${op.method}',`);
    lines.push(`    openApiPath: '${op.path}',`);
    lines.push(`    expressPath: '${expressPath}',`);
    lines.push(`    params: [${params.map(p => `'${p}'`).join(', ')}] as const,`);
    lines.push(`    queryParams: [${queryParams.map(p => `'${p}'`).join(', ')}] as const,`);
    lines.push(`    rejectUnknownQuery: ${op.rejectUnknownQuery === true},`);
    const inlineBodySchema = resolveRefNode(op.requestBody?.content?.['application/json']?.schema, schemas, allSpecs);
    if (inlineBodySchema && !inlineBodySchema.$ref) lines.push(`    requestBodySchema: ${JSON.stringify(inlineBodySchema)},`);
    lines.push(`    security: [${op.security.map(value => `'${value}'`).join(', ')}] as const,`);
    lines.push(`    localSdkAlternative: ${op.localSdkAlternative === true},`);
    lines.push(`    nativeMainOnly: ${op.nativeMainOnly === true},`);
    if (op.desktopSettingsOnly) lines.push('    desktopSettingsOnly: true,');
    lines.push(
      `    remotePath: ${inRemote ? `REMOTE_ACCESS_API_PREFIX + '${expressPath}'` : 'null'},`
    );
    lines.push('  },');
  }

  lines.push('};');
  lines.push('');

  // Build route params type
  lines.push('// =============================================================================');
  lines.push('// Route Parameter Types');
  lines.push('// =============================================================================');
  lines.push('');
  lines.push('/** Type-safe parameter requirements for each route */');
  lines.push('export interface RouteParams {');

  for (const [opId, op] of uniqueOps) {
    const params = extractParams(op.path);
    if (params.length === 0) {
      lines.push(`  ${opId}: Record<string, never>;`);
    } else {
      const paramEntries = params.map(p => `${p}: string`).join('; ');
      lines.push(`  ${opId}: { ${paramEntries} };`);
    }
  }

  lines.push('}');
  lines.push('');
  lines.push('const getRuntimeApiPathParamsFromInput = <K extends RuntimeApiEndpointType>(');
  lines.push('  operationId: K,');
  lines.push('  input: RuntimeApiInput<K>');
  lines.push('): RouteParams[K] => {');
  lines.push('  const def = RUNTIME_API_ROUTE_DEFS[operationId];');
  lines.push('  const inputRecord = (input ?? {}) as Record<string, unknown>;');
  lines.push('  const params: Record<string, string> = {};');
  lines.push('  for (const key of def.params) {');
  lines.push('    const value = inputRecord[key];');
  lines.push('    if (value === undefined || value === null) {');
  lines.push(
    "      throw new Error(`Missing required path parameter '${key}' for operation '${operationId}'`);"
  );
  lines.push('    }');
  lines.push('    params[key] = String(value);');
  lines.push('  }');
  lines.push('  return params as RouteParams[K];');
  lines.push('};');
  lines.push('');
  lines.push('const getRuntimeApiQueryFromInput = <K extends RuntimeApiEndpointType>(');
  lines.push('  operationId: K,');
  lines.push('  input: RuntimeApiInput<K>');
  lines.push('): RuntimeApiQueryParams | undefined => {');
  lines.push('  const def = RUNTIME_API_ROUTE_DEFS[operationId];');
  lines.push('  const inputRecord = (input ?? {}) as Record<string, unknown>;');
  lines.push('  const query: RuntimeApiQueryParams = {};');
  lines.push('  for (const key of def.queryParams) {');
  lines.push('    const value = inputRecord[key];');
  lines.push('    if (value === undefined || value === null) {');
  lines.push('      continue;');
  lines.push('    }');
  lines.push(
    "    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {"
  );
  lines.push('      query[key] = value;');
  lines.push('    }');
  lines.push('  }');
  lines.push('  return Object.keys(query).length > 0 ? query : undefined;');
  lines.push('};');
  lines.push('');
  lines.push(
    'export const getRuntimeApiRequestBodyFromInput = <K extends RuntimeApiEndpointType>('
  );
  lines.push('  operationId: K,');
  lines.push('  input: RuntimeApiInput<K>');
  lines.push('): unknown => {');
  lines.push('  const def = RUNTIME_API_ROUTE_DEFS[operationId];');
  lines.push("  if (def.method === 'GET') {");
  lines.push('    return undefined;');
  lines.push('  }');
  lines.push('  const inputRecord = (input ?? {}) as Record<string, unknown>;');
  lines.push("  if ('body' in inputRecord) {");
  lines.push('    return inputRecord.body === undefined ? undefined : inputRecord.body;');
  lines.push('  }');
  lines.push('  const bodyEntries = Object.entries(inputRecord).filter(([key, value]) => {');
  lines.push(
    '    const declaredInBody = Object.prototype.hasOwnProperty.call(def.requestBodySchema?.properties ?? {}, key);'
  );
  lines.push(
    '    return value !== undefined && (declaredInBody || (!def.params.includes(key) && !def.queryParams.includes(key)));'
  );
  lines.push('  });');
  lines.push('  if (bodyEntries.length === 0) {');
  lines.push('    return undefined;');
  lines.push('  }');
  lines.push('  return Object.fromEntries(bodyEntries);');
  lines.push('};');
  lines.push('');

  // Build path helper function
  lines.push('// =============================================================================');
  lines.push('// Path Builder Helper');
  lines.push('// =============================================================================');
  lines.push('');
  lines.push('/**');
  lines.push(' * Build a path for a Runtime API endpoint with type-safe parameters.');
  lines.push(' * @param operationId - The operation ID from RuntimeApiEndpoint');
  lines.push(' * @param params - Path parameters (type-checked per operation)');
  lines.push(' * @param context - Optional browser remote context');
  lines.push(' * @returns The built path with parameters substituted');
  lines.push(' */');
  lines.push('export function buildRuntimeApiPath<K extends RuntimeApiEndpointType>(');
  lines.push('  operationId: K,');
  lines.push('  params: RouteParams[K],');
  lines.push('  context?: RemoteAccessContext');
  lines.push('): string {');
  lines.push('  const def = RUNTIME_API_ROUTE_DEFS[operationId];');
  lines.push('  let path = def.expressPath;');
  lines.push('');
  lines.push('  // Substitute parameters');
  lines.push('  for (const [key, value] of Object.entries(params)) {');
  lines.push('    path = path.replace(`:${key}`, encodeURIComponent(String(value)));');
  lines.push('  }');
  lines.push('');
  lines.push("  if (context === 'remote') {");
  lines.push('    return REMOTE_ACCESS_API_PREFIX + path;');
  lines.push('  }');
  lines.push('');
  lines.push('  return path;');
  lines.push('}');
  lines.push('');
  lines.push('export function buildRuntimeApiPathFromInput<K extends RuntimeApiEndpointType>(');
  lines.push('  operationId: K,');
  lines.push('  input: RuntimeApiInput<K>,');
  lines.push('  context?: RemoteAccessContext');
  lines.push('): string {');
  lines.push(
    '  return buildRuntimeApiPath(operationId, getRuntimeApiPathParamsFromInput(operationId, input), context);'
  );
  lines.push('}');
  lines.push('');
  lines.push('export type RuntimeApiQueryValue = string | number | boolean | null | undefined;');
  lines.push('export type RuntimeApiQueryParams = Record<string, RuntimeApiQueryValue>;');
  lines.push('');
  lines.push(
    'const appendRuntimeApiQuery = (path: string, query?: RuntimeApiQueryParams): string => {'
  );
  lines.push('  if (!query) {');
  lines.push('    return path;');
  lines.push('  }');
  lines.push('');
  lines.push('  const params = new URLSearchParams();');
  lines.push('  for (const [key, value] of Object.entries(query)) {');
  lines.push('    if (value === undefined || value === null) {');
  lines.push('      continue;');
  lines.push('    }');
  lines.push('    params.set(key, String(value));');
  lines.push('  }');
  lines.push('');
  lines.push('  const queryString = params.toString();');
  lines.push('  return queryString ? `${path}?${queryString}` : path;');
  lines.push('};');
  lines.push('');
  lines.push("const trimTrailingSlash = (value: string): string => value.replace(/\\/+$/, '');");
  lines.push('');
  lines.push('export function buildRuntimeApiUrl<K extends RuntimeApiEndpointType>(');
  lines.push('  operationId: K,');
  lines.push('  params: RouteParams[K],');
  lines.push('  options?: {');
  lines.push('    context?: RemoteAccessContext;');
  lines.push('    query?: RuntimeApiQueryParams;');
  lines.push('    baseUrl?: string;');
  lines.push('  }');
  lines.push('): string {');
  lines.push('  const path = appendRuntimeApiQuery(');
  lines.push('    buildRuntimeApiPath(operationId, params, options?.context),');
  lines.push('    options?.query');
  lines.push('  );');
  lines.push(
    "  const baseUrl = typeof options?.baseUrl === 'string' ? options.baseUrl.trim() : '';"
  );
  lines.push('  if (!baseUrl) {');
  lines.push('    return path;');
  lines.push('  }');
  lines.push(
    "  return `${trimTrailingSlash(baseUrl)}${path.startsWith('/') ? path : `/${path}`}`;"
  );
  lines.push('}');
  lines.push('');
  lines.push('export function buildRuntimeApiUrlFromInput<K extends RuntimeApiEndpointType>(');
  lines.push('  operationId: K,');
  lines.push('  input: RuntimeApiInput<K>,');
  lines.push('  options?: {');
  lines.push('    context?: RemoteAccessContext;');
  lines.push('    query?: RuntimeApiQueryParams;');
  lines.push('    baseUrl?: string;');
  lines.push('  }');
  lines.push('): string {');
  lines.push('  const queryFromInput = getRuntimeApiQueryFromInput(operationId, input);');
  lines.push('  const mergedQuery = {');
  lines.push('    ...(queryFromInput ?? {}),');
  lines.push('    ...(options?.query ?? {}),');
  lines.push('  };');
  lines.push('  const path = appendRuntimeApiQuery(');
  lines.push('    buildRuntimeApiPathFromInput(operationId, input, options?.context),');
  lines.push('    Object.keys(mergedQuery).length > 0 ? mergedQuery : undefined');
  lines.push('  );');
  lines.push(
    "  const baseUrl = typeof options?.baseUrl === 'string' ? options.baseUrl.trim() : '';"
  );
  lines.push('  if (!baseUrl) {');
  lines.push('    return path;');
  lines.push('  }');
  lines.push(
    "  return `${trimTrailingSlash(baseUrl)}${path.startsWith('/') ? path : `/${path}`}`;"
  );
  lines.push('}');
  lines.push('');
  lines.push('export interface RuntimeApiPreparedRequest<K extends RuntimeApiEndpointType> {');
  lines.push('  operationId: K;');
  lines.push("  method: RouteDefinition['method'];");
  lines.push('  path: string;');
  lines.push('  url: string;');
  lines.push('  body?: unknown;');
  lines.push('  input: RuntimeApiInput<K>;');
  lines.push('}');
  lines.push('');
  lines.push('export type RuntimeApiTransport = <K extends RuntimeApiEndpointType>(');
  lines.push('  request: RuntimeApiPreparedRequest<K>');
  lines.push(') => Promise<RuntimeApiOutput<K>>;');
  lines.push('');
  lines.push('export interface RuntimeApiClientConfig {');
  lines.push('  baseUrl?: string;');
  lines.push('  context?: RemoteAccessContext;');
  lines.push('  transport?: RuntimeApiTransport;');
  lines.push('}');
  lines.push('');
  lines.push('export function createRuntimeApiClient(config: RuntimeApiClientConfig = {}) {');
  lines.push('  return {');
  lines.push('    path<K extends RuntimeApiEndpointType>(');
  lines.push('      operationId: K,');
  lines.push('      params: RouteParams[K],');
  lines.push('      context: RemoteAccessContext | undefined = config.context');
  lines.push('    ): string {');
  lines.push('      return buildRuntimeApiPath(operationId, params, context);');
  lines.push('    },');
  lines.push('    pathFromInput<K extends RuntimeApiEndpointType>(');
  lines.push('      operationId: K,');
  lines.push('      input: RuntimeApiInput<K>,');
  lines.push('      context: RemoteAccessContext | undefined = config.context');
  lines.push('    ): string {');
  lines.push('      return buildRuntimeApiPathFromInput(operationId, input, context);');
  lines.push('    },');
  lines.push('    url<K extends RuntimeApiEndpointType>(');
  lines.push('      operationId: K,');
  lines.push('      params: RouteParams[K],');
  lines.push('      options?: {');
  lines.push('        context?: RemoteAccessContext;');
  lines.push('        query?: RuntimeApiQueryParams;');
  lines.push('        baseUrl?: string;');
  lines.push('      }');
  lines.push('    ): string {');
  lines.push('      return buildRuntimeApiUrl(operationId, params, {');
  lines.push('        baseUrl: options?.baseUrl ?? config.baseUrl,');
  lines.push('        context: options?.context ?? config.context,');
  lines.push('        query: options?.query,');
  lines.push('      });');
  lines.push('    },');
  lines.push('    urlFromInput<K extends RuntimeApiEndpointType>(');
  lines.push('      operationId: K,');
  lines.push('      input: RuntimeApiInput<K>,');
  lines.push('      options?: {');
  lines.push('        context?: RemoteAccessContext;');
  lines.push('        query?: RuntimeApiQueryParams;');
  lines.push('        baseUrl?: string;');
  lines.push('      }');
  lines.push('    ): string {');
  lines.push('      return buildRuntimeApiUrlFromInput(operationId, input, {');
  lines.push('        baseUrl: options?.baseUrl ?? config.baseUrl,');
  lines.push('        context: options?.context ?? config.context,');
  lines.push('        query: options?.query,');
  lines.push('      });');
  lines.push('    },');
  lines.push('    prepare<K extends RuntimeApiEndpointType>(');
  lines.push('      operationId: K,');
  lines.push('      input: RuntimeApiInput<K>,');
  lines.push('      options?: {');
  lines.push('        context?: RemoteAccessContext;');
  lines.push('        query?: RuntimeApiQueryParams;');
  lines.push('        baseUrl?: string;');
  lines.push('      }');
  lines.push('    ): RuntimeApiPreparedRequest<K> {');
  lines.push('      const def = RUNTIME_API_ROUTE_DEFS[operationId];');
  lines.push('      const path = buildRuntimeApiUrlFromInput(operationId, input, {');
  lines.push('        context: options?.context ?? config.context,');
  lines.push('        query: options?.query,');
  lines.push('      });');
  lines.push('      const url = buildRuntimeApiUrlFromInput(operationId, input, {');
  lines.push('        baseUrl: options?.baseUrl ?? config.baseUrl,');
  lines.push('        context: options?.context ?? config.context,');
  lines.push('        query: options?.query,');
  lines.push('      });');
  lines.push('      return {');
  lines.push('        operationId,');
  lines.push('        method: def.method,');
  lines.push('        path,');
  lines.push('        url,');
  lines.push('        body: getRuntimeApiRequestBodyFromInput(operationId, input),');
  lines.push('        input,');
  lines.push('      };');
  lines.push('    },');
  lines.push('    async execute<K extends RuntimeApiEndpointType>(');
  lines.push('      operationId: K,');
  lines.push('      input: RuntimeApiInput<K>,');
  lines.push('      options?: {');
  lines.push('        context?: RemoteAccessContext;');
  lines.push('        query?: RuntimeApiQueryParams;');
  lines.push('        baseUrl?: string;');
  lines.push('      }');
  lines.push('    ): Promise<RuntimeApiOutput<K>> {');
  lines.push('      if (!config.transport) {');
  lines.push(
    "        throw new Error('createRuntimeApiClient requires a transport to execute requests');"
  );
  lines.push('      }');
  lines.push('      return config.transport(');
  lines.push('        this.prepare(operationId, input, options)');
  lines.push('      );');
  lines.push('    },');
  lines.push('  };');
  lines.push('}');
  lines.push('');

  // Static segments must win before parameters, independent of schema order.
  // Otherwise /chats/active inherits /chats/:sessionId's authorization scope.
  lines.push('const MATCH_ROUTE_DEFS = Object.entries(RUNTIME_API_ROUTE_DEFS).sort(([, a], [, b]) => {');
  lines.push("  const left = a.expressPath.split('/');");
  lines.push("  const right = b.expressPath.split('/');");
  lines.push('  for (let i = 0; i < Math.min(left.length, right.length); i++) {');
  lines.push("    const priority = Number(left[i].startsWith(':')) - Number(right[i].startsWith(':'));");
  lines.push('    if (priority) return priority;');
  lines.push('  }');
  lines.push('  return right.length - left.length;');
  lines.push('});');
  lines.push('');

  // Add route matching helper
  lines.push('/**');
  lines.push(' * Check if a path matches a route pattern.');
  lines.push(' * Returns the matched params if successful, null otherwise.');
  lines.push(' */');
  lines.push('export function matchRoute(');
  lines.push('  method: string,');
  lines.push('  path: string,');
  lines.push('  context?: RemoteAccessContext');
  lines.push('): { operationId: RuntimeApiEndpointType; params: Record<string, string> } | null {');
  lines.push("  const prefix = context === 'remote' ? REMOTE_ACCESS_API_PREFIX : '';");
  lines.push('  const pathWithoutPrefix = prefix && path.startsWith(prefix)');
  lines.push('    ? path.slice(prefix.length)');
  lines.push('    : path;');
  lines.push('');
  lines.push('  for (const [opId, def] of MATCH_ROUTE_DEFS) {');
  lines.push('    if (def.method !== method.toUpperCase()) continue;');
  lines.push('');
  lines.push('    // Build regex from express path');
  lines.push('    const regexStr = def.expressPath');
  lines.push("      .replace(/:[^/]+/g, '([^/]+)')");
  lines.push("      .replace(/\\//g, '\\\\/');");
  lines.push('    const regex = new RegExp(`^${regexStr}$`);');
  lines.push('    const match = pathWithoutPrefix.match(regex);');
  lines.push('');
  lines.push('    if (match) {');
  lines.push('      const params: Record<string, string> = {};');
  lines.push('      def.params.forEach((param, i) => {');
  lines.push('        params[param] = decodeURIComponent(match[i + 1]);');
  lines.push('      });');
  lines.push('      return { operationId: opId as RuntimeApiEndpointType, params };');
  lines.push('    }');
  lines.push('  }');
  lines.push('');
  lines.push('  return null;');
  lines.push('}');
  lines.push('');

  // Add helper to get routes for a context
  lines.push('/**');
  lines.push(' * Get all routes available for a given context.');
  lines.push(' */');
  lines.push('export function getRoutesForContext(');
  lines.push("  context: 'base' | RemoteAccessContext");
  lines.push('): Array<{ operationId: RuntimeApiEndpointType; method: string; path: string }> {');
  lines.push("  if (context === 'base') {");
  lines.push('    return BASE_ROUTES.map(r => {');
  lines.push('      const op = Object.entries(RUNTIME_API_ROUTE_DEFS).find(');
  lines.push('        ([_, def]) => def.method === r.method && def.openApiPath === r.path');
  lines.push('      );');
  lines.push('      return op ? { operationId: op[0] as RuntimeApiEndpointType, ...r } : null;');
  lines.push('    }).filter((r): r is NonNullable<typeof r> => r !== null);');
  lines.push('  }');
  lines.push('');
  lines.push('  const routes = REMOTE_ROUTES;');
  lines.push('  return routes.map(r => {');
  lines.push('    const op = Object.entries(RUNTIME_API_ROUTE_DEFS).find(');
  lines.push('      ([_, def]) => def.method === r.method && def.openApiPath === r.path');
  lines.push('    );');
  lines.push('    return op ? { operationId: op[0] as RuntimeApiEndpointType, ...r } : null;');
  lines.push('  }).filter((r): r is NonNullable<typeof r> => r !== null);');
  lines.push('}');

  return lines.join('\n');
};

const capitalize = str => str.charAt(0).toUpperCase() + str.slice(1);

const main = () => {
  console.log('[sync-runtime-api] Reading OpenAPI specs...');

  // Read all schema files
  if (!fs.existsSync(baseSchemaPath)) {
    console.error(`[sync-runtime-api] Base schema not found: ${baseSchemaPath}`);
    process.exit(1);
  }

  const baseSpec = yaml.parse(fs.readFileSync(baseSchemaPath, 'utf-8'));
  const apiSpec = fs.existsSync(apiSchemaPath)
    ? yaml.parse(fs.readFileSync(apiSchemaPath, 'utf-8'))
    : null;
  const remoteSpec = fs.existsSync(remoteSchemaPath)
    ? yaml.parse(fs.readFileSync(remoteSchemaPath, 'utf-8'))
    : null;

  const allSpecs = {
    base: baseSpec,
    remote: remoteSpec,
    api: apiSpec,
  };

  // Merge schemas from all specs (base takes precedence)
  const schemas = {
    ...(apiSpec?.components?.schemas ?? {}),
    ...(baseSpec.components?.schemas ?? {}),
  };
  if (remoteSpec?.components?.schemas) {
    for (const [name, schema] of Object.entries(remoteSpec.components.schemas)) {
      if (!schema.$ref) {
        schemas[name] = schema;
      }
    }
  }

  // Extract operations from each context
  const baseOps = extractOperations(baseSpec.paths || {}, allSpecs, 'base');
  const remoteOps = remoteSpec ? extractOperations(remoteSpec.paths || {}, allSpecs, 'remote') : [];

  // Combine all operations
  const allOperations = [...baseOps, ...remoteOps];

  const output = [];

  output.push('// =============================================================================');
  output.push('// AUTO-GENERATED FILE - DO NOT EDIT');
  output.push('// Generated from:');
  output.push('//   - packages/types/schema/runtime-api.openapi.yaml (base)');
  output.push('//   - packages/types/schema/remote-api.openapi.yaml (remote)');
  output.push('// Run: node scripts/sync/sync-runtime-api.js');
  output.push('// =============================================================================');
  output.push('');

  // Generate schema types
  output.push('// =============================================================================');
  output.push('// Schema Types');
  output.push('// =============================================================================');
  output.push('');

  for (const [name, schema] of Object.entries(schemas)) {
    if (Array.isArray(schema.oneOf) || Array.isArray(schema.anyOf)) {
      const unionType = buildUnionType(name, schema, schemas, allSpecs);
      if (unionType) {
        output.push(unionType);
        output.push('');
      }
    } else if (Array.isArray(schema.allOf)) {
      const intersectionType = buildIntersectionType(name, schema, schemas, allSpecs);
      if (intersectionType) {
        output.push(intersectionType);
        output.push('');
      }
    } else if (Array.isArray(schema.enum)) {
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
  output.push(buildOperationTypeMaps(allOperations));
  output.push('');

  // Generate endpoint enum and metadata
  output.push(buildEndpointEnum(allOperations));

  // Generate browser route helpers from the remote schema family
  const browserRoutes = buildRemoteBrowserRoutes(remoteSpec);
  output.push(browserRoutes);
  const typescript = require('typescript');
  const browserRoutesCommonJs = typescript.transpileModule(browserRoutes, {
    compilerOptions: { module: typescript.ModuleKind.CommonJS, target: typescript.ScriptTarget.ES2022 },
  }).outputText;
  for (const packageName of ['cli', 'server']) {
    writeFileIfChanged(path.resolve(__dirname, `../../packages/${packageName}/src/console-routes.generated.cjs`), browserRoutesCommonJs);
  }

  // Generate context-specific route lists
  output.push('/** Canonical component schemas for private native request validation. */');
  output.push(`export const RUNTIME_API_COMPONENT_SCHEMAS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = ${JSON.stringify(schemas)};`);
  output.push(buildContextRoutes(baseOps, remoteOps, schemas, allSpecs));

  // Write output
  const outputDir = path.dirname(typeOutputPath);
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  writeFileIfChanged(typeOutputPath, output.join('\n') + '\n');
  console.log(`[sync-runtime-api] Generated types at: ${typeOutputPath}`);
  console.log(`[sync-runtime-api] Schemas: ${Object.keys(schemas).length}`);
  console.log(`[sync-runtime-api] Base operations: ${baseOps.length}`);
  console.log(`[sync-runtime-api] Remote operations: ${remoteOps.length}`);
};

main();
