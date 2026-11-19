import { useCallback, type MutableRefObject } from 'react';

import { WELL_KNOWN_APP_IDS, type LiveStream } from '@aglit-ai/types';
import { runtimeAPI } from '../../../api/runtime-api';
import { isMobileNativeRuntimeView } from '../../../api/private-native-runtime';
import { getLatestTerminalText, useLiveStreamStore } from '../../../stores/liveStreamStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { debugLogToMain, snapshotToLiveStreamEvent } from './chatDialogStateHelpers';

type LiveStreamHydrationEntry = {
  inflight: boolean;
  lastHydratedAt: number;
  hydratedOnce: boolean;
  hasVisualFrames?: boolean;
  hasVisualCandidates?: boolean;
};

type LiveStreamHydrationState = Record<string, LiveStreamHydrationEntry>;

const LIVE_STREAM_HYDRATION_MIN_INTERVAL_MS = 1500;
const LIVE_STREAM_FORCE_HYDRATION_MIN_INTERVAL_MS = 750;

const isResolvedChatSessionId = (value: string | null | undefined): value is string => {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 && !trimmed.startsWith('pending-session-');
};

const summarizeHydratedLiveStream = (entry: LiveStream | null | undefined) => {
  if (!entry) {
    return null;
  }
  const frames = entry.frames ?? [];
  const latestFrame = frames.length > 0 ? frames[frames.length - 1] : null;
  return {
    streamId: entry.streamId,
    sessionId: entry.sessionId ?? null,
    employeeId: entry.employeeId ?? null,
    appId: entry.appId ?? null,
    appName: entry.appName ?? null,
    windowId: entry.windowId ?? null,
    windowName: entry.windowName ?? null,
    tabId: entry.tabId ?? null,
    tabName: entry.tabName ?? null,
    type: entry.type ?? null,
    status: entry.status ?? null,
    displayName: entry.displayName ?? null,
    alias: entry.alias ?? null,
    frameCount: frames.length,
    visualFrameCount: frames.filter(frame => frame.type === 'visual').length,
    latestFrameType: latestFrame?.type ?? null,
    latestFrameTimestamp: latestFrame?.timestamp ?? null,
    latestFramePath:
      latestFrame && latestFrame.type === 'visual'
        ? ((latestFrame as { path?: string | null }).path ?? null)
        : null,
    updatedAt: entry.updatedAt ?? null,
  };
};

type UseLiveStreamsParams = {
  employeeId: string | null | undefined;
  deviceId?: string | null | undefined;
  currentSessionId: string | null | undefined;
  currentSessionEmployeeId: string | null | undefined;
  resolvedEmployeeId: string | null | undefined;
  sessionId: string | null;
  sessionIdRef: MutableRefObject<string | null>;
  liveStreamHydrationStateRef: MutableRefObject<LiveStreamHydrationState>;
  markSessionEnded: (sessionId: string) => void;
  liveStreamHydrationTail: number;
};

