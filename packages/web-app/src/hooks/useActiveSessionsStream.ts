/**
 * useActiveSessionsStream - SSE hook for active session status
 *
 * Subscribes to the desktop app's active sessions stream via the
 * Cloudflare proxy to track which sessions are currently running.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { API_BASE_URL } from '../config';

export interface ActiveSession {
  streamId: string;
  agentId: string;
  sessionId?: string;
  startTime: number;
  status?: 'active' | 'stopped' | 'ended';
  lastActivity: number;
  agentName?: string;
  title?: string;
  provider?: string;
  messageStreamActive?: boolean;
  /** Whether the session is waiting for user approval (tool or permission) */
  hasPendingApproval?: boolean;
  /** Whether the session has encountered errors */
  hasErrors?: boolean;
}

export type SSEConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

const MIN_RETRY_DELAY_MS = 10000;
const MAX_RETRY_DELAY_MS = 30000;

interface UseActiveSessionsStreamOptions {
  agentId: string;
  enabled?: boolean;
}

interface UseActiveSessionsStreamResult {
  sessions: Map<string, ActiveSession>;
  connectionState: SSEConnectionState;
  isConnected: boolean;
}

export function useActiveSessionsStream(
  options: UseActiveSessionsStreamOptions
): UseActiveSessionsStreamResult {
  const { agentId, enabled = true } = options;
  const [sessions, setSessions] = useState<Map<string, ActiveSession>>(new Map());
  const [connectionState, setConnectionState] = useState<SSEConnectionState>('disconnected');
  const abortControllerRef = useRef<AbortController | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const retryAttemptRef = useRef(0);
  const isConnectingRef = useRef(false);

  const resetRetryState = useCallback(() => {
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    retryAttemptRef.current = 0;
  }, []);

  const scheduleReconnect = useCallback((connect: () => void) => {
    if (retryTimerRef.current !== null) {
      return;
    }

    const delay = Math.min(
      MAX_RETRY_DELAY_MS,
      MIN_RETRY_DELAY_MS * Math.pow(2, retryAttemptRef.current)
    );
    retryAttemptRef.current = Math.min(retryAttemptRef.current + 1, 6);
    setConnectionState('reconnecting');

    console.warn(`[ActiveSessionsStream] Retrying connection in ${delay}ms`);

    retryTimerRef.current = window.setTimeout(() => {
      retryTimerRef.current = null;
      connect();
    }, delay);
  }, []);

  const connect = useCallback(async () => {
    if (isConnectingRef.current || !enabled || !agentId) {
      return;
    }

    isConnectingRef.current = true;
    setConnectionState(retryAttemptRef.current > 0 ? 'reconnecting' : 'connecting');

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const url = `${API_BASE_URL}/chats/active/stream`;
      const response = await fetch(url, {
        signal: controller.signal,
        credentials: 'include',
        headers: {
          Accept: 'text/event-stream',
          'x-aglit-agent-id': agentId,
        },
      });

      if (!response.ok || !response.body) {
        throw new Error(`Failed to connect to active sessions stream: ${response.status}`);
      }

      console.log('[ActiveSessionsStream] Connected via HTTP SSE');
      isConnectingRef.current = false;
      setConnectionState('connected');
      resetRetryState();

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          console.log('[ActiveSessionsStream] Stream ended');
          scheduleReconnect(() => connect());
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

          const payload = trimmed.slice(6);
          if (!payload) {
            continue;
          }

          try {
            const event = JSON.parse(payload);
            if (event.type === 'sessions' && Array.isArray(event.sessions)) {
              const newSessions = new Map<string, ActiveSession>();
              for (const snapshot of event.sessions) {
                const sessionId = snapshot.sessionId ?? snapshot.streamId;
                const normalizedStatus =
                  (snapshot.status as string) === 'completed' ? 'ended' : snapshot.status;

                // Skip ended/stopped sessions
                if (normalizedStatus === 'ended' || normalizedStatus === 'stopped') {
                  continue;
                }

                newSessions.set(sessionId, {
                  streamId: snapshot.streamId,
                  agentId: snapshot.agentId,
                  sessionId: snapshot.sessionId,
                  startTime: snapshot.startTime,
                  status: normalizedStatus ?? 'active',
                  lastActivity: snapshot.lastActivity ?? Date.now(),
                  agentName: snapshot.agentName,
                  title: snapshot.title,
                  provider: snapshot.provider,
                  messageStreamActive: false,
                  hasPendingApproval: snapshot.hasPendingApproval ?? false,
                  hasErrors: snapshot.hasErrors ?? false,
                });
              }
              setSessions(newSessions);
            }
          } catch (error) {
            console.warn('[ActiveSessionsStream] Failed to parse SSE event:', error);
          }
        }
      }
    } catch (error) {
      if (controller.signal.aborted) {
        console.log('[ActiveSessionsStream] Connection aborted');
      } else {
        console.error('[ActiveSessionsStream] Stream error:', error);
      }
      isConnectingRef.current = false;
      scheduleReconnect(() => connect());
    }
  }, [agentId, enabled, resetRetryState, scheduleReconnect]);

  const disconnect = useCallback(() => {
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    retryAttemptRef.current = 0;

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }

    isConnectingRef.current = false;
    setConnectionState('disconnected');
  }, []);

  useEffect(() => {
    if (enabled && agentId) {
      connect();
    }

    return () => {
      disconnect();
    };
  }, [enabled, agentId, connect, disconnect]);

  return {
    sessions,
    connectionState,
    isConnected: connectionState === 'connected',
  };
}
