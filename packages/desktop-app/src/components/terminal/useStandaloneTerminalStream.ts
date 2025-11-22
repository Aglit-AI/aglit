import { useCallback, useEffect, useRef, useState } from 'react';

import api from '@/hooks/api';

const DEFAULT_API_PORT = import.meta.env.VITE_API_PORT || '49117';
const DESKTOP_DEV_PORT = import.meta.env.VITE_DESKTOP_APP_PORT || '5174';

const resolveApiBaseUrl = (): string => {
  if (typeof window === 'undefined') {
    return `http://localhost:${DEFAULT_API_PORT}`;
  }

  const injected = (window as any).__API_BASE_URL__;
  if (typeof injected === 'string' && injected.trim().length > 0) {
    return injected.trim().replace(/\/$/, '');
  }

  if (window.location.protocol === 'file:') {
    return `http://localhost:${DEFAULT_API_PORT}`;
  }

  const url = new URL(window.location.href);
  if (url.port === DESKTOP_DEV_PORT) {
    return `${url.protocol}//${url.hostname}:${DEFAULT_API_PORT}`;
  }

  return `${url.protocol}//${url.host}`;
};

const buildTerminalEndpoint = (terminalId: string, suffix: string): string => {
  const base = resolveApiBaseUrl();
  const normalizedBase = base.endsWith('/') ? base.slice(0, -1) : base;
  return `${normalizedBase}/system/setup/terminal/${terminalId}${suffix}`;
};

interface UseStandaloneTerminalStreamParams {
  terminalId: string | null;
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
  terminalId,
  enabled = true,
}: UseStandaloneTerminalStreamParams): UseStandaloneTerminalStreamResult {
  const [content, setContent] = useState('');
  const [status, setStatus] = useState<'running' | 'ended' | 'error'>('running');
  const [lastChunk, setLastChunk] = useState<string | null>(null);
  const [lastChunkRevision, setLastChunkRevision] = useState(0);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const eventSourceRef = useRef<EventSource | null>(null);
  const textDecoderRef = useRef<TextDecoder | null>(null);
  const retryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
    if (!enabled || !terminalId) {
      return;
    }

    clearRetryTimeout();

    const cappedAttempt = Math.min(retryAttempt, 5);
    const delay = Math.min(30000, 1000 * 2 ** cappedAttempt);
    retryTimeoutRef.current = setTimeout(() => {
      setRetryAttempt(prev => prev + 1);
    }, delay);
  }, [clearRetryTimeout, enabled, retryAttempt, terminalId]);

  useEffect(() => {
    return () => {
      clearRetryTimeout();
    };
  }, [clearRetryTimeout]);

  useEffect(() => {
    setRetryAttempt(0);
  }, [terminalId]);

  // Connect to SSE stream
  useEffect(() => {
    if (!enabled || !terminalId) {
      return;
    }

    if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
      console.warn('[useStandaloneTerminalStream] EventSource not available in this environment.');
      return;
    }

    const url = buildTerminalEndpoint(terminalId, '/stream');
    console.log(`[useStandaloneTerminalStream] Connecting to ${url}`);

    const eventSource = new EventSource(url, { withCredentials: true });
    eventSourceRef.current = eventSource;

    eventSource.onopen = () => {
      console.log(`[useStandaloneTerminalStream] Connected to terminal ${terminalId}`);
      setStatus('running');
      if (retryAttempt !== 0) {
        setRetryAttempt(0);
      }
      clearRetryTimeout();
    };

    eventSource.onmessage = event => {
      try {
        const message = JSON.parse(event.data);

        if (message.type === 'connected') {
          console.log(`[useStandaloneTerminalStream] Terminal connected: ${message.terminalId}`);
        } else if (message.type === 'data') {
          const chunk = decodeChunk(message.data, message.encoding);
          if (chunk && typeof chunk === 'string') {
            setLastChunk(chunk);
            setLastChunkRevision(prev => prev + 1);

            // Update content immediately to ensure display works
            setContent(prev => prev + chunk);
          }
        }
      } catch (error) {
        console.error('[useStandaloneTerminalStream] Failed to parse SSE message:', error);
      }
    };

    eventSource.onerror = error => {
      console.error('[useStandaloneTerminalStream] SSE error:', error);
      setStatus('error');
      eventSource.close();
      scheduleRetry();
    };

    return () => {
      console.log(`[useStandaloneTerminalStream] Disconnecting from terminal ${terminalId}`);
      clearRetryTimeout();
      eventSource.close();
      eventSourceRef.current = null;
    };
  }, [terminalId, enabled, decodeChunk, clearRetryTimeout, scheduleRetry, retryAttempt]);

  const sendInput = useCallback(
    (data: string) => {
      if (!terminalId) {
        return;
      }

      void api
        .call({
          method: 'POST',
          path: '/system/setup/terminal/:terminalId/input',
          params: { terminalId },
          body: { data },
        })
        .catch((error: unknown) => {
          console.error('[useStandaloneTerminalStream] Failed to send input:', error);
        });
    },
    [terminalId]
  );

  const resize = useCallback(
    (dimensions: { cols: number; rows: number }) => {
      if (!terminalId) {
        return;
      }

      void api
        .call({
          method: 'POST',
          path: '/system/setup/terminal/:terminalId/resize',
          params: { terminalId },
          body: dimensions,
        })
        .catch((error: unknown) => {
          console.error('[useStandaloneTerminalStream] Failed to resize:', error);
        });
    },
    [terminalId]
  );

  return {
    content,
    status,
    lastChunk,
    lastChunkRevision,
    sendInput,
    resize,
  };
}
