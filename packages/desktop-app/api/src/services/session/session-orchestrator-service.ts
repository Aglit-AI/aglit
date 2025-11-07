import type { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';

import {
  ActiveSessionSnapshot,
  AgentConfig,
  TerminalSecuritySettings,
} from '@aglit-ai/types';
import { PathManager } from '../../utils/path-manager';
import { appendSessionContext, readSessionConfig } from '../../utils/session-config-utils';

import { buildSystemPromptWithAssets } from '../agent/agent-asset-utils';
import type { AgentManagementService } from '../agent/agent-management-service';
import type { AgentMemoryService } from '../agent/agent-memory-service';
import type { TerminalProfileService } from '../profile/terminal-profile-service';
import type {
  ProviderAdapter,
  StreamEventContext,
  StreamEventResult,
} from '../provider/adapters/base-adapter';
import { ClaudeAdapter } from '../provider/adapters/claude-adapter';
import { CodexAdapter } from '../provider/adapters/codex-adapter';
import { ProviderInvocationService } from '../provider/provider-invocation-service';

export type ProviderIdentifier = 'claude' | 'codex';

export interface ProviderInvocationRequest {
  provider: ProviderIdentifier;
  agentId: string;
  sessionId: string;
  sessionPath: string;
  prompt?: string;
  launchInteractiveTerminal?: boolean;
  agentConfig?: AgentConfig | null;
  providerArgs?: string[];
  additionalEnv?: Record<string, string>;
  workingDirectory?: string;
  toolCatalogSection?: string | null;
}

export interface ProviderInvocationHandle {
  provider: ProviderIdentifier;
  stdout: EventEmitter;
  stderr: EventEmitter;
  onExit: (listener: (code: number | null, signal: NodeJS.Signals | null) => void) => void;
  onError: (listener: (error: Error) => void) => void;
  kill: (signal?: NodeJS.Signals) => void;
  cleanup: () => Promise<void>;
  pid?: number;
  displayCommand: string;
  requiresContainer: boolean;
  write?: (chunk: string) => void;
  resize?: (dimensions: { cols: number; rows: number }) => void;
}

interface ProviderInvocationRegistryEntry {
  process?: { kill: (signal?: NodeJS.Signals) => void };
  agentId: string;
  startTime: number;
  sessionId?: string;
  writeEvent?: (event: Record<string, unknown>) => void;
  subscribers?: Set<(event: Record<string, unknown>) => void>;
  terminate?: (signal?: NodeJS.Signals) => void;
  pid?: number;
  status?: 'active' | 'stopped' | 'ended';
  lastActivity?: number;
  agentName?: string;
  title?: string;
  provider?: string;
  endedAt?: number;
  cleanupScheduledAt?: number;
  cleanupReason?: string;
}

const activeProviderInvocations = new Map<string, ProviderInvocationRegistryEntry>();
const invocationCleanupTimers = new Map<string, NodeJS.Timeout>();
const DEFAULT_REGISTRY_RETENTION_MS = 2 * 60 * 1000; // keep registry entry for 2 minutes post-stop

// Callback for when active sessions change
let onActiveSessionsChange: (() => void) | null = null;

type ElectronNotificationConstructor = typeof import('electron').Notification;
let cachedNotificationCtor: ElectronNotificationConstructor | null | false = null;
const notifiedSessions = new Set<string>();

const showSessionNotification = (title: string, body: string, silent = true) => {
  if (cachedNotificationCtor === false) {
    return;
  }

  if (cachedNotificationCtor === null) {
    try {
      const electron = require('electron') as typeof import('electron');
      cachedNotificationCtor = electron.Notification;
    } catch (error) {
      console.warn('⚠️ [SessionOrchestratorService] Native notifications unavailable:', error);
      cachedNotificationCtor = false;
      return;
    }
  }

  const NotificationCtor = cachedNotificationCtor;
  if (!NotificationCtor || !NotificationCtor.isSupported()) {
    cachedNotificationCtor = false;
    return;
  }

  try {
    const notification = new NotificationCtor({
      title,
      body,
      silent,
      timeoutType: 'default',
    });
    notification.show();
  } catch (error) {
    console.warn('⚠️ [SessionOrchestratorService] Failed to display notification:', error);
  }
};

const truncateForNotification = (value: string, maxLength = 96): string => {
  if (!value || value.trim().length === 0) {
    return '';
  }
  const normalized = value.trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
};

const buildCompletionBody = (entry?: ProviderInvocationRegistryEntry): string => {
  const agentLabel = entry?.agentName?.trim();
  const requestLabel = truncateForNotification(entry?.title ?? '', 120);
  const agentPrefix = agentLabel && agentLabel.length > 0 ? `Agent ${agentLabel}` : 'The agent';
  if (requestLabel && requestLabel.length > 0) {
    return `${agentPrefix} finished user request of "${requestLabel}".`;
  }
  return `${agentPrefix} finished the requested task.`;
};

const buildStartBody = (entry?: ProviderInvocationRegistryEntry): string => {
  const agentLabel = entry?.agentName?.trim();
  const agentDisplay = agentLabel && agentLabel.length > 0 ? agentLabel : 'the agent';
  return `Please avoid using this computer while the ${agentDisplay} agent completes the task.`;
};

const notifySessionStart = (entry: ProviderInvocationRegistryEntry) => {
  if (!entry.sessionId) {
    return;
  }
  if (notifiedSessions.has(entry.sessionId)) {
    return;
  }
  notifiedSessions.add(entry.sessionId);
  showSessionNotification('Aglit AI is using the desktop', buildStartBody(entry), true);
};

const notifySessionEnd = (entry?: ProviderInvocationRegistryEntry) => {
  const sessionId = entry?.sessionId;
  if (!sessionId || !notifiedSessions.has(sessionId)) {
    return;
  }
  notifiedSessions.delete(sessionId);
  showSessionNotification('Agent finished', buildCompletionBody(entry), true);
};

export function setActiveSessionsChangeCallback(callback: () => void): void {
  onActiveSessionsChange = callback;
}

export function notifyActiveSessionsChanged(): void {
  console.log('🔔 [SessionOrchestratorService] notifyActiveSessionsChanged called');
  if (onActiveSessionsChange) {
    console.log('🔔 [SessionOrchestratorService] Broadcasting to subscribers');
    onActiveSessionsChange();
  } else {
    console.warn('⚠️ [SessionOrchestratorService] No callback registered!');
  }
}

const ACTIVE_INVOCATIONS_DIR = path.join(
  os.homedir(),
  '.aglit-ai',
  'runtime',
  'active-provider-invocations'
);

interface PersistedInvocationEntry {
  streamId: string;
  agentId: string;
  sessionId?: string;
  startTime: number;
  pid?: number;
  status?: 'active' | 'stopped' | 'ended';
}

const sanitizeStreamIdForFilename = (streamId: string): string =>
  streamId.replace(/[^a-zA-Z0-9_-]+/g, '_');

const ensureActiveInvocationDir = () => {
  try {
    fs.mkdirSync(ACTIVE_INVOCATIONS_DIR, { recursive: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      console.warn(
        '⚠️ [ProviderInvocationRegistry] Failed to create active invocation dir:',
        error
      );
    }
  }
};

const getInvocationPath = (streamId: string): string => {
  ensureActiveInvocationDir();
  return path.join(
    ACTIVE_INVOCATIONS_DIR,
    `${sanitizeStreamIdForFilename(streamId || 'stream')}.json`
  );
};

const persistActiveInvocationRecord = (
  streamId: string,
  entry: ProviderInvocationRegistryEntry
) => {
  try {
    const record: PersistedInvocationEntry = {
      streamId,
      agentId: entry.agentId,
      sessionId: entry.sessionId,
      startTime: entry.startTime,
      pid: entry.pid,
    };
    fs.writeFileSync(getInvocationPath(streamId), JSON.stringify(record, null, 2), 'utf8');
  } catch (error) {
    console.warn('⚠️ [ProviderInvocationRegistry] Failed to persist invocation record:', error);
  }
};

const removePersistedInvocationRecord = (streamId: string) => {
  try {
    fs.unlinkSync(getInvocationPath(streamId));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(
        '⚠️ [ProviderInvocationRegistry] Failed to remove persisted invocation record:',
        error
      );
    }
  }
};

const isProcessAlive = (pid?: number): boolean => {
  if (!pid || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') {
      return true;
    }
    return false;
  }
};

