#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const yaml = require('./types-tooling.cjs').load('yaml');
const {
  generatePublicApiTypescriptContent,
  writeFileIfChanged,
} = require('./run-openapi-typescript');

const rootDir = path.resolve(__dirname, '..', '..');
const schemaPath = path.join(rootDir, 'packages/types/schema/public-api.openapi.yaml');
const outputPath = path.join(rootDir, 'packages/types/src/generated/public-api-types.ts');
const publicApiClientGeneratedOutputPath = path.join(
  rootDir,
  'packages/public-api-client/src/generated-routes.ts'
);
const publicApiClientIndexPath = path.join(rootDir, 'packages/public-api-client/src/index.ts');
const PUBLIC_API_HTTP_METHODS = ['get', 'head', 'post', 'put', 'patch', 'delete'];
const PUBLIC_API_HTTP_METHOD_TYPE = "'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'";

const PUBLIC_API_CLIENT_INDEX_HEADER = `/**
 * AUTO-GENERATION NOTICE
 *
 * The public API route surface in this package is derived from
 * packages/types/schema/public-api.openapi.yaml via:
 *   node scripts/sync/sync-public-api-types.js
 *
 * Do not hand-edit route names, exported route contracts, or path mappings here.
 * Update the OpenAPI spec first, then regenerate the client/types.
 */
`;

function ensureDirectoryExists(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function ensureGeneratedHeader(filePath, header) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const source = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  const normalizedHeader = `${header.trimEnd()}\n\n`;
  const withoutExistingHeader = source.replace(
    /^\/\*\*\n \* AUTO-GENERATION NOTICE[\s\S]*?\*\/\n\n?/,
    ''
  );

  if (source.startsWith(normalizedHeader) && withoutExistingHeader === source.slice(normalizedHeader.length)) {
    return;
  }

  writeFileIfChanged(filePath, `${normalizedHeader}${withoutExistingHeader}`);
}

function toClientPath(openApiPath) {
  const withColonParams = openApiPath.replace(/\{([^}]+)\}/g, ':$1');
  if (withColonParams.startsWith('/api/')) {
    return withColonParams.slice('/api'.length);
  }
  return withColonParams;
}

function getTarget(openApiPath) {
  return openApiPath.startsWith('/api/') ? 'api' : 'root';
}

function getPrimaryMethod(methods) {
  const priority = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
  for (const candidate of priority) {
    if (methods.includes(candidate)) {
      return candidate;
    }
  }
  return methods[0];
}

function getResponseKind(operation) {
  const successContent =
    operation?.responses?.['200']?.content ??
    operation?.responses?.['201']?.content ??
    operation?.responses?.['204']?.content ??
    null;

  if (!successContent || typeof successContent !== 'object') {
    return 'void';
  }

  if (successContent['application/json']) {
    return 'json';
  }
  if (successContent['application/octet-stream']) {
    return 'arrayBuffer';
  }
  if (successContent['text/plain'] || successContent['text/html'] || successContent['text/event-stream'] || successContent['text/yaml']) {
    return 'text';
  }

  return 'json';
}

function readPublicApiClientExposureConfig(spec) {
  const raw = spec?.['x-aglit-public-api-client'];
  if (!raw || typeof raw !== 'object') {
    throw new Error(
      'Missing required x-aglit-public-api-client config in packages/types/schema/public-api.openapi.yaml'
    );
  }

  const normalizeList = value =>
    Array.isArray(value) ? value.map(entry => String(entry || '').trim()).filter(Boolean) : [];

  const includePrefixes = normalizeList(raw.includePrefixes);
  const includeExact = normalizeList(raw.includeExact);
  const exclude = new Set(normalizeList(raw.exclude));

  return {
    includePrefixes,
    includeExact: new Set(includeExact),
    exclude,
  };
}

