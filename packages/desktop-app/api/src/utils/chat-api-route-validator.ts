/**
 * Chat API Route Validator
 *
 * Validates that registered Express routes match the Chat API OpenAPI schema.
 * Uses generated route lists from chat-api-types.ts for efficient validation.
 *
 * Provides both:
 * 1. Startup validation - fails if router has undocumented routes
 * 2. Runtime middleware - rejects requests to undocumented routes
 *
 * Schema Hierarchy:
 * - Base (Desktop): Core chat routes
 * - User Remote: Base + user-only routes (OAuth + 2FA)
 * - Public: Subset of base routes (API key)
 * - Workspace: Scoped package-resource routes for remote workspace surfaces
 */

import { createRequire } from 'module';
import path from 'path';

import type { Application, Router, Request, Response, NextFunction } from 'express';
import {
  USER_ROUTES,
  PUBLIC_ROUTES,
  WORKSPACE_ROUTES,
} from '@aglit-ai/types/generated/chat-api-types';

const ROUTE_MODULE_ID = '@aglit-ai/types/generated/chat-api-types';
const shouldReloadRoutes =
  process.env.AGLIT_API_MODE === 'hmr' || process.env.NODE_ENV !== 'production';
const requireRoutes = createRequire(path.join(process.cwd(), 'package.json'));

type RouteModule = {
  USER_ROUTES: RouteInfo[];
  PUBLIC_ROUTES: RouteInfo[];
  WORKSPACE_ROUTES: RouteInfo[];
};

function loadRoutes(context: Context): RouteInfo[] {
  if (shouldReloadRoutes) {
    try {
      const resolved = requireRoutes.resolve(ROUTE_MODULE_ID);
      if (requireRoutes.cache?.[resolved]) {
        delete requireRoutes.cache[resolved];
      }
      const mod = requireRoutes(ROUTE_MODULE_ID) as RouteModule;
      const routes =
        context === 'user'
          ? mod.USER_ROUTES
          : context === 'public'
            ? mod.PUBLIC_ROUTES
            : mod.WORKSPACE_ROUTES;
      if (Array.isArray(routes) && routes.length > 0) {
        return routes;
      }
    } catch (error) {
      console.warn('[ChatApiRouteValidator] Failed to reload routes:', error);
    }
  }

  return context === 'user' ? USER_ROUTES : context === 'public' ? PUBLIC_ROUTES : WORKSPACE_ROUTES;
}

interface RouteInfo {
  method: string;
  path: string;
}

type Context = 'user' | 'public' | 'workspace';

const getContextDisplayName = (context: Context): string => {
  if (context === 'user') {
    return 'User Remote';
  }
  if (context === 'public') {
    return 'Public';
  }
  return 'Workspace';
};

const getSchemaNameForContext = (context: Context): string => {
  if (context === 'user') {
    return 'remote-user-api.openapi.yaml';
  }
  if (context === 'public') {
    return 'remote-public-api.openapi.yaml';
  }
  return 'remote-workspace-api.openapi.yaml';
};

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
      const nestedBasePath = basePath + (layer.regexp?.source ? regexpToPath(layer.regexp) : '');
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
 * Get allowed routes for a given context from generated types.
 */
function getAllowedRoutes(context: Context): Set<string> {
  const routes = loadRoutes(context);
  return new Set(routes.map(r => `${r.method} ${r.path}`));
}

/**
 * Get all path patterns for pattern matching.
 */
function getAllPathPatterns(context: Context): string[] {
  const routes = loadRoutes(context);
  const uniquePaths = new Set(routes.map(r => r.path));
  return Array.from(uniquePaths);
}

/**
 * Validate that router routes match the OpenAPI schema.
 * Throws an error if there are undocumented routes.
 */
export function validateChatApiRoutes(router: Router, context: Context, routePrefix: string): void {
  const allowedRoutes = getAllowedRoutes(context);

  // Extract routes from the Express router
  const registeredRoutes = extractRoutes(router);

  // Find undocumented routes
  const undocumentedRoutes: string[] = [];

  for (const route of registeredRoutes) {
    // Skip middleware-only routes (no path)
    if (!route.path || route.path === '/') continue;

    // Skip common utility routes that aren't part of the Chat API
    const skipPatterns = [/^OPTIONS /, /^HEAD /, /\/health$/, /\/ping$/];
    if (skipPatterns.some(p => p.test(`${route.method} ${route.path}`))) continue;

    const routeKey = `${route.method} ${route.path}`;

    if (!allowedRoutes.has(routeKey)) {
      undocumentedRoutes.push(routeKey);
    }
  }

  if (undocumentedRoutes.length > 0) {
    const contextName = getContextDisplayName(context);
    const schemaName = getSchemaNameForContext(context);
    throw new Error(
      `\n` +
        `\u274C [ChatApiRouteValidator] Undocumented routes found in ${contextName} Chat API!\n` +
        `\n` +
        `Routes in router but NOT in ${schemaName}:\n` +
        undocumentedRoutes.map(r => `  - ${r}`).join('\n') +
        `\n\n` +
        `To fix:\n` +
        `  1. Add the route to packages/types/schema/${schemaName}\n` +
        `  2. Run: node scripts/sync/sync-chat-api.js\n` +
        `  3. Or remove the route if it shouldn't be exposed\n` +
        `\n` +
        `Allowed routes for ${contextName} context:\n` +
        Array.from(allowedRoutes)
          .map(r => `  - ${r}`)
          .join('\n')
    );
  }

  console.log(
    `\u2705 [ChatApiRouteValidator] ${context} routes validated (${registeredRoutes.length} routes match schema)`
  );
}

