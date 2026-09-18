import type { Context, MiddlewareHandler } from 'hono';
import type { DatadogLogsEnv } from '../../core/datadog-logs';
import { sendDatadogLogs } from '../../core/datadog-logs';
import type { DatadogMetricsEnv } from '../../core/datadog-metrics';
import { sendDatadogMetrics } from '../../core/datadog-metrics';
import { shouldLogInfo } from '../../core/info-logging';

export interface RequestObservabilityOptions {
  source: string;
  logPrefix?: string;
}

const shouldTrackMetrics = (method: string, path: string) => {
  if (method.toUpperCase() === 'OPTIONS') return false;
  const normalized = path.split('?')[0] ?? path;
  return normalized !== '/health' && !normalized.endsWith('/health');
};
const DEFAULT_SUCCESS_METRIC_SAMPLE_RATE = 0.001;

const resolveSuccessMetricSampleRate = (env: DatadogMetricsEnv): number => {
  const raw = (env as Record<string, string | undefined>).AGLIT_DATADOG_REQUEST_SAMPLE_RATE;
  if (!raw) return DEFAULT_SUCCESS_METRIC_SAMPLE_RATE;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1
    ? parsed
    : DEFAULT_SUCCESS_METRIC_SAMPLE_RATE;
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

const getStatusClass = (status: number): string => `${Math.floor(status / 100)}xx`;
const isCreateChatRoute = (route: string): boolean =>
  route === '/chats/init' || route.endsWith('/chats/init');

const buildMetricTags = (params: {
  method: string;
  route: string;
  status: number;
  source: string;
}): string[] => [
  `method:${params.method}`,
  `route:${params.route}`,
  `status:${params.status}`,
  `status_class:${getStatusClass(params.status)}`,
  `source:${params.source}`,
];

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

    // Track observability after try/catch to avoid return in finally
    if (shouldTrackMetrics(c.req.method, c.req.path || '')) {
      const durationMs = Date.now() - start;
      const route = getRouteLabel(c);
      const env = (c.env ?? {}) as DatadogMetricsEnv & DatadogLogsEnv;
      const successSampleRate = resolveSuccessMetricSampleRate(env);
      const isError = status >= 400;
      const shouldSendMetrics = isError || Math.random() < successSampleRate;
      const tags = buildMetricTags({
        method: c.req.method,
        route,
        status,
        source: options.source,
      });
      const sampleWeight = isError ? 1 : 1 / successSampleRate;
      const metrics = shouldSendMetrics
        ? [
            {
              metric: 'aglit.public_api.request.count',
              type: 'count' as const,
              value: sampleWeight,
              tags: isError ? tags : tags.concat(`sample_rate:${successSampleRate}`),
            },
            {
              metric: 'aglit.public_api.request.latency_ms',
              type: 'distribution' as const,
              value: durationMs,
              tags,
            },
          ]
        : [];
      if (shouldSendMetrics && isCreateChatRoute(route)) {
        metrics.push({
          metric: 'aglit.public_api.chat.create',
          type: 'count' as const,
          value: 1,
          tags,
        });
      }
      if (shouldSendMetrics && status >= 400) {
        metrics.push({
          metric: 'aglit.public_api.request.error',
          type: 'count' as const,
          value: 1,
          tags,
        });
        if (status >= 500) {
          metrics.push({
            metric: 'aglit.public_api.request.server_error',
            type: 'count' as const,
            value: 1,
            tags,
          });
        } else {
          metrics.push({
            metric: 'aglit.public_api.request.client_error',
            type: 'count' as const,
            value: 1,
            tags,
          });
        }
        if (isCreateChatRoute(route)) {
          metrics.push({
            metric: 'aglit.public_api.chat.create.error',
            type: 'count' as const,
            value: 1,
            tags,
          });
        }
      }

      const sendPromise = sendDatadogMetrics(env, metrics);
      const logPromise =
        status >= 500
          ? sendDatadogLogs(env, [
              {
                message: `${logPrefix} ${c.req.method} ${route} ${status} ${durationMs}ms`,
                level: 'error',
                tags,
                source: options.source,
                attributes: {
                  status,
                  duration_ms: durationMs,
                  error_message:
                    caughtError instanceof Error
                      ? caughtError.message
                      : typeof caughtError === 'string'
                        ? caughtError
                        : undefined,
                },
              },
            ])
          : Promise.resolve();
      const executionCtx = (() => {
        try {
          return (c as { executionCtx?: { waitUntil?: (p: Promise<unknown>) => void } })
            .executionCtx;
        } catch {
          return undefined;
        }
      })();
      if (executionCtx?.waitUntil) {
        executionCtx.waitUntil(sendPromise);
        executionCtx.waitUntil(logPromise);
      } else {
        void sendPromise;
        void logPromise;
      }

      if (shouldLogInfo((c.env ?? {}) as { ENVIRONMENT?: string; DEBUG?: string })) {
        console.log(`${logPrefix} ${c.req.method} ${route} ${status} ${durationMs}ms`);
      }
    }

    // Re-throw if we caught an error
    if (caughtError !== null) {
      throw caughtError;
    }
  };
};
