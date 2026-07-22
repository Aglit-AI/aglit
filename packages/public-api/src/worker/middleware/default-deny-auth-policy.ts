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

const matchesRoute = (method: string, pathname: string, matcher: RouteMatcher): boolean => {
  if (matcher.method !== normalizeMethod(method)) {
    return false;
  }

  const candidates = new Set<string>([pathname]);
  for (
    let index = pathname.indexOf('/', 1);
    index !== -1;
    index = pathname.indexOf('/', index + 1)
  ) {
    candidates.add(pathname.slice(index));
  }

  for (const candidate of candidates) {
    if (matcher.pattern.test(candidate)) {
      return true;
    }
  }

  return false;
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