const readPersistedInvocationRecords = (): PersistedInvocationEntry[] => {
  ensureActiveInvocationDir();
  try {
    const files = fs.readdirSync(ACTIVE_INVOCATIONS_DIR);
    const records: PersistedInvocationEntry[] = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const fullPath = path.join(ACTIVE_INVOCATIONS_DIR, file);
      try {
        const contents = fs.readFileSync(fullPath, 'utf8');
        const parsed = JSON.parse(contents) as PersistedInvocationEntry;
        if (parsed && typeof parsed.streamId === 'string' && parsed.streamId.trim().length > 0) {
          records.push(parsed);
        }
      } catch (error) {
        console.warn(
          `⚠️ [ProviderInvocationRegistry] Failed to parse persisted invocation record ${file}:`,
          error
        );
      }
    }
    return records;
  } catch (error) {
    console.warn(
      '⚠️ [ProviderInvocationRegistry] Failed to read persisted invocation directory:',
      error
    );
    return [];
  }
};

export const removePersistedInvocationsForSession = (sessionId: string): number => {
  if (!sessionId) {
    return 0;
  }

  const records = readPersistedInvocationRecords();
  let removed = 0;

  for (const record of records) {
    if (record.sessionId === sessionId) {
      removePersistedInvocationRecord(record.streamId);
      removed += 1;
    }
  }

  if (removed > 0) {
    console.log(
      `🧹 [ProviderInvocationRegistry] Removed ${removed} persisted invocation record(s) for session ${sessionId}`
    );
  }

  return removed;
};

const hydrateActiveInvocationsFromDisk = () => {
  const records = readPersistedInvocationRecords();
  if (records.length === 0) {
    return;
  }

  records.forEach(record => {
    if (!record.streamId || activeProviderInvocations.has(record.streamId)) {
      return;
    }
    if (!isProcessAlive(record.pid)) {
      removePersistedInvocationRecord(record.streamId);
      return;
    }

    const killFn = (signal?: NodeJS.Signals) => {
      if (!record.pid) {
        return;
      }
      try {
        process.kill(record.pid, signal);
      } catch (error) {
        console.warn(
          `⚠️ [ProviderInvocationRegistry] Failed to kill hydrated process ${record.pid}:`,
          error
        );
      }
    };

    activeProviderInvocations.set(record.streamId, {
      agentId: record.agentId,
      startTime: record.startTime ?? Date.now(),
      sessionId: record.sessionId,
      process: record.pid ? { kill: killFn } : undefined,
      terminate: killFn,
      pid: record.pid,
    });
    console.log(
      `♻️ [ProviderInvocationRegistry] Hydrated active invocation ${record.streamId} (agent=${record.agentId}, pid=${record.pid ?? 'unknown'})`
    );
  });
};

// Disabled: Hydrating sessions on app restart causes auto-resume bugs where:
// 1. Sessions appear "active" in UI but stdout/stderr are not reconnected
// 2. Frontend polls /provider-invocations/active and shows zombie sessions
// 3. Users see incomplete sessions that can't be interacted with
// Instead, sessions should only be tracked while the app is running.
// hydrateActiveInvocationsFromDisk();

const clearCleanupTimer = (streamId: string) => {
  const timer = invocationCleanupTimers.get(streamId);
  if (timer) {
    clearTimeout(timer);
    invocationCleanupTimers.delete(streamId);
  }
};

const scheduleInvocationCleanup = (
  streamId: string,
  delayMs: number,
  metadata?: { reason?: string }
) => {
  if (!streamId) {
    return;
  }
  clearCleanupTimer(streamId);
  const timer = setTimeout(() => {
    invocationCleanupTimers.delete(streamId);
    unregisterProviderInvocation(streamId);
  }, Math.max(delayMs, 1000));
  invocationCleanupTimers.set(streamId, timer);

  const entry = activeProviderInvocations.get(streamId);
  if (entry) {
    entry.cleanupScheduledAt = Date.now() + Math.max(delayMs, 1000);
    entry.cleanupReason = metadata?.reason ?? entry.cleanupReason ?? 'unknown';
    activeProviderInvocations.set(streamId, entry);
    console.log(
      `⏳ [ProviderInvocationRegistry] Scheduled cleanup for ${streamId} in ${Math.max(delayMs, 1000)}ms (reason=${entry.cleanupReason})`
    );
  }
};

