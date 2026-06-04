import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { RuntimeApiEndpoint } from '@aglit-ai/types';

import {
  getApiUrl,
  getRemoteDeviceId,
  getRemoteWorkspaceIdFromLocation,
  getPublicChatAuthSessionId,
  getPublicRuntimeApiKey,
  getPublicChatSessionOwnerToken,
  getRemoteSessionClientId,
  getRemoteSessionToken,
  getRemoteUserAuthHeaders,
  isRemoteChatPagePath,
  isRemoteUserChat,
} from '../../../config/api';
import { runtimeAPI, type RuntimeEncryptedPayloadEnvelope } from '../../../api/runtime-api';
import { buildRemoteWorkspaceAuthQuery } from '../../../utils/remoteWorkspaceAuthParams';
import { ENABLE_SESSION_DEBUG_LOGS } from '../../../utils/debugFlags';
import { appendTerminalChunk, capTerminalContentForVariant } from './terminalContentLimits';

/** Internal status for SSE connection state */
type InternalStreamStatus = 'connecting' | 'live' | 'replay' | 'ended' | 'error';

/** External status for API compatibility */
type TerminalStreamStatus = 'running' | 'ended' | 'error';

interface UseTerminalStreamParams {
  sessionId: string;
  streamId: string;
  terminalSessionId?: string | null;
  metadata?: Record<string, unknown> | null;
  enabled?: boolean;
  agentId?: string | null;
  hideUserActionsFromAgent?: boolean;
}

interface UseTerminalStreamResult {
  content: string;
  status: TerminalStreamStatus;
  lastChunk: string | null;
  lastChunkRevision: number;
  sendInput: (data: string) => void;
  resize: (dimensions: { cols: number; rows: number }) => void;
}

const INITIAL_RECONNECT_DELAY_MS = 500;
const MAX_RECONNECT_DELAY_MS = 5000;
const TERMINAL_CONTENT_VARIANT = 'full' as const;
const REMOTE_TERMINAL_DEBUG_KEY = '__AGLIT_REMOTE_TERMINAL_DEBUG__';
const TERMINAL_INPUT_BATCH_DELAY_MS = 12;
const TERMINAL_INPUT_MAX_BATCH_LENGTH = 4096;
const shouldFlushTerminalInputImmediately = (data: string): boolean =>
  Array.from(data).some(char => {
    const code = char.charCodeAt(0);
    return code < 32 || code === 127;
  });

const getNow = (): number => {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
};

const summarizeTerminalInputForDebug = (data: string): Record<string, unknown> => ({
  inputLength: data.length,
  printableLength: Array.from(data).filter(char => char >= ' ' && char !== '\u007f').length,
  hasReturn: data.includes('\r') || data.includes('\n'),
  hasControl: Array.from(data).some(char => char < ' ' || char === '\u007f'),
});

const updateRemoteTerminalDebug = (patch: Record<string, unknown>): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const current = ((window as any)[REMOTE_TERMINAL_DEBUG_KEY] ?? {}) as Record<string, unknown>;
  const next = {
    ...current,
    ...patch,
    updatedAt: Date.now(),
  };
  (window as any)[REMOTE_TERMINAL_DEBUG_KEY] = next;
  try {
    (window as any).ReactNativeWebView?.postMessage?.(
      JSON.stringify({
        type: 'remoteTerminalDebug',
        remoteTerminalDebug: next,
      })
    );
  } catch {
    // Best-effort mobile diagnostics only.
  }
};

const logRemoteTerminalDebug = (message: string, patch: Record<string, unknown> = {}): void => {
  const payload = {
    ...patch,
    timestampMs: getNow(),
  };
  console.info(`[useTerminalStream] ${message}`, payload);
  updateRemoteTerminalDebug({
    lastStreamEvent: message,
    ...patch,
  });
};

const getGlobalAgentId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const metaElement =
    typeof document !== 'undefined'
      ? document.querySelector<HTMLMetaElement>('meta[name="aglit-remote-agent-id"]')
      : null;
  const metaContent = metaElement?.getAttribute('content') ?? null;
  if (metaContent && metaContent.trim().length > 0) {
    return metaContent.trim();
  }
  return null;
};

