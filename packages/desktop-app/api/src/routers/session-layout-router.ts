import { Request, Response } from 'express';

import { BaseRouter, type BaseRouterConfig } from '../utils/base-router';
import {
  StreamStateRepository,
  type StreamLayoutState,
} from '../services/live-stream/stream-state-repository';

export interface SessionLayoutRouterDependencies {
  liveStreamStateService: StreamStateRepository;
}

const sanitizeLayoutPayload = (payload: unknown): StreamLayoutState => {
  if (!payload || typeof payload !== 'object') {
    return {};
  }
  const record = payload as Record<string, unknown>;
  const normalizeList = (value: unknown): string[] | undefined => {
    if (!Array.isArray(value)) {
      return undefined;
    }
    const seen = new Set<string>();
    const results: string[] = [];
    for (const entry of value) {
      if (typeof entry !== 'string') {
        continue;
      }
      const trimmed = entry.trim();
      if (!trimmed || seen.has(trimmed)) {
        continue;
      }
      seen.add(trimmed);
      results.push(trimmed);
    }
    return results.length > 0 ? results : undefined;
  };

  const expandedValue =
    typeof record.expanded === 'string' && record.expanded.trim().length > 0
      ? record.expanded.trim()
      : null;

  return {
    minimized: normalizeList(record.minimized),
    expanded: expandedValue,
  };
};

export function createSessionLayoutRouter(
  deps: SessionLayoutRouterDependencies,
  config?: BaseRouterConfig
) {
  // Session layout routes have been deprecated/removed.
  const baseRouter = new BaseRouter({
    prefix: config?.prefix ?? 'session-layouts',
    mode: config?.mode ?? 'both',
    baseURL: config?.baseURL,
    enableCSRF: config?.enableCSRF ?? false,
  });

  // Return a no-op router to avoid 404 noise where imported.
  const router = baseRouter.getRouter();
  router.use((req: Request, res: Response) => {
    res.status(410).json({
      success: false,
      error: 'gone',
      message: 'Session layout routes are no longer available.',
    });
  });
  return router;
}
