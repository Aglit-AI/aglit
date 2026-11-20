import { useEffect, useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { getRegisteredDeviceStreamId } from '../live-stream/registeredDeviceStreamNavigation';
import { useLiveStreamStore, type SessionStreamMap } from '../../../stores/liveStreamStore';
import { debugLogToMain } from './chatDialogStateCore';
import { asRecord } from './chatDialogStateText';
export const snapshotToLiveStreamEvent = (
  snapshot: LiveStream,
  sessionId: string,
  employeeId: string,
  options?: { assumeFinalized?: boolean }
): LiveStream | null => {
  // Validate required fields
  if (!snapshot.appId || !snapshot.appName) {
    debugLogToMain(
      'snapshotToLiveStreamEvent: missing app identity',
      {
        sessionId,
        employeeId,
        streamId: snapshot.streamId,
        appId: snapshot.appId,
        appName: snapshot.appName,
        windowId: snapshot.windowId,
      },
      'warn'
    );
    return null;
  }

  // Note: Don't require frames to exist - they arrive via SSE events after initial hydration

  // streamId must be windowId - never generate random IDs
  const streamId =
    (typeof snapshot.streamId === 'string' && snapshot.streamId.trim().length > 0
      ? snapshot.streamId.trim()
      : null) ??
    (typeof snapshot.windowId === 'string' && snapshot.windowId.trim().length > 0
      ? snapshot.windowId.trim()
      : null) ??
    (typeof snapshot.tabId === 'string' && snapshot.tabId.trim().length > 0
      ? snapshot.tabId.trim()
      : typeof snapshot.tabId === 'number' && Number.isFinite(snapshot.tabId)
        ? String(Math.trunc(snapshot.tabId))
        : null);

  if (!streamId) {
    // Skip snapshots without valid streamId or windowId
    console.error(
      `[snapshotToLiveStreamEvent] Snapshot missing streamId and windowId - skipping:`,
      {
        sessionId,
        employeeId,
        appId: snapshot.appId,
        appName: snapshot.appName,
        windowName: snapshot.windowName,
        status: snapshot.status,
        timestamp: snapshot.timestamp,
      }
    );
    debugLogToMain(
      'snapshotToLiveStreamEvent: missing streamId/windowId',
      {
        sessionId,
        employeeId,
        appId: snapshot.appId,
        appName: snapshot.appName,
        windowName: snapshot.windowName,
        status: snapshot.status,
        timestamp: snapshot.timestamp,
      },
      'warn'
    );
    return null;
  }

  // Normalize status
  const rawStatus = typeof snapshot.status === 'string' ? snapshot.status : 'ended';
  let status: LiveStream['status'] =
    rawStatus === 'running' ? 'running' : rawStatus === 'error' ? 'error' : 'ended';
  if (options?.assumeFinalized && status === 'running') {
    status = 'ended';
  }

  // Normalize timestamp
  const now = Date.now();
  const timestamp =
    typeof snapshot.timestamp === 'number' && Number.isFinite(snapshot.timestamp)
      ? snapshot.timestamp
      : now;

  return {
    streamId,
    ...(typeof snapshot.displayName === 'string' && snapshot.displayName.trim().length > 0
      ? { displayName: snapshot.displayName.trim() }
      : {}),
    ...(typeof snapshot.alias === 'string' && snapshot.alias.trim().length > 0
      ? { alias: snapshot.alias.trim() }
      : {}),
    appId: snapshot.appId,
    appName: snapshot.appName,
    appIcon: snapshot.appIcon ?? null,
    type: snapshot.type,
    captureTransport: snapshot.captureTransport,
    targetAvailability: snapshot.targetAvailability,
    displayId: snapshot.displayId,
    registeredDeviceId: getRegisteredDeviceStreamId({ ...snapshot, streamId }),
    desktopPlatform: snapshot.desktopPlatform,
    windowId:
      (typeof snapshot.windowId === 'string' && snapshot.windowId.trim().length > 0
        ? snapshot.windowId
        : typeof snapshot.tabId === 'string' && snapshot.tabId.trim().length > 0
          ? snapshot.tabId
          : typeof snapshot.tabId === 'number' && Number.isFinite(snapshot.tabId)
            ? String(Math.trunc(snapshot.tabId))
            : streamId) ?? '',
    tabId:
      typeof snapshot.tabId === 'string'
        ? snapshot.tabId
        : typeof snapshot.tabId === 'number' && Number.isFinite(snapshot.tabId)
          ? String(Math.trunc(snapshot.tabId))
          : undefined,
    tabName: typeof snapshot.tabName === 'string' ? snapshot.tabName : undefined,
    windowName: snapshot.windowName ?? snapshot.tabName ?? '',
    timestamp,
    sessionId,
    employeeId,
    createdAt: snapshot.createdAt ?? timestamp,
    updatedAt: snapshot.updatedAt ?? timestamp,
    status,
    frames: snapshot.frames ?? [],
    annotations: snapshot.annotations ?? [],
  };
};

/* eslint-disable no-control-regex */
const sanitizeOutputText = (value: string): string =>
  value
    .replace(/[^\x09\x0a\x0d\x20-\x7e]/g, '')
    .replace(/\u001b\[[0-9;]*[JKmsu]/g, '')
    .trimEnd();
/* eslint-enable no-control-regex */

export const useSessionLiveStreams = (sessionId: string | null): SessionStreamMap | null => {
  const [liveStreamMap, setLiveStreamMap] = useState<SessionStreamMap | null>(() => {
    if (!sessionId) {
      return null;
    }
    return useLiveStreamStore.getState().streams[sessionId] ?? null;
  });

  useEffect(() => {
    if (!sessionId) {
      setLiveStreamMap(null);
      return;
    }

    setLiveStreamMap(useLiveStreamStore.getState().streams[sessionId] ?? null);

    const unsubscribe = useLiveStreamStore.subscribe(state => {
      setLiveStreamMap(state.streams[sessionId] ?? null);
    });

    return () => {
      unsubscribe();
    };
  }, [sessionId]);

  return liveStreamMap;
};

export const parseEventTimestamp = (value: unknown): Date => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value);
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed);
    }
  }
  return new Date();
};

