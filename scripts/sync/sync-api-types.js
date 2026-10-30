#!/usr/bin/env node

/**
 * sync-api-types.js
 *
 * Generates TypeScript types from the split OpenAPI specification files.
 * Merges separate path files (agents, user-tools, browser-profiles, etc.)
 * into a single spec, then uses openapi-typescript to create strongly-typed
 * path definitions that enable path-literal type inference in the API client.
 *
 * Structure:
 *   packages/types/schema/api/
 *     base.yaml          - OpenAPI info, servers, tags
 *     paths/
 *       agents.yaml      - Agent endpoints
 *       user-tools.yaml  - User tools endpoints
 *       system.yaml      - System endpoints
 *       chats.yaml       - Chat session endpoints
 *     components/
 *       schemas.yaml     - Shared schema definitions
 *
 * Output:
 *   packages/types/schema/api.openapi.yaml (merged)
 *   packages/types/src/generated/desktop-api-types.ts
 *
 * Usage:
 *   node scripts/sync/sync-api-types.js
 *   node scripts/sync/sync-api-types.js --watch
 */

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const yaml = require('./types-tooling.cjs').load('yaml');
const { runOpenApiTypescript } = require('./run-openapi-typescript');

const rootDir = path.resolve(__dirname, '..', '..');
const apiDir = path.join(rootDir, 'packages/types/schema/api');
const mergedSpecPath = path.join(rootDir, 'packages/types/schema/api.openapi.yaml');
const outputPath = path.join(rootDir, 'packages/types/src/generated/desktop-api-types.ts');
const toolsSpecPath = path.join(rootDir, 'packages/types/schema/tools-api.openapi.yaml');
const docsExamplesOutputPath = path.join(rootDir, 'packages/types/src/generated/docs-examples.ts');

const isWatch = process.argv.includes('--watch');