const isPublicRemoteTerminalSurface = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const pathname = window.location?.pathname ?? '';
  return isRemoteChatPagePath(pathname);
};

const buildRemoteTerminalQuery = (
  sessionId: string,
  agentId: string | null
): {
  sessionId?: string;
  agentId?: string;
  workspaceId?: string;
  deviceId?: string;
} => {
  const query: {
    sessionId?: string;
    agentId?: string;
    workspaceId?: string;
    deviceId?: string;
  } = {};
  const workspaceId = getRemoteWorkspaceIdFromLocation();
  const deviceId = getRemoteDeviceId();
  if (!isPublicRemoteTerminalSurface() && !workspaceId && !deviceId) {
    return query;
  }

  Object.assign(
    query,
    buildRemoteWorkspaceAuthQuery({
      workspaceId,
      deviceId,
    })
  );

  const normalizedSessionId = sessionId.trim();
  if (normalizedSessionId) {
    query.sessionId = normalizedSessionId;
  }
  const normalizedAgentId = agentId?.trim();
  if (normalizedAgentId) {
    query.agentId = normalizedAgentId;
  }

  return query;
};

export const resolveTerminalSessionIdentifier = ({
  sessionId,
  streamId,
  explicitTerminalSessionId,
  metadata,
}: {
  sessionId: string;
  streamId: string;
  explicitTerminalSessionId?: string | null;
  metadata?: Record<string, unknown> | null;
}): string | null => {
  if (
    typeof explicitTerminalSessionId === 'string' &&
    explicitTerminalSessionId.trim().length > 0
  ) {
    return explicitTerminalSessionId.trim();
  }

  if (metadata) {
    const metadataTerminalId = metadata.terminalSessionId ?? metadata.windowId ?? metadata.windowId;

    if (typeof metadataTerminalId === 'string' && metadataTerminalId.trim().length > 0) {
      return metadataTerminalId.trim();
    }
  }

  if (typeof streamId === 'string' && streamId.includes(':')) {
    const segments = streamId.split(':');
    const suffix = segments[segments.length - 1];
    if (suffix && suffix.startsWith('terminal_')) {
      const derived = suffix.slice('terminal_'.length);
      if (derived.trim().length > 0) {
        return derived.trim();
      }
    }
  }

  return sessionId && sessionId.trim().length > 0 ? sessionId.trim() : null;
};

const extractAgentId = (metadata: Record<string, unknown> | null | undefined): string | null => {
  let candidate: string | undefined;

  if (metadata && typeof metadata === 'object') {
    const direct = metadata.agentId ?? metadata['agent_id'];
    if (typeof direct === 'string' && direct.trim().length > 0) {
      candidate = direct.trim();
    }
  }

  if (!candidate) {
    candidate = getGlobalAgentId() ?? undefined;
  }

  return candidate ?? null;
};

/**
 * Simplified terminal stream hook that connects directly to PTY via SSE.
 *
 * Single source of truth:
 * - If PTY is alive: streams live output
 * - If PTY is dead: replays persisted history
 *
 * No store accumulation, no deduplication heuristics, no race conditions.
 */