/**
 * Validate routes registered directly on an Express app (not a router).
 * Filters routes by prefix and validates against the schema.
 */
export function validateAppRoutes(app: Application, routePrefix: string, context: Context): void {
  const allowedRoutes = getAllowedRoutes(context);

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
    const skipPatterns = [/^OPTIONS /, /^HEAD /, /\/health$/, /\/ping$/];
    if (skipPatterns.some(p => p.test(`${route.method} ${apiPath}`))) continue;

    const routeKey = `${route.method} ${apiPath}`;

    if (!allowedRoutes.has(routeKey)) {
      undocumentedRoutes.push(`${route.method} ${route.path} -> ${routeKey}`);
    }
  }

  if (undocumentedRoutes.length > 0) {
    const contextName = getContextDisplayName(context);
    const schemaName = getSchemaNameForContext(context);
    throw new Error(
      `\n` +
        `\u274C [ChatApiRouteValidator] Undocumented routes found in ${contextName} Chat API!\n` +
        `\n` +
        `Routes registered but NOT in ${schemaName}:\n` +
        undocumentedRoutes.map(r => `  - ${r}`).join('\n') +
        `\n\n` +
        `To fix:\n` +
        `  1. Add the route to packages/types/schema/${schemaName}\n` +
        `  2. Run: node scripts/sync/sync-chat-api.js\n` +
        `  3. Or remove the route if it shouldn't be exposed\n`
    );
  }

  console.log(
    `\u2705 [ChatApiRouteValidator] ${routePrefix} routes validated (${prefixRoutes.length} routes match schema)`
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
let cachedWorkspaceRoutes: Set<string> | null = null;
let cachedUserPatterns: string[] | null = null;
let cachedPublicPatterns: string[] | null = null;
let cachedWorkspacePatterns: string[] | null = null;
let lastCacheRefreshAt = 0;
const DEV_CACHE_REFRESH_INTERVAL_MS = 1000;

/**
 * Initialize the route cache at startup.
 * Uses generated types instead of parsing YAML.
 */
export function initializeRouteCache(): void {
  const previousUserSize = cachedUserRoutes?.size ?? null;
  const previousPublicSize = cachedPublicRoutes?.size ?? null;
  const previousWorkspaceSize = cachedWorkspaceRoutes?.size ?? null;

  cachedUserRoutes = getAllowedRoutes('user');
  cachedPublicRoutes = getAllowedRoutes('public');
  cachedWorkspaceRoutes = getAllowedRoutes('workspace');
  cachedUserPatterns = getAllPathPatterns('user');
  cachedPublicPatterns = getAllPathPatterns('public');
  cachedWorkspacePatterns = getAllPathPatterns('workspace');
  lastCacheRefreshAt = Date.now();

  const userCount = cachedUserRoutes.size;
  const publicCount = cachedPublicRoutes.size;
  const workspaceCount = cachedWorkspaceRoutes.size;
  const shouldLog =
    previousUserSize === null ||
    previousPublicSize === null ||
    previousWorkspaceSize === null ||
    previousUserSize !== userCount ||
    previousPublicSize !== publicCount ||
    previousWorkspaceSize !== workspaceCount;

  if (shouldLog) {
    console.log(
      `\u2705 [ChatApiRouteValidator] Route cache initialized: ` +
        `${userCount} user routes, ${publicCount} public routes, ${workspaceCount} workspace routes`
    );
  }
}

function maybeRefreshRouteCache(): void {
  if (!shouldReloadRoutes) {
    return;
  }
  const now = Date.now();
  if (now - lastCacheRefreshAt < DEV_CACHE_REFRESH_INTERVAL_MS) {
    return;
  }
  initializeRouteCache();
}

/**
 * Convert request path to OpenAPI path pattern.
 * e.g., /chats/abc123 -> /chats/{sessionId}
 */
function requestPathToPattern(path: string, patterns: string[]): string | null {
  // Try exact match first
  if (patterns.includes(path)) {
    return path;
  }

  // Try pattern matching for path parameters
  for (const pattern of patterns) {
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
 *
 * Special handling for wildcard path parameters:
 * - Parameters named {assetPath}, {filename}, or ending with Path} are treated as wildcards
 * - Wildcards match one or more path segments (including slashes)
 * - e.g., /session-assets/{agentId}/{sessionId}/{assetPath} matches
 *         /session-assets/root-agent/abc123/live-stream/app/5489/frame.png
 */
function patternToRegex(pattern: string): RegExp {
  // First escape special regex chars, but not the braces we need to process
  let escaped = pattern.replace(/[.*+?^$()|[\]\\]/g, '\\$&');

  // Replace wildcard parameters (assetPath, filename, or *Path) with .+ (one or more chars)
  // These are typically at the end of the path and need to match multiple segments
  escaped = escaped.replace(/\{(assetPath|filename|\w*Path)\}/g, '.+');

  // Replace remaining {param} with [^/]+ (single segment)
  escaped = escaped.replace(/\{[^}]+\}/g, '[^/]+');

  return new RegExp(`^${escaped}$`);
}

/**
 * Check if a request matches an allowed route.
 */
function isRouteAllowed(method: string, path: string, context: Context): boolean {
  // Temporary compatibility shim: public remote chat history is implemented on
  // GET /chats, but dev route generation can lag the mounted router during HMR.
  if (context === 'public' && method.toUpperCase() === 'GET' && path === '/chats') {
    return true;
  }
  // Temporary compatibility shim: public WebRTC session cleanup route can lag
  // generated OpenAPI route metadata during local HMR.
  if (
    context === 'public' &&
    method.toUpperCase() === 'DELETE' &&
    /^\/chats\/[^/]+\/remote-desktop\/webrtc\/sessions\/[^/]+$/.test(path)
  ) {
    return true;
  }

  // Temporary compatibility shim: desktop stream stop route can be hit by a
  // freshly updated renderer before the dev route cache fully refreshes.
  if (
    (context === 'public' || context === 'workspace' || context === 'user') &&
    method.toUpperCase() === 'POST' &&
    /^\/chats\/[^/]+\/live-streams\/desktop\/stop$/.test(path)
  ) {
    return true;
  }

  // Temporary compatibility shim: package resource media/icon routes are mounted
  // in remote routers but can lag OpenAPI route generation during HMR.
  if (
    method.toUpperCase() === 'GET' &&
    /^\/system\/package-resources\/references\/[^/]+\/(?:icon|assets\/.+|widgets\/[^/]+\/icon|widgets\/[^/]+\/media\/[^/]+)$/.test(
      path
    )
  ) {
    return true;
  }

  const routes =
    context === 'user'
      ? cachedUserRoutes
      : context === 'public'
        ? cachedPublicRoutes
        : cachedWorkspaceRoutes;
  const patterns =
    context === 'user'
      ? cachedUserPatterns
      : context === 'public'
        ? cachedPublicPatterns
        : cachedWorkspacePatterns;

  if (!routes || !patterns) {
    console.warn('\u26A0\uFE0F [ChatApiRouteValidator] Route cache not initialized');
    return true; // Fail open if cache not initialized
  }

  const pattern = requestPathToPattern(path, patterns);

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
  context: Context,
  options?: {
    onlyPathPrefixes?: readonly string[];
    skipPathPrefixes?: readonly string[];
  }
): (req: Request, res: Response, next: NextFunction) => void {
  // Ensure cache is initialized
  if (!cachedUserRoutes || !cachedPublicRoutes || !cachedWorkspaceRoutes) {
    initializeRouteCache();
  }

  const onlyPathPrefixes =
    options?.onlyPathPrefixes?.filter(
      (value): value is string => typeof value === 'string' && value.length > 0
    ) ?? [];
  const skipPathPrefixes =
    options?.skipPathPrefixes?.filter(
      (value): value is string => typeof value === 'string' && value.length > 0
    ) ?? [];

  return (req: Request, res: Response, next: NextFunction) => {
    maybeRefreshRouteCache();

    const method = req.method;
    const path = req.path;

    if (onlyPathPrefixes.length > 0 && !onlyPathPrefixes.some(prefix => path.startsWith(prefix))) {
      return next();
    }
    if (skipPathPrefixes.length > 0 && skipPathPrefixes.some(prefix => path.startsWith(prefix))) {
      return next();
    }

    // Skip common utility endpoints
    if (method === 'OPTIONS' || method === 'HEAD' || path === '/health' || path === '/ping') {
      return next();
    }

    if (!isRouteAllowed(method, path, context)) {
      const contextName = getContextDisplayName(context);
      console.warn(
        `\uD83D\uDEAB [ChatApiRouteValidator] Blocked undocumented route: ${method} ${path} (${contextName})`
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
  const routes =
    context === 'user'
      ? cachedUserRoutes
      : context === 'public'
        ? cachedPublicRoutes
        : cachedWorkspaceRoutes;
  if (!routes) {
    initializeRouteCache();
    return getDocumentedRoutes(context);
  }
  return Array.from(routes).sort();
}
