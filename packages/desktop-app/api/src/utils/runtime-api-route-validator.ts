/**
 * Runtime API Route Validator
 *
 * Startup-only drift check between registered Express routes and the generated
 * OpenAPI route lists. This intentionally avoids runtime request blocking.
 */

import type { Router } from 'express';
import {
  PUBLIC_ROUTES,
  USER_ROUTES,
  WORKSPACE_ROUTES,
} from '@aglit-ai/types/generated/runtime-api-types';

interface RouteInfo {
  method: string;
  path: string;
}

type Context = 'user' | 'public' | 'workspace';

const getAllowedRoutes = (context: Context): Set<string> => {
  const routes =
    context === 'user' ? USER_ROUTES : context === 'public' ? PUBLIC_ROUTES : WORKSPACE_ROUTES;
  return new Set(routes.map(route => `${route.method} ${route.path}`));
};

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

const normalizePathPattern = (value: string): string => {
  return value
    .replace(/:([^/]+)/g, '{$1}')
    .replace(/\/$/, '')
    .replace(/\/+/g, '/');
};

const regexpToPath = (regexp: RegExp): string => {
  let value = regexp.source
    .replace(/^\^/, '')
    .replace(/\\\//g, '/')
    .replace(/\(\?:\(\[\^\\\/\]\+\?\)\)/g, ':param')
    .replace(/\(\?=\\\/\|\$\)/g, '')
    .replace(/\?\(\?=.*?\)/g, '')
    .replace(/\\/g, '');

  value = value.replace(/\(\?:\/\)\?$/g, '');

  return value || '';
};

const extractRoutes = (router: Router, basePath = ''): RouteInfo[] => {
  const routes: RouteInfo[] = [];
  const stack = (router as any)._router?.stack || (router as any).stack;

  if (!stack) {
    return routes;
  }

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
      continue;
    }

    if (layer.name === 'router' && layer.handle?.stack) {
      const nestedBasePath = basePath + (layer.regexp?.source ? regexpToPath(layer.regexp) : '');
      routes.push(...extractRoutes(layer.handle, nestedBasePath));
    }
  }

  return routes;
};

export function validateRuntimeApiRoutes(
  router: Router,
  context: Context,
  options?: {
    onlyPathPrefixes?: readonly string[];
    skipPathPrefixes?: readonly string[];
  }
): void {
  const allowedRoutes = getAllowedRoutes(context);
  const onlyPathPrefixes =
    options?.onlyPathPrefixes?.filter(
      (value): value is string => typeof value === 'string' && value.length > 0
    ) ?? [];
  const skipPathPrefixes =
    options?.skipPathPrefixes?.filter(
      (value): value is string => typeof value === 'string' && value.length > 0
    ) ?? [];
  const registeredRoutes = extractRoutes(router);
  const undocumentedRoutes: string[] = [];

  for (const route of registeredRoutes) {
    if (!route.path || route.path === '/') {
      continue;
    }

    if (
      onlyPathPrefixes.length > 0 &&
      !onlyPathPrefixes.some(prefix => route.path.startsWith(prefix))
    ) {
      continue;
    }

    if (
      skipPathPrefixes.length > 0 &&
      skipPathPrefixes.some(prefix => route.path.startsWith(prefix))
    ) {
      continue;
    }

    const routeKey = `${route.method} ${route.path}`;
    const skipPatterns = [/^OPTIONS /, /^HEAD /, /\/health$/, /\/ping$/];
    if (skipPatterns.some(pattern => pattern.test(routeKey))) {
      continue;
    }

    if (!allowedRoutes.has(routeKey)) {
      undocumentedRoutes.push(routeKey);
    }
  }

  if (undocumentedRoutes.length > 0) {
    const contextName = getContextDisplayName(context);
    const schemaName = getSchemaNameForContext(context);
    console.warn(
      `\n` +
        `❌ [RuntimeApiRouteValidator] Undocumented routes found in ${contextName} Runtime API!\n` +
        `\n` +
        `Routes in router but NOT in ${schemaName}:\n` +
        undocumentedRoutes.map(route => `  - ${route}`).join('\n') +
        `\n\n` +
        `To fix:\n` +
        `  1. Add the route to packages/types/schema/${schemaName}\n` +
        `  2. Run: node scripts/sync/sync-runtime-api.js\n` +
        `  3. Or remove the route if it shouldn't be exposed\n`
    );
    return;
  }

  console.log(
    `✅ [RuntimeApiRouteValidator] ${context} routes validated (${registeredRoutes.length} registered)`
  );
}