function normalizeDescription(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (/^Schema entry for /i.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function openApiRefToTs(ref) {
  const schemaMatch = /^#\/components\/schemas\/(.+)$/.exec(ref || '');
  if (schemaMatch) {
    return `components['schemas']['${schemaMatch[1]}']`;
  }
  return 'unknown';
}

function schemaToTs(schema) {
  if (!schema || typeof schema !== 'object') {
    return 'unknown';
  }
  if (schema.$ref) {
    return openApiRefToTs(schema.$ref);
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    const literalUnion = schema.enum
      .map(value => (value === null ? 'null' : JSON.stringify(value)))
      .join(' | ');
    return schema.nullable && !schema.enum.includes(null) ? `${literalUnion} | null` : literalUnion;
  }
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    return schema.oneOf.map(entry => schemaToTs(entry)).join(' | ');
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    return schema.anyOf.map(entry => schemaToTs(entry)).join(' | ');
  }
  if (schema.type === 'string') {
    return schema.nullable ? 'string | null' : 'string';
  }
  if (schema.type === 'integer' || schema.type === 'number') {
    return schema.nullable ? 'number | null' : 'number';
  }
  if (schema.type === 'boolean') {
    return schema.nullable ? 'boolean | null' : 'boolean';
  }
  if (schema.type === 'array') {
    return `${schemaToTs(schema.items)}[]`;
  }
  if (schema.type === 'object' || schema.properties || schema.additionalProperties) {
    const properties = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    const entries = Object.entries(properties).map(([key, value]) => {
      const optional = required.has(key) ? '' : '?';
      return `${JSON.stringify(key)}${optional}: ${schemaToTs(value)}`;
    });
    if (schema.additionalProperties === true && entries.length === 0) {
      return 'Record<string, unknown>';
    }
    if (
      schema.additionalProperties &&
      typeof schema.additionalProperties === 'object' &&
      entries.length === 0
    ) {
      return `Record<string, ${schemaToTs(schema.additionalProperties)}>`;
    }
    if (entries.length === 0) {
      return 'Record<string, unknown>';
    }
    const body = entries.map(entry => `  ${entry};`).join('\n');
    return `{\n${body}\n}`;
  }
  return 'unknown';
}

function resolveLocalRef(spec, value) {
  if (!value?.$ref || typeof value.$ref !== 'string' || !value.$ref.startsWith('#/')) {
    return value;
  }
  return value.$ref
    .slice(2)
    .split('/')
    .reduce((current, part) => current?.[part.replace(/~1/g, '/').replace(/~0/g, '~')], spec);
}

function parametersToTs(parameters, location, spec) {
  const filtered = Array.isArray(parameters)
    ? parameters
        .map(parameter => resolveLocalRef(spec, parameter))
        .filter(parameter => parameter && parameter.in === location)
    : [];
  if (!filtered.length) {
    return null;
  }
  const body = filtered
    .map(parameter => {
      const key = JSON.stringify(parameter.name);
      const optional = parameter.required ? '' : '?';
      return `  ${key}${optional}: ${schemaToTs(parameter.schema)};`;
    })
    .join('\n');
  return `{\n${body}\n}`;
}

function getJsonRequestBodyMetadata(operation, spec) {
  const mediaType = operation.requestBody?.content?.['application/json'];
  if (!mediaType?.schema) {
    return { requestBodyKeys: null, requestBodyType: null };
  }
  const resolvedSchema = resolveLocalRef(spec, mediaType.schema);
  const collectKeys = (schema, seen = new Set()) => {
    const resolved = resolveLocalRef(spec, schema);
    if (!resolved || seen.has(resolved)) return [];
    const next = new Set(seen).add(resolved);
    return [...Object.keys(resolved.properties || {}),
      ...['oneOf', 'anyOf', 'allOf'].flatMap(kind =>
        (resolved[kind] || []).flatMap(branch => collectKeys(branch, next)))];
  };
  const requestBodyKeys = [...new Set(collectKeys(resolvedSchema))];
  return {
    requestBodyKeys,
    requestBodyType: schemaToTs(mediaType.schema),
  };
}

function buildRouteDefinitions(spec) {
  const routes = [];
  for (const [openApiPath, pathItem] of Object.entries(spec.paths || {})) {
    const methods = Object.keys(pathItem || {})
      .filter(key => PUBLIC_API_HTTP_METHODS.includes(key))
      .map(key => key.toUpperCase())
      .sort();
    if (!methods.length) {
      continue;
    }

    const firstOperation = pathItem[methods[0].toLowerCase()] || {};
    // `x-aglit-edition: ee` marks team routes that a core build (without ee/) may leave unregistered.
    const edition = pathItem['x-aglit-edition'];
    if (edition !== undefined && edition !== 'ee') {
      throw new Error(`Unknown x-aglit-edition "${edition}" on ${openApiPath}`);
    }
    routes.push({
      openApiPath,
      externalPath: openApiPath.replace(/\{([^}]+)\}/g, ':$1'),
      clientPath: toClientPath(openApiPath),
      target: getTarget(openApiPath),
      methods,
      description:
        normalizeDescription(firstOperation.description) ||
        normalizeDescription(firstOperation.summary) ||
        `${methods.join('/')} ${openApiPath}`,
      ...(edition ? { edition } : {}),
    });
  }

  return routes.sort((left, right) => {
    if (left.externalPath === right.externalPath) {
      return left.methods.join(',').localeCompare(right.methods.join(','));
    }
    return left.externalPath.localeCompare(right.externalPath);
  });
}

