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

export function useActiveSessionsStream(enabled: boolean = true) {
  const syncActiveSessions = useSessionStreamingStore(state => state.syncActiveSessions);
  const abortControllerRef = useRef<AbortController | null>(null);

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

    // HTTP SSE path for web
    abortControllerRef.current = new AbortController();
    const controller = abortControllerRef.current;

    const connectToStream = async () => {
      try {
        const url = getApiUrl('/provider-invocations/active/stream');

        // Get authentication headers for remote chat mode
        const authHeaders = getRemoteUserAuthHeaders();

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

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            console.log('✅ [ActiveSessionsStream] Stream ended');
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
      } catch (error) {
        if (controller.signal.aborted) {
          console.log('🔌 [ActiveSessionsStream] Connection aborted');
        } else {
          console.error('❌ [ActiveSessionsStream] Stream error:', error);
        }
      }
    };

    void connectToStream();

    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, [enabled, syncActiveSessions]);
}
