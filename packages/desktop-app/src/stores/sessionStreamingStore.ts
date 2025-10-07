import { SessionPausedAction } from '@aglit-ai/types';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { StateStorage } from 'zustand/middleware';

interface ActivePausedAction {
  id: string;
  type: 'tool';
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  updatedAt?: string;
  agentId: string;
  sessionId?: string;
  tool: {
    name: string;
    resolvedId?: string | null;
    arguments: Record<string, any>;
  };
  message?: string;
}

type PausedActionInput = ActivePausedAction | SessionPausedAction | null | undefined;

interface ActiveSessionMetadata {
  agentId?: string;
  agentName?: string;
  title?: string;
  provider?: string;
  lastActivity?: number;
  streamId?: string | null;
  hasPendingApproval?: boolean;
  pausedAction?: PausedActionInput;
}

interface ActiveSessionEntry extends Omit<ActiveSessionMetadata, 'pausedAction'> {
  startedAt: number;
  pausedAction?: ActivePausedAction | null;
}

interface SessionStreamingState {
  activeSessions: Record<string, ActiveSessionEntry>;
  markActive: (sessionId: string, metadata?: ActiveSessionMetadata) => void;
  markComplete: (sessionId: string) => void;
  replaceSessionId: (currentId: string, nextId: string) => void;
  isActive: (sessionId: string) => boolean;
  clearAll: () => void;
}

const fallbackStorage: StateStorage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};

export const useSessionStreamingStore = create<SessionStreamingState>()(
  persist(
    (set, get) => ({
      activeSessions: {},

      markActive: (sessionId: string, metadata?: ActiveSessionMetadata) => {
        if (!sessionId) return;
        set(state => {
          const normalizePausedAction = (
            value: PausedActionInput
          ): ActivePausedAction | null | undefined => {
            if (typeof value === 'undefined') {
              return undefined;
            }
            if (value === null) {
              return null;
            }

            const createdAtRaw =
              value.createdAt instanceof Date
                ? value.createdAt.toISOString()
                : typeof value.createdAt === 'number'
                  ? new Date(value.createdAt).toISOString()
                  : value.createdAt;
            const updatedAtRaw =
              value.updatedAt instanceof Date
                ? value.updatedAt.toISOString()
                : typeof value.updatedAt === 'number'
                  ? new Date(value.updatedAt).toISOString()
                  : value.updatedAt;

            const tool = (value as SessionPausedAction).tool ||
              (value as ActivePausedAction).tool || {
                name: (value as any).toolName,
                resolvedId: (value as any).resolvedToolId,
                arguments: (value as any).arguments ?? {},
              };

            return {
              id: value.id,
              type: 'tool',
              status: value.status,
              createdAt:
                typeof createdAtRaw === 'string'
                  ? createdAtRaw
                  : new Date(createdAtRaw ?? Date.now()).toISOString(),
              updatedAt: updatedAtRaw
                ? typeof updatedAtRaw === 'string'
                  ? updatedAtRaw
                  : new Date(updatedAtRaw).toISOString()
                : undefined,
              agentId:
                (value as SessionPausedAction).agentId ||
                (value as ActivePausedAction).agentId ||
                'unknown-agent',
              sessionId:
                (value as SessionPausedAction).sessionId || (value as ActivePausedAction).sessionId,
              tool: {
                name: tool?.name || 'tool',
                resolvedId: tool?.resolvedId ?? null,
                arguments: tool?.arguments ?? {},
              },
              message: value.message,
            };
          };

          const existingEntry = state.activeSessions[sessionId];
          const startedAt = existingEntry?.startedAt ?? Date.now();
          const { pausedAction: pausedActionInput, ...metadataWithoutPaused } = (metadata ??
            {}) as ActiveSessionMetadata;
          const normalizedPausedAction = normalizePausedAction(pausedActionInput);

          let hasPendingApproval: boolean;
          if (normalizedPausedAction) {
            hasPendingApproval = true;
          } else if (pausedActionInput === null) {
            hasPendingApproval = false;
          } else if (typeof metadataWithoutPaused.hasPendingApproval === 'boolean') {
            hasPendingApproval = metadataWithoutPaused.hasPendingApproval;
          } else {
            hasPendingApproval = existingEntry?.hasPendingApproval ?? false;
          }

          const nextEntry: ActiveSessionEntry = {
            ...existingEntry,
            ...(metadataWithoutPaused as Omit<ActiveSessionMetadata, 'pausedAction'>),
            startedAt,
            lastActivity: metadataWithoutPaused.lastActivity ?? Date.now(),
            streamId:
              metadataWithoutPaused.streamId !== undefined
                ? metadataWithoutPaused.streamId
                : (existingEntry?.streamId ?? null),
            hasPendingApproval,
          };

          if (!nextEntry.streamId) {
            delete nextEntry.streamId; // avoid storing nulls in persisted state
          }

          const pausedActionValue =
            normalizedPausedAction !== undefined
              ? normalizedPausedAction
              : existingEntry?.pausedAction;

          console.log('📡 [SessionStreamingStore] markActive', {
            sessionId,
            hasPendingApproval,
            streamId: nextEntry.streamId,
            pausedAction: pausedActionValue,
            metadata: metadataWithoutPaused,
          });

          if (pausedActionValue !== undefined) {
            nextEntry.pausedAction = pausedActionValue;
          } else {
            delete (nextEntry as any).pausedAction;
          }

          return {
            activeSessions: {
              ...state.activeSessions,
              [sessionId]: nextEntry,
            },
          };
        });
      },

      markComplete: (sessionId: string) => {
        if (!sessionId) return;
        set(state => {
          if (!state.activeSessions[sessionId]) {
            return state;
          }
          console.log('📡 [SessionStreamingStore] markComplete', { sessionId });
          const next = { ...state.activeSessions };
          delete next[sessionId];
          return { activeSessions: next };
        });
      },

      replaceSessionId: (currentId: string, nextId: string) => {
        if (!currentId || !nextId || currentId === nextId) {
          return;
        }
        set(state => {
          const currentEntry = state.activeSessions[currentId];
          if (!currentEntry) {
            return state;
          }
          const next = { ...state.activeSessions };
          delete next[currentId];
          next[nextId] = currentEntry;
          return { activeSessions: next };
        });
      },

      isActive: (sessionId: string) => Boolean(get().activeSessions[sessionId]),

      clearAll: () => set({ activeSessions: {} }),
    }),
    {
      name: 'agent-session-streaming',
      storage: createJSONStorage(() => {
        if (typeof window === 'undefined') {
          return fallbackStorage;
        }
        try {
          return window.sessionStorage;
        } catch (error) {
          console.warn(
            '⚠️ [SessionStreamingStore] sessionStorage unavailable, falling back to in-memory store:',
            error
          );
          return fallbackStorage;
        }
      }),
      partialize: state => ({ activeSessions: state.activeSessions }),
    }
  )
);

export type { ActiveSessionEntry, ActiveSessionMetadata, ActivePausedAction };
