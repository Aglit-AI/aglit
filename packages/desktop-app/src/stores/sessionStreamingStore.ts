import { SessionConversation, SessionPausedAction } from '@aglit-ai/types';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { StateStorage } from 'zustand/middleware';

import { SessionStreamType, StreamMedia } from '../types/sessionStreamTypes';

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
  streamingOutput?: string | null;
  streamingUpdatedAt?: number;
  isStreaming?: boolean;
  hasPendingApproval?: boolean;
  pausedAction?: PausedActionInput;
}

interface ActiveSessionEntry extends Omit<ActiveSessionMetadata, 'pausedAction'> {
  startedAt: number;
  pausedAction?: ActivePausedAction | null;
  status?: 'active' | 'completed';
  streamingOutput?: string;
  streamingUpdatedAt?: number;
  isStreaming?: boolean;
}

interface SessionViewSnapshot {
  conversation: SessionConversation | null;
  streamingOutput: string;
  pendingToolApproval?: SessionPausedAction | null;
  lastUpdated?: number;
}

interface ActiveSessionSnapshot {
  agentId: string;
  streamId: string;
  sessionId?: string;
  startTime?: number;
  lastActivity?: number;
  agentName?: string;
  title?: string;
}

type LiveStreamMedia = StreamMedia;

interface LiveStreamEntry {
  streamId: string;
  title: string;
  media: LiveStreamMedia;
  streamType: SessionStreamType;
  updatedAt?: number;
  toolName?: string | null;
  format?: string;
  status?: 'running' | 'ended' | 'completed' | 'error';
}

type SessionLiveStreamMap = Record<string, LiveStreamEntry>;

interface SessionStreamingState {
  activeSessions: Record<string, ActiveSessionEntry>;
  liveStreams: Record<string, SessionLiveStreamMap>;
  markActive: (sessionId: string, metadata?: ActiveSessionMetadata) => void;
  markComplete: (sessionId: string) => void;
  replaceSessionId: (currentId: string, nextId: string) => void;
  isActive: (sessionId: string) => boolean;
  updateLiveStream: (sessionId: string, entry: LiveStreamEntry | null) => void;
  clearLiveStream: (sessionId: string, streamId?: string) => void;
  clearAll: () => void;
  cleanupOldSessions: () => void;
  syncActiveSessions: (snapshots: ActiveSessionSnapshot[]) => void;
  sessionSnapshots: Record<string, SessionViewSnapshot>;
  setSessionSnapshot: (sessionId: string, snapshot: SessionViewSnapshot) => void;
  updateSessionSnapshot: (sessionId: string, partial: Partial<SessionViewSnapshot>) => void;
  clearSessionSnapshot: (sessionId: string) => void;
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
      liveStreams: {},
      sessionSnapshots: {},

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

          const toSessionPausedAction = (
            value: PausedActionInput | ActivePausedAction | SessionPausedAction | null | undefined
          ): SessionPausedAction | null | undefined => {
            if (typeof value === 'undefined') {
              return undefined;
            }
            if (value === null) {
              return null;
            }
            if (value instanceof Object && 'createdAt' in value && value.createdAt instanceof Date) {
              return value as SessionPausedAction;
            }
            const source = value as ActivePausedAction;
            const toDate = (input: string | number | Date | undefined): Date | undefined => {
              if (!input) return undefined;
              if (input instanceof Date) return input;
              const candidate = new Date(input);
              return Number.isNaN(candidate.getTime()) ? undefined : candidate;
            };
            return {
              id: source.id,
              type: 'tool',
              status: source.status,
              createdAt: toDate(source.createdAt) ?? new Date(),
              updatedAt: toDate(source.updatedAt),
              agentId: source.agentId,
              sessionId: source.sessionId,
              tool: {
                name: source.tool?.name || 'tool',
                resolvedId: source.tool?.resolvedId ?? null,
                arguments: source.tool?.arguments ?? {},
              },
              message: source.message,
            };
          };

