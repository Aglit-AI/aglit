import type { AgentConfig, ToolResultMeta } from '@aglit-ai/types';
import type { PausedToolService } from '../approvals/paused-tool-service';

/** Device-owned storage; HTTP selectors cannot construct this capability. */
export interface HistoryStorage {
  readonly userDataPath: string;
  get<T>(database: string, key: string): Promise<T | null>;
  put<T>(database: string, key: string, value: T): Promise<void>;
  list(database: string, prefix?: string): Promise<string[]>;
  delete(database: string, key: string): Promise<void>;
  getFullFilePath(segments: string[], options?: { ensureDirectory?: boolean; ensureParent?: boolean }): string;
}
export interface HistoryLiveStreams {
  getStreamStateAsync(employeeId: string, sessionId: string): Promise<Record<string, unknown>>;
}
export type HistoryApprovals = Pick<PausedToolService, 'getSessionPausedAction' | 'hasExecutionOwner' | 'getSessionPendingApprovals'>;
export interface HistoryTasks {
  getTask(taskId: string): Promise<{ name?: string; requestedByEmail?: string | null } | null>;
  syncChatSessionTaskMetadata(sessionId: string, updates: { title: string }): Promise<unknown>;
  applyChatSessionTaskLifecycleEvent(sessionId: string, event: 'user_message', text: string): Promise<unknown>;
}
export interface HistoryMetrics {
  time<T>(name: string, operation: () => Promise<T>, tags?: Record<string, unknown>): Promise<T>;
  recordMetric(name: string, duration: number): void;
}
/** Composition hooks only. History parsing, persistence and resource checks stay in the runtime. */
export interface ChatHistoryRuntimeBindings {
  resolveTaskCreationActor?(input: { taskId: string; employeeId: string; sessionId: string }): Promise<
    Pick<NonNullable<ToolResultMeta['taskLifecycle']>, 'actorLabel' | 'navigation'> | undefined
  >;
  listAgents(includeHidden: boolean): Promise<AgentConfig[]>;
  getAgent(employeeId: string): Promise<AgentConfig | null>;
  closeTerminalSession(sessionId: string): Promise<unknown>;
  emitEventToSession(sessionId: string, event: Record<string, unknown>): unknown;
  isSessionActive(sessionId: string): boolean;
  wasSessionFinalized(sessionId: string): boolean;
  resolveCanonicalToolAppIcon(appId: string | null | undefined, icon: string | null | undefined): string | null;
}
