#!/usr/bin/env node

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const yaml = require('yaml');

const rootDir = path.resolve(__dirname, '..', '..');
const schemaPath = path.join(rootDir, 'packages/types/schema/public-api.openapi.yaml');
const outputPath = path.join(rootDir, 'packages/types/src/generated/public-api-types.ts');

function ensureDirectoryExists(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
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

const EXCLUDED_PUBLIC_API_CLIENT_PATHS = new Set([
  '/auth/apple/callback',
  '/api/companies/aglits/proposals',
  '/api/companies/aglits/proposals/{proposalId}/approve',
  '/api/companies/aglits/proposals/{proposalId}/reject',
  '/api/companies/memberships',
  '/api/subscriptions/webhook',
  '/api/users/me/aglits/company-allowlist',
  '/api/users/me/aglits/references/{workspaceId}',
  '/api/users/me/aglits/references/{workspaceId}/refresh',
  '/api/users/me/chats/{sessionId}',
  '/api/users/me/default-workspace',
  '/api/users/me/remote-access',
  '/api/users/auth/email/demo-eligibility',
  '/api/users/auth/email/request-code',
  '/api/users/auth/email/verify-code',
]);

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

function buildRouteDefinitions(spec) {
  const routes = [];
  for (const [openApiPath, pathItem] of Object.entries(spec.paths || {})) {
    const methods = Object.keys(pathItem || {})
      .filter(key => ['get', 'post', 'put', 'patch', 'delete'].includes(key))
      .map(key => key.toUpperCase())
      .sort();
    if (!methods.length) {
      continue;
    }

    const firstOperation = pathItem[methods[0].toLowerCase()] || {};
    routes.push({
      externalPath: openApiPath.replace(/\{([^}]+)\}/g, ':$1'),
      clientPath: toClientPath(openApiPath),
      target: getTarget(openApiPath),
      methods,
      description:
        normalizeDescription(firstOperation.description) ||
        normalizeDescription(firstOperation.summary) ||
        `${methods.join('/')} ${openApiPath}`,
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

function isPublicApiClientRoute(route) {
  const openApiPath = toOpenApiPath(route.externalPath);
  return (
    !EXCLUDED_PUBLIC_API_CLIENT_PATHS.has(openApiPath) &&
    (route.externalPath.startsWith('/auth/') ||
      route.externalPath === '/api/demo-requests' ||
      (route.externalPath.startsWith('/api/users/') &&
        !route.externalPath.startsWith('/api/users/auth/email/')) ||
      route.externalPath.startsWith('/api/companies/') ||
      route.externalPath.startsWith('/api/spoof/') ||
      route.externalPath.startsWith('/api/subscriptions/'))
  );
}

function generateTypes() {
  if (!fs.existsSync(schemaPath)) {
    throw new Error(`Public API schema not found at ${schemaPath}`);
  }

  ensureDirectoryExists(outputPath);
  execSync(`npx openapi-typescript "${schemaPath}" -o "${outputPath}"`, {
    stdio: 'inherit',
    cwd: rootDir,
  });

  const generatedContent = fs.readFileSync(outputPath, 'utf8');
  const spec = yaml.parse(fs.readFileSync(schemaPath, 'utf8'));
  const routeDefinitions = buildRouteDefinitions(spec);
  const clientRouteDefinitions = routeDefinitions.filter(isPublicApiClientRoute);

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
  externalPath: string;
  clientPath: string;
  target: 'api' | 'root';
  methods: Array<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'>;
  description: string;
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

  if (!generatedContent.includes('Helper Types for Public API Path Inference')) {
    fs.writeFileSync(outputPath, generatedContent + helperTypes);
  } else {
    fs.writeFileSync(
      outputPath,
      generatedContent.replace(
        /\/\/ ============================================================================\n\/\/ Helper Types for Public API Path Inference[\s\S]*$/,
        helperTypes.trimStart()
      )
    );
  }

  console.log('[sync-public-api-types] Generated Public API types at:', outputPath);
}

generateTypes();
