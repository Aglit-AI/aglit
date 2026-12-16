import type { Context, MiddlewareHandler } from 'hono';
import { shouldLogInfo } from '../../core/info-logging';

export interface RequestObservabilityOptions {
  source: string;
  logPrefix?: string;
}

const shouldLogRequest = (method: string, path: string) => {
  if (method.toUpperCase() === 'OPTIONS') return false;
  const normalized = path.split('?')[0] ?? path;
  return normalized !== '/health' && !normalized.endsWith('/health');
};

const sanitizePathSegment = (segment: string): string => {
  if (!segment) return segment;
  if (segment.startsWith(':')) return segment;
  if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(segment)) return ':email';
  if (/^\d+$/.test(segment)) return ':id';
  if (/^[a-f0-9-]{8,}$/i.test(segment)) return ':id';
  if (segment.length > 32) return ':id';
  if (/[\\/]/.test(segment) || /\.[a-z0-9]{1,6}$/i.test(segment)) return ':path';
  return segment;
};

const sanitizePath = (path: string): string => {
  const trimmed = path.split('?')[0] ?? path;
  const parts = trimmed.split('/').filter(Boolean);
  const sanitized = parts.map(sanitizePathSegment);
  return `/${sanitized.join('/')}`;
};

const getRouteLabel = (c: Context): string => {
  const routePath = (c.req as { routePath?: string }).routePath;
  if (routePath && routePath !== '*') {
    return routePath;
  }
  return sanitizePath(c.req.path || new URL(c.req.url).pathname);
};

export const createRequestObservabilityMiddleware = (
  options: RequestObservabilityOptions
): MiddlewareHandler => {
  const logPrefix = options.logPrefix ?? `[${options.source}]`;

  return async (c, next) => {
    const start = Date.now();
    let status = 200;
    let caughtError: unknown = null;
    try {
      await next();
      status = c.res?.status ?? status;
    } catch (error) {
      status = c.res?.status ?? 500;
      caughtError = error;
    }

    if (shouldLogRequest(c.req.method, c.req.path || '')) {
      const durationMs = Date.now() - start;
      const route = getRouteLabel(c);
      const line = `${logPrefix} ${c.req.method} ${route} ${status} ${durationMs}ms`;
      if (status >= 500) {
        const reason = caughtError instanceof Error ? caughtError.message
          : typeof caughtError === 'string' ? caughtError : undefined;
        console.error(line, reason ?? '');
      } else if (shouldLogInfo((c.env ?? {}) as { ENVIRONMENT?: string; DEBUG?: string })) {
        console.log(line);
      }
    }

    if (caughtError !== null) {
      throw caughtError;
    }
  };
};
