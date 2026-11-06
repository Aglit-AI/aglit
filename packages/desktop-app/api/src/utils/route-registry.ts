import { Request, Response } from 'express';
// Import path-to-regexp for parameter matching (v6.x ES6 modules)
import { pathToRegexp, type Key } from 'path-to-regexp';

export interface RouteDefinition {
  path: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  handler: (req: Request, res: Response) => Promise<any>;
  streaming?: boolean;
  requireCSRF?: boolean;
  executionScope?: 'employee' | 'local-control';
  // ipcChannel removed - derived automatically from method:path
}

/**
 * Global route registry that manages all routes from all BaseRouter instances.
 * Provides a single source of truth for both REST and IPC routing.
 */
type RouteKey = { name: string; type?: Key extends { type: infer T } ? T : string };
type RouteKeys = RouteKey[];

type PathToRegexpResult = RegExp | { regexp: RegExp; keys?: RouteKeys };

const ownerKey = (owner: string): string => {
  const key = owner.replace(/\\/g, '/');
  return process.platform === 'win32' ? key.toLowerCase() : key;
};

type PreparedRoute = {
  key: string;
  method: string;
  definition: RouteDefinition;
  compiled: { regex: RegExp; keys: RouteKeys };
  owner: string | null;
};

export class RouteRegistry {
  private static instance: RouteRegistry;
  private routes = new Map<string, RouteDefinition>();
  private routeOwners = new Map<string, string>();
  private registrationOwner: string | null = null;
  private preparing: { owners: Set<string>; entries: PreparedRoute[] } | null = null;
  private revision = 0;

  /** Associate registrations with the explicitly mounted router source. */
  withRegistrationOwner<T>(owner: string, build: () => T): T {
    const previous = this.registrationOwner;
    this.registrationOwner = ownerKey(owner);
    try { return build(); } finally { this.registrationOwner = previous; }
  }

  /** Build candidate REST routers without publishing partial IPC registrations.
   * Commit is synchronous and removes retired endpoints only for these owners. */
  prepareReplacement<T>(owners: string[], build: () => T): { value: T; commit: () => void } {
    if (this.preparing || !owners.length) throw Error('Invalid router replacement transaction');
    const staged = { owners: new Set(owners.map(ownerKey)), entries: [] as PreparedRoute[] };
    const revision = this.revision;
    let value: T;
    this.preparing = staged;
    try { value = build(); } finally { this.preparing = null; }
    let committed = false;
    return { value, commit: () => {
      if (committed || this.revision !== revision) throw Error('Route registry changed during replacement');
      committed = true;
      for (const [key, owner] of this.routeOwners) {
        if (!staged.owners.has(owner)) continue;
        const method = key.slice(0, key.indexOf(':'));
        this.routes.delete(key);
        this.compiledRoutes.delete(key);
        this.routesByMethod.get(method)?.delete(key);
        this.compiledRoutesByMethod.get(method)?.delete(key);
        this.routeOwners.delete(key);
      }
      for (const entry of staged.entries) this.publish(entry);
      this.revision++;
    } };
  }

  private publish(entry: PreparedRoute): void {
    const { key, method, definition, compiled, owner } = entry;
    this.routes.set(key, definition);
    this.compiledRoutes.set(key, compiled);
    const routes = this.routesByMethod.get(method) ?? new Map<string, RouteDefinition>();
    routes.set(key, definition);
    this.routesByMethod.set(method, routes);
    const patterns = this.compiledRoutesByMethod.get(method) ?? new Map<string, { regex: RegExp; keys: RouteKeys }>();
    patterns.set(key, compiled);
    this.compiledRoutesByMethod.set(method, patterns);
    if (owner) this.routeOwners.set(key, owner);
    else this.routeOwners.delete(key);
  }

  // Cache compiled regexes for performance
  private compiledRoutes = new Map<string, { regex: RegExp; keys: RouteKeys }>();
  // Method-indexed views to avoid scanning all routes for every lookup
  private routesByMethod = new Map<string, Map<string, RouteDefinition>>();
  private compiledRoutesByMethod = new Map<
    string,
    Map<string, { regex: RegExp; keys: RouteKeys }>
  >();

  static getInstance(): RouteRegistry {
    if (!RouteRegistry.instance) {
      RouteRegistry.instance = new RouteRegistry();
    }
    return RouteRegistry.instance;
  }