function ensureDirectoryExists(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Merge split OpenAPI spec files into a single file
 */
function mergeSpecFiles() {
  const baseFile = path.join(apiDir, 'base.yaml');
  const pathsDir = path.join(apiDir, 'paths');
  const componentsDir = path.join(apiDir, 'components');

  // Check if split files exist, otherwise use the existing monolithic file
  if (!fs.existsSync(baseFile)) {
    console.log('[sync-api-types] Split spec files not found, using existing api.openapi.yaml');
    return fs.existsSync(mergedSpecPath);
  }

  console.log('[sync-api-types] Merging split OpenAPI spec files...');

  let merged = '';

  // 1. Add base (info, servers, tags)
  merged += fs.readFileSync(baseFile, 'utf-8');
  merged += '\n\n';

  // 2. Add paths section header
  merged += '# ============================================================================\n';
  merged += '# PATHS\n';
  merged += '# ============================================================================\n\n';
  merged += 'paths:\n';

  // 3. Add each path file (order matters for readability)
  // Note: Profile and task endpoints removed - now handled via consolidated tools:
  //   - browser-profiles.yaml → p1_system_browser_profile
  //   - terminal-profiles.yaml → p1_system_terminal_profile
  //   - desktop-app-profiles.yaml → p1_system_desktop_app_profile
  //   - tasks.yaml → p1_system_task
  const pathOrder = [
    'agents.yaml',
    'chats.yaml',
    'user-tools.yaml',
    'system.yaml',
    'oauth.yaml',
    'subscriptions.yaml',
    'tool-providers.yaml',
    'remote-access-public.yaml',
    'remote-access-user.yaml',
    'remote-access-webhooks.yaml',
  ];

  for (const fileName of pathOrder) {
    const filePath = path.join(pathsDir, fileName);
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, 'utf-8');
      // Paths content should already be indented correctly
      merged += content;
      merged += '\n';
    }
  }

  // 4. Add components section
  const schemasFile = path.join(componentsDir, 'schemas.yaml');
  if (fs.existsSync(schemasFile)) {
    const schemasContent = fs.readFileSync(schemasFile, 'utf-8');
    const schemasDoc = yaml.parse(schemasContent);
    const providerModelSettingsRef =
      schemasDoc?.components?.schemas?.ProviderModelSettings?.$ref;

    if (providerModelSettingsRef) {
      const toolSchemaPath = path.join(
        rootDir,
        'packages/types/schema/tool-schemas/system/agent.yaml'
      );
      const toolSchemaDoc = yaml.parse(fs.readFileSync(toolSchemaPath, 'utf-8'));
      const defs = toolSchemaDoc?.p1_agent?.outputSchema?.$defs;
      const providerModelSettings = defs?.ProviderModelSettings;

      if (!providerModelSettings) {
        throw new Error(
          '[sync-api-types] ProviderModelSettings not found in tool schema: ' + toolSchemaPath
        );
      }

      // Copy ProviderModelSettings and its referenced types
      schemasDoc.components.schemas.ProviderModelSettings = providerModelSettings;

      // Copy referenced types (Provider, TTSProvider, STTProvider)
      const referencedTypes = ['Provider', 'TTSProvider', 'STTProvider'];
      for (const typeName of referencedTypes) {
        if (defs?.[typeName]) {
          schemasDoc.components.schemas[typeName] = defs[typeName];
        }
      }

      // Rewrite $ref paths from #/$defs/X to #/components/schemas/X
      const rewriteRefs = (obj) => {
        if (!obj || typeof obj !== 'object') return;
        for (const key of Object.keys(obj)) {
          if (key === '$ref' && typeof obj[key] === 'string' && obj[key].startsWith('#/$defs/')) {
            obj[key] = obj[key].replace('#/$defs/', '#/components/schemas/');
          } else if (typeof obj[key] === 'object') {
            rewriteRefs(obj[key]);
          }
        }
      };
      rewriteRefs(schemasDoc.components.schemas.ProviderModelSettings);

      merged += '\n';
      merged += yaml.stringify(schemasDoc);
    } else {
      merged += '\n';
      merged += schemasContent;
    }
  }

  // Blank-line indentation in split sources must not dirty an otherwise
  // identical committed contract during an immutable runtime build.
  const current = fs.existsSync(mergedSpecPath) ? fs.readFileSync(mergedSpecPath, 'utf-8') : null;
  const blankLines = value => value.replace(/^[\t ]+$/gm, '');
  if (current !== null && current !== merged && blankLines(current) === blankLines(merged)) {
    try {
      if (require('node:util').isDeepStrictEqual(yaml.parse(current), yaml.parse(merged))) merged = current;
    } catch { /* Regenerate normally; schema compilation still validates the result. */ }
  }
  if (current !== merged) fs.writeFileSync(mergedSpecPath, merged);
  console.log('[sync-api-types] Merged spec written to:', mergedSpecPath);

  return true;
}

