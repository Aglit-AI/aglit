import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { RuntimeApiEndpoint } from '@aglit-ai/types';

import {
  getApiUrl,
  getRemoteDeviceId,
  isRemoteChatPagePath,
} from '../../../config/api';
import { runtimeAPI, type RuntimeEncryptedPayloadEnvelope } from '../../../api/runtime-api';
import { isCustomerHostGuestView } from '../../../api/customer-host-transport';
import { isMobileNativeRuntimeView } from '../../../api/private-native-runtime';
import { buildRemoteDeviceAuthQuery } from '../../../utils/remoteWorkspaceAuthParams';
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
  employeeId?: string | null;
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

const decodeTerminalPayloadChunk = (
  value: unknown,
  encoding?: unknown,
  decoder?: TextDecoder
): string => {
  if (typeof value !== 'string' || value.length === 0) {
    return '';
  }

  if (encoding !== 'base64') {
    return value;
  }

  try {
    if (typeof window !== 'undefined' && typeof window.atob === 'function') {
      const binary = window.atob(value);
      const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
      return (decoder ?? new TextDecoder('utf-8', { fatal: false, ignoreBOM: true })).decode(bytes);
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(value, 'base64').toString('utf-8');
    }
  } catch (error) {
    console.warn('[useTerminalStream] Failed to decode base64 terminal chunk:', error);
  }

  return '';
};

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

const getGlobalEmployeeId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const metaElement =
    typeof document !== 'undefined'
      ? document.querySelector<HTMLMetaElement>('meta[name="aglit-remote-employee-id"]')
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
  employeeId: string | null,
  scope?: { deviceId?: string | null }
): {
  sessionId?: string;
  employeeId?: string;
  deviceId?: string;
} => {
  const query: {
    sessionId?: string;
    employeeId?: string;
    deviceId?: string;
  } = {};
  const deviceId = scope?.deviceId ?? getRemoteDeviceId();
  if (!isPublicRemoteTerminalSurface() && !deviceId) {
    return query;
  }

  Object.assign(
    query,
    buildRemoteDeviceAuthQuery({
      deviceId,
    })
  );

  const normalizedSessionId = sessionId.trim();
  if (normalizedSessionId) {
    query.sessionId = normalizedSessionId;
  }
  const normalizedEmployeeId = employeeId?.trim();
  if (normalizedEmployeeId) {
    query.employeeId = normalizedEmployeeId;
  }

  return query;
};

