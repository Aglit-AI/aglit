import { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';

import type { LiveStream } from '@aglit-ai/types';

import { FileStorageManager } from '../services/core/file-storage-manager';
import { TerminalService } from '../services/core/terminal/terminal-automation-service';
import { LiveStreamEventStore } from '../services/live-stream/live-stream-event-store';
import { StreamStateRepository } from '../services/live-stream/stream-state-repository';
import { BaseRouter, type BaseRouterConfig } from '../utils/base-router';

export interface SessionLiveStreamRouterDependencies {
  liveStreamEventStore: LiveStreamEventStore;
  liveStreamStateService?: StreamStateRepository;
  terminalService?: TerminalService;
  storageManager?: FileStorageManager;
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

const normalizeAgentId = (value: string): string => value.trim();

const candidateAgentsForSession = (
  requestedAgentId: string,
  sessionId: string,
  storageManager?: FileStorageManager
): string[] => {
  const normalizedRequestedAgentId = normalizeAgentId(requestedAgentId);
  const candidates: string[] = [normalizedRequestedAgentId];
  if (!storageManager) {
    return candidates;
  }

  try {
    const agentsRoot = storageManager.getFullFilePath(['agents'], { ensureParent: false });
    if (!fs.existsSync(agentsRoot)) {
      return candidates;
    }

    const discoveredAgents = fs
      .readdirSync(agentsRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && entry.name && !entry.name.startsWith('.'))
      .map(entry => entry.name)
      .sort((a, b) => a.localeCompare(b));

    for (const discoveredAgentId of discoveredAgents) {
      if (discoveredAgentId === normalizedRequestedAgentId) {
        continue;
      }
      const sessionPath = path.join(agentsRoot, discoveredAgentId, 'sessions', sessionId);
      if (fs.existsSync(sessionPath)) {
        candidates.push(discoveredAgentId);
      }
    }
  } catch (error) {
    console.warn(
      `⚠️ [SessionLiveStreamRouter] Failed to discover agent candidates for session ${sessionId}:`,
      error
    );
  }

  return candidates;
};

const eventIdentityKey = (event: LiveStream): string => {
  const streamId = event.streamId ?? '';
  const timestamp = typeof event.timestamp === 'number' ? event.timestamp : 0;
  const updatedAt = typeof event.updatedAt === 'number' ? event.updatedAt : 0;
  const appId = event.appId ?? '';
  const status = event.status ?? '';
  const eventType = event.type ?? '';
  return `${streamId}::${timestamp}::${updatedAt}::${appId}::${status}::${eventType}::${JSON.stringify(event)}`;
};

const mergeEventsAcrossAgents = (
  liveStreamEventStore: LiveStreamEventStore,
  agentCandidates: string[],
  sessionId: string
): LiveStream[] => {
  if (agentCandidates.length === 1) {
    return sortEvents(liveStreamEventStore.loadEvents(agentCandidates[0], sessionId));
  }

  const merged: LiveStream[] = [];
  const seenEventKeys = new Set<string>();
  for (const candidateAgentId of agentCandidates) {
    const candidateEvents = liveStreamEventStore.loadEvents(candidateAgentId, sessionId);
    for (const event of candidateEvents) {
      const key = eventIdentityKey(event);
      if (seenEventKeys.has(key)) {
        continue;
      }
      seenEventKeys.add(key);
      merged.push(event);
    }
  }

  return sortEvents(merged);
};

const parseEventTime = (entry: LiveStream): number => {
  const updatedAt = typeof entry.updatedAt === 'number' ? entry.updatedAt : 0;
  const timestamp = typeof entry.timestamp === 'number' ? entry.timestamp : 0;
  return Math.max(updatedAt, timestamp);
};

const readTimestamp = (value: unknown): number => {
  if (!value || typeof value !== 'object') {
    return 0;
  }
  const timestamp = (value as Record<string, unknown>).timestamp;
  return typeof timestamp === 'number' ? timestamp : 0;
};

const readPath = (value: unknown): string => {
  if (!value || typeof value !== 'object') {
    return '';
  }
  const pathValue = (value as Record<string, unknown>).path;
  return typeof pathValue === 'string' ? pathValue : '';
};

const mergeFrames = (existing: unknown, incoming: unknown): unknown[] => {
  const existingFrames = Array.isArray(existing) ? existing : [];
  const incomingFrames = Array.isArray(incoming) ? incoming : [];
  if (existingFrames.length === 0) {
    return [...incomingFrames];
  }
  if (incomingFrames.length === 0) {
    return [...existingFrames];
  }

  const merged = [...existingFrames];
  const seen = new Set(
    existingFrames.map(frame => {
      const timestamp = readTimestamp(frame);
      const pathValue = readPath(frame);
      return `${timestamp}::${pathValue}::${JSON.stringify(frame)}`;
    })
  );

  for (const frame of incomingFrames) {
    const timestamp = readTimestamp(frame);
    const pathValue = readPath(frame);
    const key = `${timestamp}::${pathValue}::${JSON.stringify(frame)}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(frame);
    }
  }

  return merged.sort((a, b) => {
    const aTimestamp = readTimestamp(a);
    const bTimestamp = readTimestamp(b);
    return aTimestamp - bTimestamp;
  });
};

const mergeAnnotations = (existing: unknown, incoming: unknown): unknown[] => {
  const existingAnnotations = Array.isArray(existing) ? existing : [];
  const incomingAnnotations = Array.isArray(incoming) ? incoming : [];
  if (existingAnnotations.length === 0) {
    return [...incomingAnnotations];
  }
  if (incomingAnnotations.length === 0) {
    return [...existingAnnotations];
  }

  const merged = [...existingAnnotations];
  const seen = new Set(existingAnnotations.map(item => JSON.stringify(item)));
  for (const item of incomingAnnotations) {
    const key = JSON.stringify(item);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    merged.push(item);
  }

  return merged.sort((a, b) => {
    const aTimestamp = readTimestamp(a);
    const bTimestamp = readTimestamp(b);
    return aTimestamp - bTimestamp;
  });
};

const pickPreferredRequiredString = (primary: string, fallback: string): string => {
  if (typeof primary === 'string' && primary.trim().length > 0) {
    return primary;
  }
  if (typeof fallback === 'string' && fallback.trim().length > 0) {
    return fallback;
  }
  return primary || fallback || '';
};

const pickPreferredOptionalString = (
  primary: string | undefined,
  fallback: string | undefined
): string | undefined => {
  if (typeof primary === 'string' && primary.trim().length > 0) {
    return primary;
  }
  if (typeof fallback === 'string' && fallback.trim().length > 0) {
    return fallback;
  }
  return primary ?? fallback;
};

const mergeSnapshotEntry = (existing: LiveStream, incoming: LiveStream): LiveStream => {
  const existingTime = parseEventTime(existing);
  const incomingTime = parseEventTime(incoming);
  const newest = incomingTime > existingTime ? incoming : existing;
  const oldest = incomingTime > existingTime ? existing : incoming;

  return {
    ...oldest,
    ...newest,
    streamId: newest.streamId ?? oldest.streamId,
    appId: newest.appId ?? oldest.appId,
    appName: pickPreferredRequiredString(newest.appName, oldest.appName),
    windowId: pickPreferredRequiredString(newest.windowId, oldest.windowId),
    windowName: pickPreferredRequiredString(newest.windowName, oldest.windowName),
    tabId: pickPreferredOptionalString(newest.tabId, oldest.tabId),
    tabName: pickPreferredOptionalString(newest.tabName, oldest.tabName),
    appIcon: newest.appIcon ?? oldest.appIcon,
    status: incomingTime >= existingTime ? incoming.status : existing.status,
    updatedAt: Math.max(existing.updatedAt ?? 0, incoming.updatedAt ?? 0),
    timestamp: Math.max(existing.timestamp ?? 0, incoming.timestamp ?? 0),
    frames: mergeFrames(existing.frames, incoming.frames) as LiveStream['frames'],
    annotations: mergeAnnotations(
      existing.annotations,
      incoming.annotations
    ) as LiveStream['annotations'],
  };
};

const mergeSnapshotsAcrossAgents = (
  liveStreamStateService: StreamStateRepository,
  agentCandidates: string[],
  sessionId: string
): Record<string, LiveStream> => {
  const merged = new Map<string, LiveStream>();
  for (const candidateAgentId of agentCandidates) {
    const snapshots = liveStreamStateService.loadStateWithFrames(candidateAgentId, sessionId);
    for (const [streamId, snapshotValue] of Object.entries(snapshots)) {
      const incoming = snapshotValue as LiveStream;
      const existing = merged.get(streamId);
      if (!existing) {
        merged.set(streamId, incoming);
        continue;
      }
      merged.set(streamId, mergeSnapshotEntry(existing, incoming));
    }
  }

  return Object.fromEntries(merged.entries());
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

  const { liveStreamEventStore, liveStreamStateService, terminalService, storageManager } = deps;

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

    const agentCandidates = candidateAgentsForSession(agentId, sessionId, storageManager);
    const events = mergeEventsAcrossAgents(liveStreamEventStore, agentCandidates, sessionId);
    const windowedEvents = applyEventWindowing(events, { sinceTimestamp, tail });

    // Use loadStateWithFrames to include frame history for visual streams (desktop, browser, app)
    const snapshots =
      includeSnapshots && liveStreamStateService
        ? mergeSnapshotsAcrossAgents(liveStreamStateService, agentCandidates, sessionId)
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
        sourceAgentIds: agentCandidates,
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
      sourceAgentIds: agentCandidates,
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

      const agentCandidates = candidateAgentsForSession(agentId, sessionId, storageManager);
      const events = mergeEventsAcrossAgents(liveStreamEventStore, agentCandidates, sessionId);
      const windowedEvents = applyEventWindowing(events, { sinceTimestamp, tail });
      const snapshots =
        includeSnapshots && liveStreamStateService
          ? mergeSnapshotsAcrossAgents(liveStreamStateService, agentCandidates, sessionId)
          : null;

      const filteredEvents = filterByAppId(windowedEvents, appId);
      const filteredSnapshots = filterSnapshotsByAppId(snapshots, appId);

      res.json({
        success: true,
        agentId,
        sessionId,
        sourceAgentIds: agentCandidates,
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