export function registerProviderInvocation(
  streamId: string,
  entry: ProviderInvocationRegistryEntry,
  options: { persist?: boolean } = {}
): void {
  if (!streamId) {
    return;
  }
  clearCleanupTimer(streamId);
  const existing = activeProviderInvocations.get(streamId);
  const entryWithStatus: ProviderInvocationRegistryEntry = {
    ...(existing ?? {}),
    ...entry,
    status: entry.status ?? existing?.status ?? 'active',
  };
  activeProviderInvocations.set(streamId, entryWithStatus);

  if (entryWithStatus.status === 'active' && entryWithStatus.sessionId) {
    // Allow a fresh desktop warning even if a previous run of the same session
    // has not finished its deferred cleanup yet.
    if (notifiedSessions.delete(entryWithStatus.sessionId)) {
      console.log(
        `🔁 [ProviderInvocationRegistry] Reset desktop warning for session ${entryWithStatus.sessionId}`
      );
    }
  }

  console.log(
    `📌 [ProviderInvocationRegistry] registerProviderInvocation streamId=${streamId} sessionId=${entryWithStatus.sessionId ?? 'unknown'} status=${entryWithStatus.status}`
  );

  notifySessionStart(entryWithStatus);

  if (options.persist !== false) {
    persistActiveInvocationRecord(streamId, entryWithStatus);
  }
  // Notify subscribers that active sessions changed
  if (onActiveSessionsChange) {
    onActiveSessionsChange();
  }
}

function unregisterProviderInvocation(
  streamId: string,
  options: { persist?: boolean } = {}
): void {
  if (!streamId) {
    return;
  }
  clearCleanupTimer(streamId);
  const existing = activeProviderInvocations.get(streamId);
  if (existing) {
    console.log(
      `🧹 [ProviderInvocationRegistry] unregisterProviderInvocation streamId=${streamId} sessionId=${existing.sessionId ?? 'unknown'} status=${existing.status ?? 'unknown'}`
    );
    const stack = new Error().stack;
    if (stack) {
      console.log(
        `🧭 [ProviderInvocationRegistry] unregister call stack: ${stack
          .split('\n')
          .slice(2, 8)
          .join(' | ')}`
      );
    }
  } else {
    console.log(
      `🧹 [ProviderInvocationRegistry] unregisterProviderInvocation called for missing streamId=${streamId}`
    );
  }
  activeProviderInvocations.delete(streamId);
  notifySessionEnd(existing);
  if (options.persist !== false) {
    removePersistedInvocationRecord(streamId);
  }
  // Notify subscribers that active sessions changed
  if (onActiveSessionsChange) {
    onActiveSessionsChange();
  }
}

export function updateProviderInvocation(
  streamId: string,
  patch: Partial<ProviderInvocationRegistryEntry>,
  options: { persist?: boolean } = {}
): ProviderInvocationRegistryEntry | undefined {
  if (!streamId) {
    return undefined;
  }

  const existing = activeProviderInvocations.get(streamId);
  if (!existing) {
    console.warn(
      `⚠️ [ProviderInvocationRegistry] Attempted to update missing invocation streamId=${streamId}`
    );
    return undefined;
  }

  const updated: ProviderInvocationRegistryEntry = {
    ...existing,
    ...patch,
  };
  activeProviderInvocations.set(streamId, updated);

  console.log(
    `📝 [ProviderInvocationRegistry] Updated streamId=${streamId} status=${updated.status ?? 'unknown'}`
  );

  if (options.persist !== false) {
    persistActiveInvocationRecord(streamId, updated);
  }

  if (patch.status && patch.status !== existing.status && onActiveSessionsChange) {
    onActiveSessionsChange();
  }

  return updated;
}

export function cleanupProviderInvocationsForSession(
  sessionId: string | undefined,
  options: {
    persist?: boolean;
    force?: boolean;
    delayMs?: number;
    reason?: string;
  } = {}
): number {
  if (!sessionId) {
    return 0;
  }

  const {
    persist = false,
    force = false,
    delayMs = DEFAULT_REGISTRY_RETENTION_MS,
    reason = 'session_stop',
  } = options;

  let removed = 0;
  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    if (entry.sessionId === sessionId) {
      removed += 1;

      const updatedEntry: ProviderInvocationRegistryEntry = {
        ...entry,
        status: entry.status === 'active' ? 'ended' : entry.status ?? 'ended',
        lastActivity: Date.now(),
        endedAt: entry.endedAt ?? Date.now(),
        cleanupReason: reason,
      };

      activeProviderInvocations.set(streamId, updatedEntry);
      notifySessionEnd(updatedEntry);

      if (persist !== false) {
        persistActiveInvocationRecord(streamId, updatedEntry);
      }

      if (force) {
        unregisterProviderInvocation(streamId, { persist });
      } else {
        scheduleInvocationCleanup(streamId, delayMs, { reason });
      }
    }
  }

  if (removed === 0) {
    console.log(
      `ℹ️ [ProviderInvocationRegistry] No active invocations found for session ${sessionId} during cleanup`
    );
  }

  return removed;
}

export function killProviderInvocation(
  streamId: string,
  signal: NodeJS.Signals = 'SIGTERM'
): boolean {
  const entry = activeProviderInvocations.get(streamId);
  if (!entry) {
    console.log(
      `⚠️ [ProviderInvocationRegistry] No active process found for streamId: ${streamId}`
    );
    return false;
  }

  const { process, agentId, terminate } = entry;

  try {
    console.log(
      `🛑 [ProviderInvocationRegistry] Killing CLI process for agent ${agentId}, streamId: ${streamId}`
    );
    const stack = new Error().stack;
    if (stack) {
      console.log(
        `🧭 [ProviderInvocationRegistry] killProviderInvocation caller: ${stack
          .split('\n')
          .slice(2, 8)
          .join(' | ')}`
      );
    }

    // Mark session as stopped in registry
    entry.status = 'stopped';
    persistActiveInvocationRecord(streamId, entry);

    // Notify SSE subscribers that session status changed
    notifyActiveSessionsChanged();

    // Send completion event to all subscribers before killing
    const completionEvent = {
      type: 'session_stop',
      reason: 'cancelled',
      message: 'Session terminated by user',
      timestamp: new Date().toISOString(),
      status: 'stopped',
    };

    // Notify primary writeEvent
    if (typeof entry.writeEvent === 'function') {
      try {
        entry.writeEvent(completionEvent);
      } catch (err) {
        console.warn('⚠️ [ProviderInvocationRegistry] Failed to send completion to primary writeEvent:', err);
      }
    }

    // Notify all subscribers
    if (entry.subscribers && entry.subscribers.size > 0) {
      console.log(`📢 [ProviderInvocationRegistry] Sending completion to ${entry.subscribers.size} subscribers`);
      for (const subscriber of entry.subscribers) {
        try {
          subscriber(completionEvent);
        } catch (err) {
          console.warn('⚠️ [ProviderInvocationRegistry] Failed to send completion to subscriber:', err);
        }
      }
      // Clear all subscribers
      entry.subscribers.clear();
    }

    if (typeof terminate === 'function') {
      terminate(signal);
    }

    if (process && typeof process.kill === 'function') {
      process.kill(signal);
      setTimeout(() => {
        if (activeProviderInvocations.has(streamId)) {
          console.log(
            `⚠️ [ProviderInvocationRegistry] Force killing process for streamId: ${streamId}`
          );
          try {
            process.kill('SIGKILL');
          } catch (killError) {
            console.warn(
              '⚠️ [ProviderInvocationRegistry] Failed to force kill process:',
              killError
            );
          }
        }
      }, 2000);
    }

    updateProviderInvocation(streamId, {
      status: 'stopped',
      lastActivity: Date.now(),
    });

    return true;
  } catch (error) {
    console.error(
      `❌ [ProviderInvocationRegistry] Failed to kill process for streamId ${streamId}:`,
      error
    );
    return false;
  }
}

