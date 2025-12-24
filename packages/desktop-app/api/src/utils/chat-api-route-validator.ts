/**
 * Chat API Route Validator
 *
 * Validates that registered Express routes match the Chat API OpenAPI schema.
 * Provides both:
 * 1. Startup validation - fails if router has undocumented routes
 * 2. Runtime middleware - rejects requests to undocumented routes
 *
 * Schema Hierarchy:
 * - Chat API (core) - shared across desktop, user remote, public
 * - User Remote = Chat API + routes with x-user-remote-only
 * - Public = Chat API minus x-user-remote-only routes, plus x-public-only routes
 */

import * as fs from 'fs';
import * as path from 'path';
import type { Application, Router, Request, Response, NextFunction } from 'express';
import yaml from 'yaml';

interface OpenApiOperation {
  operationId: string;
  'x-user-remote-only'?: boolean;
  'x-public-only'?: boolean;
}

interface OpenApiPath {
  get?: OpenApiOperation;
  post?: OpenApiOperation;
  put?: OpenApiOperation;
  patch?: OpenApiOperation;
  delete?: OpenApiOperation;
}

interface OpenApiSpec {
  paths: Record<string, OpenApiPath>;
}

interface RouteInfo {
  method: string;
  path: string;
}

type Context = 'user' | 'public';

/**
 * Extract routes from an Express app or router.
 * Handles nested routers and route arrays.
 */
function extractRoutes(app: Application | Router, basePath = ''): RouteInfo[] {
  const routes: RouteInfo[] = [];

  const stack = (app as any)._router?.stack || (app as any).stack;
  if (!stack) return routes;

  for (const layer of stack) {
    if (layer.route) {
      // Direct route
      const routePath = basePath + (layer.route.path || '');
      for (const method of Object.keys(layer.route.methods)) {
        if (layer.route.methods[method]) {
          routes.push({
            method: method.toUpperCase(),
            path: normalizePathPattern(routePath),
          });
        }
      }
    } else if (layer.name === 'router' && layer.handle?.stack) {
      // Nested router
      const nestedBasePath = basePath + (layer.regexp?.source
        ? regexpToPath(layer.regexp)
        : '');
      routes.push(...extractRoutes(layer.handle, nestedBasePath));
    }
  }

  return routes;
}

/**
 * Convert Express regexp back to path pattern.
 */