function generateTypes() {
  // Try to merge split files first
  const hasMerged = mergeSpecFiles();

  // Check if spec file exists
  if (!hasMerged && !fs.existsSync(mergedSpecPath)) {
    console.log('[sync-api-types] OpenAPI spec not found at:', mergedSpecPath);
    console.log('[sync-api-types] Skipping type generation (spec file will be created later)');

    // Create a stub file so imports don't fail
    ensureDirectoryExists(outputPath);
    const stubContent = `// Auto-generated stub - OpenAPI spec not yet created
// This file will be populated when packages/types/schema/api.openapi.yaml exists

export interface paths {}
export interface webhooks {}
export interface components {
  schemas: {};
  responses: {};
  parameters: {};
  requestBodies: {};
  headers: {};
  pathItems: {};
}
export interface $defs {}
export type operations = {};
`;
    fs.writeFileSync(outputPath, stubContent);
    console.log('[sync-api-types] Created stub desktop-api-types.ts');
    return;
  }

  ensureDirectoryExists(outputPath);

  try {
    console.log('[sync-api-types] Generating types from OpenAPI spec...');

    runOpenApiTypescript({ rootDir, schemaPath: mergedSpecPath, outputPath });

    console.log('[sync-api-types] Generated API types at:', outputPath);

    // Add helper exports to the generated file
    const generatedContent = fs.readFileSync(outputPath, 'utf-8');

    // Append utility type exports
    const helperTypes = `

// ============================================================================
// Helper Types for Path-Literal Type Inference
// ============================================================================

/** All API paths */
export type ApiPaths = keyof paths;

/** HTTP methods available for a path */
export type ApiMethods<P extends ApiPaths> = keyof paths[P];

/** Extract path parameters from an endpoint */
export type PathParams<P extends ApiPaths, M extends ApiMethods<P>> =
  paths[P][M] extends { parameters: { path: infer Params } } ? Params : never;

/** Extract query parameters from an endpoint */
export type QueryParams<P extends ApiPaths, M extends ApiMethods<P>> =
  paths[P][M] extends { parameters: { query?: infer Q } } ? Q : never;

/** Extract request body from an endpoint (handles optional requestBody) */
export type RequestBody<P extends ApiPaths, M extends ApiMethods<P>> =
  paths[P][M] extends { requestBody?: { content: { 'application/json': infer B } } }
    ? B extends Record<string, never> ? {} : B
    : paths[P][M] extends { requestBody: { content: { 'application/json': infer B } } }
    ? B extends Record<string, never> ? {} : B
    : {};

/** Extract successful response body from an endpoint */
export type ResponseBody<P extends ApiPaths, M extends ApiMethods<P>> =
  paths[P][M] extends { responses: { 200: { content: { 'application/json': infer R } } } }
    ? R
    : paths[P][M] extends { responses: { 201: { content: { 'application/json': infer R } } } }
    ? R
    : unknown;

/** Schema types shorthand */
export type Schemas = components['schemas'];
`;

    // Only append helper types if they don't already exist (prevents duplication on re-runs)
    if (!generatedContent.includes('Helper Types for Path-Literal Type Inference')) {
      fs.writeFileSync(outputPath, generatedContent + helperTypes);
      console.log('[sync-api-types] Added helper type exports');
    } else {
      console.log('[sync-api-types] Helper type exports already present, skipping');
    }
    generateDocsExamples();

  } catch (error) {
    console.error('[sync-api-types] Error generating types:', error.message);
    process.exit(1);
  }
}

const METHOD_KEYS = ['get', 'post', 'put', 'patch', 'delete'];

const getParameterExample = (param) => {
  if (!param) return undefined;
  if (param.example !== undefined) return param.example;
  const schema = param.schema || {};
  if (schema.example !== undefined) return schema.example;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  return undefined;
};

const resolveSchema = (schema, components, seen = new Set()) => {
  if (!schema || typeof schema !== 'object') return schema;
  if (!schema.$ref) return schema;

  const refName = schema.$ref.split('/').pop();
  if (!refName || seen.has(refName)) {
    const { $ref, ...rest } = schema;
    return rest;
  }

  const refSchema = components?.schemas?.[refName];
  if (!refSchema) {
    const { $ref, ...rest } = schema;
    return rest;
  }

  seen.add(refName);
  const resolved = resolveSchema(refSchema, components, seen);
  seen.delete(refName);
  const { $ref, ...rest } = schema;

  if (resolved && typeof resolved === 'object') {
    return { ...resolved, ...rest };
  }
  return resolved;
};

const buildStringExample = (schema) => {
  switch (schema.format) {
    case 'date-time':
      return '2024-01-01T00:00:00Z';
    case 'date':
      return '2024-01-01';
    case 'email':
      return 'user@example.com';
    case 'uri':
    case 'url':
      return 'https://example.com';
    case 'uuid':
      return '00000000-0000-0000-0000-000000000000';
    default:
      return 'example';
  }
};