const appendToolCatalog = (
  basePrompt: string | undefined,
  catalog: string | null | undefined
): string | undefined => {
  if (!catalog) {
    return basePrompt;
  }
  if (!basePrompt || basePrompt.trim().length === 0) {
    return catalog;
  }
  return `${basePrompt}\n\n${catalog}`;
};

export function getActiveProviderInvocations(): ActiveSessionSnapshot[] {
  const result: ActiveSessionSnapshot[] = [];

  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    result.push({
      streamId,
      agentId: entry.agentId,
      sessionId: entry.sessionId,
      startTime: entry.startTime,
      status: entry.status ?? 'active',
      lastActivity: entry.lastActivity,
      agentName: entry.agentName,
      title: entry.title,
      provider: entry.provider,
    });
  }

  return result;
}

export function getProviderInvocationEntry(streamId: string): ProviderInvocationRegistryEntry | undefined {
  return activeProviderInvocations.get(streamId);
}

export function addSubscriber(
  streamId: string,
  subscriber: (event: Record<string, unknown>) => void
): boolean {
  const entry = activeProviderInvocations.get(streamId);
  if (!entry) {
    return false;
  }

  if (!entry.subscribers) {
    entry.subscribers = new Set();
  }

  entry.subscribers.add(subscriber);
  console.log(`✅ [ProviderInvocationRegistry] Added subscriber to stream: ${streamId} (total: ${entry.subscribers.size})`);
  return true;
}

export function removeSubscriber(
  streamId: string,
  subscriber: (event: Record<string, unknown>) => void
): boolean {
  const entry = activeProviderInvocations.get(streamId);
  if (!entry?.subscribers) {
    return false;
  }

  const removed = entry.subscribers.delete(subscriber);
  if (removed) {
    console.log(`🔌 [ProviderInvocationRegistry] Removed subscriber from stream: ${streamId} (remaining: ${entry.subscribers.size})`);
  }
  return removed;
}

/**
 * Broadcast event to ONLY subscribers (not the primary writeEvent)
 * Use this to avoid infinite loops when the caller IS the primary writeEvent
 */
export function broadcastToSubscribers(streamId: string, event: Record<string, unknown>): boolean {
  const entry = activeProviderInvocations.get(streamId);
  if (!entry?.subscribers || entry.subscribers.size === 0) {
    return false;
  }

  let emitted = false;
  for (const subscriber of entry.subscribers) {
    try {
      subscriber(event);
      emitted = true;
    } catch (error) {
      console.warn('⚠️ [ProviderInvocationRegistry] Failed to broadcast to subscriber:', error);
    }
  }

  return emitted;
}

export function emitEventToProcess(streamId: string, event: Record<string, unknown>): boolean {
  const entry = activeProviderInvocations.get(streamId);
  if (!entry) {
    return false;
  }

  let emitted = false;

  // Emit to primary writeEvent (backward compatibility - original connection)
  if (typeof entry.writeEvent === 'function') {
    try {
      entry.writeEvent(event);
      emitted = true;
    } catch (error) {
      console.warn('⚠️ [ProviderInvocationRegistry] Failed to emit event to primary writeEvent:', error);
    }
  }

  // Broadcast to all subscribers (reconnected connections)
  if (entry.subscribers && entry.subscribers.size > 0) {
    for (const subscriber of entry.subscribers) {
      try {
        subscriber(event);
        emitted = true;
      } catch (error) {
        console.warn('⚠️ [ProviderInvocationRegistry] Failed to emit event to subscriber:', error);
      }
    }
  }

  return emitted;
}

export function emitEventToSession(
  sessionId: string | undefined,
  event: Record<string, unknown>
): boolean {
  if (!sessionId) {
    return false;
  }

  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    if (entry.sessionId === sessionId) {
      const emitted = emitEventToProcess(streamId, event);
      if (!emitted) {
        console.warn(
          `⚠️ [ProviderInvocationRegistry] Failed to emit event to process streamId=${streamId} sessionId=${sessionId} type=${String(
            (event as any)?.type ?? 'unknown'
          )}`
        );
      }
      return emitted;
    }
  }

  const eventType = typeof (event as any)?.type === 'string' ? (event as any).type : 'unknown';
  console.warn(
    `⚠️ [ProviderInvocationRegistry] No active session found for sessionId: ${sessionId} (event=${eventType})`
  );
  if (activeProviderInvocations.size > 0) {
    const sessions = Array.from(activeProviderInvocations.entries()).map(([id, entry]) => ({
      streamId: id,
      sessionId: entry.sessionId,
      status: entry.status,
    }));
    console.warn('⚠️ [ProviderInvocationRegistry] Active sessions snapshot:', sessions);
  } else {
    console.warn('⚠️ [ProviderInvocationRegistry] Active session registry is empty.');
  }

  return false;
}

export function killProcessBySessionId(
  sessionId: string | undefined,
  signal: NodeJS.Signals = 'SIGTERM'
): boolean {
  if (!sessionId) {
    return false;
  }

  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    if (entry.sessionId === sessionId) {
      return killProviderInvocation(streamId, signal);
    }
  }

  return false;
}

