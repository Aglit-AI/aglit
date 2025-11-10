import { getApiUrl, getRemoteUserAuthHeaders } from '../config/api';

export interface ProviderInvocationStreamOptions {
  agentId: string;
  body: {
    provider: string;
    query: string;
    attachments?: Array<{
      name: string;
      mimeType: string;
      size: number;
      base64: string;
    }>;
    sessionId?: string;
    model?: string;
    suppressUserMessageLog?: boolean;
    enableBrowserStream?: boolean;
    enableDesktopStream?: boolean;
    enableBrowserStreaming?: boolean;
    enableDesktopStreaming?: boolean;
    reconnect?: boolean;
  };
  onEvent: (event: any) => void;
  onStart?: (streamId: string) => void;
  signal?: AbortSignal;
}

function generateStreamId(prefix: string = 'stream'): string {
  const generate = () => {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
    } catch {
      /* ignore */
    }
    return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
  };

  return `${prefix}:${generate()}`;
}

export async function streamProviderInvocation(
  options: ProviderInvocationStreamOptions
): Promise<void> {
  const { agentId, body, onEvent, onStart, signal } = options;

  const notifyStart = (id: string) => {
    try {
      onStart?.(id);
    } catch (error) {
      console.warn('⚠️ [ProviderInvocationStream] onStart handler error:', error);
    }
  };

  const isElectron = typeof window !== 'undefined' && Boolean((window as any).electronAPI);

  if (isElectron) {
    const electronAPI = (window as any).electronAPI;
    if (!electronAPI?.agentSessions?.executeOneShot) {
      throw new Error('Provider invocation IPC is not available');
    }

    const streamId = crypto.randomUUID();
    notifyStart(streamId);

    const listener = (payload: any) => {
      try {
        const event = typeof payload === 'string' ? JSON.parse(payload) : payload;
        onEvent(event);
      } catch (error) {
        console.warn('⚠️ [ProviderInvocationStream] IPC event parse failed:', error);
      }
    };

    const unsubscribe = electronAPI.agentSessions.onExecuteOneShotStream(streamId, listener);

    const cancel = () => {
      try {
        electronAPI.agentSessions.cancelExecuteOneShot(streamId);
      } catch (error) {
        console.warn('⚠️ [ProviderInvocationStream] Cancel failed:', error);
      }
    };

    const abortHandler = () => cancel();
    if (signal) {
      if (signal.aborted) {
        abortHandler();
      } else {
        signal.addEventListener('abort', abortHandler, { once: true });
      }
    }

    try {
      await electronAPI.agentSessions.executeOneShot({
        ...body,
        agentId,
        streamId,
      });
    } finally {
      if (signal) {
        signal.removeEventListener('abort', abortHandler);
      }
      electronAPI.agentSessions.removeExecuteOneShotListeners(streamId);
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    }

    return;
  }

  // REST fallback using SSE
  // In remote chat mode, agent ID is derived from subdomain, so we don't include it in URL
  const isPublicChatMode = typeof window !== 'undefined' && (window as any).__PUBLIC_CHAT_MODE__;
  const url = isPublicChatMode
    ? getApiUrl('/provider-invocations/current/stream')
    : getApiUrl(`/provider-invocations/${agentId}/stream`);
  const controller = new AbortController();

  const abortHandler = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener('abort', abortHandler, { once: true });
    }
  }

  const streamId = generateStreamId('http');
  notifyStart(streamId);

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    };

    Object.assign(headers, getRemoteUserAuthHeaders());

    if (agentId) {
      headers['x-aglit-agent-id'] = agentId;
    }

    if (isPublicChatMode) {
      try {
        const storedKey = typeof window !== 'undefined'
          ? window.localStorage?.getItem('aglit.publicChat.apiKey')
          : null;
        if (storedKey && storedKey.trim()) {
          headers['x-api-key'] = storedKey.trim();
        }
      } catch (error) {
        console.warn('⚠️ [ProviderInvocationStream] Failed to read stored remote chat API key:', error);
      }
    }

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...body, streamId }),
      signal: controller.signal,
      credentials: typeof window !== 'undefined' ? 'include' : undefined,
    });

    if (!response.ok || !response.body) {
      throw new Error(`REST API error: ${response.status} ${response.statusText}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const segments = buffer.split('\n\n');
      buffer = segments.pop() || '';

      for (const segment of segments) {
        const trimmedSegment = segment.trim();
        if (!trimmedSegment.startsWith('data: ')) {
          continue;
        }

        const payload = trimmedSegment.slice(6);
        if (!payload) {
          continue;
        }

        try {
          const event = JSON.parse(payload);
          if (typeof event?.type === 'string') {
            console.log('[ProviderInvocationStream] Received SSE event', {
              eventType: event.type,
              sessionId: event?.sessionId ?? body.sessionId,
            });
          }
          onEvent(event);
        } catch (error) {
          console.warn('⚠️ [ProviderInvocationStream] SSE event parse failed:', error, segment);
        }
      }
    }

    // Process any trailing event that didn't end with a double newline
    const trailing = buffer.trim();
    if (trailing.startsWith('data: ')) {
      const payload = trailing.slice(6);
      if (payload) {
        try {
          const event = JSON.parse(payload);
          if (typeof event?.type === 'string') {
            console.log('[ProviderInvocationStream] Received trailing SSE event', {
              eventType: event.type,
              sessionId: event?.sessionId ?? body.sessionId,
            });
          }
          onEvent(event);
        } catch (error) {
          console.warn(
            '⚠️ [ProviderInvocationStream] SSE trailing event parse failed:',
            error,
            buffer
          );
        }
      }
    }
  } finally {
    if (signal) {
      signal.removeEventListener('abort', abortHandler);
    }
  }
}