export const useLiveStreams = ({
  employeeId,
  deviceId,
  currentSessionId,
  currentSessionEmployeeId,
  resolvedEmployeeId: resolvedEmployeeIdFromContext,
  sessionId,
  sessionIdRef,
  liveStreamHydrationStateRef,
  markSessionEnded,
  liveStreamHydrationTail,
}: UseLiveStreamsParams) => {
  const applySnapshotsToLiveStreamStore = useCallback(
    (
      targetSessionId: string | null | undefined,
      targetEmployeeId: string | null | undefined,
      snapshots?: Record<string, LiveStream> | null,
      options: { force?: boolean; assumeFinalized?: boolean } = {}
    ) => {
      if (!targetSessionId || !targetEmployeeId || !snapshots || Object.keys(snapshots).length === 0) {
        return;
      }

      const existingStreams = useLiveStreamStore.getState().streams[targetSessionId];
      const existingHasFrames =
        existingStreams && Object.values(existingStreams).some(s => (s.frames?.length ?? 0) > 0);

      if (existingHasFrames && !options.force) {
        const incomingHasFrames = Object.values(snapshots).some(
          s => ((s as LiveStream).frames?.length ?? 0) > 0
        );
        if (!incomingHasFrames) {
          return;
        }
      }

      const snapshotEntries = Object.values(snapshots)
        .map(snapshot =>
          snapshotToLiveStreamEvent(snapshot, targetSessionId, targetEmployeeId, {
            assumeFinalized: options.assumeFinalized,
          })
        )
        .filter((entry): entry is LiveStream => Boolean(entry));

      if (snapshotEntries.length === 0) {
        if (!options.force) {
          return;
        }
        return;
      }

      const liveStreamStoreState = useLiveStreamStore.getState();
      const sessionStreams = liveStreamStoreState.streams[targetSessionId] ?? {};
      const entriesToHydrate: LiveStream[] = [];

      snapshotEntries.forEach(entry => {
        let mergedEntry = entry;
        const storeEntry = sessionStreams[entry.streamId];

        if (entry.appId === 'terminal' && storeEntry) {
          const existingText = getLatestTerminalText(storeEntry) ?? '';
          const incomingText = getLatestTerminalText(entry) ?? '';

          if (existingText.length > 0 && existingText.length > incomingText.length) {
            mergedEntry = {
              ...entry,
              frames: storeEntry.frames,
            };
          }
        }

        if (
          storeEntry &&
          (!entry.frames || entry.frames.length === 0) &&
          (storeEntry.frames?.length ?? 0) > 0
        ) {
          mergedEntry = {
            ...mergedEntry,
            frames: storeEntry.frames,
            updatedAt: storeEntry.updatedAt ?? mergedEntry.updatedAt,
          };
        }

        if (
          (!mergedEntry.appIcon ||
            (typeof mergedEntry.appIcon === 'string' && mergedEntry.appIcon.trim().length === 0)) &&
          storeEntry?.appIcon
        ) {
          mergedEntry = {
            ...mergedEntry,
            appIcon: storeEntry.appIcon,
          };
        }

        entriesToHydrate.push(mergedEntry);
      });

      if (entriesToHydrate.length > 0) {
        useLiveStreamStore
          .getState()
          .hydrateStreams(targetSessionId, entriesToHydrate, targetEmployeeId ?? undefined);
      }
    },
    [snapshotToLiveStreamEvent]
  );

  const hydrateSessionLiveStreams = useCallback(
    async (
      targetEmployeeId: string | null,
      targetSessionId: string | null,
      options: { force?: boolean } = {}
    ) => {
      if (!targetEmployeeId || !isResolvedChatSessionId(targetSessionId)) {
        console.warn('⚠️ [ChatDialog] Missing employeeId or sessionId for hydration');
        return;
      }

      const forceRefresh = options.force === true;
      const hydrationState = liveStreamHydrationStateRef.current[targetSessionId];
      const storeStreams = useLiveStreamStore.getState().streams[targetSessionId];
      const storeEntries = storeStreams ? Object.values(storeStreams) : [];
      const now = Date.now();

      if (hydrationState?.inflight) {
        return;
      }

      const minIntervalMs = forceRefresh
        ? LIVE_STREAM_FORCE_HYDRATION_MIN_INTERVAL_MS
        : LIVE_STREAM_HYDRATION_MIN_INTERVAL_MS;
      if (
        hydrationState?.lastHydratedAt &&
        now - hydrationState.lastHydratedAt < minIntervalMs &&
        (hydrationState.hydratedOnce || storeEntries.length > 0)
      ) {
        return;
      }

      liveStreamHydrationStateRef.current[targetSessionId] = {
        inflight: true,
        lastHydratedAt: hydrationState?.lastHydratedAt ?? 0,
        hydratedOnce: hydrationState?.hydratedOnce ?? false,
      };

      debugLogToMain('hydrateSessionLiveStreams:start', {
        sessionId: targetSessionId,
        employeeId: targetEmployeeId,
        force: forceRefresh,
        storeEntries: storeEntries.length,
      });

      let hydrationSucceeded = false;
      try {
        const isRemoteRuntime = runtimeAPI.isRemote();
        const isPublicRemote = runtimeAPI.isSharedRemoteContext();
        const requestedEmployeeIds = isRemoteRuntime || isMobileNativeRuntimeView()
          ? [targetEmployeeId]
          : Array.from(
              new Set(
                [targetEmployeeId, currentSessionEmployeeId, resolvedEmployeeIdFromContext, employeeId].filter(
                  (candidate): candidate is string =>
                    typeof candidate === 'string' &&
                    candidate.trim().length > 0 &&
                    candidate.length > 0
                )
              )
            );

        debugLogToMain('hydrateSessionLiveStreams:requested-employee-ids', {
          sessionId: targetSessionId,
          employeeId: targetEmployeeId,
          isRemoteRuntime,
          isPublicRemote,
          requestedEmployeeIds,
        });

        const snapshotFetchResults = await Promise.allSettled(
          requestedEmployeeIds.map(async candidateEmployeeId => {
            const response = await runtimeAPI.getLiveStreamSnapshots(
              targetSessionId,
              candidateEmployeeId,
              {
                tail: liveStreamHydrationTail,
                includeSnapshots: true,
              },
              deviceId ?? undefined
            );
            return { candidateEmployeeId, response };
          })
        );

        const discoveredEmployeeIds = new Set<string>(requestedEmployeeIds);
        const events: LiveStream[] = [];
        let snapshotEntries: LiveStream[] = [];

        for (const result of snapshotFetchResults) {
          if (result.status !== 'fulfilled') {
            continue;
          }
          const { candidateEmployeeId, response } = result.value;
          if (!response) {
            continue;
          }
          discoveredEmployeeIds.add(candidateEmployeeId);

          const responseEmployeeIds = (response as { sourceEmployeeIds?: unknown }).sourceEmployeeIds;
          if (Array.isArray(responseEmployeeIds)) {
            for (const sourceEmployeeId of responseEmployeeIds) {
              if (typeof sourceEmployeeId === 'string' && sourceEmployeeId.trim().length > 0) {
                discoveredEmployeeIds.add(sourceEmployeeId.trim());
              }
            }
          }

          if (Array.isArray(response.events)) {
            for (const event of response.events) {
              const normalized = event as unknown as LiveStream;
              events.push({
                ...normalized,
                sessionId: normalized.sessionId || targetSessionId,
                employeeId: normalized.employeeId || candidateEmployeeId,
              });
            }
          }

          if (response.snapshots && typeof response.snapshots === 'object') {
            const entries = Object.values(response.snapshots)
              .map(snapshot =>
                snapshotToLiveStreamEvent(
                  snapshot as unknown as LiveStream,
                  targetSessionId,
                  candidateEmployeeId
                )
              )
              .filter((entry): entry is LiveStream => Boolean(entry));
            if (entries.length > 0) {
              snapshotEntries = snapshotEntries.concat(entries);
            }
          }
        }

        debugLogToMain('hydrateSessionLiveStreams:response', {
          sessionId: targetSessionId,
          employeeId: targetEmployeeId,
          sourceEmployeeIds: Array.from(discoveredEmployeeIds),
          requestedEmployeeIds,
          events: events.length,
          snapshots: snapshotEntries.length,
          eventSummaries: events.map(summarizeHydratedLiveStream),
          snapshotSummaries: snapshotEntries.map(summarizeHydratedLiveStream),
        });

        // Scoped getLiveStreamSnapshots already returns state snapshots. Only use the
        // separate state recovery path when the primary hydration returned none.
        const stateEmployeeIds = snapshotEntries.length > 0 ? [] : requestedEmployeeIds;
        if (discoveredEmployeeIds.size > requestedEmployeeIds.length) {
          debugLogToMain('hydrateSessionLiveStreams:ignoring-expanded-source-employee-ids', {
            sessionId: targetSessionId,
            employeeId: targetEmployeeId,
            requestedEmployeeIds,
            ignoredSourceEmployeeIds: Array.from(discoveredEmployeeIds).filter(
              candidate => !requestedEmployeeIds.includes(candidate)
            ),
          });
        }
        const stateFetchResults = await Promise.allSettled(
          stateEmployeeIds.map(async candidateEmployeeId => {
            if (!candidateEmployeeId) {
              return { candidateEmployeeId: targetEmployeeId, state: null };
            }
            const state = await runtimeAPI.getLiveStreamState(
              targetSessionId,
              candidateEmployeeId,
              deviceId ?? undefined
            );
            return { candidateEmployeeId, state };
          })
        );

        for (const result of stateFetchResults) {
          if (result.status !== 'fulfilled') {
            continue;
          }
          const { candidateEmployeeId, state } = result.value;
          if (!state || typeof state !== 'object') {
            continue;
          }
          const stateEntries = Object.values(state)
            .map(snapshot =>
              snapshotToLiveStreamEvent(snapshot as LiveStream, targetSessionId, candidateEmployeeId)
            )
            .filter((entry): entry is LiveStream => Boolean(entry));
          if (stateEntries.length > 0) {
            snapshotEntries = snapshotEntries.concat(stateEntries);
          }
        }

        if (snapshotEntries.length === 0) {
          const storeSnapshotEntries = useLiveStreamStore.getState().streams[targetSessionId];
          if (storeSnapshotEntries) {
            snapshotEntries = Object.values(storeSnapshotEntries).map(entry => ({
              ...entry,
              status: entry.status === 'error' ? 'error' : 'ended',
              updatedAt: Date.now(),
            }));
          }
        }

        debugLogToMain('hydrateSessionLiveStreams:snapshots-resolved', {
          sessionId: targetSessionId,
          employeeId: targetEmployeeId,
          snapshotEntries: snapshotEntries.length,
          visualFrames: snapshotEntries.filter(entry =>
            (entry.frames ?? []).some(frame => frame.type === 'visual')
          ).length,
          snapshotSummaries: snapshotEntries.map(summarizeHydratedLiveStream),
        });

        if (snapshotEntries.length > 0) {
          const hasRunningEntry = snapshotEntries.some(
            entry => entry.status !== 'ended' && entry.status !== 'error'
          );

          snapshotEntries.forEach(entry => {
            useLiveStreamStore.getState().updateStream(targetSessionId, entry, entry.employeeId);
          });
          hydrationSucceeded = true;

          if (hasRunningEntry) {
            useSessionStreamingStore.setState(state => ({
              endedSessions: (() => {
                if (!state.endedSessions[targetSessionId]) {
                  return state.endedSessions;
                }
                const nextEnded = { ...state.endedSessions };
                delete nextEnded[targetSessionId];
                return nextEnded;
              })(),
            }));
          } else {
            markSessionEnded(targetSessionId);
          }
        }

        if (events.length > 0) {
          const sortedEvents = events
            .filter(event => event && typeof event.streamId === 'string' && event.streamId.trim())
            .sort((a, b) => {
              const aTime = typeof a.timestamp === 'number' ? a.timestamp : 0;
              const bTime = typeof b.timestamp === 'number' ? b.timestamp : 0;
              return aTime - bTime;
            });

          if (sortedEvents.length > 0) {
            useLiveStreamStore.getState().hydrateStreams(targetSessionId, sortedEvents);
          }
          hydrationSucceeded = true;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes('404')) {
          console.warn('⚠️ Failed to hydrate live stream snapshots:', error);
        }
      } finally {
        const postStoreEntries = Object.values(
          useLiveStreamStore.getState().streams[targetSessionId] || {}
        );
        const postHasVisualFrames = postStoreEntries.some(entry =>
          (entry.frames ?? []).some(frame => frame.type === 'visual')
        );
        const postHasVisualCandidates = postStoreEntries.some(entry => {
          const appId = (entry.appId || '').toLowerCase();
          if (!appId) {
            return false;
          }
          return appId !== WELL_KNOWN_APP_IDS.TERMINAL && appId !== WELL_KNOWN_APP_IDS.FILE;
        });

        debugLogToMain('hydrateSessionLiveStreams:done', {
          sessionId: targetSessionId,
          employeeId: targetEmployeeId,
          hydrationSucceeded,
          postStoreEntries: postStoreEntries.length,
          postHasVisualFrames,
          postHasVisualCandidates,
        });

        liveStreamHydrationStateRef.current[targetSessionId] = {
          inflight: false,
          lastHydratedAt: Date.now(),
          hydratedOnce: hydrationState?.hydratedOnce === true || Boolean(hydrationSucceeded),
          hasVisualFrames: postHasVisualFrames,
          hasVisualCandidates: postHasVisualCandidates,
        };
      }
    },
    [
      liveStreamHydrationStateRef,
      debugLogToMain,
      currentSessionEmployeeId,
      resolvedEmployeeIdFromContext,
      employeeId,
      deviceId,
      snapshotToLiveStreamEvent,
      liveStreamHydrationTail,
      markSessionEnded,
    ]
  );

  const forceHydrateLiveStreams = useCallback(
    (targetSessionId?: string | null, targetEmployeeId?: string | null) => {
      const resolvedSessionId =
        targetSessionId ?? sessionIdRef.current ?? sessionId ?? currentSessionId ?? null;
      const resolvedTargetEmployeeId =
        targetEmployeeId ?? currentSessionEmployeeId ?? employeeId ?? resolvedEmployeeIdFromContext;
      if (!resolvedSessionId || !resolvedTargetEmployeeId) {
        return;
      }
      void hydrateSessionLiveStreams(resolvedTargetEmployeeId, resolvedSessionId, { force: true });
    },
    [
      sessionIdRef,
      sessionId,
      currentSessionId,
      currentSessionEmployeeId,
      employeeId,
      resolvedEmployeeIdFromContext,
      hydrateSessionLiveStreams,
    ]
  );

  return {
    applySnapshotsToLiveStreamStore,
    hydrateSessionLiveStreams,
    forceHydrateLiveStreams,
  };
};
