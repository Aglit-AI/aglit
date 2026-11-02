import { useCallback, useEffect, useRef, useState } from 'react';

import { isRemoteUserChat } from '@/config/api';
import { typedApi } from '@/api/desktop-api';
import { runtimeAPI, type RuntimeEncryptedPayloadEnvelope } from '@/api/runtime-api';
import {
  appendTerminalChunk,
  capTerminalContentForVariant,
} from '@/components/chat/live-stream/terminalContentLimits';

const TERMINAL_CONTENT_VARIANT = 'full' as const;
const TERMINAL_INPUT_BATCH_DELAY_MS = 12;
const TERMINAL_INPUT_MAX_BATCH_LENGTH = 4096;
const shouldFlushTerminalInputImmediately = (data: string): boolean =>
  Array.from(data).some(char => {
    const code = char.charCodeAt(0);
    return code < 32 || code === 127;
  });

interface UseStandaloneTerminalStreamParams {
  windowId: string | null;
  sessionId?: string | null;
  enabled?: boolean;
}

interface UseStandaloneTerminalStreamResult {
  content: string;
  status: 'running' | 'ended' | 'error';
  lastChunk: string | null;
  lastChunkRevision: number;
  sendInput: (data: string) => void;
  resize: (dimensions: { cols: number; rows: number }) => void;
}

/**
 * Setup output follows the shared runtime transport. Desktop authentication is
 * handled by the private main-process bridge; the renderer never receives its key.
 */