const buildExampleFromSchema = (schema, components) => {
  if (!schema) return undefined;
  const resolved = resolveSchema(schema, components);
  if (!resolved || typeof resolved !== 'object') return undefined;

  if (resolved.example !== undefined) return resolved.example;
  if (resolved.default !== undefined) return resolved.default;
  if (resolved.const !== undefined) return resolved.const;
  if (Array.isArray(resolved.enum) && resolved.enum.length > 0) return resolved.enum[0];

  if (Array.isArray(resolved.oneOf) && resolved.oneOf.length > 0) {
    return buildExampleFromSchema(resolved.oneOf[0], components);
  }
  if (Array.isArray(resolved.anyOf) && resolved.anyOf.length > 0) {
    return buildExampleFromSchema(resolved.anyOf[0], components);
  }
  if (Array.isArray(resolved.allOf) && resolved.allOf.length > 0) {
    const merged = resolved.allOf.reduce(
      (acc, entry) => {
        const resolvedEntry = resolveSchema(entry, components) || {};
        if (resolvedEntry.type && !acc.type) {
          acc.type = resolvedEntry.type;
        }
        if (resolvedEntry.properties) {
          acc.properties = { ...(acc.properties || {}), ...resolvedEntry.properties };
        }
        if (Array.isArray(resolvedEntry.required)) {
          acc.required = Array.from(
            new Set([...(acc.required || []), ...resolvedEntry.required])
          );
        }
        return acc;
      },
      { type: resolved.type }
    );
    return buildExampleFromSchema(merged, components);
  }

  if (resolved.type === 'object' || resolved.properties) {
    const props = resolved.properties || {};
    const required = new Set(resolved.required || []);
    const result = {};
    Object.entries(props).forEach(([key, propSchema]) => {
      const propResolved = resolveSchema(propSchema, components);
      const example =
        buildExampleFromSchema(propResolved, components) ??
        (propResolved?.type === 'string'
          ? buildStringExample(propResolved)
          : propResolved?.type === 'number' || propResolved?.type === 'integer'
            ? propResolved.minimum ?? 0
            : propResolved?.type === 'boolean'
              ? false
              : propResolved?.type === 'array'
                ? []
                : propResolved?.type === 'object'
                  ? {}
                  : undefined);

      const shouldInclude =
        required.has(key) || propResolved?.example !== undefined || propResolved?.default !== undefined;

      if (example !== undefined && shouldInclude) {
        result[key] = example;
      }
    });
    if (Object.keys(result).length === 0) {
      const [firstKey, firstSchema] = Object.entries(props)[0] || [];
      if (firstKey && firstSchema) {
        const firstResolved = resolveSchema(firstSchema, components);
        const fallback =
          buildExampleFromSchema(firstResolved, components) ??
          (firstResolved?.type === 'string'
            ? buildStringExample(firstResolved)
            : firstResolved?.type === 'number' || firstResolved?.type === 'integer'
              ? firstResolved.minimum ?? 0
              : firstResolved?.type === 'boolean'
                ? false
                : firstResolved?.type === 'array'
                  ? []
                  : firstResolved?.type === 'object'
                    ? {}
                    : undefined);
        if (fallback !== undefined) {
          result[firstKey] = fallback;
        }
      }
    }
    return result;
  }

  if (resolved.type === 'array') {
    const itemExample = buildExampleFromSchema(resolved.items, components);
    return itemExample !== undefined ? [itemExample] : [];
  }

  if (resolved.type === 'string') return buildStringExample(resolved);
  if (resolved.type === 'number' || resolved.type === 'integer') return resolved.minimum ?? 0;
  if (resolved.type === 'boolean') return false;

  return undefined;
};

const buildPathWithExamples = (pathTemplate, parameters) => {
  return pathTemplate.replace(/\{([^}]+)\}/g, (match, name) => {
    const param = parameters.find((entry) => entry.in === 'path' && entry.name === name);
    const example = getParameterExample(param);
    if (example === undefined || example === null) {
      return `{{${name}}}`;
    }
    return String(example);
  });
};