const normalizeTerminalSessionIdentifier = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? trimmed;
  if (withoutQuery.endsWith('.ansi') || withoutQuery.includes('/terminal-assets/')) {
    const encodedBasename = withoutQuery.split('/').pop() ?? '';
    let basename = encodedBasename;
    try {
      basename = decodeURIComponent(encodedBasename);
    } catch {
      // Keep the encoded basename when a legacy path contains malformed escapes.
    }
    const terminalId = basename.replace(/\.ansi$/i, '').trim();
    return terminalId || null;
  }

  return trimmed;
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
  const explicitIdentifier = normalizeTerminalSessionIdentifier(explicitTerminalSessionId);
  if (explicitIdentifier) {
    return explicitIdentifier;
  }

  if (metadata) {
    const metadataTerminalId = metadata.terminalSessionId ?? metadata.windowId;

    const metadataIdentifier = normalizeTerminalSessionIdentifier(metadataTerminalId);
    if (metadataIdentifier) {
      return metadataIdentifier;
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

  return normalizeTerminalSessionIdentifier(sessionId);
};

const extractEmployeeId = (metadata: Record<string, unknown> | null | undefined): string | null => {
  let candidate: string | undefined;

  if (metadata && typeof metadata === 'object') {
    const direct = metadata.employeeId ?? metadata['employee_id'];
    if (typeof direct === 'string' && direct.trim().length > 0) {
      candidate = direct.trim();
    }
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
  enabled: requestedEnabled = true,
  employeeId,
  hideUserActionsFromAgent = false,
}: UseTerminalStreamParams): UseTerminalStreamResult {
  // Phone commands publish canonical text frames; interactive input belongs to
  // the native Terminal window rather than the remote host's PTY endpoints.
  const nativeReplay = isMobileNativeRuntimeView();
  const enabled = requestedEnabled && !nativeReplay;
  const explicitScope = useMemo(() => {
    const candidate = metadata;
    return {
      deviceId: typeof candidate?.deviceId === 'string' ? candidate.deviceId : undefined,
    };
  }, [metadata?.deviceId, metadata?.workspaceId]);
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

  const globalEmployeeId = useMemo(() => getGlobalEmployeeId(), []);
  const resolvedEmployeeId = useMemo(
    () => extractEmployeeId(metadataRecord) ?? employeeId ?? globalEmployeeId ?? null,
    [metadataRecord, employeeId, globalEmployeeId]
  );

  // State - initialized empty, SSE stream is the only source of truth
  const [content, setContent] = useState<string>('');
  const [status, setStatus] = useState<InternalStreamStatus>('connecting');
  const [lastChunk, setLastChunk] = useState<string | null>(null);
  const [lastChunkRevision, setLastChunkRevision] = useState(0);

  // Refs for SSE connection management
  const abortControllerRef = useRef<AbortController | null>(null);
  // Only the stream advances this buffer. A delayed React effect must never
  // replace newer PTY bytes with the previous render.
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

  // Input ownership is independent of the SSE connection. An old HTTP completion
  // must never drain a replacement terminal's queue or reset its in-flight state.
  const inputOwner = useMemo(
    () => ({
      enabled,
      sessionId,
      streamId,
      terminalSessionId: resolvedTerminalSessionId,
      employeeId: resolvedEmployeeId,
      scope: explicitScope,
    }),
    [enabled, sessionId, streamId, resolvedTerminalSessionId, resolvedEmployeeId, explicitScope]
  );
  const activeInputOwnerRef = useRef<typeof inputOwner | null>(null);
  useLayoutEffect(() => {
    activeInputOwnerRef.current = inputOwner;
    return () => {
      activeInputOwnerRef.current = null;
      if (pendingInputFlushTimerRef.current !== null) {
        clearTimeout(pendingInputFlushTimerRef.current);
        pendingInputFlushTimerRef.current = null;
      }
      pendingInputBufferRef.current = '';
      inputSendInFlightRef.current = false;
    };
  }, [inputOwner]);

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
          employeeId: resolvedEmployeeId,
        });
      }

      // Build SSE URL
      const terminalStreamPath = `/terminal/sessions/${encodeURIComponent(
        resolvedTerminalSessionId
      )}/stream`;
      const baseUrl = getApiUrl(terminalStreamPath);
      const query = new URLSearchParams();
      const remoteTerminalQuery = buildRemoteTerminalQuery(
        sessionId,
        resolvedEmployeeId,
        explicitScope
      );
      for (const [key, value] of Object.entries(remoteTerminalQuery)) {
        query.set(key, value);
      }
      if (sessionId && !query.has('sessionId')) {
        query.set('sessionId', sessionId);
      }
      if (resolvedEmployeeId && !query.has('employeeId')) {
        query.set('employeeId', resolvedEmployeeId);
      }
      const queryString = query.toString();
      const separator = baseUrl.includes('?') ? '&' : '?';
      const url = queryString ? `${baseUrl}${separator}${queryString}` : baseUrl;

      if (ENABLE_SESSION_DEBUG_LOGS) {
        console.log('[useTerminalStream] Connecting to SSE:', url);
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;

      const connect = async () => {
        try {
          const pathWithQuery =
            queryString ? `${terminalStreamPath}?${queryString}` : terminalStreamPath;
          const shouldUseRuntimeRawStream = runtimeAPI.getContext() === 'remote';
          const streamBody =
            runtimeAPI.getContext() === 'desktop' && isCustomerHostGuestView() ? undefined : {};
          const response = await runtimeAPI.fetchRaw('POST', pathWithQuery, streamBody, {
            sessionId,
            headers: { Accept: 'text/event-stream' },
            signal: controller.signal,
          });

          const remoteSessionAesKeyBase64 = shouldUseRuntimeRawStream
            ? await runtimeAPI.tryGetSecurityDerivedAesKeyBase64()
            : null;

          if (!response.ok || !response.body) {
            // Retrying a denied or missing terminal makes the viewer flash.
            if (response.status === 403 || response.status === 404) {
              receivedTerminalEnd = true;
              if (!cancelled) setStatus(response.status === 403 ? 'error' : 'ended');
              return;
            }
            throw new Error(`SSE connection failed (${response.status})`);
          }

          reconnectAttemptRef.current = 0;

          const encryptedStream = response.headers.get('x-aglit-encrypted') === '1';
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          // Keep PTY bytes separate from an incomplete UTF-8 SSE frame.
          const terminalDecoder = new TextDecoder();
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

              // An old connection can finish decoding after switching terminals.
              if (cancelled || controller.signal.aborted) return;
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

              if (parsed.type === 'output' || parsed.type === 'data') {
                const chunk = decodeTerminalPayloadChunk(
                  parsed.content ?? parsed.data ?? '',
                  parsed.encoding,
                  terminalDecoder
                );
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
    resolvedEmployeeId,
    hideUserActionsFromAgent,
    explicitScope,
  ]);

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
    if (activeInputOwnerRef.current !== inputOwner || !enabled) return;
    clearPendingInputFlushTimer();
    if (inputSendInFlightRef.current || !resolvedTerminalSessionId) {
      return;
    }

    const input = pendingInputBufferRef.current;
    if (!input) {
      return;
    }

    const nativeHostScope = runtimeAPI.getContext() === 'desktop' && isCustomerHostGuestView();
    const requiresRemoteScope =
      runtimeAPI.getContext() === 'remote' || Boolean(explicitScope.deviceId);
    const explicitEmployeeId = (extractEmployeeId(metadataRecord) ?? employeeId)?.trim();
    if (
      (requiresRemoteScope || nativeHostScope) &&
      ((!nativeHostScope && !explicitScope.deviceId?.trim()) ||
        !sessionId.trim() ||
        !explicitEmployeeId)
    ) {
      pendingInputBufferRef.current = '';
      console.warn('[TerminalStream] Refusing input without explicit remote terminal scope');
      return;
    }
    const inputScope = requiresRemoteScope || nativeHostScope
      ? {
          ...buildRemoteDeviceAuthQuery(explicitScope),
          sessionId: sessionId.trim(),
          employeeId: explicitEmployeeId!,
        }
      : {};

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
          ...inputScope,
        },
      })
      .then(() => {
        if (activeInputOwnerRef.current !== inputOwner) return;
        if (isRemoteTerminalSurface) {
          updateRemoteTerminalDebug({
            lastInputSent: attempt,
            pendingInputBufferLength: pendingInputBufferRef.current.length,
          });
        }
      })
      .catch((error: unknown) => {
        if (activeInputOwnerRef.current !== inputOwner) return;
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
        if (activeInputOwnerRef.current !== inputOwner) return;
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
    resolvedEmployeeId,
    explicitScope,
    metadataRecord,
    employeeId,
    enabled,
    inputOwner,
  ]);

  const sendInput = useCallback(
    (data: string) => {
      if (activeInputOwnerRef.current !== inputOwner || !enabled) return;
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
      inputOwner,
      enabled,
    ]
  );

  const resize = useCallback(
    (dimensions: { cols: number; rows: number }) => {
      if (nativeReplay || !resolvedTerminalSessionId) {
        return;
      }

      void runtimeAPI
        .requestEndpoint(RuntimeApiEndpoint.RESIZE_TERMINAL_SESSION_PUBLIC, {
          input: {
            windowId: resolvedTerminalSessionId,
            cols: dimensions.cols,
            rows: dimensions.rows,
            ...buildRemoteTerminalQuery(sessionId, resolvedEmployeeId, explicitScope),
          },
        })
        .catch((error: unknown) => {
          console.warn('[TerminalStream] Failed to resize terminal:', error);
        });
    },
    [nativeReplay, resolvedTerminalSessionId, sessionId, resolvedEmployeeId, explicitScope]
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