function regexpToPath(regexp: RegExp): string {
  let path = regexp.source
    .replace(/^\^/, '')
    .replace(/\\\//g, '/')
    .replace(/\(\?:\(\[\^\\\/\]\+\?\)\)/g, ':param')
    .replace(/\(\?=\\\/\|\$\)/g, '')
    .replace(/\?\(\?=.*?\)/g, '')
    .replace(/\\/g, '');

  // Remove trailing patterns
  path = path.replace(/\(\?:\/\)\?$/g, '');

  return path || '';
}

/**
 * Normalize path pattern for comparison.
 * Converts Express-style :param to OpenAPI-style {param}.
 */
function normalizePathPattern(path: string): string {
  return path
    .replace(/:([^/]+)/g, '{$1}')
    .replace(/\/$/, '') // Remove trailing slash
    .replace(/\/+/g, '/'); // Normalize multiple slashes
}

/**
 * Load and parse the Chat API OpenAPI schema.
 */
function loadChatApiSchema(): OpenApiSpec {
  // Try multiple possible locations for the schema
  const possiblePaths = [
    path.resolve(__dirname, '../../../../types/schema/chat-api.openapi.yaml'),
    path.resolve(__dirname, '../../../../../packages/types/schema/chat-api.openapi.yaml'),
  ];

  for (const schemaPath of possiblePaths) {
    if (fs.existsSync(schemaPath)) {
      const content = fs.readFileSync(schemaPath, 'utf-8');
      return yaml.parse(content) as OpenApiSpec;
    }
  }

  throw new Error(
    `Chat API OpenAPI schema not found. Tried:\n${possiblePaths.join('\n')}`
  );
}

/**
 * Get allowed routes for a given context from the OpenAPI schema.
 */
function getAllowedRoutes(spec: OpenApiSpec, context: Context): Set<string> {
  const routes = new Set<string>();

  for (const [pathPattern, methods] of Object.entries(spec.paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      if (!operation || typeof operation !== 'object') continue;

      const op = operation as OpenApiOperation;

      // Check if this route is allowed for the context
      if (context === 'user') {
        // User context: allow all routes EXCEPT public-only routes
        if (!op['x-public-only']) {
          routes.add(`${method.toUpperCase()} ${pathPattern}`);
        }
      } else {
        // Public context: allow routes that are:
        // - public-only, OR
        // - not user-remote-only (shared routes)
        if (op['x-public-only'] || !op['x-user-remote-only']) {
          routes.add(`${method.toUpperCase()} ${pathPattern}`);
        }
      }
    }
  }

  return routes;
}

/**
 * Validate that router routes match the OpenAPI schema.
 * Throws an error if there are undocumented routes.
 */
export function validateChatApiRoutes(
  router: Router,
  context: Context,
  routePrefix: string
): void {
  const spec = loadChatApiSchema();
  const allowedRoutes = getAllowedRoutes(spec, context);

  // Extract routes from the Express router
  const registeredRoutes = extractRoutes(router);

  // Find undocumented routes
  const undocumentedRoutes: string[] = [];

  for (const route of registeredRoutes) {
    // Skip middleware-only routes (no path)
    if (!route.path || route.path === '/') continue;

    // Skip common utility routes that aren't part of the Chat API
    const skipPatterns = [
      /^OPTIONS /,
      /^HEAD /,
      /\/health$/,
      /\/ping$/,
    ];
    if (skipPatterns.some(p => p.test(`${route.method} ${route.path}`))) continue;

    const routeKey = `${route.method} ${route.path}`;

    if (!allowedRoutes.has(routeKey)) {
      undocumentedRoutes.push(routeKey);
    }
  }

  if (undocumentedRoutes.length > 0) {
    const contextName = context === 'user' ? 'User Remote' : 'Public';
    throw new Error(
      `\n` +
      `❌ [ChatApiRouteValidator] Undocumented routes found in ${contextName} Chat API!\n` +
      `\n` +
      `Routes in router but NOT in chat-api.openapi.yaml:\n` +
      undocumentedRoutes.map(r => `  - ${r}`).join('\n') +
      `\n\n` +
      `To fix:\n` +
      `  1. Add the route to packages/types/schema/chat-api.openapi.yaml\n` +
      `  2. Run: node scripts/sync-chat-api.js\n` +
      `  3. Or remove the route if it shouldn't be exposed\n` +
      `\n` +
      `Allowed routes for ${contextName} context:\n` +
      Array.from(allowedRoutes).map(r => `  - ${r}`).join('\n')
    );
  }

  console.log(
    `✅ [ChatApiRouteValidator] ${context} routes validated (${registeredRoutes.length} routes match schema)`
  );
}

/**
 * Validate routes registered directly on an Express app (not a router).
 * Filters routes by prefix and validates against the schema.
 */
export function validateAppRoutes(
  app: Application,
  routePrefix: string,
  context: Context
): void {
  const spec = loadChatApiSchema();
  const allowedRoutes = getAllowedRoutes(spec, context);

  // Extract all routes from the app
  const allRoutes = extractRoutesFromApp(app);

  // Filter to only routes matching the prefix
  const prefixRoutes = allRoutes.filter(r => r.path.startsWith(routePrefix));

  // Find undocumented routes
  const undocumentedRoutes: string[] = [];

  for (const route of prefixRoutes) {
    // Strip the prefix to get the API path
    const apiPath = route.path.replace(routePrefix, '') || '/';

    // Skip common utility routes
    const skipPatterns = [
      /^OPTIONS /,
      /^HEAD /,
      /\/health$/,
      /\/ping$/,
    ];
    if (skipPatterns.some(p => p.test(`${route.method} ${apiPath}`))) continue;

    const routeKey = `${route.method} ${apiPath}`;

    if (!allowedRoutes.has(routeKey)) {
      undocumentedRoutes.push(`${route.method} ${route.path} -> ${routeKey}`);
    }
  }

  if (undocumentedRoutes.length > 0) {
    const contextName = context === 'user' ? 'User Remote' : 'Public';
    throw new Error(
      `\n` +
      `❌ [ChatApiRouteValidator] Undocumented routes found in ${contextName} Chat API!\n` +
      `\n` +
      `Routes registered but NOT in chat-api.openapi.yaml:\n` +
      undocumentedRoutes.map(r => `  - ${r}`).join('\n') +
      `\n\n` +
      `To fix:\n` +
      `  1. Add the route to packages/types/schema/chat-api.openapi.yaml\n` +
      `  2. Run: node scripts/sync-chat-api.js\n` +
      `  3. Or remove the route if it shouldn't be exposed\n`
    );
  }

  console.log(
    `✅ [ChatApiRouteValidator] ${routePrefix} routes validated (${prefixRoutes.length} routes match schema)`
  );
}

/**
 * Extract routes from an Express app, including nested routers.
 */
function extractRoutesFromApp(app: Application): RouteInfo[] {
  const routes: RouteInfo[] = [];
  const stack = (app as any)._router?.stack || [];

  function processStack(stack: any[], basePath: string) {
    for (const layer of stack) {
      if (layer.route) {
        const routePath = basePath + (layer.route.path || '');
        for (const method of Object.keys(layer.route.methods)) {
          if (layer.route.methods[method]) {
            routes.push({
              method: method.toUpperCase(),
              path: normalizePathPattern(routePath),
            });
          }
        }
      } else if (layer.name === 'router' && layer.handle?.stack) {
        const nestedPath = basePath + regexpToPath(layer.regexp);
        processStack(layer.handle.stack, nestedPath);
      } else if (layer.regexp && layer.handle) {
        // Mounted middleware or app.use with path
        const mountPath = regexpToPath(layer.regexp);
        if (mountPath && layer.handle.stack) {
          processStack(layer.handle.stack, basePath + mountPath);
        }
      }
    }
  }

  processStack(stack, '');
  return routes;
}

// =============================================================================
// Runtime Validation Middleware
// =============================================================================

// Cache the allowed routes per context for runtime validation
let cachedUserRoutes: Set<string> | null = null;
let cachedPublicRoutes: Set<string> | null = null;

/**
 * Initialize the route cache at startup.
 * Call this once after loading the schema.
 */
export function initializeRouteCache(): void {
  const spec = loadChatApiSchema();
  cachedUserRoutes = getAllowedRoutes(spec, 'user');
  cachedPublicRoutes = getAllowedRoutes(spec, 'public');
  console.log(
    `✅ [ChatApiRouteValidator] Route cache initialized: ` +
    `${cachedUserRoutes.size} user routes, ${cachedPublicRoutes.size} public routes`
  );
}

/**
 * Convert request path to OpenAPI path pattern.
 * e.g., /chats/abc123 -> /chats/{sessionId}
 */
function requestPathToPattern(path: string, spec: OpenApiSpec): string | null {
  // Try exact match first
  if (spec.paths[path]) {
    return path;
  }

  // Try pattern matching for path parameters
  for (const pattern of Object.keys(spec.paths)) {
    const regex = patternToRegex(pattern);
    if (regex.test(path)) {
      return pattern;
    }
  }

  return null;
}

/**
 * Convert OpenAPI path pattern to regex.
 * e.g., /chats/{sessionId} -> /^\/chats\/[^/]+$/
 */
function patternToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&') // Escape special regex chars
    .replace(/\\{[^}]+\\}/g, '[^/]+'); // Replace {param} with [^/]+
  return new RegExp(`^${escaped}$`);
}

