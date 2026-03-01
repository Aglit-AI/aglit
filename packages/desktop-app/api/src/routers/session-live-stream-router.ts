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

const parsePositiveInt = (value: unknown, maxValue: number): number | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }
  return Math.min(parsed, maxValue);
};

const parseTimestamp = (value: unknown): number | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
};

const parseBooleanFlag = (value: unknown, defaultValue: boolean): boolean => {
  if (typeof value !== 'string') {
    return defaultValue;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'yes') {
    return true;
  }
  if (normalized === '0' || normalized === 'false' || normalized === 'no') {
    return false;
  }
  return defaultValue;
};

const applyEventWindowing = (
  events: LiveStream[],
  options: { sinceTimestamp: number | null; tail: number | null }
): LiveStream[] => {
  const { sinceTimestamp, tail } = options;
  let windowed = events;
  if (sinceTimestamp !== null) {
    windowed = windowed.filter(event => {
      const ts = typeof event.timestamp === 'number' ? event.timestamp : 0;
      return ts >= sinceTimestamp;
    });
  }
  if (tail !== null && windowed.length > tail) {
    windowed = windowed.slice(windowed.length - tail);
  }
  return windowed;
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

    const tail = parsePositiveInt(req.query.tail, 2000) ?? parsePositiveInt(req.query.limit, 2000);
    const sinceTimestamp = parseTimestamp(req.query.since);
    const includeSnapshots = parseBooleanFlag(req.query.includeSnapshots, true);

    const events = sortEvents(liveStreamEventStore.loadEvents(agentId, sessionId));
    const windowedEvents = applyEventWindowing(events, { sinceTimestamp, tail });

    // Use loadStateWithFrames to include frame history for visual streams (desktop, browser, app)
    const snapshots =
      includeSnapshots && liveStreamStateService
        ? liveStreamStateService.loadStateWithFrames(agentId, sessionId)
        : null;

    const requestedStreamId =
      specificStreamId ??
      (typeof req.query.streamId === 'string' && req.query.streamId.trim().length > 0
        ? req.query.streamId.trim()
        : undefined);

    if (requestedStreamId) {
      const filtered = filterByStream(windowedEvents, requestedStreamId);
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
        totalEvents: events.length,
        returnedEvents: filtered.length,
      });
      return;
    }

    res.json({
      success: true,
      agentId,
      sessionId,
      events: windowedEvents,
      snapshots,
      totalEvents: events.length,
      returnedEvents: windowedEvents.length,
      eventWindow: {
        tail,
        since: sinceTimestamp,
      },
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

      const tail =
        parsePositiveInt(req.query.tail, 2000) ?? parsePositiveInt(req.query.limit, 2000);
      const sinceTimestamp = parseTimestamp(req.query.since);
      const includeSnapshots = parseBooleanFlag(req.query.includeSnapshots, true);

      const events = sortEvents(liveStreamEventStore.loadEvents(agentId, sessionId));
      const windowedEvents = applyEventWindowing(events, { sinceTimestamp, tail });
      const snapshots =
        includeSnapshots && liveStreamStateService
          ? liveStreamStateService.loadStateWithFrames(agentId, sessionId)
          : null;

      const filteredEvents = filterByAppId(windowedEvents, appId);
      const filteredSnapshots = filterSnapshotsByAppId(snapshots, appId);

      res.json({
        success: true,
        agentId,
        sessionId,
        appId,
        events: filteredEvents,
        snapshots: filteredSnapshots,
        totalEvents: events.length,
        returnedEvents: filteredEvents.length,
        eventWindow: {
          tail,
          since: sinceTimestamp,
        },
      });
    },
  });

  if (terminalService) {
    baseRouter.registerRoute({
      path: '/:agentId/:sessionId/terminals/:windowId/history',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const { agentId, sessionId, windowId } = req.params;
        if (!agentId || !sessionId || !windowId) {
          res.status(400).json({
            success: false,
            error: 'missing_parameters',
            message: 'agentId, sessionId, and windowId are required',
          });
          return;
        }

        try {
          const record = await terminalService.getTerminalHistoryRecord(
            windowId,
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
