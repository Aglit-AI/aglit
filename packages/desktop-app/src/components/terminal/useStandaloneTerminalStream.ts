import { useCallback, useEffect, useRef, useState } from 'react';

import { typedApi } from '@/api/desktop-api';
import { runtimeAPI } from '@/api/runtime-api';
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
 * Simple hook for standalone terminal streams that connects directly to SSE endpoint
 * No session store, no agent tracking - just raw terminal output
 */
export function useStandaloneTerminalStream({
  windowId,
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

    const path = `/system/setup/terminal/${encodeURIComponent(windowId)}/stream`;
    console.log(`[useStandaloneTerminalStream] Connecting to ${path}`);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    const connect = async () => {
      try {
        await runtimeAPI.openEventStream({
          path,
          method: 'GET',
          signal: controller.signal,
          source: 'standalone-terminal-stream',
          onEvent: async (message: any) => {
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
          },
        });

        console.log(`[useStandaloneTerminalStream] Connected to terminal ${windowId}`);
        setStatus('running');
        if (retryAttempt !== 0) {
          setRetryAttempt(0);
        }
        clearRetryTimeout();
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
  }, [windowId, enabled, decodeChunk, clearRetryTimeout, scheduleRetry, retryAttempt]);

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