function toOpenApiPath(externalPath) {
  return externalPath.replace(/:([^/]+)/g, '{$1}');
}

function isPublicApiClientRoute(route, exposureConfig) {
  const openApiPath = toOpenApiPath(route.externalPath);
  if (exposureConfig.exclude.has(openApiPath)) {
    return false;
  }
  if (exposureConfig.includeExact.has(openApiPath)) {
    return true;
  }
  return exposureConfig.includePrefixes.some(prefix => openApiPath.startsWith(prefix));
}

async function generateTypes() {
  if (!fs.existsSync(schemaPath)) {
    throw new Error(`Public API schema not found at ${schemaPath}`);
  }

  ensureDirectoryExists(outputPath);
  const generatedContent = await generatePublicApiTypescriptContent({ rootDir, schemaPath });
  const spec = yaml.parse(fs.readFileSync(schemaPath, 'utf8'));
  const routeDefinitions = buildRouteDefinitions(spec);
  const exposureConfig = readPublicApiClientExposureConfig(spec);
  const clientRouteDefinitions = routeDefinitions.filter(route =>
    isPublicApiClientRoute(route, exposureConfig)
  );
  const clientRouteTypeMetadata = clientRouteDefinitions.map(route => {
    const pathItem = spec.paths?.[route.openApiPath] || {};
    return {
      ...route,
      operations: route.methods.map(method => {
        const lowerMethod = method.toLowerCase();
        const operation = pathItem[lowerMethod] || {};
        const allParameters = [
          ...(Array.isArray(pathItem.parameters) ? pathItem.parameters : []),
          ...(Array.isArray(operation.parameters) ? operation.parameters : []),
        ];
        const successResponseSchema =
          operation.responses?.['200']?.content?.['application/json']?.schema ??
          operation.responses?.['201']?.content?.['application/json']?.schema;
        const requestBody = getJsonRequestBodyMetadata(operation, spec);
        return {
          method: lowerMethod,
          operationId: operation.operationId,
          pathType: parametersToTs(allParameters, 'path', spec),
          queryType: parametersToTs(allParameters, 'query', spec),
          requestBodyKeys: requestBody.requestBodyKeys,
          requestBodyType: requestBody.requestBodyType,
          responseType: successResponseSchema ? schemaToTs(successResponseSchema) : 'unknown',
        };
      }),
    };
  });

  const helperTypes = `

// ============================================================================
// Helper Types for Public API Path Inference
// ============================================================================

/** All Public API schema paths */
export type PublicApiSchemaPaths = keyof paths;

/** HTTP methods available for a Public API schema path */
export type PublicApiSchemaMethods<P extends PublicApiSchemaPaths> = keyof paths[P];

/** Extract path parameters from a public API endpoint */
export type PublicApiSchemaPathParams<P extends PublicApiSchemaPaths, M extends PublicApiSchemaMethods<P>> =
  paths[P][M] extends { parameters: { path: infer Params } } ? Params : never;

/** Extract query parameters from a public API endpoint */
export type PublicApiSchemaQueryParams<P extends PublicApiSchemaPaths, M extends PublicApiSchemaMethods<P>> =
  paths[P][M] extends { parameters: { query?: infer Q } } ? Q : never;

/** Extract request body from a public API endpoint */
export type PublicApiSchemaRequestBody<P extends PublicApiSchemaPaths, M extends PublicApiSchemaMethods<P>> =
  paths[P][M] extends { requestBody?: { content: { 'application/json': infer B } } }
    ? B extends Record<string, never> ? {} : B
    : paths[P][M] extends { requestBody: { content: { 'application/json': infer B } } }
    ? B extends Record<string, never> ? {} : B
    : {};

/** Extract successful response body from a public API endpoint */
export type PublicApiSchemaResponseBody<P extends PublicApiSchemaPaths, M extends PublicApiSchemaMethods<P>> =
  paths[P][M] extends { responses: { 200: { content: { 'application/json': infer R } } } }
    ? R
    : paths[P][M] extends { responses: { 201: { content: { 'application/json': infer R } } } }
    ? R
    : unknown;

export type PublicApiSchemaRouteDefinition = {
  openApiPath: string;
  externalPath: string;
  clientPath: string;
  target: 'api' | 'root';
  methods: Array<${PUBLIC_API_HTTP_METHOD_TYPE}>;
  description: string;
  /** Present on team routes that a core build may leave unregistered. */
  edition?: 'ee';
};

export const PUBLIC_API_SCHEMA_ROUTE_DEFINITIONS = ${JSON.stringify(
    routeDefinitions,
    null,
    2
  )} as const satisfies readonly PublicApiSchemaRouteDefinition[];

export const PUBLIC_API_CLIENT_ROUTE_DEFINITIONS = ${JSON.stringify(
    clientRouteDefinitions,
    null,
    2
  )} as const satisfies readonly PublicApiSchemaRouteDefinition[];

export type PublicApiClientRoutePath = (typeof PUBLIC_API_CLIENT_ROUTE_DEFINITIONS)[number]['clientPath'];
`;

  const generatedClientRoutes = `import type { components } from '@aglit-ai/types/generated/public-api-types';

export interface GeneratedPublicApiRoutes {
${clientRouteTypeMetadata
  .map(route => {
    const inputTypes = route.operations.map(operation => {
      const pieces = [];
      if (operation.pathType) {
        pieces.push(operation.pathType);
      }
      if (operation.queryType) {
        pieces.push(operation.queryType);
      }
      if (operation.requestBodyType) {
        pieces.push(operation.requestBodyType);
      }
      if (!pieces.length) {
        return '{}';
      }
      if (pieces.length === 1) {
        return pieces[0];
      }
      // Keep every path/query requirement on every branch of a body union.
      return pieces.map(piece => piece.includes(' | ') ? `(${piece})` : piece).join(' & ');
    });
    const outputTypes = route.operations.map(operation => {
      return operation.responseType || 'unknown';
    });
    const uniqueInputTypes = Array.from(new Set(inputTypes));
    const uniqueOutputTypes = Array.from(new Set(outputTypes));
    const inputType =
      uniqueInputTypes.length === 1 ? uniqueInputTypes[0] : uniqueInputTypes.join(' | ');
    const outputType =
      uniqueOutputTypes.length === 1 ? uniqueOutputTypes[0] : uniqueOutputTypes.join(' | ');
    return `  '${route.clientPath}': {\n    input: ${inputType};\n    output: ${outputType};\n  };`;
  })
  .join('\n')}
}

export type GeneratedPublicApiRouteSpec = {
  pathTemplate: string;
  method: ${PUBLIC_API_HTTP_METHOD_TYPE};
  methods: Array<${PUBLIC_API_HTTP_METHOD_TYPE}>;
  target: 'api' | 'root';
  responseKind: 'json' | 'arrayBuffer' | 'text' | 'void';
  requestBodyKeys: readonly string[] | null;
};

export const GENERATED_PUBLIC_API_ROUTE_SPECS = {
${clientRouteTypeMetadata
  .map(route => {
    const primaryMethod = getPrimaryMethod(route.methods);
    const primaryOperation =
      route.operations.find(operation => operation.method.toUpperCase() === primaryMethod) ??
      route.operations[0];
    const responseKind = getResponseKind(
      (spec.paths?.[route.openApiPath] || {})[primaryMethod.toLowerCase()] || {}
    );
    return `  '${route.clientPath}': {\n    pathTemplate: '${route.clientPath}',\n    method: '${primaryMethod}',\n    methods: ${JSON.stringify(route.methods)},\n    target: '${route.target}',\n    responseKind: '${responseKind}',\n    requestBodyKeys: ${JSON.stringify(primaryOperation.requestBodyKeys)},\n  },`;
  })
  .join('\n')}
} as const satisfies Record<keyof GeneratedPublicApiRoutes, GeneratedPublicApiRouteSpec>;
`;

  const generatedTypesWithHelpers = !generatedContent.includes(
    'Helper Types for Public API Path Inference'
  )
    ? generatedContent + helperTypes
    : generatedContent.replace(
        /\/\/ ============================================================================\n\/\/ Helper Types for Public API Path Inference[\s\S]*$/,
        helperTypes.trimStart()
      );
  const publicApiTypesChanged = writeFileIfChanged(outputPath, generatedTypesWithHelpers);

  ensureDirectoryExists(publicApiClientGeneratedOutputPath);
  const clientRoutesChanged = writeFileIfChanged(
    publicApiClientGeneratedOutputPath,
    generatedClientRoutes
  );
  ensureGeneratedHeader(publicApiClientIndexPath, PUBLIC_API_CLIENT_INDEX_HEADER);

  console.log(
    `[sync-public-api-types] Public API types ${publicApiTypesChanged ? 'updated' : 'already current'}:`,
    outputPath
  );
  console.log(
    `[sync-public-api-types] Public API client routes ${clientRoutesChanged ? 'updated' : 'already current'}:`,
    publicApiClientGeneratedOutputPath
  );
}

require('./sync-pipeline-config-schema.cjs').syncPipelineConfigSchema();
generateTypes().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
