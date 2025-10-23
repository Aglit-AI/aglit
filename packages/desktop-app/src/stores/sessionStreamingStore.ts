import { SessionConversation, SessionPausedAction } from '@aglit-ai/types';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { StateStorage } from 'zustand/middleware';

import { SessionStreamType, StreamMedia } from '../types/sessionStreamTypes';
import type { StreamInteractionDefinition } from '../types/streamInteractionTypes';

export interface ActivePausedAction {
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
    arguments: Record<string, unknown>;
  };
  message?: string;
}

type PausedActionInput = ActivePausedAction | SessionPausedAction | null | undefined;

export interface ActiveSessionMetadata {
  agentId?: string;
  agentName?: string;
  title?: string;
  provider?: string;
  lastActivity?: number;
  streamId?: string | null;
  streamingOutput?: string | null;
  streamingUpdatedAt?: number;
  isStreaming?: boolean;
  hasPendingApproval?: boolean;
  pausedAction?: PausedActionInput;
  status?: 'active' | 'completed';
}

export interface ActiveSessionEntry extends Omit<ActiveSessionMetadata, 'pausedAction'> {
  startedAt: number;
  pausedAction?: ActivePausedAction | null;
}

export interface SessionViewSnapshot {
  conversation: SessionConversation | null;
  streamingOutput: string;
  pendingToolApproval?: SessionPausedAction | null;
  lastUpdated?: number;
}

export interface ActiveSessionSnapshot {
  agentId: string;
  streamId: string;
  sessionId?: string;
  startTime?: number;
  lastActivity?: number;
  agentName?: string;
  title?: string;
}

export type LiveStreamMedia = StreamMedia;

export interface LiveStreamEntry {
  streamId: string;
  title: string;
  media: LiveStreamMedia;
  streamType: SessionStreamType;
  updatedAt?: number;
  toolName?: string | null;
  format?: string;
  status?: 'running' | 'ended' | 'completed' | 'error';
  interaction?: StreamInteractionDefinition | null;
}

export type SessionLiveStreamMap = Record<string, LiveStreamEntry>;

interface SessionStreamingState {
  activeSessions: Record<string, ActiveSessionEntry>;
  liveStreams: Record<string, SessionLiveStreamMap>;
  sessionSnapshots: Record<string, SessionViewSnapshot>;
  markActive: (sessionId: string, metadata?: ActiveSessionMetadata) => void;
  markComplete: (sessionId: string) => void;
  replaceSessionId: (currentId: string, nextId: string) => void;
  isActive: (sessionId: string) => boolean;
  updateLiveStream: (sessionId: string, entry: LiveStreamEntry | null) => void;
  clearLiveStream: (sessionId: string, streamId?: string) => void;
  clearAll: () => void;
  cleanupOldSessions: (maxAgeMs?: number) => void;
  syncActiveSessions: (snapshots: ActiveSessionSnapshot[]) => void;
  setSessionSnapshot: (sessionId: string, snapshot: SessionViewSnapshot) => void;
  updateSessionSnapshot: (sessionId: string, partial: Partial<SessionViewSnapshot>) => void;
  clearSessionSnapshot: (sessionId: string) => void;
}

const fallbackStorage: StateStorage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};

const resolveStorage = (): StateStorage | Storage => {
  if (typeof window === 'undefined') {
    return fallbackStorage;
  }

  const probe = (candidate: Storage | null | undefined): Storage | null => {
    if (!candidate) return null;
    try {
      const key = '__session-stream-probe__';
      candidate.setItem(key, '1');
      candidate.removeItem(key);
      return candidate;
    } catch {
      return null;
    }
  };

  return probe(window.localStorage) ?? probe(window.sessionStorage) ?? fallbackStorage;
};

