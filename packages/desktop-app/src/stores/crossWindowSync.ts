/**
 * Cross-Window Zustand Store Sync
 *
 * Uses BroadcastChannel API to synchronize zustand store state across
 * multiple Electron BrowserWindows (e.g., main window and avatar overlay).
 *
 * Usage:
 *   const useMyStore = create<MyState>()(
 *     crossWindowSync<MyState>('my-store-channel')(
 *       (set) => ({ ... })
 *     )
 *   );
 */

import type { StateCreator } from 'zustand';

interface CrossWindowSyncOptions<T> {
  /** Keys to sync (defaults to all keys) */
  include?: (keyof T)[];
  /** Keys to exclude from sync */
  exclude?: (keyof T)[];
  /** Debounce delay in ms (default 50) */
  debounceMs?: number;
}

interface SyncMessage<T> {
  type: 'state-update' | 'request-state';
  state?: Partial<T>;
  senderId: string;
  timestamp: number;
}

// Generate unique ID for this window instance
const windowId = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

/**
 * Creates a zustand middleware that syncs state across windows via BroadcastChannel
 */
export function crossWindowSync<T extends object>(
  channelName: string,
  options: CrossWindowSyncOptions<T> = {}
) {
  const { include, exclude, debounceMs = 50 } = options;

  return (config: StateCreator<T, [], []>): StateCreator<T, [], []> => {
    return (set, get, api) => {
      // Check if BroadcastChannel is available
      if (typeof BroadcastChannel === 'undefined') {
        console.warn(`[CrossWindowSync] BroadcastChannel not available for ${channelName}`);
        return config(set, get, api);
      }

      let channel: BroadcastChannel;
      try {
        channel = new BroadcastChannel(channelName);
      } catch (error) {
        console.warn(`[CrossWindowSync] Failed to create channel ${channelName}:`, error);
        return config(set, get, api);
      }

      let debounceTimer: ReturnType<typeof setTimeout> | null = null;
      let isReceiving = false; // Prevent echo

      // Filter state based on include/exclude options
      const filterState = (state: T): Partial<T> => {
        const result: Partial<T> = {};
        const keys = Object.keys(state) as (keyof T)[];

        for (const key of keys) {
          // Skip functions
          if (typeof state[key] === 'function') continue;

          // Check include list
          if (include && !include.includes(key)) continue;

          // Check exclude list
          if (exclude && exclude.includes(key)) continue;

          result[key] = state[key];
        }

        return result;
      };

      // Broadcast state changes to other windows
      const broadcastState = (state: T) => {
        if (isReceiving) return;

        if (debounceTimer) {
          clearTimeout(debounceTimer);
        }

        debounceTimer = setTimeout(() => {
          const filteredState = filterState(state);

          // Debug: Log session-conversation-store broadcasts
          if (channelName === 'session-conversation-store') {
            const convos = (filteredState as any).conversations;
            const sessionIds = convos ? Object.keys(convos) : [];
            const summary: Record<string, number> = {};
            for (const sessId of sessionIds) {
              summary[sessId] = convos[sessId]?.messages?.length ?? 0;
            }
            console.log(
              '[CrossWindowSync] Broadcasting session-conversation-store:',
              'sessions=' + sessionIds.join(','),
              'messages=' + JSON.stringify(summary)
            );
          }

          const message: SyncMessage<T> = {
            type: 'state-update',
            state: filteredState,
            senderId: windowId,
            timestamp: Date.now(),
          };

          try {
            channel.postMessage(message);
          } catch (error) {
            console.warn(`[CrossWindowSync] Failed to broadcast ${channelName}:`, error);
          }
        }, debounceMs);
      };

      // Listen for state updates from other windows
      channel.onmessage = (event: MessageEvent<SyncMessage<T>>) => {
        const { type, state: incomingState, senderId } = event.data;

        // Ignore our own messages
        if (senderId === windowId) return;

        if (type === 'state-update' && incomingState) {
          // Debug: Log session-conversation-store updates
          if (channelName === 'session-conversation-store') {
            const convos = (incomingState as any).conversations;
            const sessionIds = convos ? Object.keys(convos) : [];
            const summary: Record<string, number> = {};
            for (const sessId of sessionIds) {
              summary[sessId] = convos[sessId]?.messages?.length ?? 0;
            }
            console.log(
              '[CrossWindowSync] Received session-conversation-store update:',
              'sessions=' + sessionIds.join(','),
              'messages=' + JSON.stringify(summary)
            );
          }

          // Debug: Log when receiving state updates for live-stream-store
          if (channelName === 'live-stream-store') {
            const streams = (incomingState as any).streams;
            const sessionIds = streams ? Object.keys(streams) : [];
            // Log frame counts for each stream
            const streamSummary: Record<string, Record<string, number>> = {};
            for (const sessId of sessionIds) {
              streamSummary[sessId] = {};
              const sessionStreams = streams[sessId] || {};
              for (const streamId of Object.keys(sessionStreams)) {
                const stream = sessionStreams[streamId];
                streamSummary[sessId][streamId] = stream?.frames?.length ?? 0;
              }
            }
            console.log(
              '[CrossWindowSync] Received live-stream-store update:',
              'sessions=' + sessionIds.join(','),
              'frames=' + JSON.stringify(streamSummary)
            );

            // CRITICAL: Don't apply empty incoming state if we already have streams with frames.
            // This prevents race condition where main window's empty state wipes overlay's frames.
            const currentStreams = (get() as any).streams || {};
            const currentSessionIds = Object.keys(currentStreams);
            const hasCurrentFrames = currentSessionIds.some(sessId => {
              const sessStreams = currentStreams[sessId] || {};
              return Object.values(sessStreams).some((s: any) => s?.frames?.length > 0);
            });
            const hasIncomingFrames = sessionIds.some(sessId => {
              const sessStreams = streams[sessId] || {};
              return Object.values(sessStreams).some((s: any) => s?.frames?.length > 0);
            });

            if (hasCurrentFrames && !hasIncomingFrames) {
              console.log(
                '[CrossWindowSync] SKIPPING empty state - we have frames, incoming is empty'
              );
              return; // Don't apply empty state when we have data
            }
          }

          // Apply incoming state
          isReceiving = true;
          try {
            set(incomingState as T extends object ? Partial<T> : never);
          } finally {
            isReceiving = false;
          }
        } else if (type === 'request-state') {
          // Send current state to the requesting window
          const filteredState = filterState(get());
          const message: SyncMessage<T> = {
            type: 'state-update',
            state: filteredState,
            senderId: windowId,
            timestamp: Date.now(),
          };
          channel.postMessage(message);
        }
      };

      // Wrap set to broadcast changes
      const syncedSet: typeof set = (partial, replace?: boolean) => {
        // @ts-expect-error - zustand set typing is complex
        set(partial, replace);
        broadcastState(get());
      };

      // Request initial state from other windows
      const requestInitialState = () => {
        const message: SyncMessage<T> = {
          type: 'request-state',
          senderId: windowId,
          timestamp: Date.now(),
        };
        channel.postMessage(message);
      };

      // Request initial state after a short delay (let store initialize)
      setTimeout(requestInitialState, 100);

      // Flush any pending sync immediately (bypasses debounce)
      const flushSync = () => {
        if (debounceTimer) {
          clearTimeout(debounceTimer);
          debounceTimer = null;
        }
        // Send current state immediately
        const filteredState = filterState(get());

        // Debug: Log what we're flushing for live-stream-store
        if (channelName === 'live-stream-store') {
          const streams = (filteredState as any).streams;
          const sessionIds = streams ? Object.keys(streams) : [];
          const streamSummary: Record<string, Record<string, number>> = {};
          for (const sessId of sessionIds) {
            streamSummary[sessId] = {};
            const sessionStreams = streams[sessId] || {};
            for (const streamId of Object.keys(sessionStreams)) {
              const stream = sessionStreams[streamId];
              streamSummary[sessId][streamId] = stream?.frames?.length ?? 0;
            }
          }
          console.log(
            '[CrossWindowSync] FLUSHING live-stream-store on beforeunload:',
            'sessions=' + sessionIds.join(','),
            'frames=' + JSON.stringify(streamSummary)
          );
        }

        const message: SyncMessage<T> = {
          type: 'state-update',
          state: filteredState,
          senderId: windowId,
          timestamp: Date.now(),
        };
        try {
          channel.postMessage(message);
        } catch (error) {
          console.warn(`[CrossWindowSync] Failed to flush ${channelName}:`, error);
        }
      };

      // Cleanup on window unload - flush pending sync before closing
      if (typeof window !== 'undefined') {
        window.addEventListener('beforeunload', () => {
          console.log(`[CrossWindowSync] beforeunload fired for ${channelName}`);
          // Flush any pending state before window closes
          flushSync();
          // Don't close the channel immediately - let the message be delivered first.
          // The channel will be garbage collected when the window closes.
          // Calling close() immediately after postMessage can abort the pending message.
        });
      }

      return config(syncedSet, get, api);
    };
  };
}

/**
 * Simple hook to manually trigger a sync for stores that need it
 */
export function useCrossWindowSync(channelName: string) {
  return {
    requestSync: () => {
      if (typeof BroadcastChannel === 'undefined') return;
      const channel = new BroadcastChannel(channelName);
      const message: SyncMessage<unknown> = {
        type: 'request-state',
        senderId: windowId,
        timestamp: Date.now(),
      };
      channel.postMessage(message);
      // Close after sending
      setTimeout(() => channel.close(), 1000);
    },
  };
}