export const extractToolOutputText = (result: unknown): string | null => {
  if (!result) return null;
  if (typeof result === 'string') return sanitizeOutputText(result);
  if (Array.isArray(result)) {
    const textSegments = result
      .map(entry => {
        if (!entry) return null;
        if (typeof entry === 'string') return entry;
        if (typeof entry === 'object' && typeof entry.text === 'string') {
          return entry.text;
        }
        return null;
      })
      .filter((entry): entry is string => Boolean(entry));
    return textSegments.length > 0 ? sanitizeOutputText(textSegments.join('\n')) : null;
  }
  if (typeof result === 'object') {
    const record = asRecord(result);
    const metaRecord = asRecord(record ? record['_meta'] : undefined);
    const metadataRecord = asRecord(record ? record['metadata'] : undefined);
    const terminalMetaRecord =
      asRecord(metaRecord ? metaRecord['terminal'] : undefined) ||
      asRecord(record ? record['terminal'] : undefined) ||
      asRecord(metadataRecord ? metadataRecord['terminal'] : undefined);

    if (terminalMetaRecord) {
      const rawOutput = terminalMetaRecord['rawOutput'];
      if (typeof rawOutput === 'string') {
        return sanitizeOutputText(rawOutput);
      }
      const output = terminalMetaRecord['output'];
      if (typeof output === 'string') {
        return sanitizeOutputText(output);
      }
    }

    const directOutput = record ? (record['output'] as unknown) : undefined;
    if (typeof directOutput === 'string') {
      return sanitizeOutputText(directOutput);
    }
    const stdout = record ? (record['stdout'] as unknown) : undefined;
    if (typeof stdout === 'string') {
      return sanitizeOutputText(stdout);
    }
  }
  return null;
};