@injectable()
export class SessionOrchestratorService {
  private readonly codexAdapter: CodexAdapter;
  private readonly claudeAdapter: ClaudeAdapter;

  constructor(
    @inject('AgentManagementService')
    private readonly agentManagementService: AgentManagementService,
    @inject('TerminalProfileService')
    private readonly terminalProfileService: TerminalProfileService,
    @inject('AgentMemoryService')
    private readonly memoryService: AgentMemoryService,
    @inject('ProviderInvocationService')
    private readonly providerInvocationService: ProviderInvocationService
  ) {
    this.codexAdapter = new CodexAdapter();
    this.claudeAdapter = new ClaudeAdapter();
  }

  private getProviderAdapter(provider: ProviderIdentifier): ProviderAdapter {
    switch (provider) {
      case 'claude':
        return this.claudeAdapter;
      case 'codex':
        return this.codexAdapter;
      default:
        throw new Error(`Unsupported provider: ${provider}`);
    }
  }

  handleStreamEvent(
    provider: ProviderIdentifier,
    event: any,
    context: StreamEventContext
  ): StreamEventResult | null {
    const adapter = this.getProviderAdapter(provider);
    if (typeof adapter.handleStreamEvent !== 'function') {
      return null;
    }

    try {
      return adapter.handleStreamEvent(event, context) ?? null;
    } catch (error) {
      console.warn(
        `⚠️ [SessionOrchestratorService] handleStreamEvent error for provider ${provider}:`,
        error
      );
      return null;
    }
  }

  async startInvocation(request: ProviderInvocationRequest): Promise<ProviderInvocationHandle> {
    const { agentId, sessionId, sessionPath, workingDirectory, prompt, additionalEnv } = request;

    const agentConfig = request.agentConfig ?? (await this.safeFetchAgent(agentId));

    const agentProvider = agentConfig?.provider as ProviderIdentifier | undefined;
    const effectiveProvider = request.provider || agentProvider || 'claude';

    if (agentProvider && agentProvider !== request.provider) {
      console.log(
        `🔄 [SessionOrchestratorService] Agent ${agentId} configured to use provider: ${agentProvider}, but using requested provider: ${request.provider} (CLI/API takes precedence)`
      );
    }

    const provider = effectiveProvider;
    const cwd = workingDirectory ? path.resolve(workingDirectory) : path.resolve(sessionPath);

    if (!fsExistsSync(sessionPath)) {
      throw new Error(`Session path does not exist: ${sessionPath}`);
    }

    await this.ensureAgentAssetsSymlink(sessionPath, agentId);

    const baseEnv = this.buildBaseEnv(sessionPath, sessionId, additionalEnv);
    if (process.env.AGLIT_DEBUG_CLI === '1') {
      baseEnv.RUST_BACKTRACE = baseEnv.RUST_BACKTRACE || '1';
    }
    const nodeExecutable = PathManager.getNodeExecutablePath();
    const appPath = PathManager.getAppInstallationPath();
    const mcpStandalonePath = PathManager.getMCPStandalonePath();

    return await this.startHostInvocation({
      request,
      agentConfig,
      cwd,
      baseEnv,
      nodeExecutable,
      appPath,
      mcpStandalonePath,
    });
  }

  private async startHostInvocation(params: {
    request: ProviderInvocationRequest;
    agentConfig: AgentConfig | null | undefined;
    cwd: string;
    baseEnv: NodeJS.ProcessEnv;
    nodeExecutable: string;
    appPath: string;
    mcpStandalonePath: string;
  }): Promise<ProviderInvocationHandle> {
    const { request, cwd, baseEnv, nodeExecutable, appPath, mcpStandalonePath, agentConfig } =
      params;

    const { provider, agentId, sessionId, sessionPath, prompt } = request;

    console.log(
      `🚀 [SessionOrchestratorService] Starting provider invocation for ${sessionId} using ${provider} (host execution)`
    );

    const hostHomeDir = os.homedir();
    const cleanupCallbacks: Array<() => Promise<void>> = [];
    const terminateCallbacks: Array<(signal?: NodeJS.Signals) => Promise<void>> = [];

    const terminalProfileSummary = await this.buildTerminalProfileSummary(agentConfig, sessionPath);
    const effectivePrompt = this.mergePromptWithTerminalSummary(prompt, terminalProfileSummary);

    const sessionConfig = readSessionConfig(sessionPath);
    const sessionContext =
      typeof sessionConfig?.context === 'string' ? sessionConfig.context : null;

    let rawSystemPrompt: string | undefined;

    if (!prompt && agentConfig) {
      // Load memories for the agent when building the interactive system message
      let memories: any[] = [];
      try {
        memories = await this.memoryService.listMemories(agentConfig.id);
      } catch (error) {
        console.warn(
          `⚠️ [SessionOrchestratorService] Failed to load memories for agent ${agentConfig.id}:`,
          error
        );
      }

      rawSystemPrompt = buildSystemPromptWithAssets(agentConfig, memories);
      rawSystemPrompt = appendToolCatalog(rawSystemPrompt, request.toolCatalogSection ?? null);
    }

    rawSystemPrompt = appendSessionContext(rawSystemPrompt, sessionContext);

    let interactiveSystemPrefill: string | null = null;
    if (!prompt && rawSystemPrompt && rawSystemPrompt.trim().length > 0) {
      const systemMessage = `System: ${rawSystemPrompt.trim()}`;
      interactiveSystemPrefill =
        this.mergePromptWithTerminalSummary(systemMessage, terminalProfileSummary) ??
        systemMessage;
    }

    const providerArgs = this.computeProviderArgs(provider, request.providerArgs ?? []);

    this.writePromptDebugEntry(sessionPath, {
      timestamp: new Date().toISOString(),
      provider,
      agentId,
      sessionId,
      mode: prompt ? 'one-shot' : 'interactive',
      prompt: effectivePrompt,
      systemPrefill: interactiveSystemPrefill,
    });

    const adapter = this.getProviderAdapter(provider);
    const sanitized = adapter.sanitizeArgs(providerArgs, effectivePrompt);
    const commandSpec = adapter.getCommandSpec(nodeExecutable, sanitized);
    const { commandExecutable, commandArgs } = commandSpec;

    if (!sanitized.isInteractive) {
      interactiveSystemPrefill = null;
    }

    const invocationEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      AGLIT_MCP_USE_LOCAL_SERVICES: '0', // Use remote mode: forward to Desktop app HTTP API
    };

