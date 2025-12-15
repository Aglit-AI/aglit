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
 *       browser-profiles.yaml - Browser profile endpoints
 *       terminal-profiles.yaml - Terminal profile endpoints
 *     components/
 *       schemas.yaml     - Shared schema definitions
 *
 * Output:
 *   packages/types/schema/api.openapi.yaml (merged)
 *   packages/types/src/generated/api-types.ts
 *
 * Usage:
 *   node scripts/sync-api-types.js
 *   node scripts/sync-api-types.js --watch
 */

const { execSync, spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const rootDir = path.resolve(__dirname, '..');
const apiDir = path.join(rootDir, 'packages/types/schema/api');
const mergedSpecPath = path.join(rootDir, 'packages/types/schema/api.openapi.yaml');
const outputPath = path.join(rootDir, 'packages/types/src/generated/api-types.ts');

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
  const pathOrder = [
    'agents.yaml',
    'chats.yaml',
    'user-tools.yaml',
    'browser-profiles.yaml',
    'terminal-profiles.yaml',
    'desktop-app-profiles.yaml',
    'tasks.yaml',
    'system.yaml',
    'remote-access-public.yaml',
    'remote-access-user.yaml',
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
    merged += '\n';
    merged += fs.readFileSync(schemasFile, 'utf-8');
  }

  // Write merged file
  fs.writeFileSync(mergedSpecPath, merged);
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
    console.log('[sync-api-types] Created stub api-types.ts');
    return;
  }

  ensureDirectoryExists(outputPath);

  try {
    console.log('[sync-api-types] Generating types from OpenAPI spec...');

    // Run openapi-typescript
    execSync(
      `npx openapi-typescript "${mergedSpecPath}" -o "${outputPath}"`,
      {
        stdio: 'inherit',
        cwd: rootDir
      }
    );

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

/** Extract request body from an endpoint */
export type RequestBody<P extends ApiPaths, M extends ApiMethods<P>> =
  paths[P][M] extends { requestBody: { content: { 'application/json': infer B } } } ? B : never;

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

    fs.writeFileSync(outputPath, generatedContent + helperTypes);
    console.log('[sync-api-types] Added helper type exports');

  } catch (error) {
    console.error('[sync-api-types] Error generating types:', error.message);
    process.exit(1);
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
