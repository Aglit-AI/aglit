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

      // Cleanup on window unload
      if (typeof window !== 'undefined') {
        window.addEventListener('beforeunload', () => {
          if (debounceTimer) clearTimeout(debounceTimer);
          channel.close();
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
