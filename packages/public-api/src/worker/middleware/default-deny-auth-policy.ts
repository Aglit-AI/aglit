import type { Context, Next } from 'hono';

export type RouteMatcher = {
  method: string;
  pattern: RegExp;
};

type AuthMiddleware = (c: Context, next: Next) => Promise<unknown>;

const normalizeMethod = (method: string): string => method.trim().toUpperCase();

export const buildRouteMatcher = (method: string, pattern: RegExp): RouteMatcher => ({
  method: normalizeMethod(method),
  pattern,
});

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const mountRouteMatchers = (
  mountPath: string,
  routeMatchers: readonly RouteMatcher[]
): RouteMatcher[] => {
  const normalizedMountPath = `/${mountPath.trim().replace(/^\/+|\/+$/g, '')}`;
  if (normalizedMountPath === '/') {
    return routeMatchers.map(route => buildRouteMatcher(route.method, route.pattern));
  }

  return routeMatchers.map(route => {
    const source = route.pattern.source;
    if (!source.startsWith('^\\/') || !source.endsWith('$')) {
      throw new Error('Mounted auth route matchers must be absolute and fully anchored');
    }
    return buildRouteMatcher(
      route.method,
      new RegExp(`^${escapeRegExp(normalizedMountPath)}${source.slice(1)}`, route.pattern.flags)
    );
  });
};

const matchesRoute = (method: string, pathname: string, matcher: RouteMatcher): boolean => {
  if (matcher.method !== normalizeMethod(method)) {
    return false;
  }

  matcher.pattern.lastIndex = 0;
  return matcher.pattern.test(pathname);
};

export const createDefaultDenyAuthMiddleware = (
  publicRoutes: RouteMatcher[],
  authMiddleware: AuthMiddleware
) => {
  return async (c: Context, next: Next) => {
    const pathname = new URL(c.req.url).pathname;
    const method = c.req.method;

    if (publicRoutes.some(route => matchesRoute(method, pathname, route))) {
      return await next();
    }

    return await authMiddleware(c, next);
  };
};