    const appNodeModules = path.join(appPath, 'node_modules');
    if (!invocationEnv.NODE_PATH && fsExistsSync(appNodeModules)) {
      invocationEnv.NODE_PATH = appNodeModules;
    }

    if (terminalProfileSummary) {
      invocationEnv.AGLIT_TERMINAL_PROFILE_SUMMARY = terminalProfileSummary;
    }

    const displayCommand = `${commandExecutable} ${this.stringifyArgs(commandArgs)}`;
    const hostEnv: NodeJS.ProcessEnv = {
      ...invocationEnv,
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_SESSION_PATH_OVERRIDE: sessionPath,
      AGLIT_SESSION_PATH_HOST: sessionPath,
      PWD: cwd,
    };

    const providerEnv = adapter.buildEnvironment({
      sessionPath,
      sessionId,
      agentId,
      workingDirectory: cwd,
      terminalProfileSummary,
    });
    Object.assign(hostEnv, providerEnv);

    let codexHomeOverride: { homeDir: string; codexDir: string; codexConfigDir: string } | null =
      null;
    if (provider === 'codex') {
      codexHomeOverride = this.prepareCodexSessionHome(sessionPath, hostHomeDir);
      hostEnv.ORIG_HOME = hostHomeDir;
      hostEnv.HOME = codexHomeOverride.homeDir;
      hostEnv.CODEX_HOME = codexHomeOverride.codexDir;
      hostEnv.CODEX_CONFIG_DIR = codexHomeOverride.codexConfigDir;
    }

    if (provider === 'claude') {
      let claudeConfigDir = hostEnv.CLAUDE_CONFIG_DIR;
      if (!claudeConfigDir || claudeConfigDir.trim().length === 0) {
        claudeConfigDir = path.join(hostHomeDir, '.claude');
        hostEnv.CLAUDE_CONFIG_DIR = claudeConfigDir;
      }
      console.log(
        `[SessionOrchestratorService] Claude will use config directory: ${claudeConfigDir}`
      );

      try {
        fs.mkdirSync(claudeConfigDir, { recursive: true, mode: 0o700 });
      } catch (error) {
        console.warn('⚠️ [SessionOrchestratorService] Failed to ensure Claude config dir:', error);
      }

      const projectConfigPath = path.join(
        claudeConfigDir,
        'projects',
        agentId,
        `${sessionId}.jsonl`
      );
      hostEnv.CLAUDE_PROJECT_LOG_PATH = projectConfigPath;

      hostEnv.HOME = hostEnv.HOME || hostHomeDir;
    }

    hostEnv.CI = hostEnv.CI || '1';
    hostEnv.CLAUDE_DISABLE_TUI = '1';

    adapter.prepareSession(agentId, sessionId, sessionPath, cwd);

    const configEnv: Record<string, string> = {
      AGLIT_MCP_USE_LOCAL_SERVICES: '0', // Use remote mode: forward to Desktop app HTTP API
    };
    for (const [key, value] of Object.entries(providerEnv)) {
      if (typeof value === 'string') {
        configEnv[key] = value;
      }
    }
    if (terminalProfileSummary) {
      configEnv.AGLIT_TERMINAL_PROFILE_SUMMARY = terminalProfileSummary;
    }

    const configHomeDirs =
      provider === 'codex'
        ? new Set<string>([
            codexHomeOverride?.homeDir ||
              (typeof hostEnv.HOME === 'string' && hostEnv.HOME.trim().length > 0
                ? hostEnv.HOME.trim()
                : hostHomeDir),
          ])
        : new Set<string>([hostHomeDir]);
    if (provider !== 'codex' && hostEnv.HOME && typeof hostEnv.HOME === 'string') {
      const trimmed = hostEnv.HOME.trim();
      if (trimmed.length > 0) {
        configHomeDirs.add(trimmed);
      }
    }

    for (const homeDir of configHomeDirs) {
      if (!homeDir) {
        continue;
      }
      adapter.writeConfigToHost({
        agentId,
        sessionId,
        sessionPath,
        mcpStandalonePath,
        appPath,
        hostHomeDir: homeDir,
        env: configEnv,
      });
    }

    const debugSpawnPath =
      process.env.AGLIT_DEBUG_CLI === '1' ? path.join(sessionPath, '.spawn-debug.json') : null;
    if (debugSpawnPath) {
      try {
        fs.writeFileSync(
          debugSpawnPath,
          JSON.stringify(
            {
              command: commandExecutable,
              args: commandArgs,
              env: hostEnv,
              cwd,
              generatedAt: new Date().toISOString(),
            },
            null,
            2
          ),
          'utf8'
        );
      } catch (error) {
        console.warn('⚠️ [SessionOrchestratorService] Failed to write spawn debug info:', error);
      }
    }

    const handle = this.providerInvocationService.spawnInvocation({
      provider,
      command: commandExecutable,
      args: commandArgs,
      env: hostEnv,
      cwd,
      displayCommand,
      cleanupFn: async () => {
        for (const cleanupCallback of cleanupCallbacks) {
          await cleanupCallback();
        }
      },
      terminateFn: async signal => {
        for (const terminateCallback of terminateCallbacks) {
          await terminateCallback(signal);
        }
      },
    });

    if (interactiveSystemPrefill && handle.write) {
      const payload = `${interactiveSystemPrefill.trimEnd()}\n\n`;
      try {
        const preview =
          interactiveSystemPrefill.length > 120
            ? `${interactiveSystemPrefill.slice(0, 120)}…`
            : interactiveSystemPrefill;
        console.log(
          `📝 [SessionOrchestratorService] Prefilling system prompt for interactive session ${sessionId} (${interactiveSystemPrefill.length} chars)`
        );
        if (process.env.AGLIT_DEBUG_CLI === '1') {
          console.log(`[SessionOrchestratorService] System prompt preview: ${preview}`);
        }
        handle.write?.(payload);
      } catch (error) {
        console.warn(
          '⚠️ [SessionOrchestratorService] Failed to prefill system prompt for interactive session:',
          error
        );
      }
    }

