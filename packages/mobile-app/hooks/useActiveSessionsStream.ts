import { useCallback, useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import { AppState } from 'react-native';

import {
  createRuntimeApiClient,
  RuntimeApiEndpoint,
  type ActiveSessionSnapshot,
} from '@aglit-ai/types';
import { createMobileRemoteRuntimeRequester } from '../lib/mobileRemoteRuntimeRequest';
import { useMobileActiveSessionsStore } from '../stores/mobile-active-sessions-store';
import { upsertMobileCachedConversation } from '../stores/mobile-home-resource-store';

type UseActiveSessionsStreamProps = {
  hasSession: boolean;
  showNavDrawer?: boolean;
  activeChatAgentId?: string | null;
  activeRemoteDeviceId: string | null;
  activeRemoteWorkspaceId: string | null;
  activeRemoteDeviceIdRef: MutableRefObject<string | null>;
  appendRemoteAccessDeviceId: (url: string, deviceIdOverride?: string | null) => string;
  remoteAccessApiUrl: string;
  refreshAccessTokenSafely: () => Promise<void>;
  repairRemoteSessionAuth: (reason?: string) => Promise<boolean>;
  prepareRemoteSessionRequest: (
    body: unknown,
    options?: { encrypt?: boolean }
  ) => { headers: Record<string, string>; jsonBody: unknown };
  parseRemoteJsonResponse: <T>(response: Response) => Promise<T>;
  loadChats: (
    limit?: number,
    options?: {
      incremental?: boolean;
      reset?: boolean;
    }
  ) => Promise<void> | void;
  chatFetchLimit: number;
  resolveAgentTarget: (
    agentId: string,
    fallbackDeviceId: string | null
  ) => { agentId: string; baseAgentId: string; deviceId: string | null };
};

const ACTIVE_SESSIONS_RETRY_DELAY_MS = 15_000;
const ACTIVE_SESSIONS_STALE_TIMEOUT_MS = 45_000;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const toTrimmedString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const toOptionalNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const toRequiredNumber = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

const pickPreviewTextFromCandidates = (
  candidates: unknown[],
  visited: WeakSet<object>
): string | null => {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
    const record = asRecord(candidate);
    if (!record || visited.has(record)) {
      continue;
    }
    visited.add(record);
    const nested = pickPreviewTextFromCandidates(
      [
        record.preview,
        record.text,
        record.content,
        record.delta,
        record.message,
        record.title,
      ],
      visited
    );
    if (nested) {
      return nested;
    }
  }
  return null;
};

const pickPreviewText = (...candidates: unknown[]): string | null =>
  pickPreviewTextFromCandidates(candidates, new WeakSet<object>());

const parseSseJsonData = (segment: string): Record<string, unknown> | null => {
  const data = segment
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).trimStart())
    .join('\n')
    .trim();
  if (!data) {
    return null;
  }
  return asRecord(JSON.parse(data));
};

const normalizeStatus = (value: unknown): ActiveSessionSnapshot['status'] | null => {
  const status = toTrimmedString(value)?.toLowerCase();
  if (status === 'active') {
    return 'active';
  }
  if (status === 'completed' || status === 'ended') {
    return 'ended';
  }
  if (status === 'stopped') {
    return 'stopped';
  }
  return null;
};

const buildSnapshot = (
  value: unknown
): { sessionId: string; snapshot: ActiveSessionSnapshot } | null => {
  const record = asRecord(value);
  if (!record) {
    return null;
  }

  const streamId = toTrimmedString(record.streamId);
  const sessionId = toTrimmedString(record.sessionId) ?? streamId;
  const agentId = toTrimmedString(record.agentId);
  if (!streamId || !sessionId || !agentId) {
    return null;
  }

  const status = normalizeStatus(record.status);
  if (status === 'ended' || status === 'stopped') {
    return null;
  }

  return {
    sessionId,
    snapshot: {
      streamId,
      agentId,
      sessionId,
      startTime: toRequiredNumber(record.startTime, Date.now()),
      status: status ?? 'active',
      lastActivity: toOptionalNumber(record.lastActivity),
      agentName: toTrimmedString(record.agentName) ?? undefined,
      title: toTrimmedString(record.title) ?? undefined,
      provider: toTrimmedString(record.provider) ?? undefined,
      hasPendingApproval: record.hasPendingApproval === true,
    },
  };
};

