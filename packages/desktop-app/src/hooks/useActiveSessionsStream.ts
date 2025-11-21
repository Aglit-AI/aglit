import { useEffect, useRef } from 'react';
import { getApiUrl, getRemoteUserAuthHeaders } from '../config/api';
import { useSessionStreamingStore } from '../stores/sessionStreamingStore';

interface ActiveSessionSnapshot {
  streamId: string;
  agentId: string;
  sessionId?: string;
  startTime: number;
  status?: 'active' | 'stopped' | 'completed';
}

function generateStreamId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    /* ignore */
  }
  return `active-sessions:${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
}

const MAX_RECONNECT_ATTEMPTS = 10;
const INITIAL_RECONNECT_DELAY = 1000; // 1 second
const MAX_RECONNECT_DELAY = 30000; // 30 seconds

export function useActiveSessionsStream(enabled: boolean = true) {
  const syncActiveSessions = useSessionStreamingStore(state => state.syncActiveSessions);
  const abortControllerRef = useRef<AbortController | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const isReconnectingRef = useRef(false);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    const isElectron = typeof window !== 'undefined' && Boolean((window as any).electronAPI);

    // Electron IPC path
    if (isElectron) {
      const electronAPI = (window as any).electronAPI;
      if (!electronAPI?.agentSessions?.streamActiveSessions) {
        console.error('❌ [ActiveSessionsStream] IPC not available');
        return;
      }

      const streamId = generateStreamId();

      const handleEvent = (event: any) => {
        try {
          if (event.type === 'sessions' && Array.isArray(event.sessions)) {
            const snapshots = event.sessions.map((session: ActiveSessionSnapshot) => ({
              agentId: session.agentId,
              streamId: session.streamId,
              sessionId: session.sessionId ?? session.streamId,
              startTime: session.startTime,
              lastActivity: Date.now(),
              status: session.status ?? 'active',
            }));
            syncActiveSessions(snapshots);
          }
        } catch (error) {
          console.warn('⚠️ [ActiveSessionsStream] Failed to process event:', error);
        }
      };

      const unsubscribe = electronAPI.agentSessions.onActiveSessionsStream(streamId, handleEvent);

      void electronAPI.agentSessions.streamActiveSessions(streamId);

      return () => {
        electronAPI.agentSessions.removeActiveSessionsStreamListeners(streamId);
        if (typeof unsubscribe === 'function') {
          unsubscribe();
        }
      };
    }

    // HTTP SSE path for web with automatic reconnection
    const connectToStream = async () => {
      // Prevent concurrent reconnection attempts
      if (isReconnectingRef.current) {
        return;
      }
      isReconnectingRef.current = true;

      try {
        // Create new abort controller for this connection attempt
        abortControllerRef.current = new AbortController();
        const controller = abortControllerRef.current;

        const url = getApiUrl('/provider-invocations/active/stream');

        // Get authentication headers for remote chat mode
        const authHeaders = getRemoteUserAuthHeaders();

        console.log(
          `🔌 [ActiveSessionsStream] Connecting... (attempt ${reconnectAttemptsRef.current + 1})`
        );

        const response = await fetch(url, {
          signal: controller.signal,
          credentials: 'include',
          headers: {
            Accept: 'text/event-stream',
            ...authHeaders,
          },
        });

        if (!response.ok || !response.body) {
          throw new Error(`Failed to connect to active sessions stream: ${response.status}`);
        }

        // Connection successful - reset reconnect attempts
        console.log('✅ [ActiveSessionsStream] Connected successfully');
        reconnectAttemptsRef.current = 0;

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            console.log('🔌 [ActiveSessionsStream] Stream ended gracefully');
            break;
          }

          buffer += decoder.decode(value, { stream: true });
          const segments = buffer.split('\n\n');
          buffer = segments.pop() || '';

          for (const segment of segments) {
            const trimmed = segment.trim();

            // Ignore keep-alive comments (lines starting with ':')
            if (!trimmed || trimmed.startsWith(':')) {
              continue;
            }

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
                const snapshots = event.sessions.map((session: ActiveSessionSnapshot) => ({
                  agentId: session.agentId,
                  streamId: session.streamId,
                  sessionId: session.sessionId ?? session.streamId,
                  startTime: session.startTime,
                  lastActivity: Date.now(),
                  status: session.status ?? 'active',
                }));
                syncActiveSessions(snapshots);
              }
            } catch (error) {
              console.warn('⚠️ [ActiveSessionsStream] Failed to parse event:', error);
            }
          }
        }

        // Stream ended normally - attempt reconnection
        if (!controller.signal.aborted && enabled) {
          scheduleReconnect();
        }
      } catch (error) {
        if (abortControllerRef.current?.signal.aborted) {
          console.log('🔌 [ActiveSessionsStream] Connection aborted intentionally');
        } else {
          console.error('❌ [ActiveSessionsStream] Stream error:', error);

          // Attempt reconnection on error
          if (enabled) {
            scheduleReconnect();
          }
        }
      } finally {
        isReconnectingRef.current = false;
      }
    };

    const scheduleReconnect = () => {
      if (reconnectAttemptsRef.current >= MAX_RECONNECT_ATTEMPTS) {
        console.error('❌ [ActiveSessionsStream] Max reconnection attempts reached. Giving up.');
        return;
      }

      // Calculate exponential backoff delay
      const delay = Math.min(
        INITIAL_RECONNECT_DELAY * Math.pow(2, reconnectAttemptsRef.current),
        MAX_RECONNECT_DELAY
      );

      reconnectAttemptsRef.current += 1;

      console.log(
        `🔄 [ActiveSessionsStream] Reconnecting in ${delay}ms (attempt ${reconnectAttemptsRef.current}/${MAX_RECONNECT_ATTEMPTS})...`
      );

      reconnectTimeoutRef.current = setTimeout(() => {
        reconnectTimeoutRef.current = null;
        void connectToStream();
      }, delay);
    };

    // Start initial connection
    void connectToStream();

    return () => {
      // Clear reconnection timeout
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }

      // Abort current connection
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }

      // Reset reconnection counter and flag
      reconnectAttemptsRef.current = 0;
      isReconnectingRef.current = false;
    };
  }, [enabled, syncActiveSessions]);
}
