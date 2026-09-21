/**
 * useActiveSessionsStream - SSE hook for active session status
 *
 * Subscribes to the desktop app's active sessions stream via the
 * Cloudflare proxy to track which sessions are currently running.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { RuntimeApiEndpoint, createRuntimeApiClient } from '@aglit-ai/types';
import { webPublicApiSecurity } from '../lib/publicApiClient';
import { getSigningHeaders } from '../utils/requestSigning';
import {
  getPinnedRemoteDeviceId,
  getRemoteSessionId,
  getRemoteSessionToken,
  resolveRemoteSessionBaseUrl,
} from '../utils/remoteSessionApi';
import { parseSseJsonData, splitSseBuffer } from '../utils/sse';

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
const remoteRuntimeClient = createRuntimeApiClient({ context: 'remote' });

interface UseActiveSessionsStreamOptions {
  agentId?: string | null;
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
    if (isConnectingRef.current || !enabled) {
      return;
    }

    isConnectingRef.current = true;
    setConnectionState(retryAttemptRef.current > 0 ? 'reconnecting' : 'connecting');

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const baseUrl = resolveRemoteSessionBaseUrl(getPinnedRemoteDeviceId()).replace(/\/$/, '');
      const params = new URLSearchParams();
      if (typeof agentId === 'string' && agentId.trim().length > 0) {
        params.set('agentId', agentId.trim());
      }
      const query = params.toString();
      const url = remoteRuntimeClient.url(
        RuntimeApiEndpoint.ACTIVE_CHATS_STREAM,
        {},
        {
          baseUrl,
          query: query ? { agentId: agentId?.trim() } : undefined,
        }
      );
      const remoteSessionId = getRemoteSessionId();
      const remoteSessionToken = getRemoteSessionToken();
      if (!remoteSessionId || !remoteSessionToken) {
        isConnectingRef.current = false;
        setSessions(new Map());
        setConnectionState('disconnected');
        return;
      }
      const headers: Record<string, string> = {
        Accept: 'text/event-stream',
      };
      if (remoteSessionToken) {
        headers['X-Aglit-Remote-Session'] = remoteSessionToken;
      }
      if (remoteSessionId) {
        const signingHeaders = await getSigningHeaders({});
        if (!signingHeaders) {
          isConnectingRef.current = false;
          setConnectionState('disconnected');
          return;
        }
        headers['x-aglit-request-nonce'] = signingHeaders['x-aglit-request-nonce'];
        headers['x-aglit-request-signature'] = signingHeaders['x-aglit-request-signature'];
      }

      const response = await fetch(url, {
        signal: controller.signal,
        credentials: 'include',
        headers,
      });

      if (!response.ok || !response.body) {
        throw new Error(`Failed to connect to active sessions stream: ${response.status}`);
      }

      // NOTE: We intentionally do NOT update the server encryption public key from SSE responses.
      // The key is only set during 2FA completion to avoid race conditions.

      isConnectingRef.current = false;
      setConnectionState('connected');
      resetRetryState();

      const isEncryptedResponse = response.headers.get('x-aglit-encrypted') === '1';
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          // A deploy replaces the upstream runtime and closes this SSE connection. Keep the last
          // confirmed snapshot visible while reconnecting; clearing it makes every live turn look
          // terminated even though the draining generation still owns the provider.
          scheduleReconnect(() => connect());
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        const parsedBuffer = splitSseBuffer(buffer);
        const { segments } = parsedBuffer;
        buffer = parsedBuffer.remainder;

        for (const segment of segments) {
          try {
            let event = parseSseJsonData(segment);
            if (!event) {
              continue;
            }
            if (isEncryptedResponse && webPublicApiSecurity.isEncryptedEnvelope(event)) {
              try {
                event = await webPublicApiSecurity.decryptPayload(event);
              } catch (decryptError) {
                console.warn(
                  '[ActiveSessionsStream] Decryption failed, triggering re-auth:',
                  decryptError
                );
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(
                    new CustomEvent('remoteSessionAuthRequired', {
                      detail: { source: 'active-sessions-stream', reason: 'no_encryption_key' },
                    })
                  );
                }
                continue;
              }
            }
            if (!event || typeof event !== 'object' || Array.isArray(event)) {
              continue;
            }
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
      if (!controller.signal.aborted) {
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
    setSessions(new Map());
    setConnectionState('disconnected');
  }, []);

  useEffect(() => {
    if (enabled) {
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
