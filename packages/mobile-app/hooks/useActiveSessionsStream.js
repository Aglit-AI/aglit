import { useCallback, useEffect, useMemo, useRef } from 'react';

import { RuntimeApiEndpoint, createRuntimeApiClient } from '@aglit-ai/types';

import { useMobileActiveSessionsStore } from '../stores/mobile-active-sessions-store';

const ACTIVE_SESSIONS_RETRY_DELAY_MS = 15000;
const asRecord = value =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : null;
const toTrimmedString = value => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};
const toOptionalNumber = value =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const toRequiredNumber = (value, fallback) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const normalizeStatus = value => {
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
const buildSnapshot = value => {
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
export function useActiveSessionsStream(props) {
  const {
    hasSession,
    showNavDrawer,
    activeChatAgentId,
    activeRemoteDeviceIdRef,
    remoteAccessApiUrl,
    buildAuthHeaders,
    loadChats,
    chatFetchLimit,
    resolveAgentTarget,
  } = props;
  const setActiveSessions = useMobileActiveSessionsStore(state => state.setActiveSessions);
  const sseAbortControllerRef = useRef(null);
  const sseRetryTimerRef = useRef(null);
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
  const clearRetryTimer = useCallback(() => {
    if (!sseRetryTimerRef.current) {
      return;
    }
    clearTimeout(sseRetryTimerRef.current);
    sseRetryTimerRef.current = null;
  }, []);
  const cleanupStream = useCallback(() => {
    if (sseAbortControllerRef.current) {
      sseAbortControllerRef.current.abort();
      sseAbortControllerRef.current = null;
    }
    clearRetryTimer();
  }, [clearRetryTimer]);
  const connectToActiveSessionsStream = useCallback(async () => {
    if (!hasSession) {
      return;
    }
    const rawAgentId = activeChatAgentId?.trim();
    if (!rawAgentId) {
      cleanupStream();
      setActiveSessions(new Map());
      return;
    }
    cleanupStream();
    const controller = new AbortController();
    sseAbortControllerRef.current = controller;
    try {
      const resolvedAgent = resolveAgentTarget(rawAgentId, activeRemoteDeviceIdRef.current);
      const streamUrl = remoteRuntimeClient.url(
        RuntimeApiEndpoint.ACTIVE_CHATS_STREAM,
        {},
        {
          query: {
            agentId: resolvedAgent.agentId,
            ...(resolvedAgent.deviceId ? { deviceId: resolvedAgent.deviceId } : {}),
          },
        }
      );
      const response = await fetch(streamUrl, {
        signal: controller.signal,
        headers: {
          Accept: 'text/event-stream',
          ...buildAuthHeaders(),
        },
      });
      if (!response.ok || !response.body) {
        throw new Error(`Failed to connect: ${response.status}`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          sseRetryTimerRef.current = setTimeout(() => {
            void connectToActiveSessionsStream();
          }, ACTIVE_SESSIONS_RETRY_DELAY_MS);
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const segments = buffer.split('\n\n');
        buffer = segments.pop() || '';
        for (const segment of segments) {
          const trimmed = segment.trim();
          if (!trimmed.startsWith('data: ')) {
            continue;
          }
          try {
            const event = asRecord(JSON.parse(trimmed.slice(6)));
            if (!event) {
              continue;
            }
            if (event.type === 'sessions' && Array.isArray(event.sessions)) {
              const nextSessions = new Map();
              for (const sessionValue of event.sessions) {
                const parsed = buildSnapshot(sessionValue);
                if (parsed) {
                  nextSessions.set(parsed.sessionId, parsed.snapshot);
                }
              }
              setActiveSessions(nextSessions);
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
      if (!controller.signal.aborted) {
        sseRetryTimerRef.current = setTimeout(() => {
          void connectToActiveSessionsStream();
        }, ACTIVE_SESSIONS_RETRY_DELAY_MS);
      }
    }
  }, [
    activeChatAgentId,
    activeRemoteDeviceIdRef,
    buildAuthHeaders,
    chatFetchLimit,
    cleanupStream,
    hasSession,
    loadChats,
    remoteRuntimeClient,
    resolveAgentTarget,
    setActiveSessions,
  ]);
  useEffect(() => {
    if (showNavDrawer && hasSession) {
      void connectToActiveSessionsStream();
    }
    return cleanupStream;
  }, [cleanupStream, connectToActiveSessionsStream, hasSession, showNavDrawer]);
}