  /**
   * Register a route with automatic method:path key generation
   */
  register(method: string, path: string, definition: RouteDefinition): void {
    const normalizedMethod = method.toUpperCase();
    const key = `${normalizedMethod}:${path}`;
    // Compile before publishing, including ordinary startup registrations.
    // Compile the regex for parameter matching and cache it
    const compiled = pathToRegexp(path) as PathToRegexpResult;

    // Support both object and RegExp return shapes
    const regex = compiled instanceof RegExp ? compiled : compiled?.regexp;
    const extractedKeys = compiled instanceof RegExp ? undefined : compiled?.keys;

    if (!regex) {
      throw new Error(`Failed to compile route pattern: ${path}`);
    }

    const fallbackKeys: RouteKeys = Array.from(path.matchAll(/[:*]([A-Za-z0-9_-]+)/g)).map(
      match => ({
        type: match[0].startsWith('*')
          ? ('wildcard' as RouteKey['type'])
          : ('param' as RouteKey['type']),
        name: match[1],
      })
    );

    const keys: RouteKeys =
      Array.isArray(extractedKeys) && extractedKeys.length > 0 ? extractedKeys : fallbackKeys;

    const entry: PreparedRoute = {
      key, method: normalizedMethod, definition, compiled: { regex, keys }, owner: this.registrationOwner,
    };
    if (this.preparing) {
      const currentOwner = this.routeOwners.get(key);
      if (!entry.owner || !this.preparing.owners.has(entry.owner) ||
          (currentOwner && !this.preparing.owners.has(currentOwner)))
        throw Error('Replacement attempted to change an unrelated registered path');
      this.preparing.entries.push(entry);
      return;
    }
    this.publish(entry);
    this.revision++;

  }

  /**
   * Get a specific route by method and path, with parameter matching
   */
  getRoute(method: string, path: string): RouteDefinition | undefined {
    const normalizedMethod = method.toUpperCase();
    // First try exact match for performance
    const exactKey = `${normalizedMethod}:${path}`;
    const exactMatch = this.routes.get(exactKey);
    if (exactMatch) {
      return exactMatch;
    }

    const methodRoutes = this.routesByMethod.get(normalizedMethod);
    if (!methodRoutes) {
      return undefined;
    }
    const methodCompiledRoutes = this.compiledRoutesByMethod.get(normalizedMethod);
    if (!methodCompiledRoutes) {
      return undefined;
    }

    // If no exact match, try parameter matching using compiled regexes
    for (const [routeKey, definition] of methodRoutes) {
      const compiled = methodCompiledRoutes.get(routeKey);
      if (compiled && compiled.regex.test(path)) {
        return definition;
      }
    }

    return undefined;
  }

  /**
   * Get route with extracted parameters
   */
  getRouteWithParams(
    method: string,
    path: string
  ): { route: RouteDefinition; params: Record<string, string> } | undefined {
    const normalizedMethod = method.toUpperCase();
    // First try exact match for performance
    const exactKey = `${normalizedMethod}:${path}`;
    const exactMatch = this.routes.get(exactKey);
    if (exactMatch) {
      return { route: exactMatch, params: {} };
    }

    const methodRoutes = this.routesByMethod.get(normalizedMethod);
    if (!methodRoutes) {
      return undefined;
    }
    const methodCompiledRoutes = this.compiledRoutesByMethod.get(normalizedMethod);
    if (!methodCompiledRoutes) {
      return undefined;
    }

    // If no exact match, try parameter matching using compiled regexes
    for (const [routeKey, definition] of methodRoutes) {
      const compiled = methodCompiledRoutes.get(routeKey);
      if (compiled) {
        // Defensive reset in case any regex is compiled with global/sticky flags.
        compiled.regex.lastIndex = 0;
        const match = compiled.regex.exec(path);
        if (match) {
          // Extract parameters from the match
          const params: Record<string, string> = {};
          compiled.keys.forEach((key: RouteKey, index: number) => {
            const paramValue = match[index + 1];
            if (paramValue !== undefined) {
              const paramName = typeof key.name === 'string' ? key.name : String(key.name);
              params[paramName] = paramValue;
            }
          });
          return { route: definition, params };
        }
      }
    }

    return undefined;
  }

  /**
   * Get all registered routes
   */
  getAllRoutes(): Map<string, RouteDefinition> {
    return this.routes;
  }

  /**
   * Get route count for debugging
   */
  getRouteCount(): number {
    return this.routes.size;
  }

  /**
   * List all registered route keys for debugging
   */
  listRouteKeys(): string[] {
    return Array.from(this.routes.keys()).sort();
  }

  /**
   * Clear all routes (useful for testing)
   */
  clear(): void {
    if (this.preparing) throw Error('Cannot clear routes during replacement');
    this.routeOwners.clear();
    this.revision++;
    this.routes.clear();
    this.compiledRoutes.clear();
    this.routesByMethod.clear();
    this.compiledRoutesByMethod.clear();
  }
}