export function useActiveSessionsStream(props: UseActiveSessionsStreamProps) {
  const {
    hasSession,
    activeChatAgentId,
    activeRemoteDeviceId,
    activeRemoteWorkspaceId,
    activeRemoteDeviceIdRef,
    remoteAccessApiUrl,
    refreshAccessTokenSafely,
    repairRemoteSessionAuth,
    prepareRemoteSessionRequest,
    parseRemoteJsonResponse,
    loadChats,
    chatFetchLimit,
    resolveAgentTarget,
  } = props;

  const setActiveSessions = useMobileActiveSessionsStore(state => state.setActiveSessions);
  const sseAbortControllerRef = useRef<AbortController | null>(null);
  const sseRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sseHeartbeatTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const remoteRuntimeBaseUrl = useMemo(() => {
    try {
      return new URL(String(remoteAccessApiUrl || '')).origin;
    } catch {
      return String(remoteAccessApiUrl || '').replace(/\/remote-access\/api\/?$/i, '');
    }
  }, [remoteAccessApiUrl]);
  const remoteRuntimeClient = useMemo(
    () =>
      createRuntimeApiClient({
        baseUrl: remoteRuntimeBaseUrl,
        context: 'remote',
      }),
    [remoteRuntimeBaseUrl]
  );
  const remoteRequester = useMemo(
    () =>
      createMobileRemoteRuntimeRequester({
        client: remoteRuntimeClient,
        prepareRemoteSessionRequest,
        parseRemoteJsonResponse,
        refreshAccessTokenSafely,
        repairRemoteSessionAuth,
      }),
    [
      prepareRemoteSessionRequest,
      parseRemoteJsonResponse,
      refreshAccessTokenSafely,
      repairRemoteSessionAuth,
      remoteRuntimeClient,
    ]
  );
  const normalizedActiveRemoteDeviceId =
    typeof activeRemoteDeviceId === 'string' ? activeRemoteDeviceId.trim() : '';
  const normalizedActiveRemoteWorkspaceId =
    typeof activeRemoteWorkspaceId === 'string' ? activeRemoteWorkspaceId.trim() : '';

  const clearRetryTimer = useCallback(() => {
    if (!sseRetryTimerRef.current) {
      return;
    }
    clearTimeout(sseRetryTimerRef.current);
    sseRetryTimerRef.current = null;
  }, []);

  const clearHeartbeatTimer = useCallback(() => {
    if (!sseHeartbeatTimerRef.current) {
      return;
    }
    clearTimeout(sseHeartbeatTimerRef.current);
    sseHeartbeatTimerRef.current = null;
  }, []);

  const armHeartbeatTimer = useCallback(
    (controller: AbortController) => {
      clearHeartbeatTimer();
      if (!hasSession || controller.signal.aborted) {
        return;
      }
      sseHeartbeatTimerRef.current = setTimeout(() => {
        if (sseAbortControllerRef.current !== controller || controller.signal.aborted) {
          return;
        }
        controller.abort();
      }, ACTIVE_SESSIONS_STALE_TIMEOUT_MS);
    },
    [clearHeartbeatTimer, hasSession]
  );

  const cleanupStream = useCallback(() => {
    if (sseAbortControllerRef.current) {
      sseAbortControllerRef.current.abort();
      sseAbortControllerRef.current = null;
    }
    clearHeartbeatTimer();
    clearRetryTimer();
  }, [clearHeartbeatTimer, clearRetryTimer]);

  const connectToActiveSessionsStream = useCallback(async () => {
    if (!hasSession) {
      return;
    }

    cleanupStream();

    const controller = new AbortController();
    sseAbortControllerRef.current = controller;

    try {
      const rawAgentId = activeChatAgentId?.trim();
      const resolvedAgent = rawAgentId
        ? resolveAgentTarget(rawAgentId, normalizedActiveRemoteDeviceId || null)
        : null;
      const streamUrl = remoteRuntimeClient.url(
        RuntimeApiEndpoint.ACTIVE_CHATS_STREAM,
        {},
        {
          query: {
            ...(resolvedAgent?.agentId ? { agentId: resolvedAgent.agentId } : {}),
            ...(resolvedAgent?.deviceId
              ? { deviceId: resolvedAgent.deviceId }
              : normalizedActiveRemoteDeviceId
                ? { deviceId: normalizedActiveRemoteDeviceId }
                : {}),
            ...(normalizedActiveRemoteWorkspaceId
              ? { workspaceId: normalizedActiveRemoteWorkspaceId }
              : {}),
          },
        }
      );
      const response = await remoteRequester.request(streamUrl, {
        method: 'GET',
        signal: controller.signal,
        extraHeaders: {
          Accept: 'text/event-stream',
        },
      });

      if (!response.ok || !response.body) {
        throw new Error(`Failed to connect: ${response.status}`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      armHeartbeatTimer(controller);

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          sseAbortControllerRef.current = null;
          clearHeartbeatTimer();
          clearRetryTimer();
          sseRetryTimerRef.current = setTimeout(() => {
            void connectToActiveSessionsStream();
          }, ACTIVE_SESSIONS_RETRY_DELAY_MS);
          break;
        }

        armHeartbeatTimer(controller);
        buffer += decoder.decode(value, { stream: true });
        const segments = buffer.split(/\r?\n\r?\n/);
        buffer = segments.pop() || '';

        for (const segment of segments) {
          try {
            const event = parseSseJsonData(segment);
            if (!event) {
              continue;
            }

            if (event.type === 'sessions' && Array.isArray(event.sessions)) {
              const nextSessions = new Map<string, ActiveSessionSnapshot>();
              for (const sessionValue of event.sessions) {
                const parsed = buildSnapshot(sessionValue);
                if (parsed) {
                  nextSessions.set(parsed.sessionId, parsed.snapshot);
                }
              }
              setActiveSessions(nextSessions);
              for (const [sessionId, snapshot] of nextSessions) {
                upsertMobileCachedConversation({
                  id: sessionId,
                  agentId: snapshot.agentId,
                  agentName: snapshot.agentName,
                  title: snapshot.title ?? snapshot.agentName,
                  lastActivity: new Date(snapshot.lastActivity ?? Date.now()).toISOString(),
                  status: 'active',
                  hasPendingApproval: snapshot.hasPendingApproval,
                });
              }
              continue;
            }

            if (event.type !== 'session_event') {
              continue;
            }

            const sessionId = toTrimmedString(event.sessionId);
            const innerEvent = asRecord(event.event);
            const innerType = toTrimmedString(innerEvent?.type);
            if (!sessionId || !innerType) {
              continue;
            }
            const innerData = asRecord(innerEvent?.data);
            const existingSession =
              useMobileActiveSessionsStore.getState().activeSessions.get(sessionId);
            const previewText = pickPreviewText(
              innerData?.preview,
              innerData?.text,
              innerData?.content,
              innerData?.delta,
              innerData?.message
            );
            upsertMobileCachedConversation({
              id: sessionId,
              agentId:
                toTrimmedString(innerData?.agentId) ??
                toTrimmedString(innerEvent?.agentId) ??
                existingSession?.agentId,
              agentName:
                toTrimmedString(innerData?.agentName) ??
                toTrimmedString(innerEvent?.agentName) ??
                existingSession?.agentName,
              title:
                toTrimmedString(innerData?.title) ??
                toTrimmedString(innerEvent?.title) ??
                existingSession?.title ??
                previewText ??
                undefined,
              preview: previewText ?? undefined,
              lastActivity: new Date().toISOString(),
              status: 'active',
              hasPendingApproval: existingSession?.hasPendingApproval === true,
              sessionContext: previewText
                ? {
                    recentPreviewLatestMessage: previewText,
                    recentPreviewLatestIsReasoning:
                      innerType.toLowerCase().includes('reason') ||
                      innerType.toLowerCase().includes('thought'),
                  }
                : undefined,
            });

            if (
              innerType === 'tool_start' ||
              innerType === 'tool_complete' ||
              innerType === 'tool_error'
            ) {
              const toolData = asRecord(innerEvent?.data);
              const toolMeta = asRecord(toolData?.metadata) ?? {};
              const approvalStatus = toTrimmedString(toolMeta.approvalStatus)?.toLowerCase();
              const requiresApproval =
                toolData?.requiresApproval === true ||
                toolMeta.requiresApprovalConfigured === true ||
                toolMeta.requiresApproval === true;
              const shouldSetPending =
                innerType === 'tool_start' &&
                (approvalStatus === 'pending' ||
                  (requiresApproval && approvalStatus !== 'approved'));
              const shouldClearPending =
                innerType === 'tool_complete' || innerType === 'tool_error';

              if (!shouldSetPending && !shouldClearPending) {
                continue;
              }

              upsertMobileCachedConversation({
                id: sessionId,
                agentId: existingSession?.agentId,
                agentName: existingSession?.agentName,
                title: existingSession?.title,
                lastActivity: new Date().toISOString(),
                status: 'active',
                hasPendingApproval: shouldSetPending ? true : false,
              });

              setActiveSessions(previous => {
                const updated = new Map(previous);
                const session = updated.get(sessionId);
                if (!session) {
                  return updated;
                }
                updated.set(sessionId, {
                  ...session,
                  hasPendingApproval: shouldSetPending ? true : false,
                });
                return updated;
              });
              continue;
            }

            if (innerType === 'session_stop' || innerType === 'session_finalized') {
              setActiveSessions(previous => {
                const updated = new Map(previous);
                updated.delete(sessionId);
                return updated;
              });
              void loadChats(chatFetchLimit);
            }
          } catch {
            // Ignore malformed stream chunks.
          }
        }
      }
    } catch (error) {
      if (hasSession) {
        void loadChats(chatFetchLimit, { incremental: true });
      }
      if (!controller.signal.aborted) {
        sseAbortControllerRef.current = null;
        clearHeartbeatTimer();
        clearRetryTimer();
        sseRetryTimerRef.current = setTimeout(() => {
          void connectToActiveSessionsStream();
        }, ACTIVE_SESSIONS_RETRY_DELAY_MS);
      } else if (sseAbortControllerRef.current === controller) {
        sseAbortControllerRef.current = null;
        clearHeartbeatTimer();
        clearRetryTimer();
        sseRetryTimerRef.current = setTimeout(() => {
          void connectToActiveSessionsStream();
        }, ACTIVE_SESSIONS_RETRY_DELAY_MS);
      }
    }
  }, [
    activeChatAgentId,
    armHeartbeatTimer,
    chatFetchLimit,
    clearHeartbeatTimer,
    cleanupStream,
    hasSession,
    loadChats,
    normalizedActiveRemoteDeviceId,
    normalizedActiveRemoteWorkspaceId,
    prepareRemoteSessionRequest,
    refreshAccessTokenSafely,
    remoteRequester,
    remoteRuntimeClient,
    resolveAgentTarget,
    setActiveSessions,
  ]);

  useEffect(() => {
    setActiveSessions(new Map());
    if (hasSession) {
      void connectToActiveSessionsStream();
    }

    return cleanupStream;
  }, [
    cleanupStream,
    connectToActiveSessionsStream,
    hasSession,
    normalizedActiveRemoteDeviceId,
    normalizedActiveRemoteWorkspaceId,
    setActiveSessions,
  ]);

  useEffect(() => {
    if (!hasSession) {
      return undefined;
    }
    const subscription = AppState.addEventListener('change', nextState => {
      if (nextState === 'active') {
        void connectToActiveSessionsStream();
      }
    });
    return () => subscription.remove();
  }, [connectToActiveSessionsStream, hasSession]);
}