export function useStandaloneTerminalStream({
  windowId,
  sessionId,
  enabled = true,
}: UseStandaloneTerminalStreamParams): UseStandaloneTerminalStreamResult {
  const [content, setContent] = useState('');
  const [status, setStatus] = useState<'running' | 'ended' | 'error'>('running');
  const [lastChunk, setLastChunk] = useState<string | null>(null);
  const [lastChunkRevision, setLastChunkRevision] = useState(0);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const textDecoderRef = useRef<TextDecoder | null>(null);
  const retryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingInputBufferRef = useRef('');
  const pendingInputFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputSendInFlightRef = useRef(false);

  const decodeChunk = useCallback((value: unknown, encoding?: string | null): string | null => {
    if (typeof value !== 'string' || value.length === 0) {
      return typeof value === 'string' ? value : null;
    }

    if (encoding !== 'base64') {
      return value;
    }

    try {
      const decoder =
        textDecoderRef.current ??
        new TextDecoder('utf-8', {
          fatal: false,
          ignoreBOM: true,
        });
      textDecoderRef.current = decoder;

      if (typeof window !== 'undefined' && typeof window.atob === 'function') {
        const binary = window.atob(value);
        const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
        return decoder.decode(bytes);
      }

      // Fallback for environments without atob (tests)
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const buffer = typeof Buffer !== 'undefined' ? Buffer.from(value, 'base64') : null;
      return buffer ? buffer.toString('utf-8') : value;
    } catch (error) {
      console.warn('[useStandaloneTerminalStream] Failed to decode terminal chunk:', error);
      return null;
    }
  }, []);

  const clearRetryTimeout = useCallback(() => {
    if (retryTimeoutRef.current) {
      clearTimeout(retryTimeoutRef.current);
      retryTimeoutRef.current = null;
    }
  }, []);

  const scheduleRetry = useCallback(() => {
    if (!enabled || !windowId) {
      return;
    }

    clearRetryTimeout();

    const cappedAttempt = Math.min(retryAttempt, 5);
    const delay = Math.min(30000, 1000 * 2 ** cappedAttempt);
    retryTimeoutRef.current = setTimeout(() => {
      setRetryAttempt(prev => prev + 1);
    }, delay);
  }, [clearRetryTimeout, enabled, retryAttempt, windowId]);

  useEffect(() => {
    return () => {
      clearRetryTimeout();
    };
  }, [clearRetryTimeout]);

  useEffect(() => {
    setRetryAttempt(0);
  }, [windowId]);

  // Connect to SSE stream
  useEffect(() => {
    if (!enabled || !windowId) {
      return;
    }

    const url = `/system/setup/terminal/${encodeURIComponent(windowId)}/stream`;
    console.log(`[useStandaloneTerminalStream] Connecting to ${url}`);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    const connect = async () => {
      try {
        const shouldSign = isRemoteUserChat();
        const remoteSessionAesKeyBase64 = shouldSign
          ? await runtimeAPI.tryGetSecurityDerivedAesKeyBase64()
          : null;

        const response = await runtimeAPI.fetchRaw('GET', url, undefined, {
          headers: { Accept: 'text/event-stream' },
          signal: controller.signal,
          ...(sessionId ? { sessionId } : {}),
        });

        if (!response.ok || !response.body) {
          throw new Error(`SSE connection failed (${response.status})`);
        }

        console.log(`[useStandaloneTerminalStream] Connected to terminal ${windowId}`);
        setStatus('running');
        if (retryAttempt !== 0) {
          setRetryAttempt(0);
        }
        clearRetryTimeout();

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
            let message: any = JSON.parse(raw);
            if (encryptedStream) {
              if (!runtimeAPI.isSecurityEncryptedEnvelope(message)) {
                console.warn('[useStandaloneTerminalStream] Expected encrypted payload');
                return;
              }
              try {
                message = await runtimeAPI.decryptSecurityPayloadWithAesKeyBase64(
                  message as RuntimeEncryptedPayloadEnvelope,
                  remoteSessionAesKeyBase64
                );
              } catch (decryptError) {
                console.warn(
                  '[useStandaloneTerminalStream] Decryption failed, triggering re-auth:',
                  decryptError
                );
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(
                    new CustomEvent('remoteSessionAuthRequired', {
                      detail: { source: 'standalone-terminal-stream', reason: 'no_encryption_key' },
                    })
                  );
                }
                return;
              }
            } else if (runtimeAPI.isSecurityEncryptedEnvelope(message)) {
              try {
                message = await runtimeAPI.decryptSecurityPayloadWithAesKeyBase64(
                  message as RuntimeEncryptedPayloadEnvelope,
                  remoteSessionAesKeyBase64
                );
              } catch (decryptError) {
                console.warn(
                  '[useStandaloneTerminalStream] Decryption failed, triggering re-auth:',
                  decryptError
                );
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(
                    new CustomEvent('remoteSessionAuthRequired', {
                      detail: { source: 'standalone-terminal-stream', reason: 'no_encryption_key' },
                    })
                  );
                }
                return;
              }
            }

            if (message.type === 'connected') {
              console.log(`[useStandaloneTerminalStream] Terminal connected: ${message.windowId}`);
            } else if (message.type === 'data') {
              const chunk = decodeChunk(message.data, message.encoding);
              if (chunk && typeof chunk === 'string') {
                setLastChunk(chunk);
                setLastChunkRevision(prev => prev + 1);
                setContent(prev => appendTerminalChunk(prev, chunk, TERMINAL_CONTENT_VARIANT));
              }
            } else if (message.type === 'ended') {
              setStatus('ended');
            }
          } catch (error) {
            console.error('[useStandaloneTerminalStream] Failed to parse SSE message:', error);
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const segments = buffer.split('\n\n');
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
          console.error('[useStandaloneTerminalStream] SSE error:', error);
          setStatus('error');
          scheduleRetry();
        }
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    };

    void connect();

    return () => {
      console.log(`[useStandaloneTerminalStream] Disconnecting from terminal ${windowId}`);
      clearRetryTimeout();
      controller.abort();
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    };
  }, [windowId, sessionId, enabled, decodeChunk, clearRetryTimeout, scheduleRetry, retryAttempt]);

  const clearPendingInputFlushTimer = useCallback(() => {
    if (pendingInputFlushTimerRef.current !== null) {
      clearTimeout(pendingInputFlushTimerRef.current);
      pendingInputFlushTimerRef.current = null;
    }
  }, []);

  const flushPendingTerminalInput = useCallback(() => {
    clearPendingInputFlushTimer();
    if (inputSendInFlightRef.current || !windowId) {
      return;
    }

    const data = pendingInputBufferRef.current;
    if (!data) {
      return;
    }

    pendingInputBufferRef.current = '';
    inputSendInFlightRef.current = true;
    void typedApi
      .post('/system/setup/terminal/{windowId}/input', { data }, { params: { windowId } })
      .catch((error: unknown) => {
        console.error('[useStandaloneTerminalStream] Failed to send input:', error);
      })
      .finally(() => {
        inputSendInFlightRef.current = false;
        if (pendingInputBufferRef.current.length > 0) {
          pendingInputFlushTimerRef.current = setTimeout(() => {
            flushPendingTerminalInput();
          }, 0);
        }
      });
  }, [clearPendingInputFlushTimer, windowId]);

  useEffect(
    () => () => {
      clearPendingInputFlushTimer();
      pendingInputBufferRef.current = '';
    },
    [clearPendingInputFlushTimer]
  );

  const sendInput = useCallback(
    (data: string) => {
      if (!data || !windowId) {
        return;
      }

      pendingInputBufferRef.current += data;
      if (inputSendInFlightRef.current) {
        return;
      }

      const shouldFlushImmediately =
        shouldFlushTerminalInputImmediately(data) ||
        pendingInputBufferRef.current.length >= TERMINAL_INPUT_MAX_BATCH_LENGTH;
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
    [flushPendingTerminalInput, windowId]
  );

  const resize = useCallback(
    (dimensions: { cols: number; rows: number }) => {
      if (!windowId) {
        return;
      }

      void typedApi
        .post('/system/setup/terminal/{windowId}/resize', dimensions, {
          params: { windowId },
        })
        .catch((error: unknown) => {
          console.error('[useStandaloneTerminalStream] Failed to resize:', error);
        });
    },
    [windowId]
  );

  return {
    content: capTerminalContentForVariant(content, TERMINAL_CONTENT_VARIANT),
    status,
    lastChunk,
    lastChunkRevision,
    sendInput,
    resize,
  };
}