export function useTerminalStream({
  sessionId,
  streamId,
  terminalSessionId,
  metadata,
  enabled = true,
  agentId,
  hideUserActionsFromAgent = false,
}: UseTerminalStreamParams): UseTerminalStreamResult {
  // Resolve terminal ID from various sources
  const metadataRecord = useMemo(() => {
    if (metadata && typeof metadata === 'object') {
      return metadata;
    }
    return null;
  }, [metadata]);

  const resolvedTerminalSessionId = useMemo(
    () =>
      resolveTerminalSessionIdentifier({
        sessionId,
        streamId,
        explicitTerminalSessionId: terminalSessionId,
        metadata: metadataRecord,
      }),
    [sessionId, streamId, terminalSessionId, metadataRecord]
  );

  const globalAgentId = useMemo(() => getGlobalAgentId(), []);
  const resolvedAgentId = useMemo(
    () => extractAgentId(metadataRecord) ?? agentId ?? globalAgentId ?? null,
    [metadataRecord, agentId, globalAgentId]
  );

  // State - initialized empty, SSE stream is the only source of truth
  const [content, setContent] = useState<string>('');
  const [status, setStatus] = useState<InternalStreamStatus>('connecting');
  const [lastChunk, setLastChunk] = useState<string | null>(null);
  const [lastChunkRevision, setLastChunkRevision] = useState(0);
  const [remoteScopeRevision, setRemoteScopeRevision] = useState(0);

  // Refs for SSE connection management
  const abortControllerRef = useRef<AbortController | null>(null);
  const contentRef = useRef<string>('');
  const isFirstMessageRef = useRef<boolean>(true);
  const firstVisibleContentLoggedRef = useRef(false);
  const streamConnectStartedAtRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingInputBufferRef = useRef('');
  const pendingInputFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputSendInFlightRef = useRef(false);
  const inputSendSequenceRef = useRef(0);
  const inputDispatchSequenceRef = useRef(0);
  const isRemoteTerminalSurface = metadataRecord?.surface === 'remote-device-terminal';

  useEffect(() => {
    if (typeof window === 'undefined' || !isRemoteTerminalSurface) {
      return undefined;
    }
    const handleScopeMaybeChanged = () => {
      setRemoteScopeRevision(revision => revision + 1);
    };
    window.addEventListener('aglitMobileBridgeRuntimeUpdated', handleScopeMaybeChanged);
    window.addEventListener('popstate', handleScopeMaybeChanged);
    window.addEventListener('focus', handleScopeMaybeChanged);
    return () => {
      window.removeEventListener('aglitMobileBridgeRuntimeUpdated', handleScopeMaybeChanged);
      window.removeEventListener('popstate', handleScopeMaybeChanged);
      window.removeEventListener('focus', handleScopeMaybeChanged);
    };
  }, [isRemoteTerminalSurface]);

  // Connect to terminal SSE stream
  useEffect(() => {
    if (!enabled || !resolvedTerminalSessionId) {
      return;
    }

    firstVisibleContentLoggedRef.current = false;
    streamConnectStartedAtRef.current = null;
    let cancelled = false;
    let receivedTerminalEnd = false;

    const clearReconnectTimer = () => {
      if (reconnectTimerRef.current !== null) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    };

    const scheduleReconnect = () => {
      if (cancelled || receivedTerminalEnd) {
        return;
      }
      const attempt = reconnectAttemptRef.current;
      const delay = Math.min(
        MAX_RECONNECT_DELAY_MS,
        INITIAL_RECONNECT_DELAY_MS * Math.pow(2, attempt)
      );
      reconnectAttemptRef.current = attempt + 1;
      clearReconnectTimer();
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        if (!cancelled && !receivedTerminalEnd) {
          startConnection();
        }
      }, delay);
    };

    const startConnection = () => {
      if (cancelled) {
        return;
      }

      // Reset state for fresh connection
      isFirstMessageRef.current = true;
      setStatus('connecting');
      streamConnectStartedAtRef.current = getNow();
      if (isRemoteTerminalSurface) {
        logRemoteTerminalDebug('sse-connect:start', {
          terminalSessionId: resolvedTerminalSessionId,
          sessionId,
          agentId: resolvedAgentId,
        });
      }

      // Build SSE URL
      const baseUrl = getApiUrl(
        `/terminal/sessions/${encodeURIComponent(resolvedTerminalSessionId)}/stream`
      );
      const query = new URLSearchParams();
      const remoteTerminalQuery = buildRemoteTerminalQuery(sessionId, resolvedAgentId);
      for (const [key, value] of Object.entries(remoteTerminalQuery)) {
        query.set(key, value);
      }
      if (sessionId && !query.has('sessionId')) {
        query.set('sessionId', sessionId);
      }
      if (resolvedAgentId && !query.has('agentId')) {
        query.set('agentId', resolvedAgentId);
      }
      const separator = baseUrl.includes('?') ? '&' : '?';
      const url = query.size > 0 ? `${baseUrl}${separator}${query.toString()}` : baseUrl;

      if (ENABLE_SESSION_DEBUG_LOGS) {
        console.log('[useTerminalStream] Connecting to SSE:', url);
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;

      const connect = async () => {
        try {
          const headers: Record<string, string> = {
            Accept: 'text/event-stream',
            ...getRemoteUserAuthHeaders(),
          };
          if (isPublicRemoteTerminalSurface()) {
            const publicRuntimeApiKey = getPublicRuntimeApiKey();
            if (publicRuntimeApiKey && !getPublicChatAuthSessionId() && !headers['x-api-key']) {
              headers['x-api-key'] = publicRuntimeApiKey;
            }
            const ownerToken = getPublicChatSessionOwnerToken(sessionId);
            if (ownerToken && !headers['x-aglit-session-owner']) {
              headers['x-aglit-session-owner'] = ownerToken;
            }
          }
          const remoteSessionToken = getRemoteSessionToken();
          if (remoteSessionToken) {
            headers['X-Aglit-Remote-Session'] = remoteSessionToken;
          }
          const shouldSign = isRemoteUserChat();
          const clientInstanceId = getRemoteSessionClientId();
          if (clientInstanceId) {
            headers['X-Aglit-Client-Instance'] = clientInstanceId;
          }
          let requestBody: unknown = {};
          if (shouldSign) {
            try {
              requestBody = await runtimeAPI.encryptSecurityPayload({});
              const signingHeaders = await runtimeAPI.getSecuritySigningHeaders(requestBody);
              if (signingHeaders) {
                headers['x-aglit-request-nonce'] = signingHeaders['x-aglit-request-nonce'];
                headers['x-aglit-request-signature'] = signingHeaders['x-aglit-request-signature'];
              }
              headers['X-Aglit-Encrypted'] = '1';
            } catch (signingError) {
              console.warn(
                '[useTerminalStream] Failed to prepare signed SSE request:',
                signingError
              );
              if (typeof window !== 'undefined') {
                window.dispatchEvent(
                  new CustomEvent('remoteSessionAuthRequired', {
                    detail: { source: 'terminal-stream', reason: 'request_encryption_failed' },
                  })
                );
              }
              throw signingError instanceof Error
                ? signingError
                : new Error('Failed to prepare terminal stream request');
            }
          }
          headers['Content-Type'] = 'application/json';

          const remoteSessionAesKeyBase64 = shouldSign
            ? await runtimeAPI.tryGetSecurityDerivedAesKeyBase64()
            : null;

          const response = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(requestBody),
            credentials: 'include',
            signal: controller.signal,
          });

          if (!response.ok || !response.body) {
            if (response.status === 404) {
              receivedTerminalEnd = true;
              setStatus('ended');
            }
            throw new Error(`SSE connection failed (${response.status})`);
          }

          reconnectAttemptRef.current = 0;

          const encryptedStream = response.headers.get('x-aglit-encrypted') === '1';
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          const processSegment = async (segment: string) => {
            const dataLines = segment
              .split('\n')
              .filter(line => line.startsWith('data:'))
              .map(line => line.slice(5).trimStart());
            if (dataLines.length === 0) {
              return;
            }
            const raw = dataLines.join('\n');
            if (!raw) {
              return;
            }

            try {
              let parsed: any = JSON.parse(raw);
              if (encryptedStream) {
                if (!runtimeAPI.isSecurityEncryptedEnvelope(parsed)) {
                  console.warn('[useTerminalStream] Expected encrypted SSE payload');
                  return;
                }
                try {
                  parsed = await runtimeAPI.decryptSecurityPayloadWithAesKeyBase64(
                    parsed as RuntimeEncryptedPayloadEnvelope,
                    remoteSessionAesKeyBase64
                  );
                } catch (decryptError) {
                  console.warn(
                    '[useTerminalStream] Decryption failed, triggering re-auth:',
                    decryptError
                  );
                  if (typeof window !== 'undefined') {
                    window.dispatchEvent(
                      new CustomEvent('remoteSessionAuthRequired', {
                        detail: { source: 'terminal-stream', reason: 'no_encryption_key' },
                      })
                    );
                  }
                  controller.abort();
                  return;
                }
              } else if (runtimeAPI.isSecurityEncryptedEnvelope(parsed)) {
                try {
                  parsed = await runtimeAPI.decryptSecurityPayloadWithAesKeyBase64(
                    parsed as RuntimeEncryptedPayloadEnvelope,
                    remoteSessionAesKeyBase64
                  );
                } catch (decryptError) {
                  console.warn(
                    '[useTerminalStream] Decryption failed, triggering re-auth:',
                    decryptError
                  );
                  if (typeof window !== 'undefined') {
                    window.dispatchEvent(
                      new CustomEvent('remoteSessionAuthRequired', {
                        detail: { source: 'terminal-stream', reason: 'no_encryption_key' },
                      })
                    );
                  }
                  controller.abort();
                  return;
                }
              }

              if (!parsed || typeof parsed !== 'object') {
                console.warn('[useTerminalStream] Ignoring non-object SSE payload');
                return;
              }

              if (parsed.type === 'status') {
                setStatus(parsed.status === 'live' ? 'live' : 'replay');
                if (isRemoteTerminalSurface) {
                  logRemoteTerminalDebug('sse-status', {
                    terminalSessionId: resolvedTerminalSessionId,
                    status: parsed.status,
                    sinceConnectMs:
                      streamConnectStartedAtRef.current === null
                        ? null
                        : getNow() - streamConnectStartedAtRef.current,
                  });
                }
                return;
              }

              if (parsed.type === 'user_input' && hideUserActionsFromAgent) {
                return;
              }

              if (parsed.type === 'ended' || parsed.ended === true) {
                receivedTerminalEnd = true;
                setStatus('ended');
                if (ENABLE_SESSION_DEBUG_LOGS) {
                  console.log('[useTerminalStream] Stream ended:', parsed.reason);
                }
                return;
              }

              if (parsed.status === 'error') {
                console.error('[useTerminalStream] Stream reported error:', parsed.error);
                setStatus('error');
                return;
              }

              const isReplay = parsed.replay === true;
              if (isReplay) {
                const replayContent = capTerminalContentForVariant(
                  typeof parsed.data === 'string' ? parsed.data : '',
                  TERMINAL_CONTENT_VARIANT
                );
                setContent(replayContent);
                contentRef.current = replayContent;
                setLastChunk(null);
                setLastChunkRevision(prev => prev + 1);
                // Mark as no longer first message so subsequent output events APPEND to replay
                // rather than replacing it. This prevents a race condition where the first
                // live output chunk would overwrite the entire backlog.
                isFirstMessageRef.current = false;
                if (
                  isRemoteTerminalSurface &&
                  !firstVisibleContentLoggedRef.current &&
                  replayContent.trim().length > 0
                ) {
                  firstVisibleContentLoggedRef.current = true;
                  logRemoteTerminalDebug('first-visible-content', {
                    source: 'replay',
                    terminalSessionId: resolvedTerminalSessionId,
                    sinceConnectMs:
                      streamConnectStartedAtRef.current === null
                        ? null
                        : getNow() - streamConnectStartedAtRef.current,
                    contentLength: replayContent.length,
                  });
                }
                return;
              }

              if (parsed.type === 'output') {
                const chunk = parsed.content ?? parsed.data ?? '';
                if (chunk.length > 0) {
                  if (isFirstMessageRef.current) {
                    contentRef.current = capTerminalContentForVariant(
                      chunk,
                      TERMINAL_CONTENT_VARIANT
                    );
                    setContent(contentRef.current);
                    isFirstMessageRef.current = false;
                  } else {
                    contentRef.current = appendTerminalChunk(
                      contentRef.current,
                      chunk,
                      TERMINAL_CONTENT_VARIANT
                    );
                    setContent(contentRef.current);
                  }
                  setLastChunk(chunk);
                  setLastChunkRevision(prev => prev + 1);
                  setStatus('live');
                  if (isRemoteTerminalSurface && !firstVisibleContentLoggedRef.current) {
                    firstVisibleContentLoggedRef.current = true;
                    logRemoteTerminalDebug('first-visible-content', {
                      source: 'output',
                      terminalSessionId: resolvedTerminalSessionId,
                      sinceConnectMs:
                        streamConnectStartedAtRef.current === null
                          ? null
                          : getNow() - streamConnectStartedAtRef.current,
                      chunkLength: chunk.length,
                    });
                  }
                }
              }
            } catch (error) {
              console.warn('[useTerminalStream] Failed to parse SSE message:', error);
            }
          };

          while (true) {
            const { done, value } = await reader.read();
            if (done) {
              break;
            }
            buffer += decoder.decode(value, { stream: true });
            const segments = buffer.split(/\r?\n\r?\n/);
            buffer = segments.pop() || '';
            for (const segment of segments) {
              if (!segment.trim()) {
                continue;
              }
              await processSegment(segment);
            }
          }

          if (buffer.trim().length > 0) {
            await processSegment(buffer);
          }
        } catch (error) {
          if ((error as any)?.name !== 'AbortError') {
            console.warn('[useTerminalStream] SSE error:', error);
            setStatus('error');
          }
        } finally {
          if (abortControllerRef.current === controller) {
            abortControllerRef.current = null;
          }

          if (!cancelled && !receivedTerminalEnd) {
            scheduleReconnect();
          }
        }
      };

      void connect();
    };

    startConnection();

    return () => {
      cancelled = true;
      receivedTerminalEnd = true;
      clearReconnectTimer();
      const controller = abortControllerRef.current;
      if (controller) {
        controller.abort();
        abortControllerRef.current = null;
      }
    };
  }, [
    enabled,
    resolvedTerminalSessionId,
    sessionId,
    resolvedAgentId,
    hideUserActionsFromAgent,
    remoteScopeRevision,
  ]);

  // Update content ref when content changes
  useEffect(() => {
    contentRef.current = capTerminalContentForVariant(content, TERMINAL_CONTENT_VARIANT);
  }, [content]);

  // Note: User input logging to chat history was previously done via /chats/{sessionId}/user-message
  // but this endpoint has been removed. Terminal user input is now tracked via the terminal session
  // tool execution metadata only.

  const clearPendingInputFlushTimer = useCallback(() => {
    if (pendingInputFlushTimerRef.current !== null) {
      clearTimeout(pendingInputFlushTimerRef.current);
      pendingInputFlushTimerRef.current = null;
    }
  }, []);

  const flushPendingTerminalInput = useCallback(() => {
    clearPendingInputFlushTimer();
    if (inputSendInFlightRef.current || !resolvedTerminalSessionId) {
      return;
    }

    const input = pendingInputBufferRef.current;
    if (!input) {
      return;
    }

    pendingInputBufferRef.current = '';
    inputSendInFlightRef.current = true;
    const dispatchSequence = inputDispatchSequenceRef.current + 1;
    inputDispatchSequenceRef.current = dispatchSequence;
    const attempt = {
      hasData: true,
      ...summarizeTerminalInputForDebug(input),
      sequence: dispatchSequence,
      terminalSessionId: resolvedTerminalSessionId,
      sessionId: sessionId?.trim() || null,
      at: Date.now(),
      batched: true,
    };

    if (isRemoteTerminalSurface) {
      updateRemoteTerminalDebug({
        lastInputDispatching: attempt,
        pendingInputBufferLength: pendingInputBufferRef.current.length,
      });
    }

    void runtimeAPI
      .requestEndpoint(RuntimeApiEndpoint.SEND_TERMINAL_INPUT_PUBLIC, {
        input: {
          windowId: resolvedTerminalSessionId,
          input,
          ...buildRemoteTerminalQuery(sessionId, resolvedAgentId),
        },
      })
      .then(() => {
        if (isRemoteTerminalSurface) {
          updateRemoteTerminalDebug({
            lastInputSent: attempt,
            pendingInputBufferLength: pendingInputBufferRef.current.length,
          });
        }
      })
      .catch((error: unknown) => {
        if (isRemoteTerminalSurface) {
          updateRemoteTerminalDebug({
            lastInputError: {
              ...attempt,
              message: error instanceof Error ? error.message : String(error),
            },
          });
        }
        console.warn('[TerminalStream] Failed to send terminal input:', error);
      })
      .finally(() => {
        inputSendInFlightRef.current = false;
        if (pendingInputBufferRef.current.length > 0) {
          pendingInputFlushTimerRef.current = setTimeout(() => {
            flushPendingTerminalInput();
          }, 0);
        }
      });
  }, [
    clearPendingInputFlushTimer,
    isRemoteTerminalSurface,
    resolvedTerminalSessionId,
    sessionId,
    resolvedAgentId,
    remoteScopeRevision,
  ]);

  useEffect(
    () => () => {
      clearPendingInputFlushTimer();
      pendingInputBufferRef.current = '';
    },
    [clearPendingInputFlushTimer]
  );

  const sendInput = useCallback(
    (data: string) => {
      const sequence = inputSendSequenceRef.current + 1;
      inputSendSequenceRef.current = sequence;
      const attempt = {
        hasData: Boolean(data),
        ...summarizeTerminalInputForDebug(data),
        sequence,
        terminalSessionId: resolvedTerminalSessionId,
        sessionId: sessionId?.trim() || null,
        at: Date.now(),
      };
      if (isRemoteTerminalSurface) {
        updateRemoteTerminalDebug({
          lastInputAttempt: attempt,
        });
      }
      if (!data || !resolvedTerminalSessionId) {
        if (isRemoteTerminalSurface) {
          updateRemoteTerminalDebug({
            lastInputDropped: {
              ...attempt,
              reason: !data ? 'empty_input' : 'missing_terminal_session_id',
            },
          });
        }
        return;
      }

      pendingInputBufferRef.current += data;
      const pendingInputBufferLength = pendingInputBufferRef.current.length;
      if (isRemoteTerminalSurface) {
        updateRemoteTerminalDebug({
          lastInputQueued: {
            ...attempt,
            pendingInputBufferLength,
            inputInFlight: inputSendInFlightRef.current,
          },
          pendingInputBufferLength,
        });
      }

      if (inputSendInFlightRef.current) {
        return;
      }

      const shouldFlushImmediately =
        shouldFlushTerminalInputImmediately(data) ||
        pendingInputBufferLength >= TERMINAL_INPUT_MAX_BATCH_LENGTH;
      if (shouldFlushImmediately) {
        flushPendingTerminalInput();
        return;
      }

      if (pendingInputFlushTimerRef.current === null) {
        pendingInputFlushTimerRef.current = setTimeout(() => {
          flushPendingTerminalInput();
        }, TERMINAL_INPUT_BATCH_DELAY_MS);
      }
    },
    [
      flushPendingTerminalInput,
      isRemoteTerminalSurface,
      resolvedTerminalSessionId,
      sessionId,
      remoteScopeRevision,
    ]
  );

  const resize = useCallback(
    (dimensions: { cols: number; rows: number }) => {
      if (!resolvedTerminalSessionId) {
        return;
      }

      void runtimeAPI
        .requestEndpoint(RuntimeApiEndpoint.RESIZE_TERMINAL_SESSION_PUBLIC, {
          input: {
            windowId: resolvedTerminalSessionId,
            cols: dimensions.cols,
            rows: dimensions.rows,
            ...buildRemoteTerminalQuery(sessionId, resolvedAgentId),
          },
        })
        .catch((error: unknown) => {
          console.warn('[TerminalStream] Failed to resize terminal:', error);
        });
    },
    [resolvedTerminalSessionId, sessionId, resolvedAgentId, remoteScopeRevision]
  );

  // Map new status to old status type for compatibility
  const compatStatus: 'running' | 'ended' | 'error' = useMemo(() => {
    switch (status) {
      case 'connecting':
      case 'live':
      case 'replay':
        return 'running';
      case 'ended':
        return 'ended';
      case 'error':
        return 'error';
      default:
        return 'running';
    }
  }, [status]);

  return {
    content,
    status: compatStatus,
    lastChunk,
    lastChunkRevision,
    sendInput,
    resize,
  };
}
