import { useCallback, type MutableRefObject } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { debugLogToMain, snapshotToLiveStreamEvent } from './chatDialogStateHelpers';

type LiveStreamEnvelopeEvent = {
  type: string;
  event?: LiveStream | null;
  snapshots?: Record<string, LiveStream> | LiveStream[] | null;
  sessionId?: string | null;
  employeeId?: string | null;
};

type UseLiveStreamEnvelopeEventsParams = {
  employeeId: string | null | undefined;
  resolvedAgent: { id: string } | null;
  serializeEvent: (event: LiveStreamEnvelopeEvent) => string | null;
  lastLiveEventSignatureRef: MutableRefObject<
    Record<string, { signature: string; timestamp: number }>
  >;
};

const summarizeEnvelopeLiveStream = (event: LiveStream | null | undefined) => {
  if (!event) {
    return null;
  }
  const frames = event.frames ?? [];
  const latestFrame = frames.length > 0 ? frames[frames.length - 1] : null;
  return {
    streamId: event.streamId,
    sessionId: event.sessionId ?? null,
    employeeId: event.employeeId ?? null,
    appId: event.appId ?? null,
    appName: event.appName ?? null,
    windowId: event.windowId ?? null,
    windowName: event.windowName ?? null,
    tabId: event.tabId ?? null,
    tabName: event.tabName ?? null,
    type: event.type ?? null,
    status: event.status ?? null,
    displayName: event.displayName ?? null,
    alias: event.alias ?? null,
    frameCount: frames.length,
    visualFrameCount: frames.filter(frame => frame.type === 'visual').length,
    latestFrameType: latestFrame?.type ?? null,
    latestFrameTimestamp: latestFrame?.timestamp ?? null,
    latestFramePath:
      latestFrame && latestFrame.type === 'visual'
        ? ((latestFrame as { path?: string | null }).path ?? null)
        : null,
    annotationCount: event.annotations?.length ?? 0,
    updatedAt: event.updatedAt ?? null,
  };
};

export const useLiveStreamEnvelopeEvents = (params: UseLiveStreamEnvelopeEventsParams) => {
  const { employeeId, resolvedAgent, serializeEvent, lastLiveEventSignatureRef } = params;

  const handleLiveStreamEnvelopeEvent = useCallback(
    (event: LiveStreamEnvelopeEvent, trackedSessionId: string): boolean => {
      if (event.type === 'live_stream_event') {
        const envelope = event;
        const liveEvent = envelope.event;
        debugLogToMain('live_stream_event received', {
          hasEvent: !!liveEvent,
          streamId: liveEvent?.streamId,
          appId: liveEvent?.appId,
          frames: liveEvent?.frames?.length ?? 0,
          envelopeSessionId: envelope?.sessionId,
          trackedSessionId,
        });
        if (!liveEvent) {
          return true;
        }

        const targetSessionId =
          typeof envelope?.sessionId === 'string' && envelope.sessionId.trim().length > 0
            ? envelope.sessionId.trim()
            : trackedSessionId;
        if (!targetSessionId || targetSessionId !== trackedSessionId) {
          debugLogToMain('live_stream_event: session mismatch, skipping', {
            targetSessionId,
            trackedSessionId,
          });
          return true;
        }

        const signature = serializeEvent(event);
        if (signature) {
          const now = Date.now();
          const previous = lastLiveEventSignatureRef.current[targetSessionId];
          if (previous && previous.signature === signature && now - previous.timestamp < 5000) {
            debugLogToMain('live_stream_event: deduped', {
              targetSessionId,
              trackedSessionId,
              signatureAgeMs: now - previous.timestamp,
              event: summarizeEnvelopeLiveStream(liveEvent),
            });
            return true;
          }
          lastLiveEventSignatureRef.current[targetSessionId] = {
            signature,
            timestamp: now,
          };
        }

        const envelopeEmployeeId =
          typeof envelope?.employeeId === 'string' && envelope.employeeId.trim().length > 0
            ? envelope.employeeId.trim()
            : (employeeId ?? undefined);

        debugLogToMain('live_stream_event: ingesting', {
          targetSessionId,
          trackedSessionId,
          envelopeSessionId: envelope.sessionId ?? null,
          employeeId: envelopeEmployeeId,
          event: summarizeEnvelopeLiveStream(liveEvent),
        });
        useLiveStreamStore.getState().ingestEvent(targetSessionId, liveEvent, envelopeEmployeeId);

        return true;
      }

      if (event.type === 'live_stream_snapshot') {
        const envelope = event;
        const snapshotPayload = envelope.snapshots;
        debugLogToMain('live_stream_snapshot received', {
          sessionId: trackedSessionId,
          hasSnapshots: !!snapshotPayload,
          snapshotCount: snapshotPayload
            ? Array.isArray(snapshotPayload)
              ? snapshotPayload.length
              : Object.keys(snapshotPayload).length
            : 0,
          snapshotKeys:
            snapshotPayload && !Array.isArray(snapshotPayload)
              ? Object.keys(snapshotPayload)
              : null,
        });
        if (snapshotPayload) {
          const snapshotEmployeeId =
            typeof envelope?.employeeId === 'string' && envelope.employeeId.trim().length > 0
              ? envelope.employeeId.trim()
              : (employeeId ?? resolvedAgent?.id ?? undefined);

          const snapshotList = Array.isArray(snapshotPayload)
            ? snapshotPayload
            : Object.values(snapshotPayload);
          debugLogToMain('Processing snapshots', {
            snapshotListLength: snapshotList.length,
            snapshots: snapshotList.map(summarizeEnvelopeLiveStream),
          });
          const normalizedSnapshots = snapshotList
            .map(snapshot =>
              snapshotToLiveStreamEvent(
                snapshot,
                trackedSessionId,
                snapshotEmployeeId ?? snapshot.employeeId ?? employeeId ?? resolvedAgent?.id ?? ''
              )
            )
            .filter((entry): entry is LiveStream => Boolean(entry));
          debugLogToMain('Normalized snapshots', {
            normalizedCount: normalizedSnapshots.length,
            normalized: normalizedSnapshots.map(summarizeEnvelopeLiveStream),
          });
          if (normalizedSnapshots.length > 0) {
            useLiveStreamStore
              .getState()
              .hydrateStreams(trackedSessionId, normalizedSnapshots, snapshotEmployeeId ?? undefined);
            debugLogToMain('hydrateStreams called', {
              sessionId: trackedSessionId,
              streamCount: normalizedSnapshots.length,
            });
          }
        }
        return true;
      }

      return false;
    },
    [employeeId, resolvedAgent?.id, serializeEvent]
  );

  return { handleLiveStreamEnvelopeEvent };
};