    return handle;
  }

  // Legacy no-op hooks retained so existing consumers compiling against the old API keep working.
  async prewarmContainerResources(_params: {
    agentId: string;
    sessionId: string;
    sessionPath: string;
    containerId: string;
    containerRuntime: 'podman' | 'docker';
    containerWorkingDirectory: string;
    hostWorkingDirectory?: string;
  }): Promise<void> {
    return;
  }

  async cleanupPrewarmedResources(_sessionId: string): Promise<void> {
    return;
  }

  private prepareCodexSessionHome(
    sessionPath: string,
    hostHomeDir: string
  ): { homeDir: string; codexDir: string; codexConfigDir: string } {
    const root = path.join(sessionPath, '.codex-home');
    const codexDir = path.join(root, '.codex');
    const codexConfigDir = path.join(root, '.config', 'codex');

    fs.mkdirSync(codexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(codexConfigDir, { recursive: true, mode: 0o700 });

    const sourceCodexDir = path.join(hostHomeDir, '.codex');

    const copyIfExists = (relativePath: string) => {
      const source = path.join(sourceCodexDir, relativePath);
      const target = path.join(codexDir, relativePath);
      if (!fs.existsSync(source)) {
        return;
      }
      try {
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
        fs.copyFileSync(source, target);
      } catch (error) {
        console.warn(
          `⚠️ [SessionOrchestratorService] Failed to copy Codex credential ${relativePath}:`,
          error
        );
      }
    };

    copyIfExists('auth.json');
    copyIfExists('version.json');

    return {
      homeDir: root,
      codexDir,
      codexConfigDir,
    };
  }

  private computeProviderArgs(provider: ProviderIdentifier, baseArgs: string[]): string[] {
    const args = [...baseArgs];
    const enforceMcpOnly = true;

    const hasFlag = (candidates: string[]): boolean =>
      args.some(arg => candidates.some(flag => arg === flag || arg.startsWith(`${flag}=`)));

    if (provider === 'claude') {
      if (enforceMcpOnly && !hasFlag(['--allowed-tools', '--allowedTools'])) {
        args.push('--allowed-tools=MCP');
      }

      if (enforceMcpOnly) {
        const claudeDisallowed = [
          'Bash',
          'Read',
          'Write',
          'Edit',
          'Glob',
          'Grep',
          'WebFetch',
          'WebSearch',
          'Task',
          'TodoWrite',
        ].join(',');
        args.push(`--disallowed-tools=${claudeDisallowed}`);
      }

      return args;
    }

    if (provider === 'codex') {
      const ensureConfigOverride = (key: string, value: string) => {
        const directMatch = args.some(arg => arg.startsWith('--config=') || arg.startsWith('-c='));
        if (directMatch) {
          for (const arg of args) {
            if ((arg.startsWith('--config=') || arg.startsWith('-c=')) && arg.includes(`${key}=`)) {
              return;
            }
          }
        }

        for (let i = 0; i < args.length; i++) {
          const current = args[i];
          if (current === '--config' || current === '-c') {
            const next = args[i + 1];
            if (typeof next === 'string' && next.startsWith(`${key}=`)) {
              return;
            }
            i += 1;
          }
        }

        args.push('--config', `${key}=${value}`);
      };

      if (enforceMcpOnly) {
        ensureConfigOverride('experimental_use_exec_command_tool', 'false');
        ensureConfigOverride('experimental_use_unified_exec_tool', 'false');
        ensureConfigOverride('tools.command.enabled', 'false');
        ensureConfigOverride('tools.exec.enabled', 'false');
        ensureConfigOverride('tools.bash.enabled', 'false');
        ensureConfigOverride('exec_command.enabled', 'false');
        ensureConfigOverride('shell.enabled', 'false');
        ensureConfigOverride('shell_environment_policy.inherit', '"none"');
      }

      ensureConfigOverride('sandbox_permissions', '[]');

      return args;
    }

    return args;
  }

  private spawnInvocation(options: {
    provider: ProviderIdentifier;
    command: string;
    args: string[];
    env: NodeJS.ProcessEnv;
    cwd: string;
    displayCommand: string;
    cleanupFn: () => Promise<void>;
    terminateFn: (signal?: NodeJS.Signals) => Promise<void>;
  }): ProviderInvocationHandle {
    return this.providerInvocationService.spawnInvocation(options);
  }

  private async safeFetchAgent(agentId: string): Promise<AgentConfig | null> {
    try {
      return await this.agentManagementService.getAgent(agentId);
    } catch (error) {
      console.warn('⚠️ [SessionOrchestratorService] Failed to fetch agent config:', error);
      return null;
    }
  }

  private writePromptDebugEntry(
    sessionPath: string,
    entry: {
      timestamp: string;
      provider: ProviderIdentifier;
      agentId: string;
      sessionId: string;
      mode: 'one-shot' | 'interactive';
      prompt?: string | null;
      systemPrefill?: string | null;
    }
  ): void {
    try {
      const logPath = path.join(sessionPath, 'prompt-debug.jsonl');
      const payload = JSON.stringify(entry);
      fs.appendFileSync(logPath, `${payload}\n`, 'utf8');
    } catch (error) {
      console.warn('⚠️ [SessionOrchestratorService] Failed to write prompt debug entry:', error);
    }
  }

  private mergePromptWithTerminalSummary(
    prompt: string | undefined,
    summary: string | null
  ): string | undefined {
    if (typeof prompt === 'undefined' || prompt === null) {
      return prompt;
    }

    if (!summary || summary.trim().length === 0) {
      return prompt;
    }

    const trimmedSummary = summary.trim();
    if (typeof prompt === 'string' && this.promptAlreadyContainsSummary(prompt, trimmedSummary)) {
      return prompt;
    }

    if (typeof prompt === 'string' && prompt.length > 0) {
      return `${trimmedSummary}\n\n${prompt}`;
    }

    return trimmedSummary;
  }

  private promptAlreadyContainsSummary(prompt: string, summary: string): boolean {
    const normalizedPrompt = prompt.trimStart();
    if (normalizedPrompt.startsWith(summary)) {
      return true;
    }

    const normalizedSummary = summary.replace(/\r\n/g, '\n');
    const normalizedPromptSummary = normalizedPrompt.replace(/\r\n/g, '\n');
    return normalizedPromptSummary.startsWith(normalizedSummary);
  }

  private async buildTerminalProfileSummary(
    agentConfig: AgentConfig | null | undefined,
    sessionPath: string
  ): Promise<string | null> {
    const securitySettings = await this.resolveTerminalSecuritySettings(agentConfig);
    if (!securitySettings) {
      const defaultSummary = [
        'Environment policies:',
        `- Working directory: ${sessionPath} (session workspace)`,
        '- Read access: session workspace only',
        '- Write access: session workspace only',
        '- Allowed commands: default safe commands',
        '- Network: Proxy via host networking (default)',
        '- Forwarded ports: No forwarded ports',
      ].join('\n');
      return defaultSummary;
    }

    const workingDirectory =
      securitySettings.workingDirectory?.trim() || `${sessionPath} (session workspace)`;
    const readLabel = this.formatList(
      securitySettings.allowedReadDirectories,
      'Default session directories'
    );
    const writeLabel = this.formatList(
      securitySettings.allowedWriteDirectories,
      'Default session directories'
    );
    const commandLabel = this.formatCommands(securitySettings.allowedCommands);
    const networkLabel = this.describeNetworkAccess(securitySettings.networkAccess);
    const portsLabel = this.formatPortMappings(securitySettings.portMappings);

    return [
      'Environment policies:',
      `- Working directory: ${workingDirectory}`,
      `- Read access: ${readLabel}`,
      `- Write access: ${writeLabel}`,
      `- Allowed commands: ${commandLabel}`,
      `- Network: ${networkLabel}`,
      `- Forwarded ports: ${portsLabel}`,
    ].join('\n');
  }

  private async resolveTerminalSecuritySettings(
    agentConfig?: AgentConfig | null
  ): Promise<TerminalSecuritySettings | null> {
    if (!agentConfig) {
      return null;
    }

    const terminalProfileId = agentConfig.securityConfig?.terminalProfileId;
    if (terminalProfileId) {
      try {
        const profile = await this.terminalProfileService.getProfile(terminalProfileId);
        const profileSettings = profile?.settings?.securitySettings;
        if (profileSettings) {
          return profileSettings;
        }
      } catch (error) {
        console.warn(
          `⚠️ [SessionOrchestratorService] Failed to load terminal profile ${terminalProfileId}:`,
          error
        );
      }
    }

    const configWithSettings = agentConfig as AgentConfig & {
      securitySettings?: TerminalSecuritySettings | null;
    };
    if (configWithSettings.securitySettings) {
      return configWithSettings.securitySettings;
    }

    return null;
  }

  private formatList(values: string[] | undefined, fallbackLabel: string): string {
    if (!values || values.length === 0) {
      return fallbackLabel;
    }
    if (values.includes('*')) {
      return 'All locations';
    }
    return values.join(', ');
  }

  private formatCommands(values: string[] | undefined): string {
    if (!values || values.length === 0) {
      return 'Default safe commands';
    }
    if (values.includes('*')) {
      return 'All commands allowed';
    }
    if (values.length <= 12) {
      return values.join(', ');
    }
    const head = values.slice(0, 12).join(', ');
    return `${head}, … (+${values.length - 12} more)`;
  }

  private formatPortMappings(
    mappings: Array<{ hostPort: number; containerPort: number; protocol?: string }> | undefined
  ): string {
    if (!mappings || mappings.length === 0) {
      return 'No forwarded ports';
    }
    const rendered = mappings.map(mapping => {
      const protocol = mapping.protocol?.toLowerCase() === 'udp' ? '/udp' : '';
      return `${mapping.hostPort}:${mapping.containerPort}${protocol}`;
    });
    if (rendered.length <= 8) {
      return rendered.join(', ');
    }
    return `${rendered.slice(0, 8).join(', ')}, … (+${rendered.length - 8} more)`;
  }

  private describeNetworkAccess(value: string | undefined): string {
    switch (value) {
      case 'host':
        return 'Host network (full access to host interfaces)';
      case 'none':
        return 'Isolated network (no external connectivity)';
      case 'proxy':
      default:
        return 'Proxy via host networking (uses same VPN/proxy as host)';
    }
  }

  private buildBaseEnv(
    sessionPath: string,
    sessionId: string,
    additionalEnv?: Record<string, string>
  ): NodeJS.ProcessEnv {
    const base: Record<string, string> = {
      ...process.env,
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_SESSION_PATH_OVERRIDE: sessionPath,
      AGLIT_SESSION_ID: sessionId,
      AGLIT_AI_PATH: PathManager.getAppInstallationPath(),
      AGLIT_CLI_EMBEDDED: '1',
      IS_AGLIT_DESKTOP_APP_SESSION: 'true',
      PYTHONUNBUFFERED: '1',
      NODE_NO_READLINE: '1',
    };

    if (!base.TERM) {
      base.TERM = 'dumb';
    }
    if (!base.AGLIT_SUPPRESS_STORAGE_LOGS) {
      base.AGLIT_SUPPRESS_STORAGE_LOGS = '1';
    }

    if (additionalEnv) {
      for (const [key, value] of Object.entries(additionalEnv)) {
        if (typeof value === 'string') {
          base[key] = value;
        }
      }
    }

    return base;
  }

  private stringifyArgs(args: string[]): string {
    return args.map(arg => (arg.includes(' ') ? this.escapeShellArg(arg) : arg)).join(' ');
  }

  private escapeShellArg(value: string): string {
    return `'${value.replace(/'/g, "'\\''")}'`;
  }

  private async ensureAgentAssetsSymlink(sessionPath: string, agentId: string): Promise<void> {
    try {
      const aglitHome = path.join(os.homedir(), '.aglit-ai');
      const agentAssetsDir = path.join(aglitHome, 'agents', agentId, 'assets');
      const symlinkPath = path.join(sessionPath, 'agent_assets');

      if (!fsExistsSync(agentAssetsDir)) {
        fs.mkdirSync(agentAssetsDir, { recursive: true });
      }

      if (fsExistsSync(symlinkPath)) {
        try {
          const linkTarget = fs.readlinkSync(symlinkPath);
          if (path.resolve(linkTarget) === path.resolve(agentAssetsDir)) {
            return;
          }
          fs.unlinkSync(symlinkPath);
        } catch {
          try {
            fs.rmSync(symlinkPath, { recursive: true, force: true });
          } catch (error) {
            console.warn(
              '⚠️ [SessionOrchestratorService] Failed to remove existing agent_assets entry:',
              error
            );
          }
        }
      }

      fs.symlinkSync(agentAssetsDir, symlinkPath, 'junction');
      console.log(
        `🔗 [SessionOrchestratorService] Created symlink: ${symlinkPath} -> ${agentAssetsDir}`
      );
    } catch (error) {
      console.warn(`⚠️ [SessionOrchestratorService] Failed to create agent assets symlink:`, error);
    }
  }
}

function fsExistsSync(target: string): boolean {
  try {
    fs.accessSync(target, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}