const toIsoString = (value: string | number | Date | undefined): string | undefined => {
  if (!value) return undefined;
  if (typeof value === 'string') return value;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

const toActivePausedAction = (
  input: PausedActionInput
): ActivePausedAction | null | undefined => {
  if (typeof input === 'undefined') {
    return undefined;
  }
  if (input === null) {
    return null;
  }

  const source = input as SessionPausedAction | ActivePausedAction;
  const tool = (source as SessionPausedAction).tool ?? (source as ActivePausedAction).tool ?? {
    name: 'tool',
    resolvedId: null,
    arguments: {},
  };

  return {
    id: source.id,
    type: 'tool',
    status: source.status,
    createdAt: toIsoString((source as SessionPausedAction).createdAt) ?? new Date().toISOString(),
    updatedAt: toIsoString((source as SessionPausedAction).updatedAt),
    agentId:
      (source as SessionPausedAction).agentId ??
      (source as ActivePausedAction).agentId ??
      'unknown-agent',
    sessionId:
      (source as SessionPausedAction).sessionId ?? (source as ActivePausedAction).sessionId,
    tool: {
      name: tool.name ?? 'tool',
      resolvedId: tool.resolvedId ?? null,
      arguments: (tool.arguments as Record<string, unknown>) ?? {},
    },
    message: (source as SessionPausedAction).message ?? (source as ActivePausedAction).message,
  };
};

const toSessionPausedAction = (
  input: PausedActionInput
): SessionPausedAction | null | undefined => {
  if (typeof input === 'undefined') {
    return undefined;
  }
  if (input === null) {
    return null;
  }

  if ('createdAt' in input && input.createdAt instanceof Date) {
    return input as SessionPausedAction;
  }

  const source = input as ActivePausedAction;
  return {
    id: source.id,
    type: 'tool',
    status: source.status,
    createdAt: source.createdAt ? new Date(source.createdAt) : new Date(),
    updatedAt: source.updatedAt ? new Date(source.updatedAt) : undefined,
    agentId: source.agentId,
    sessionId: source.sessionId,
    tool: {
      name: source.tool.name,
      resolvedId: source.tool.resolvedId ?? null,
      arguments: source.tool.arguments ?? {},
    },
    message: source.message,
  };
};

const mergeActiveSession = (
  sessionId: string,
  existing: ActiveSessionEntry | undefined,
  metadata: ActiveSessionMetadata | undefined
): ActiveSessionEntry => {
  const now = Date.now();
  const paused =
    metadata?.pausedAction !== undefined
      ? toActivePausedAction(metadata.pausedAction)
      : existing?.pausedAction;

  const next: ActiveSessionEntry = {
    ...existing,
    startedAt: existing?.startedAt ?? metadata?.lastActivity ?? now,
    lastActivity: metadata?.lastActivity ?? existing?.lastActivity ?? now,
    status: metadata?.status ?? existing?.status ?? 'active',
    agentId: metadata?.agentId ?? existing?.agentId ?? paused?.agentId ?? 'unknown-agent',
    agentName:
      metadata?.agentName ??
      existing?.agentName ??
      metadata?.agentId ??
      existing?.agentId ??
      paused?.agentId ??
      'unknown-agent',
    provider: metadata?.provider ?? existing?.provider,
    title: metadata?.title ?? existing?.title,
    hasPendingApproval:
      metadata?.hasPendingApproval ??
      (paused ? true : existing?.hasPendingApproval ?? false),
    pausedAction: paused ?? null,
  };

  if (metadata?.streamId !== undefined) {
    if (metadata.streamId === null) {
      delete next.streamId;
    } else {
      next.streamId = metadata.streamId;
    }
  }

  if (metadata?.streamingOutput !== undefined) {
    if (metadata.streamingOutput === null) {
      delete next.streamingOutput;
      delete next.streamingUpdatedAt;
    } else {
      next.streamingOutput = metadata.streamingOutput ?? '';
      next.streamingUpdatedAt = metadata.streamingUpdatedAt ?? now;
    }
  } else if (metadata?.streamingUpdatedAt !== undefined) {
    next.streamingUpdatedAt = metadata.streamingUpdatedAt ?? now;
  } else if (existing?.streamingOutput && !next.streamingOutput) {
    next.streamingOutput = existing.streamingOutput;
    next.streamingUpdatedAt = existing.streamingUpdatedAt;
  }

  if (metadata?.isStreaming !== undefined) {
    if (metadata.isStreaming) {
      next.isStreaming = true;
    } else {
      delete next.isStreaming;
    }
  } else if (!next.streamingOutput) {
    delete next.isStreaming;
  } else if (existing?.isStreaming) {
    next.isStreaming = existing.isStreaming;
  }

  if (metadata?.pausedAction === null) {
    next.pausedAction = null;
    next.hasPendingApproval = false;
  }

  if (!next.agentId) {
    next.agentId = 'unknown-agent';
  }

  return next;
};

const pruneEmpty = <T extends Record<string, unknown>>(map: T): T => {
  const entries = Object.entries(map).filter(([, value]) => value !== undefined);
  return Object.fromEntries(entries) as T;
};

export const useSessionStreamingStore = create<SessionStreamingState>()(
  persist(
    (set, get) => ({
      activeSessions: {},
      liveStreams: {},
      sessionSnapshots: {},

      markActive: (sessionId: string, metadata?: ActiveSessionMetadata) => {
        if (!sessionId) return;
        set(state => {
          const nextEntry = mergeActiveSession(
            sessionId,
            state.activeSessions[sessionId],
            metadata
          );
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
          const existing = state.activeSessions[sessionId];
          if (!existing) {
            return state;
          }
          const next: ActiveSessionEntry = {
            ...existing,
            status: 'completed',
            hasPendingApproval: false,
            pausedAction: null,
          };
          delete next.isStreaming;
          delete next.streamId;
          return {
            activeSessions: {
              ...state.activeSessions,
              [sessionId]: next,
            },
          };
        });
      },

      replaceSessionId: (currentId: string, nextId: string) => {
        if (!currentId || !nextId || currentId === nextId) {
          return;
        }
        set(state => {
          const nextActive = { ...state.activeSessions };
          const entry = nextActive[currentId];
          if (entry) {
            delete nextActive[currentId];
            nextActive[nextId] = entry;
          }

          const nextStreams = { ...state.liveStreams };
          if (nextStreams[currentId]) {
            nextStreams[nextId] = nextStreams[currentId];
            delete nextStreams[currentId];
          }

          const nextSnapshots = { ...state.sessionSnapshots };
          if (nextSnapshots[currentId]) {
            nextSnapshots[nextId] = nextSnapshots[currentId];
            delete nextSnapshots[currentId];
          }

          return {
            activeSessions: nextActive,
            liveStreams: nextStreams,
            sessionSnapshots: nextSnapshots,
          };
        });
      },

      isActive: (sessionId: string) => {
        const entry = get().activeSessions[sessionId];
        if (!entry) return false;
        return (entry.status ?? 'active') !== 'completed';
      },

      updateLiveStream: (sessionId: string, entry: LiveStreamEntry | null) => {
        if (!sessionId) return;
        set(state => {
          const nextStreams = { ...state.liveStreams };
          if (!entry) {
            delete nextStreams[sessionId];
          } else {
            const sessionStreams = { ...(nextStreams[sessionId] ?? {}) };
            sessionStreams[entry.streamId] = entry;
            nextStreams[sessionId] = sessionStreams;
          }
          return { liveStreams: nextStreams };
        });
      },

      clearLiveStream: (sessionId: string, streamId?: string) => {
        if (!sessionId) return;
        set(state => {
          const existing = state.liveStreams[sessionId];
          if (!existing) {
            return state;
          }
          if (!streamId) {
            const nextStreams = { ...state.liveStreams };
            delete nextStreams[sessionId];
            return { liveStreams: nextStreams };
          }
          const sessionMap = { ...existing };
          delete sessionMap[streamId];
          const nextStreams = { ...state.liveStreams };
          if (Object.keys(sessionMap).length === 0) {
            delete nextStreams[sessionId];
          } else {
            nextStreams[sessionId] = sessionMap;
          }
          return { liveStreams: nextStreams };
        });
      },

      clearAll: () => {
        set({ activeSessions: {}, liveStreams: {}, sessionSnapshots: {} });
      },

      cleanupOldSessions: (maxAgeMs: number = 1000 * 60 * 60 * 6) => {
        const cutoff = Date.now() - maxAgeMs;
        set(state => {
          const nextActive = pruneEmpty(
            Object.fromEntries(
              Object.entries(state.activeSessions).filter(([, entry]) => {
                const lastActivity = entry.lastActivity ?? entry.startedAt;
                return lastActivity >= cutoff;
              })
            )
          );
          return { activeSessions: nextActive };
        });
      },

      syncActiveSessions: (snapshots: ActiveSessionSnapshot[]) => {
        if (!Array.isArray(snapshots)) {
          return;
        }
        set(state => {
          const nextActive = { ...state.activeSessions };
          snapshots.forEach(snapshot => {
            const sessionId = snapshot.sessionId ?? snapshot.streamId;
            if (!sessionId) {
              return;
            }
            nextActive[sessionId] = mergeActiveSession(sessionId, nextActive[sessionId], {
              agentId: snapshot.agentId,
              agentName: snapshot.agentName,
              title: snapshot.title,
              streamId: snapshot.streamId,
              lastActivity: snapshot.lastActivity ?? Date.now(),
              status: 'active',
            });
            nextActive[sessionId].startedAt =
              nextActive[sessionId].startedAt ?? snapshot.startTime ?? Date.now();
          });
          return { activeSessions: nextActive };
        });
      },

      setSessionSnapshot: (sessionId: string, snapshot: SessionViewSnapshot) => {
        if (!sessionId) return;
        set(state => ({
          sessionSnapshots: {
            ...state.sessionSnapshots,
            [sessionId]: {
              ...snapshot,
              lastUpdated: snapshot.lastUpdated ?? Date.now(),
            },
          },
        }));
      },

      updateSessionSnapshot: (sessionId: string, partial: Partial<SessionViewSnapshot>) => {
        if (!sessionId) return;
        set(state => {
          const existing = state.sessionSnapshots[sessionId] ?? {
            conversation: null,
            streamingOutput: '',
            pendingToolApproval: null,
            lastUpdated: Date.now(),
          };
          const next: SessionViewSnapshot = {
            ...existing,
            ...partial,
          };
          if (partial.pendingToolApproval !== undefined) {
            next.pendingToolApproval = toSessionPausedAction(partial.pendingToolApproval) ?? null;
          }
          if (partial.streamingOutput !== undefined) {
            next.streamingOutput = partial.streamingOutput ?? '';
          }
          next.lastUpdated = partial.lastUpdated ?? Date.now();
          return {
            sessionSnapshots: {
              ...state.sessionSnapshots,
              [sessionId]: next,
            },
          };
        });
      },

      clearSessionSnapshot: (sessionId: string) => {
        if (!sessionId) return;
        set(state => {
          if (!state.sessionSnapshots[sessionId]) {
            return state;
          }
          const nextSnapshots = { ...state.sessionSnapshots };
          delete nextSnapshots[sessionId];
          return { sessionSnapshots: nextSnapshots };
        });
      },
    }),
    {
      name: 'agent-session-streaming',
      storage: createJSONStorage(resolveStorage),
      partialize: state => ({
        activeSessions: state.activeSessions,
        liveStreams: state.liveStreams,
        sessionSnapshots: state.sessionSnapshots,
      }),
    }
  )
);