          const existingEntry = state.activeSessions[sessionId];
          const startedAt = existingEntry?.startedAt ?? Date.now();
          const {
            pausedAction: pausedActionInput,
            streamingOutput: streamingOutputInput,
            streamingUpdatedAt,
            isStreaming,
            ...metadataWithoutPaused
          } = (metadata ?? {}) as ActiveSessionMetadata;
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
            ...(metadataWithoutPaused as Omit<ActiveSessionMetadata, 'pausedAction' | 'streamingOutput'>),
            startedAt,
            lastActivity: metadataWithoutPaused.lastActivity ?? Date.now(),
            streamId:
              metadataWithoutPaused.streamId !== undefined
                ? metadataWithoutPaused.streamId
                : (existingEntry?.streamId ?? null),
            hasPendingApproval,
            status: 'active',
          };

          if (!nextEntry.streamId) {
            delete nextEntry.streamId; // avoid storing nulls in persisted state
          }

          let normalizedOutput: string | undefined;
          if (streamingOutputInput !== undefined) {
            normalizedOutput =
              typeof streamingOutputInput === 'string' ? streamingOutputInput : '';
            nextEntry.streamingOutput = normalizedOutput;
            nextEntry.streamingUpdatedAt =
              typeof streamingUpdatedAt === 'number' ? streamingUpdatedAt : Date.now();
          } else if (typeof streamingUpdatedAt === 'number') {
            nextEntry.streamingUpdatedAt = streamingUpdatedAt;
          } else if (streamingOutputInput === null) {
            delete nextEntry.streamingOutput;
            delete nextEntry.streamingUpdatedAt;
          }

          if (typeof isStreaming === 'boolean') {
            if (isStreaming) {
              nextEntry.isStreaming = true;
            } else {
              delete nextEntry.isStreaming;
            }
          } else if (
            streamingOutputInput !== undefined &&
            (!nextEntry.streamingOutput || nextEntry.streamingOutput.length === 0)
          ) {
            delete nextEntry.isStreaming;
          }

          const pausedActionValue =
            normalizedPausedAction !== undefined
              ? normalizedPausedAction
              : existingEntry?.pausedAction;

          const streamIdProvided = Object.prototype.hasOwnProperty.call(
            metadataWithoutPaused,
            'streamId'
          );

          const providedStreamingOutput =
            typeof streamingOutputInput === 'string'
              ? streamingOutputInput
              : streamingOutputInput ?? '';
          const hasStreamingOutput =
            (providedStreamingOutput && providedStreamingOutput.trim().length > 0) ||
            (existingEntry?.streamingOutput && existingEntry.streamingOutput.trim().length > 0);

          const shouldDropEntry =
            streamIdProvided &&
            metadataWithoutPaused.streamId === null &&
            !hasPendingApproval &&
            (pausedActionValue ?? null) === null &&
            !hasStreamingOutput &&
            !(isStreaming === true || nextEntry.isStreaming === true);

          if (shouldDropEntry) {
            const nextActiveSessions = { ...state.activeSessions };
            delete nextActiveSessions[sessionId];
            console.log('📡 [SessionStreamingStore] pruned inactive session', { sessionId });
            return {
              activeSessions: nextActiveSessions,
              liveStreams: state.liveStreams,
              sessionSnapshots: state.sessionSnapshots,
            };
          }

          console.log('📡 [SessionStreamingStore] markActive', {
            sessionId,
            hasPendingApproval,
            streamId: nextEntry.streamId,
            pausedAction: pausedActionValue,
            metadata: metadataWithoutPaused,
            streamingOutput: nextEntry.streamingOutput,
            isStreaming: nextEntry.isStreaming,
          });

          if (pausedActionValue !== undefined) {
            nextEntry.pausedAction = pausedActionValue;
          } else {
            delete (nextEntry as any).pausedAction;
          }

          const existingSnapshot = state.sessionSnapshots[sessionId];
          let snapshotChanged = false;
          const nextSnapshot: SessionViewSnapshot =
            existingSnapshot != null
              ? { ...existingSnapshot }
              : {
                  conversation: null,
                  streamingOutput: '',
                  pendingToolApproval: null,
                  lastUpdated: Date.now(),
                };
          if (!existingSnapshot) {
            snapshotChanged = true;
          }

          if (normalizedOutput !== undefined) {
            if (nextSnapshot.streamingOutput !== normalizedOutput) {
              nextSnapshot.streamingOutput = normalizedOutput;
              snapshotChanged = true;
            }
            nextSnapshot.lastUpdated =
              typeof streamingUpdatedAt === 'number' ? streamingUpdatedAt : Date.now();
          } else if (
            typeof streamingUpdatedAt === 'number' &&
            typeof nextSnapshot.lastUpdated !== 'number'
          ) {
            nextSnapshot.lastUpdated = streamingUpdatedAt;
          }

          if (normalizedPausedAction !== undefined) {
            const pausedValue = toSessionPausedAction(normalizedPausedAction) ?? null;
            if (
              (nextSnapshot.pendingToolApproval?.id ?? null) !== (pausedValue?.id ?? null) ||
              nextSnapshot.pendingToolApproval?.status !== pausedValue?.status
            ) {
              nextSnapshot.pendingToolApproval = pausedValue;
              snapshotChanged = true;
            }
            nextSnapshot.lastUpdated = Date.now();
          } else if (pausedActionInput === null && nextSnapshot.pendingToolApproval !== null) {
            nextSnapshot.pendingToolApproval = null;
            nextSnapshot.lastUpdated = Date.now();
            snapshotChanged = true;
          }

          return {
            activeSessions: {
              ...state.activeSessions,
              [sessionId]: nextEntry,
            },
            liveStreams: state.liveStreams,
            sessionSnapshots: snapshotChanged
              ? {
                  ...state.sessionSnapshots,
                  [sessionId]: { ...nextSnapshot },
                }
              : state.sessionSnapshots,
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

          // Mark session as completed instead of deleting it
          // This allows streams to persist after session ends
          const next = { ...state.activeSessions };
          const updatedEntry: ActiveSessionEntry = {
            ...next[sessionId],
            status: 'completed',
            lastActivity: Date.now(),
            streamingOutput: '',
            streamingUpdatedAt: Date.now(),
            isStreaming: false,
          };
          delete (updatedEntry as Partial<ActiveSessionEntry>).streamId;
          next[sessionId] = updatedEntry;

          const nextSnapshots = { ...state.sessionSnapshots };
          if (nextSnapshots[sessionId]) {
            nextSnapshots[sessionId] = {
              ...nextSnapshots[sessionId],
              streamingOutput: '',
              pendingToolApproval: null,
              lastUpdated: Date.now(),
            };
          }

          // Preserve live streams and mark placeholders as gracefully stopped
          const nextStreams = { ...state.liveStreams };
          const sessionStreams = nextStreams[sessionId];
          if (sessionStreams) {
            const updatedStreams: SessionLiveStreamMap = {};
            Object.entries(sessionStreams).forEach(([streamId, stream]) => {
              const media = stream.media;
              const isPlaceholder =
                media?.kind === 'text' &&
                (media.text?.includes('Connecting to') || media.text?.includes('Waiting for live content'));

              if (isPlaceholder && media?.kind === 'text') {
                const trimmedText = media.text ? media.text.trim() : '';
                const stopMessage =
                  trimmedText && !trimmedText.toLowerCase().includes('stream stopped')
                    ? `${trimmedText}\nStream stopped before any content was received.`
                    : trimmedText || 'Stream stopped before any content was received.';
                updatedStreams[streamId] = {
                  ...stream,
                  media: {
                    ...media,
                    text: stopMessage,
                    metadata: {
                      ...(media.metadata ?? {}),
                      statusMessage: 'stopped',
                      closedAt: new Date().toISOString(),
                    },
                  },
                  status: 'ended',
                  updatedAt: Date.now(),
                };
              } else {
                updatedStreams[streamId] = {
                  ...stream,
                  status: stream.status ?? 'completed',
                  updatedAt: stream.updatedAt ?? Date.now(),
                };
              }
            });

            if (Object.keys(updatedStreams).length > 0) {
              nextStreams[sessionId] = updatedStreams;
            } else {
              delete nextStreams[sessionId];
            }
          }

          return { activeSessions: next, liveStreams: nextStreams, sessionSnapshots: nextSnapshots };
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

          return { activeSessions: next, liveStreams: nextStreams, sessionSnapshots: nextSnapshots };
        });
      },

      isActive: (sessionId: string) => {
        const session = get().activeSessions[sessionId];
        // Session is considered "active" if it exists (even if completed)
        // This allows streams to persist after completion
        return Boolean(session);
      },

      updateLiveStream: (sessionId: string, entry: LiveStreamEntry | null) => {
        if (!sessionId) {
          return;
        }
        set(state => {
          const next: Record<string, SessionLiveStreamMap> = { ...state.liveStreams };
          const targetStreams = next[sessionId] ? { ...next[sessionId] } : {};

          if (!entry) {
            if (next[sessionId]) {
              delete next[sessionId];
            }
            return { liveStreams: next };
          }

          const isBrowserConsoleEntry =
            entry.streamType === 'browser' &&
            ((entry.streamId && entry.streamId.includes(':browser_console')) ||
              (entry.media?.metadata &&
                typeof entry.media.metadata === 'object' &&
                (entry.media.metadata as Record<string, unknown>).streamSubtype === 'browser_console'));

          if (isBrowserConsoleEntry) {
            const consoleStreamId =
              entry.streamId && entry.streamId.trim().length > 0
                ? entry.streamId
                : `${sessionId}:browser_console`;

            if (consoleStreamId && targetStreams[consoleStreamId]) {
              delete targetStreams[consoleStreamId];
            }

            if (Object.keys(targetStreams).length === 0) {
              delete next[sessionId];
            } else {
              next[sessionId] = targetStreams;
            }

            return { liveStreams: next };
          }

          const lowerToolName = entry.toolName ? entry.toolName.toLowerCase() : '';
          const treatedAsTerminal =
            entry.streamType === 'terminal' ||
            lowerToolName.includes('terminal_open_terminal_stream') ||
            lowerToolName.includes('terminal_type') ||
            lowerToolName.includes('terminal');

          let streamId = entry.streamId || 'default';
          if (treatedAsTerminal) {
            streamId = `${sessionId}:terminal`;
          }

          const existing = state.liveStreams[sessionId]?.[streamId];
          const terminalTitle = 'Terminal';
          const fallbackFormat = treatedAsTerminal ? ('ansi' as const) : ('plain' as const);
          const media =
            entry.media ??
            existing?.media ??
            ({
              kind: 'text',
              text: 'Stream connection established. Waiting for live content…',
              label: treatedAsTerminal ? terminalTitle : entry.title ?? existing?.title ?? 'Live Stream',
              format: fallbackFormat,
            } as LiveStreamMedia);

          let mergedMedia = media;
          if (
            treatedAsTerminal &&
            media.kind === 'text' &&
            existing?.media?.kind === 'text' &&
            entry.media?.kind === 'text' &&
            entry.media.text
          ) {
            const previousText = existing.media.text ?? '';
            const incomingText = entry.media.text;
            const appended =
              previousText && incomingText
                ? `${previousText.trimEnd()}\n${incomingText}`
                : incomingText || previousText;
            mergedMedia = {
              ...existing.media,
              ...entry.media,
              text: appended,
            };
          }

          if (treatedAsTerminal && mergedMedia.kind === 'text') {
            mergedMedia = {
              ...mergedMedia,
              label:
                mergedMedia.label && mergedMedia.label.trim().length > 0
                  ? mergedMedia.label
                  : terminalTitle,
              format: 'ansi' as const,
            };
          }

          const normalizedTitle = treatedAsTerminal
            ? terminalTitle
            : entry.title ?? existing?.title ?? 'Live Stream';

          const normalizedToolName = treatedAsTerminal
            ? 'terminal'
            : entry.toolName !== undefined
              ? entry.toolName
              : existing?.toolName ?? null;

          const normalizedStreamType = treatedAsTerminal
            ? 'terminal'
            : entry.streamType ?? existing?.streamType ?? 'other';

          const merged: LiveStreamEntry = {
            streamId,
            title: normalizedTitle,
            media: mergedMedia,
            streamType: normalizedStreamType,
            updatedAt: entry.updatedAt ?? existing?.updatedAt ?? Date.now(),
            toolName: normalizedToolName,
            format: entry.format ?? existing?.format,
            status: entry.status ?? existing?.status ?? 'running',
          };

          targetStreams[streamId] = merged;
          if (treatedAsTerminal) {
            Object.keys(targetStreams).forEach(id => {
              if (id !== streamId && targetStreams[id]?.streamType === 'terminal') {
                delete targetStreams[id];
              }
            });
          }
          if (Object.keys(targetStreams).length === 0) {
            delete next[sessionId];
          } else {
            next[sessionId] = targetStreams;
          }

          return { liveStreams: next };
        });
      },

      clearLiveStream: (sessionId: string, streamId?: string) => {
        if (!sessionId) {
          return;
        }
        set(state => {
          const existing = state.liveStreams[sessionId];
          if (!existing) {
            return state;
          }

          const next: Record<string, SessionLiveStreamMap> = { ...state.liveStreams };

          if (streamId) {
            const streams = { ...existing };
            if (!streams[streamId]) {
              return state;
            }
            delete streams[streamId];
            if (Object.keys(streams).length === 0) {
              delete next[sessionId];
            } else {
              next[sessionId] = streams;
            }
            return { liveStreams: next };
          }

          delete next[sessionId];
          return { liveStreams: next };
        });
      },

      clearAll: () => set({ activeSessions: {}, liveStreams: {}, sessionSnapshots: {} }),

      cleanupOldSessions: () => {
        set(state => {
          const now = Date.now();
          const MAX_COMPLETED_SESSION_AGE = 12 * 60 * 60 * 1000; // 12 hours

          const next = { ...state.activeSessions };
          const nextStreams = { ...state.liveStreams };
          const nextSnapshots = { ...state.sessionSnapshots };
          let cleaned = false;

          Object.entries(next).forEach(([sessionId, session]) => {
            if (
              session.status === 'completed' &&
              now - (session.lastActivity ?? 0) > MAX_COMPLETED_SESSION_AGE
            ) {
              console.log('📡 [SessionStreamingStore] Cleaning up old completed session', {
                sessionId,
                age: now - (session.lastActivity ?? 0),
              });
              delete next[sessionId];
              delete nextStreams[sessionId];
              delete nextSnapshots[sessionId];
              cleaned = true;
            }
          });

          if (!cleaned) {
            return state;
          }

          return { activeSessions: next, liveStreams: nextStreams, sessionSnapshots: nextSnapshots };
        });
      },

      syncActiveSessions: (snapshots: ActiveSessionSnapshot[]) => {
        set(state => {
          const nextSessions: Record<string, ActiveSessionEntry> = { ...state.activeSessions };
          const nextStreams: Record<string, SessionLiveStreamMap> = { ...state.liveStreams };
          const nextSnapshots: Record<string, SessionViewSnapshot> = { ...state.sessionSnapshots };
          const seen = new Set<string>();
          const now = Date.now();

          snapshots.forEach(snapshot => {
            const sessionId = snapshot.sessionId || snapshot.streamId;
            if (!sessionId) {
              return;
            }

            seen.add(sessionId);
            const existing = nextSessions[sessionId];
            const startedAt = existing?.startedAt ?? snapshot.startTime ?? now;
            const agentName =
              snapshot.agentName ??
              existing?.agentName ??
              snapshot.agentId ??
              existing?.agentId;

            nextSessions[sessionId] = {
              ...existing,
              agentId: snapshot.agentId || existing?.agentId || 'unknown-agent',
              agentName,
              title: snapshot.title ?? existing?.title ?? 'Active session',
              streamId: snapshot.streamId || existing?.streamId,
              startedAt,
              lastActivity: snapshot.lastActivity ?? existing?.lastActivity ?? now,
              status: 'active',
              hasPendingApproval: existing?.hasPendingApproval ?? false,
            };
          });

          Object.keys(nextSessions).forEach(sessionId => {
            if (!seen.has(sessionId) && nextSessions[sessionId]?.status !== 'completed') {
              delete nextSessions[sessionId];
              delete nextStreams[sessionId];
              delete nextSnapshots[sessionId];
            }
          });

          return {
            activeSessions: nextSessions,
            liveStreams: nextStreams,
            sessionSnapshots: nextSnapshots,
          };
        });
      },

      setSessionSnapshot: (sessionId: string, snapshot: SessionViewSnapshot) => {
        if (!sessionId) {
          return;
        }
        set(state => {
          const nextSnapshots = { ...state.sessionSnapshots };
          const existing = nextSnapshots[sessionId];
          nextSnapshots[sessionId] = {
            conversation: snapshot.conversation ?? existing?.conversation ?? null,
            streamingOutput:
              typeof snapshot.streamingOutput === 'string'
                ? snapshot.streamingOutput
                : existing?.streamingOutput ?? '',
            pendingToolApproval: snapshot.pendingToolApproval ?? existing?.pendingToolApproval,
            lastUpdated: snapshot.lastUpdated ?? Date.now(),
          };
          return { sessionSnapshots: nextSnapshots };
        });
      },

      updateSessionSnapshot: (sessionId: string, partial: Partial<SessionViewSnapshot>) => {
        if (!sessionId) {
          return;
        }
        set(state => {
          const existing = state.sessionSnapshots[sessionId] ?? {
            conversation: null,
            streamingOutput: '',
            pendingToolApproval: null,
            lastUpdated: Date.now(),
          };
          const nextSnapshots = {
            ...state.sessionSnapshots,
            [sessionId]: {
              conversation: Object.prototype.hasOwnProperty.call(partial, 'conversation')
                ? partial.conversation ?? null
                : existing.conversation ?? null,
              streamingOutput: Object.prototype.hasOwnProperty.call(partial, 'streamingOutput') &&
                typeof partial.streamingOutput === 'string'
                  ? partial.streamingOutput
                  : existing.streamingOutput ?? '',
              pendingToolApproval: Object.prototype.hasOwnProperty.call(
                partial,
                'pendingToolApproval'
              )
                ? partial.pendingToolApproval ?? null
                : existing.pendingToolApproval ?? null,
              lastUpdated: partial.lastUpdated ?? Date.now(),
            },
          };
          return { sessionSnapshots: nextSnapshots };
        });
      },

      clearSessionSnapshot: (sessionId: string) => {
        if (!sessionId) {
          return;
        }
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
      storage: createJSONStorage(() => {
        if (typeof window === 'undefined') {
          return fallbackStorage;
        }

        const candidateStorages: Array<{ label: string; storage: Storage | null }> = [
          { label: 'localStorage', storage: window.localStorage },
          { label: 'sessionStorage', storage: window.sessionStorage },
        ];

        for (const { label, storage } of candidateStorages) {
          if (!storage) {
            continue;
          }
          try {
            const probeKey = '__agent-session-streaming__';
            storage.setItem(probeKey, '1');
            storage.removeItem(probeKey);
            if (label === 'sessionStorage') {
              console.warn(
                '⚠️ [SessionStreamingStore] Persisting live streams to sessionStorage as a fallback'
              );
            }
            return storage;
          } catch (error) {
            console.warn(
              `⚠️ [SessionStreamingStore] ${label} unavailable, trying next storage option:`,
              error
            );
          }
        }

        console.warn(
          '⚠️ [SessionStreamingStore] No web storage available, falling back to in-memory store'
        );
        return fallbackStorage;
      }),
      partialize: state => ({
        activeSessions: state.activeSessions,
        liveStreams: state.liveStreams,
        sessionSnapshots: state.sessionSnapshots,
      }),
    }
  )
);

export type {
  ActiveSessionEntry,
  ActiveSessionMetadata,
  ActivePausedAction,
  SessionLiveStreamMap,
  LiveStreamEntry,
  LiveStreamMedia,
  ActiveSessionSnapshot,
  SessionViewSnapshot,
};