const extractRequestExamples = ({ spec }) => {
  const examplesByOperation = {};
  const paths = spec.paths || {};
  const components = spec.components || {};

  Object.entries(paths).forEach(([pathKey, pathItem]) => {
    METHOD_KEYS.forEach((method) => {
      const operation = pathItem[method];
      if (!operation) return;
      const operationId = operation.operationId;
      if (!operationId) return;

      const parameters = [
        ...(pathItem.parameters || []),
        ...(operation.parameters || []),
      ];
      const resolvedPath = buildPathWithExamples(pathKey, parameters);
      const requestBody = operation.requestBody || {};
      const content = requestBody.content || {};
      const jsonContent = content['application/json'];
      const streamContent = content['text/event-stream'];
      const schemaExample =
        jsonContent?.schema ? buildExampleFromSchema(jsonContent.schema, components) : undefined;
      const responseMode =
        operation['x-aglit-streaming'] || operation['x-docs-response-mode'] === 'stream'
          ? 'stream'
          : undefined;
      const headers = responseMode === 'stream' ? { Accept: 'text/event-stream' } : undefined;

      const addEntry = ({ id, summary, description, body }) => {
        const entry = {
          id,
          title: summary || operation.summary,
          description,
          request: {
            method: method.toUpperCase(),
            path: resolvedPath,
            body,
            headers,
            responseMode,
          },
        };
        if (!examplesByOperation[operationId]) {
          examplesByOperation[operationId] = [];
        }
        examplesByOperation[operationId].push(entry);
      };

      if (jsonContent?.examples) {
        Object.entries(jsonContent.examples).forEach(([exampleKey, exampleValue]) => {
          if (!exampleValue) return;
          const value = exampleValue.value ?? exampleValue;
          addEntry({
            id: `${operationId}:${exampleKey}`,
            summary: exampleValue.summary,
            description: exampleValue.description,
            body: value,
          });
        });
        return;
      }

      if (jsonContent?.example !== undefined) {
        addEntry({ id: operationId, summary: operation.summary, body: jsonContent.example });
        return;
      }

      if (
        !requestBody ||
        Object.keys(requestBody).length === 0 ||
        streamContent ||
        method === 'get' ||
        method === 'delete'
      ) {
        addEntry({ id: operationId, summary: operation.summary });
        return;
      }

      if (schemaExample !== undefined) {
        addEntry({ id: operationId, summary: operation.summary, body: schemaExample });
        return;
      }

      addEntry({ id: operationId, summary: operation.summary, body: {} });
    });
  });

  return examplesByOperation;
};

function generateDocsExamples() {
  try {
    const apiSpecContent = fs.readFileSync(mergedSpecPath, 'utf-8');
    const apiSpec = yaml.parse(apiSpecContent);
    const toolsSpecContent = fs.readFileSync(toolsSpecPath, 'utf-8');
    const toolsSpec = yaml.parse(toolsSpecContent);

    const apiExamples = extractRequestExamples({ spec: apiSpec });
    const toolsExamples = extractRequestExamples({ spec: toolsSpec });

    const output = `// Auto-generated from OpenAPI specs. Do not edit manually.
import type { DocsExampleEntry } from '../docs/docs-examples';

export const DOCS_EXAMPLES: Record<string, Record<string, DocsExampleEntry[]>> = ${JSON.stringify(
      {
        api: apiExamples,
        tools: toolsExamples,
      },
      null,
      2
    )};
`;
    ensureDirectoryExists(docsExamplesOutputPath);
    fs.writeFileSync(docsExamplesOutputPath, output);
    console.log('[sync-api-types] Generated docs examples at:', docsExamplesOutputPath);
  } catch (err) {
    console.error('[sync-api-types] Failed to generate docs examples:', err.message);
  }
}

if (isWatch) {
  console.log('[sync-api-types] Watching for changes...');

  // Initial generation
  generateTypes();

  // Watch for changes in the api directory
  const watchDirs = [apiDir, path.join(apiDir, 'paths'), path.join(apiDir, 'components')];

  for (const dir of watchDirs) {
    if (fs.existsSync(dir)) {
      fs.watch(dir, { persistent: true }, (eventType, filename) => {
        if (filename && filename.endsWith('.yaml')) {
          console.log(`[sync-api-types] ${filename} changed, regenerating...`);
          generateTypes();
        }
      });
    }
  }

  // Also watch the merged file if editing directly
  if (fs.existsSync(mergedSpecPath)) {
    fs.watch(mergedSpecPath, { persistent: true }, (eventType) => {
      if (eventType === 'change') {
        console.log('[sync-api-types] Merged spec changed, regenerating...');
        generateTypes();
      }
    });
  }
} else {
  generateTypes();
}
