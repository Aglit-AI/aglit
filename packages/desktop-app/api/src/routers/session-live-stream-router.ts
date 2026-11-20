import { Request, Response } from 'express';
import { readStreamTargetAvailability } from '../services/live-stream/stream-target-availability';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { LiveStream } from '@aglit-ai/types';

import { readSessionEmployeeIdFromPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { TerminalService } from '../services/core/terminal/terminal-automation-service';
import { LiveStreamEventStore } from '../runtime/desktop-streams';
import { StreamStateRepository } from '../runtime/desktop-streams';
import { BaseRouter, type BaseRouterConfig } from '../utils/base-router';

export interface SessionLiveStreamRouterDependencies {
  liveStreamEventStore: LiveStreamEventStore;
  liveStreamStateService?: StreamStateRepository;
  terminalService?: TerminalService;
  storageManager?: FileStorageManager;
}

interface LiveStreamFanoutSnapshot {
  employeeId: string;
  sessionId: string;
  sourceEmployeeIds: string[];
  events: LiveStream[];
  snapshots: Record<string, LiveStream> | null;
  totalEvents: number;
}

interface LiveStreamFanoutCacheEntry {
  expiresAt: number;
  staleUntil: number;
  snapshot?: LiveStreamFanoutSnapshot;
  pending?: Promise<LiveStreamFanoutSnapshot>;
}

const LIVE_STREAM_FANOUT_CACHE_MS = Number.parseInt(
  process.env.AGLIT_STREAM_FANOUT_CACHE_MS ?? '750',
  10
);
const LIVE_STREAM_FANOUT_PRESSURE_CACHE_MS = Number.parseInt(
  process.env.AGLIT_STREAM_FANOUT_PRESSURE_CACHE_MS ?? '3000',
  10
);
const LIVE_STREAM_FANOUT_STALE_MS = Number.parseInt(
  process.env.AGLIT_STREAM_FANOUT_STALE_MS ?? '30000',
  10
);
const LIVE_STREAM_FANOUT_LOAD_RATIO = Number.parseFloat(
  process.env.AGLIT_STREAM_FANOUT_LOAD_RATIO ?? '0.75'
);
const LIVE_STREAM_FANOUT_MAX_ENTRIES = Number.parseInt(
  process.env.AGLIT_STREAM_FANOUT_MAX_ENTRIES ?? '200',
  10
);

const liveStreamFanoutCache = new Map<string, LiveStreamFanoutCacheEntry>();

const positiveNumberOr = (value: number, fallback: number): number =>
  Number.isFinite(value) && value > 0 ? value : fallback;

const getLiveStreamFanoutCacheMs = (): number => {
  if (process.env.AGLIT_DISABLE_STREAM_FANOUT === '1') {
    return 0;
  }
  const cpuCount = Math.max(1, os.cpus().length);
  const loadRatio = os.loadavg()[0] / cpuCount;
  const pressureCacheMs = positiveNumberOr(LIVE_STREAM_FANOUT_PRESSURE_CACHE_MS, 3000);
  if (loadRatio >= LIVE_STREAM_FANOUT_LOAD_RATIO) {
    return pressureCacheMs;
  }
  return positiveNumberOr(LIVE_STREAM_FANOUT_CACHE_MS, 750);
};

const buildLiveStreamFanoutKey = (
  employeeId: string,
  sessionId: string,
  agentCandidates: string[],
  includeSnapshots: boolean
): string =>
  [
    employeeId,
    sessionId,
    includeSnapshots ? 'snapshots' : 'events',
    [...agentCandidates].sort().join(','),
  ].join('::');

const pruneLiveStreamFanoutCache = (now = Date.now()): void => {
  const maxEntries = positiveNumberOr(LIVE_STREAM_FANOUT_MAX_ENTRIES, 200);
  for (const [key, entry] of liveStreamFanoutCache) {
    if (!entry.pending && entry.staleUntil <= now) {
      liveStreamFanoutCache.delete(key);
    }
  }
  if (liveStreamFanoutCache.size <= maxEntries) {
    return;
  }
  const excess = liveStreamFanoutCache.size - maxEntries;
  let removed = 0;
  for (const key of liveStreamFanoutCache.keys()) {
    liveStreamFanoutCache.delete(key);
    removed += 1;
    if (removed >= excess) {
      break;
    }
  }
};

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

const PHOTO_STREAM_ICON_FALLBACK = (() => {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">
      <defs>
        <radialGradient id="center" cx="50%" cy="50%" r="55%">
          <stop offset="0%" stop-color="#f8fafc" />
          <stop offset="100%" stop-color="#fde68a" />
        </radialGradient>
      </defs>
      <rect width="48" height="48" rx="12" fill="#0f172a" />
      <g transform="translate(24 24)">
        <ellipse rx="6" ry="14" fill="#ec4899" />
        <ellipse rx="6" ry="14" transform="rotate(45)" fill="#f97316" />
        <ellipse rx="6" ry="14" transform="rotate(90)" fill="#eab308" />
        <ellipse rx="6" ry="14" transform="rotate(135)" fill="#22c55e" />
      </g>
      <circle cx="24" cy="24" r="6" fill="url(#center)" />
    </svg>
  `;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
})();

const PHOTO_ACTION_REASON_MAP: Record<string, string> = {
  get_recent_photos: 'View recent photos',
  get_random_photos: 'View random photos',
  search: 'Search photos',
  search_photos: 'Search photos',
  list: 'List photos',
};

const isOfficePhotoStream = (snapshot: LiveStream): boolean =>
  snapshot.appId === 'file' &&
  typeof snapshot.streamId === 'string' &&
  snapshot.streamId.startsWith('photo-');

const normalizeOfficePhotoReason = (annotation: NonNullable<LiveStream['annotations']>[number]) => {
  const action =
    typeof annotation.action === 'string' && annotation.action.trim().length > 0
      ? annotation.action.trim()
      : null;
  const fallbackReason =
    action && PHOTO_ACTION_REASON_MAP[action] ? PHOTO_ACTION_REASON_MAP[action] : 'View photo';
  const existingReason =
    typeof annotation.toolReason === 'string' && annotation.toolReason.trim().length > 0
      ? annotation.toolReason.trim()
      : '';
  const reasonBase =
    existingReason.toLowerCase() === 'view photo' || existingReason.length === 0
      ? fallbackReason
      : existingReason;
  return reasonBase.toLowerCase().startsWith('office:') ? reasonBase : `Office: ${reasonBase}`;
};

const normalizeOfficePhotoSnapshot = (snapshot: LiveStream): LiveStream => {
  if (!isOfficePhotoStream(snapshot)) {
    return snapshot;
  }

  let changed = false;
  const normalizedAppName =
    typeof snapshot.appName === 'string' && snapshot.appName.trim().toLowerCase() === 'photo'
      ? 'Photos'
      : snapshot.appName;
  if (normalizedAppName !== snapshot.appName) {
    changed = true;
  }

  const normalizedAppIcon =
    typeof snapshot.appIcon === 'string' && snapshot.appIcon.trim().length > 0
      ? snapshot.appIcon
      : PHOTO_STREAM_ICON_FALLBACK;
  if (normalizedAppIcon !== snapshot.appIcon) {
    changed = true;
  }

  const normalizedAnnotations = Array.isArray(snapshot.annotations)
    ? snapshot.annotations.map(annotation => {
        const normalizedReason = normalizeOfficePhotoReason(annotation);
        const existingReason =
          typeof annotation.toolReason === 'string' ? annotation.toolReason.trim() : '';
        if (normalizedReason === existingReason) {
          return annotation;
        }
        changed = true;
        return {
          ...annotation,
          toolReason: normalizedReason,
        };
      })
    : snapshot.annotations;

  if (!changed) {
    return snapshot;
  }

  return {
    ...snapshot,
    appName: normalizedAppName,
    appIcon: normalizedAppIcon,
    annotations: normalizedAnnotations,
  };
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

const normalizeAssetPathForRequest = (
  value: string,
  requestedEmployeeId: string,
  sessionId: string
): string => {
  if (!value) {
    return value;
  }

  const scopedMatch = value.match(/^\/session-assets\/sessions\/([^/]+)\/(.+)$/);
  if (scopedMatch) {
    const [, rawSessionId] = scopedMatch;
    let decodedSessionId = rawSessionId;
    try {
      decodedSessionId = decodeURIComponent(rawSessionId);
    } catch {
      decodedSessionId = rawSessionId;
    }
    return value;
  }

  // Absolute host paths cannot be fetched by the browser directly; route through
  // session-assets host-file proxy for safe access.
  if (path.isAbsolute(value) && !value.startsWith('/session-assets/')) {
    return `/session-assets/sessions/${encodeURIComponent(sessionId)}/host-file?path=${encodeURIComponent(value)}`;
  }

  return value;
};

const normalizeSnapshotForRequest = (
  snapshot: LiveStream,
  requestedEmployeeId: string,
  sessionId: string
): LiveStream => {
  const normalizedOfficeSnapshot = normalizeOfficePhotoSnapshot(snapshot);
  let changed = normalizedOfficeSnapshot !== snapshot;
  const normalizedFrames = Array.isArray(normalizedOfficeSnapshot.frames)
    ? normalizedOfficeSnapshot.frames.map(frame => {
        if (!frame || typeof frame !== 'object') {
          return frame;
        }
        const record = frame as unknown as { path?: string } & Record<string, unknown>;
        if (typeof record.path !== 'string' || record.path.length === 0) {
          return frame;
        }
        const normalizedPath = normalizeAssetPathForRequest(
          record.path,
          requestedEmployeeId,
          sessionId
        );
        if (normalizedPath === record.path) {
          return frame;
        }
        changed = true;
        return {
          ...record,
          path: normalizedPath,
        } as typeof frame;
      })
    : normalizedOfficeSnapshot.frames;

  if (!changed) {
    return snapshot;
  }

  return {
    ...normalizedOfficeSnapshot,
    frames: normalizedFrames,
  };
};

const normalizeEventsForRequest = (
  events: LiveStream[],
  requestedEmployeeId: string,
  sessionId: string
): LiveStream[] =>
  events.map(event => normalizeSnapshotForRequest(event, requestedEmployeeId, sessionId));

const normalizeEmployeeId = (value: string): string => value.trim();

const candidateAgentsForSession = (
  requestedEmployeeId: string,
  sessionId: string,
  storageManager?: FileStorageManager
): string[] => {
  const normalizedRequestedEmployeeId = normalizeEmployeeId(requestedEmployeeId);
  const candidates: string[] = [normalizedRequestedEmployeeId];

  try {
    if (!storageManager) {
      return candidates;
    }
    const sessionPath = storageManager.getFullFilePath(['sessions', sessionId], {
      ensureParent: false,
    });
    if (!fs.existsSync(sessionPath)) {
      return candidates;
    }
    const configuredEmployeeId = readSessionEmployeeIdFromPath(sessionPath);
    if (
      configuredEmployeeId &&
      configuredEmployeeId !== normalizedRequestedEmployeeId &&
      !candidates.includes(configuredEmployeeId)
    ) {
      candidates.push(configuredEmployeeId);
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
  for (const candidateEmployeeId of agentCandidates) {
    const candidateEvents = liveStreamEventStore.loadEvents(candidateEmployeeId, sessionId);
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

const snapshotMergeKey = (snapshot: LiveStream, fallbackStreamId: string): string => {
  const tabId =
    typeof snapshot.tabId === 'number'
      ? String(Math.trunc(snapshot.tabId))
      : typeof snapshot.tabId === 'string'
        ? snapshot.tabId.trim()
        : '';
  if (tabId) {
    return `browser-tab:${tabId}`;
  }
  if (typeof snapshot.streamId === 'string' && snapshot.streamId.trim().length > 0) {
    return `stream:${snapshot.streamId.trim()}`;
  }
  if (typeof snapshot.windowId === 'string' && snapshot.windowId.trim().length > 0) {
    return `window:${snapshot.windowId.trim()}`;
  }
  return `fallback:${fallbackStreamId}`;
};

const mergeSnapshotsAcrossAgents = async (
  liveStreamStateService: StreamStateRepository,
  agentCandidates: string[],
  sessionId: string,
  requestedEmployeeId: string
): Promise<Record<string, LiveStream>> => {
  const merged = new Map<string, LiveStream>();
  for (const candidateEmployeeId of agentCandidates) {
    const snapshots = await liveStreamStateService.loadStateWithFramesAsync(
      candidateEmployeeId,
      sessionId
    );
    await Promise.all(Object.entries(snapshots).map(async ([streamId, snapshotValue]) => {
      const snapshot = snapshotValue as LiveStream;
      const targetAvailability = await readStreamTargetAvailability(snapshot);
      if (targetAvailability && targetAvailability !== snapshot.targetAvailability) {
        snapshots[streamId] = { ...snapshot, targetAvailability };
        liveStreamStateService.persistLiveStreamSnapshot(candidateEmployeeId, sessionId, streamId, snapshots[streamId]);
      }
    }));
    for (const [streamId, snapshotValue] of Object.entries(snapshots)) {
      const incoming = snapshotValue as LiveStream;
      const mergeKey = snapshotMergeKey(incoming, streamId);
      const existing = merged.get(mergeKey);
      if (!existing) {
        merged.set(mergeKey, incoming);
        continue;
      }
      merged.set(mergeKey, mergeSnapshotEntry(existing, incoming));
    }
  }

  const normalizedEntries = Array.from(merged.entries()).map(([mergeKey, snapshot]) => {
    const normalizedSnapshot = normalizeSnapshotForRequest(snapshot, requestedEmployeeId, sessionId);
    const normalizedStreamId =
      typeof normalizedSnapshot.streamId === 'string' &&
      normalizedSnapshot.streamId.trim().length > 0
        ? normalizedSnapshot.streamId.trim()
        : mergeKey;
    return [normalizedStreamId, normalizedSnapshot];
  });
  return Object.fromEntries(normalizedEntries);
};

const buildLiveStreamFanoutSnapshot = async (
  liveStreamEventStore: LiveStreamEventStore,
  liveStreamStateService: StreamStateRepository | undefined,
  employeeId: string,
  sessionId: string,
  agentCandidates: string[],
  includeSnapshots: boolean
): Promise<LiveStreamFanoutSnapshot> => {
  const events = normalizeEventsForRequest(
    mergeEventsAcrossAgents(liveStreamEventStore, agentCandidates, sessionId),
    employeeId,
    sessionId
  );
  const snapshots =
    includeSnapshots && liveStreamStateService
      ? await mergeSnapshotsAcrossAgents(
          liveStreamStateService,
          agentCandidates,
          sessionId,
          employeeId
        )
      : null;
  return {
    employeeId,
    sessionId,
    sourceEmployeeIds: agentCandidates,
    events,
    snapshots,
    totalEvents: events.length,
  };
};

const getLiveStreamFanoutSnapshot = async (
  liveStreamEventStore: LiveStreamEventStore,
  liveStreamStateService: StreamStateRepository | undefined,
  employeeId: string,
  sessionId: string,
  agentCandidates: string[],
  includeSnapshots: boolean
): Promise<LiveStreamFanoutSnapshot> => {
  const cacheMs = getLiveStreamFanoutCacheMs();
  if (cacheMs <= 0) {
    return buildLiveStreamFanoutSnapshot(
      liveStreamEventStore,
      liveStreamStateService,
      employeeId,
      sessionId,
      agentCandidates,
      includeSnapshots
    );
  }

  const now = Date.now();
  const key = buildLiveStreamFanoutKey(employeeId, sessionId, agentCandidates, includeSnapshots);
  const cached = liveStreamFanoutCache.get(key);
  if (cached?.snapshot && cached.expiresAt > now) {
    return cached.snapshot;
  }
  if (cached?.pending) {
    return cached.pending;
  }

  const pending = Promise.resolve()
    .then(() =>
      buildLiveStreamFanoutSnapshot(
        liveStreamEventStore,
        liveStreamStateService,
        employeeId,
        sessionId,
        agentCandidates,
        includeSnapshots
      )
    )
    .then(snapshot => {
      liveStreamFanoutCache.set(key, {
        snapshot,
        expiresAt: Date.now() + cacheMs,
        staleUntil: Date.now() + positiveNumberOr(LIVE_STREAM_FANOUT_STALE_MS, 30000),
      });
      pruneLiveStreamFanoutCache();
      return snapshot;
    })
    .catch(error => {
      const current = liveStreamFanoutCache.get(key);
      if (current?.snapshot && current.staleUntil > Date.now()) {
        console.warn(
          `⚠️ [SessionLiveStreamRouter] Serving stale fanout snapshot for ${sessionId}:`,
          error
        );
        return current.snapshot;
      }
      liveStreamFanoutCache.delete(key);
      throw error;
    });

  liveStreamFanoutCache.set(key, {
    ...cached,
    pending,
    expiresAt: cached?.expiresAt ?? 0,
    staleUntil: cached?.staleUntil ?? 0,
  });
  return pending;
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
    executionScopeDefault: config?.executionScopeDefault,
    mergeParams: config?.mergeParams,
  });

  const { liveStreamEventStore, liveStreamStateService, terminalService, storageManager } = deps;

  const handleFetchEvents = async (
    req: Request,
    res: Response,
    specificStreamId?: string
  ): Promise<void> => {
    const { sessionId } = req.params;
    const employeeId =
      typeof req.query.employeeId === 'string' && req.query.employeeId.trim().length > 0
        ? req.query.employeeId.trim()
        : typeof (req as Request & { employeeId?: unknown }).employeeId === 'string' &&
            (req as Request & { employeeId?: string }).employeeId!.trim().length > 0
          ? (req as Request & { employeeId?: string }).employeeId!.trim()
          : 'root-agent';
    if (!sessionId) {
      res.status(400).json({
        success: false,
        error: 'missing_parameters',
        message: 'sessionId is required',
      });
      return;
    }

    const tail = parsePositiveInt(req.query.tail, 2000) ?? parsePositiveInt(req.query.limit, 2000);
    const sinceTimestamp = parseTimestamp(req.query.since);
    const includeSnapshots = parseBooleanFlag(req.query.includeSnapshots, false);

    const agentCandidates = candidateAgentsForSession(employeeId, sessionId, storageManager);
    const fanoutSnapshot = await getLiveStreamFanoutSnapshot(
      liveStreamEventStore,
      liveStreamStateService,
      employeeId,
      sessionId,
      agentCandidates,
      includeSnapshots
    );
    const events = fanoutSnapshot.events;
    const windowedEvents = applyEventWindowing(events, { sinceTimestamp, tail });
    const snapshots = fanoutSnapshot.snapshots;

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
        employeeId: fanoutSnapshot.employeeId,
        sessionId: fanoutSnapshot.sessionId,
        sourceEmployeeIds: fanoutSnapshot.sourceEmployeeIds,
        streamId: requestedStreamId,
        events: filtered,
        totalEvents: fanoutSnapshot.totalEvents,
        returnedEvents: filtered.length,
      });
      return;
    }

    res.json({
      success: true,
      employeeId: fanoutSnapshot.employeeId,
      sessionId: fanoutSnapshot.sessionId,
      sourceEmployeeIds: fanoutSnapshot.sourceEmployeeIds,
      events: windowedEvents,
      snapshots,
      totalEvents: fanoutSnapshot.totalEvents,
      returnedEvents: windowedEvents.length,
      eventWindow: {
        tail,
        since: sinceTimestamp,
      },
    });

    return;
  };

  baseRouter.registerRoute({
    path: '/sessions/:sessionId',
    method: 'GET',
    handler: (req: Request, res: Response) => handleFetchEvents(req, res),
  });

  baseRouter.registerRoute({
    path: '/sessions/:sessionId/streams/:streamId',
    method: 'GET',
    handler: (req: Request, res: Response) => {
      const streamId = typeof req.params?.streamId === 'string' ? req.params.streamId : undefined;
      return handleFetchEvents(req, res, streamId);
    },
  });

  // Get streams by app ID (browser, terminal, desktop, app)
  baseRouter.registerRoute({
    path: '/sessions/:sessionId/apps/:appId',
    method: 'GET',
    handler: async (req: Request, res: Response) => {
      const { sessionId, appId } = req.params;
      const employeeId =
        typeof req.query.employeeId === 'string' && req.query.employeeId.trim().length > 0
          ? req.query.employeeId.trim()
          : typeof (req as Request & { employeeId?: unknown }).employeeId === 'string' &&
              (req as Request & { employeeId?: string }).employeeId!.trim().length > 0
            ? (req as Request & { employeeId?: string }).employeeId!.trim()
            : 'root-agent';
      if (!sessionId || !appId) {
        res.status(400).json({
          success: false,
          error: 'missing_parameters',
          message: 'sessionId and appId are required',
        });
        return;
      }

      const tail =
        parsePositiveInt(req.query.tail, 2000) ?? parsePositiveInt(req.query.limit, 2000);
      const sinceTimestamp = parseTimestamp(req.query.since);
      const includeSnapshots = parseBooleanFlag(req.query.includeSnapshots, false);

      const agentCandidates = candidateAgentsForSession(employeeId, sessionId, storageManager);
      const fanoutSnapshot = await getLiveStreamFanoutSnapshot(
        liveStreamEventStore,
        liveStreamStateService,
        employeeId,
        sessionId,
        agentCandidates,
        includeSnapshots
      );
      const events = fanoutSnapshot.events;
      const windowedEvents = applyEventWindowing(events, { sinceTimestamp, tail });
      const snapshots = fanoutSnapshot.snapshots;

      const filteredEvents = filterByAppId(windowedEvents, appId);
      const filteredSnapshots = filterSnapshotsByAppId(snapshots, appId);

      res.json({
        success: true,
        employeeId: fanoutSnapshot.employeeId,
        sessionId: fanoutSnapshot.sessionId,
        sourceEmployeeIds: fanoutSnapshot.sourceEmployeeIds,
        appId,
        events: filteredEvents,
        snapshots: filteredSnapshots,
        totalEvents: fanoutSnapshot.totalEvents,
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
      path: '/sessions/:sessionId/terminals/:windowId/history',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const { sessionId, windowId } = req.params;
        const employeeId =
          typeof req.query.employeeId === 'string' && req.query.employeeId.trim().length > 0
            ? req.query.employeeId.trim()
            : typeof (req as Request & { employeeId?: unknown }).employeeId === 'string' &&
                (req as Request & { employeeId?: string }).employeeId!.trim().length > 0
              ? (req as Request & { employeeId?: string }).employeeId!.trim()
              : 'root-agent';
        if (!sessionId || !windowId) {
          res.status(400).json({
            success: false,
            error: 'missing_parameters',
            message: 'sessionId and windowId are required',
          });
          return;
        }

        try {
          const tailBytes = parsePositiveInt(req.query.tailBytes, 2_000_000) ?? undefined;
          const maxLines = parsePositiveInt(req.query.maxLines, 20_000) ?? undefined;
          const record = await terminalService.getTerminalHistoryRecord(
            windowId,
            sessionId,
            employeeId,
            {
              tailBytes,
              maxLines,
            }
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
