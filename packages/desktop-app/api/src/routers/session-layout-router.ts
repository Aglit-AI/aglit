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
    order: normalizeList(record.order),
    minimized: normalizeList(record.minimized),
    expanded: expandedValue,
  };
};

export function createSessionLayoutRouter(
  deps: SessionLayoutRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    prefix: config?.prefix ?? 'session-layouts',
    mode: config?.mode ?? 'both',
    baseURL: config?.baseURL,
    enableCSRF: config?.enableCSRF ?? false,
  });

  const { liveStreamStateService } = deps;

  baseRouter.registerRoute({
    path: '/:agentId/:sessionId',
    method: 'GET',
    handler: async (req: Request, res: Response): Promise<void> => {
      const agentId = req.params.agentId;
      const sessionId = req.params.sessionId;
      if (!agentId || !sessionId) {
        res.status(400).json({
          success: false,
          error: 'missing_parameters',
          message: 'agentId and sessionId are required',
        });
        return;
      }

      const layout = liveStreamStateService.loadStreamLayout(agentId, sessionId);
      res.json({
        success: true,
        agentId,
        sessionId,
        layout: layout ?? null,
      });
    },
  });

  baseRouter.registerRoute({
    path: '/:agentId/:sessionId',
    method: 'PUT',
    handler: async (req: Request, res: Response): Promise<void> => {
      const agentId = req.params.agentId;
      const sessionId = req.params.sessionId;
      if (!agentId || !sessionId) {
        res.status(400).json({
          success: false,
          error: 'missing_parameters',
          message: 'agentId and sessionId are required',
        });
        return;
      }

      const payload = sanitizeLayoutPayload(req.body);
      liveStreamStateService.persistStreamLayout(agentId, sessionId, payload);
      res.json({ success: true });
    },
  });

  return baseRouter.getRouter();
}