/**
 * Check if a request matches an allowed route.
 */
function isRouteAllowed(
  method: string,
  path: string,
  context: Context
): boolean {
  const routes = context === 'user' ? cachedUserRoutes : cachedPublicRoutes;

  if (!routes) {
    console.warn('⚠️ [ChatApiRouteValidator] Route cache not initialized');
    return true; // Fail open if cache not initialized
  }

  // Load spec for pattern matching
  const spec = loadChatApiSchema();
  const pattern = requestPathToPattern(path, spec);

  if (!pattern) {
    return false; // No matching pattern in schema
  }

  const routeKey = `${method.toUpperCase()} ${pattern}`;
  return routes.has(routeKey);
}

/**
 * Create runtime validation middleware for a specific context.
 * Rejects requests to routes not documented in the Chat API schema.
 */
export function createRouteValidationMiddleware(
  context: Context
): (req: Request, res: Response, next: NextFunction) => void {
  // Ensure cache is initialized
  if (!cachedUserRoutes || !cachedPublicRoutes) {
    initializeRouteCache();
  }

  return (req: Request, res: Response, next: NextFunction) => {
    const method = req.method;
    const path = req.path;

    // Skip common utility endpoints
    if (
      method === 'OPTIONS' ||
      method === 'HEAD' ||
      path === '/health' ||
      path === '/ping'
    ) {
      return next();
    }

    if (!isRouteAllowed(method, path, context)) {
      const contextName = context === 'user' ? 'User Remote' : 'Public';
      console.warn(
        `🚫 [ChatApiRouteValidator] Blocked undocumented route: ${method} ${path} (${contextName})`
      );
      return res.status(404).json({
        error: 'Not Found',
        message: 'This endpoint is not available',
        code: 'ROUTE_NOT_DOCUMENTED',
      });
    }

    next();
  };
}

/**
 * Get the list of allowed routes for a context.
 * Useful for debugging and documentation.
 */
export function getDocumentedRoutes(context: Context): string[] {
  const routes = context === 'user' ? cachedUserRoutes : cachedPublicRoutes;
  if (!routes) {
    initializeRouteCache();
    return getDocumentedRoutes(context);
  }
  return Array.from(routes).sort();
}
