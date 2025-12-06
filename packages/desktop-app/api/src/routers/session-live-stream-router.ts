import { Request, Response } from 'express';

import type { LiveStream } from '@aglit-ai/types';

import { TerminalService } from '../services/core/terminal/terminal-automation-service';
import { LiveStreamEventStore } from '../services/live-stream/live-stream-event-store';
import { StreamStateRepository } from '../services/live-stream/stream-state-repository';
import { BaseRouter, type BaseRouterConfig } from '../utils/base-router';

export interface SessionLiveStreamRouterDependencies {
  liveStreamEventStore: LiveStreamEventStore;
  liveStreamStateService?: StreamStateRepository;
  terminalService?: TerminalService;
}

const sortEvents = (events: LiveStream[]): LiveStream[] => {
  return [...events].sort((a, b) => {
    const aTime = typeof a.timestamp === 'number' ? a.timestamp : 0;
    const bTime = typeof b.timestamp === 'number' ? b.timestamp : 0;
    return aTime - bTime;
  });
};

const filterByStream = (events: LiveStream[], streamId: string): LiveStream[] => {
  const normalized = streamId.trim().toLowerCase();
  return events.filter(event => event.streamId?.toLowerCase() === normalized);
};

const filterByAppId = (events: LiveStream[], appId: string): LiveStream[] => {
  const normalized = appId.trim().toLowerCase();
  return events.filter(event => event.appId?.toLowerCase() === normalized);
};

const filterSnapshotsByAppId = (
  snapshots: Record<string, LiveStream> | null,
  appId: string
): Record<string, LiveStream> => {
  if (!snapshots) return {};
  const normalized = appId.trim().toLowerCase();
  const filtered: Record<string, LiveStream> = {};
  for (const [key, value] of Object.entries(snapshots)) {
    if (value.appId?.toLowerCase() === normalized) {
      filtered[key] = value;
    }
  }
  return filtered;
};

export function createSessionLiveStreamRouter(
  deps: SessionLiveStreamRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    prefix: config?.prefix ?? 'session-live-streams',
    mode: config?.mode ?? 'both',
    baseURL: config?.baseURL,
    enableCSRF: config?.enableCSRF ?? false,
  });

  const { liveStreamEventStore, liveStreamStateService, terminalService } = deps;

  const handleFetchEvents = async (
    req: Request,
    res: Response,
    specificStreamId?: string
  ): Promise<void> => {
    const { agentId, sessionId } = req.params;
    if (!agentId || !sessionId) {
      res.status(400).json({
        success: false,
        error: 'missing_parameters',
        message: 'agentId and sessionId are required',
      });
      return;
    }

    const events = sortEvents(liveStreamEventStore.loadEvents(agentId, sessionId));
    // Use loadStateWithFrames to include frame history for visual streams (desktop, browser, app)
    const snapshots = liveStreamStateService
      ? liveStreamStateService.loadStateWithFrames(agentId, sessionId)
      : null;

    const requestedStreamId =
      specificStreamId ??
      (typeof req.query.streamId === 'string' && req.query.streamId.trim().length > 0
        ? req.query.streamId.trim()
        : undefined);

    if (requestedStreamId) {
      const filtered = filterByStream(events, requestedStreamId);
      if (filtered.length === 0) {
        res.status(404).json({
          success: false,
          error: 'stream_not_found',
          message: `Stream ${requestedStreamId} not found for session`,
        });
        return;
      }

      res.json({
        success: true,
        agentId,
        sessionId,
        streamId: requestedStreamId,
        events: filtered,
      });
      return;
    }

    res.json({
      success: true,
      agentId,
      sessionId,
      events,
      snapshots,
    });

    return;
  };

  baseRouter.registerRoute({
    path: '/:agentId/:sessionId',
    method: 'GET',
    handler: (req: Request, res: Response) => handleFetchEvents(req, res),
  });

  baseRouter.registerRoute({
    path: '/:agentId/:sessionId/streams/:streamId',
    method: 'GET',
    handler: (req: Request, res: Response) => {
      const streamId = typeof req.params?.streamId === 'string' ? req.params.streamId : undefined;
      return handleFetchEvents(req, res, streamId);
    },
  });

  // Get streams by app ID (browser, terminal, desktop, app)
  baseRouter.registerRoute({
    path: '/:agentId/:sessionId/apps/:appId',
    method: 'GET',
    handler: async (req: Request, res: Response) => {
      const { agentId, sessionId, appId } = req.params;
      if (!agentId || !sessionId || !appId) {
        res.status(400).json({
          success: false,
          error: 'missing_parameters',
          message: 'agentId, sessionId, and appId are required',
        });
        return;
      }

      const events = sortEvents(liveStreamEventStore.loadEvents(agentId, sessionId));
      const snapshots = liveStreamStateService
        ? liveStreamStateService.loadStateWithFrames(agentId, sessionId)
        : null;

      const filteredEvents = filterByAppId(events, appId);
      const filteredSnapshots = filterSnapshotsByAppId(snapshots, appId);

      res.json({
        success: true,
        agentId,
        sessionId,
        appId,
        events: filteredEvents,
        snapshots: filteredSnapshots,
      });
    },
  });

  if (terminalService) {
    baseRouter.registerRoute({
      path: '/:agentId/:sessionId/terminals/:terminalId/history',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const { agentId, sessionId, terminalId } = req.params;
        if (!agentId || !sessionId || !terminalId) {
          res.status(400).json({
            success: false,
            error: 'missing_parameters',
            message: 'agentId, sessionId, and terminalId are required',
          });
          return;
        }

        try {
          const record = await terminalService.getTerminalHistoryRecord(
            terminalId,
            sessionId,
            agentId
          );
          res.json({ success: true, data: record });
        } catch (error) {
          console.error('❌ [SessionLiveStreamRouter] Failed to load terminal history:', error);
          res.status(500).json({ success: false, error: 'failed_to_load_terminal_history' });
        }
      },
    });
  }

  return baseRouter.getRouter();
}
