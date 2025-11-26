import type { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container, inject, singleton } from 'tsyringe';

import {
  ActiveSessionSnapshot,
  AgentConfig,
  Provider,
  TerminalSecuritySettings,
} from '@aglit-ai/types';
import { PathManager } from '../../utils/path-manager';
import { appendSessionContext, readSessionConfig } from '../sessions-service';

import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import { BrowserService } from '../core/browser-service';
import { DesktopService } from '../core/desktop-service';
import { DesktopCapturerService } from '../core/desktop-capturer-service';
import { TerminalService } from '../core/terminal-service';
import { FileStorageManager } from '../core/file-storage-manager';

import { buildSystemPromptWithAssets } from '../agent/agent-asset-service';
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
import { GeminiAdapter } from '../provider/adapters/gemini-adapter';
import { QwenAdapter } from '../provider/adapters/qwen-adapter';
import { MockAdapter } from '../provider/adapters/mock-adapter';
import { ProviderInvocationService } from '../provider/provider-invocation-service';

export type ProviderIdentifier = Provider;

export interface ProviderInvocationRequest {
  provider: ProviderIdentifier;
  agentId: string;
  sessionId: string;
  sessionPath: string;
  prompt?: string;
  model?: string | null;
  launchInteractiveTerminal?: boolean;
  agentConfig?: AgentConfig | null;
  providerArgs?: string[];
  additionalEnv?: Record<string, string>;
  workingDirectory?: string;
  toolCatalogSection?: string | null;
  imageAttachment?: {
    path: string;
    mimeType: string;
  };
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
}

const activeProviderInvocations = new Map<string, ProviderInvocationRegistryEntry>();

// Callback for when active sessions change
export type ActiveSessionsChangeReason = 'session-start' | 'session-end' | 'session-refresh';

const activeSessionsChangeListeners = new Set<(reason: ActiveSessionsChangeReason) => void>();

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

const getAgentDisplayName = (entry?: ProviderInvocationRegistryEntry, fallback = 'Aglit AI') => {
  const agentLabel = entry?.agentName?.trim();
  if (agentLabel && agentLabel.length > 0) {
    return agentLabel;
  }
  return fallback;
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
  const agentName = getAgentDisplayName(entry, 'Aglit AI');
  const title =
    agentName === 'Aglit AI'
      ? 'Aglit AI is using the desktop'
      : `${agentName} is using the desktop`;
  showSessionNotification(title, buildStartBody(entry), true);
};

const notifySessionEnd = (entry?: ProviderInvocationRegistryEntry) => {
  const sessionId = entry?.sessionId;
  if (!sessionId || !notifiedSessions.has(sessionId)) {
    return;
  }
  notifiedSessions.delete(sessionId);
  const agentName = getAgentDisplayName(entry, 'Aglit AI');
  const title = agentName === 'Aglit AI' ? 'Agent finished' : `${agentName} finished`;
  showSessionNotification(title, buildCompletionBody(entry), true);
};

export function setActiveSessionsChangeCallback(
  callback: (reason: ActiveSessionsChangeReason) => void
): () => void {
  activeSessionsChangeListeners.add(callback);
  console.log(
    `🔔 [SessionOrchestratorService] Registered active sessions listener (total: ${activeSessionsChangeListeners.size})`
  );
  return () => {
    activeSessionsChangeListeners.delete(callback);
    console.log(
      `🔔 [SessionOrchestratorService] Removed active sessions listener (total: ${activeSessionsChangeListeners.size})`
    );
  };
}

export function notifyActiveSessionsChanged(
  reason: ActiveSessionsChangeReason = 'session-refresh'
): void {
  console.log('🔔 [SessionOrchestratorService] notifyActiveSessionsChanged called', { reason });
  if (activeSessionsChangeListeners.size === 0) {
    console.warn('⚠️ [SessionOrchestratorService] No callback registered!');
    return;
  }
  console.log(
    `🔔 [SessionOrchestratorService] Broadcasting to ${activeSessionsChangeListeners.size} subscriber(s)`
  );
  for (const listener of activeSessionsChangeListeners) {
    try {
      listener(reason);
    } catch (error) {
      console.warn('⚠️ [SessionOrchestratorService] Active sessions callback failed:', error);
    }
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
      // Use unregisterProviderInvocation to remove from BOTH in-memory Map and persisted file
      // This ensures the session is fully cleaned up and doesn't appear in active sessions
      unregisterProviderInvocation(record.streamId);
      removed += 1;
    }
  }

  if (removed > 0) {
    console.log(
      `🧹 [ProviderInvocationRegistry] Removed ${removed} invocation(s) for session ${sessionId}`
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

export function registerProviderInvocation(
  streamId: string,
  entry: ProviderInvocationRegistryEntry,
  options: { persist?: boolean } = {}
): void {
  if (!streamId) {
    return;
  }
  const existing = activeProviderInvocations.get(streamId);
  const entryWithStatus: ProviderInvocationRegistryEntry = {
    ...(existing ?? {}),
    ...entry,
    status: entry.status ?? existing?.status ?? 'active',
  };
  activeProviderInvocations.set(streamId, entryWithStatus);

  notifySessionStart(entryWithStatus);

  if (options.persist !== false) {
    persistActiveInvocationRecord(streamId, entryWithStatus);
  }
  // Notify subscribers that active sessions changed
  notifyActiveSessionsChanged('session-start');
}

export function unregisterProviderInvocation(
  streamId: string,
  options: { persist?: boolean } = {}
): void {
  if (!streamId) {
    return;
  }
  const existing = activeProviderInvocations.get(streamId);
  activeProviderInvocations.delete(streamId);
  notifySessionEnd(existing);
  if (options.persist !== false) {
    removePersistedInvocationRecord(streamId);
  }
  // Notify subscribers that active sessions changed
  notifyActiveSessionsChanged('session-end');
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

  const { process: processHandle, agentId, terminate } = entry;
  const pid = entry.pid;

  try {
    console.log(
      `🛑 [ProviderInvocationRegistry] Killing CLI process for agent ${agentId}, streamId: ${streamId}`
    );

    // Mark session as stopped in registry
    entry.status = 'stopped';
    persistActiveInvocationRecord(streamId, entry);

    // Notify SSE subscribers that session status changed
    notifyActiveSessionsChanged('session-end');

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
        console.warn(
          '⚠️ [ProviderInvocationRegistry] Failed to send completion to primary writeEvent:',
          err
        );
      }
    }

    // Notify all subscribers
    if (entry.subscribers && entry.subscribers.size > 0) {
      console.log(
        `📢 [ProviderInvocationRegistry] Sending completion to ${entry.subscribers.size} subscribers`
      );
      for (const subscriber of entry.subscribers) {
        try {
          subscriber(completionEvent);
        } catch (err) {
          console.warn(
            '⚠️ [ProviderInvocationRegistry] Failed to send completion to subscriber:',
            err
          );
        }
      }
      // Clear all subscribers
      entry.subscribers.clear();
    }

    if (typeof terminate === 'function') {
      terminate(signal);
    }

    if (processHandle && typeof processHandle.kill === 'function') {
      processHandle.kill(signal);
    }

    if (pid && pid > 0) {
      const target = process.platform !== 'win32' ? -pid : pid;
      try {
        console.log(`🧨 [ProviderInvocationRegistry] Sending ${signal} to PID ${pid}`);
        process.kill(target, signal);
      } catch (groupError) {
        console.warn(
          `⚠️ [ProviderInvocationRegistry] Failed to send ${signal} to PID ${pid}:`,
          groupError
        );
      }

      setTimeout(() => {
        if (activeProviderInvocations.has(streamId)) {
          try {
            console.log(
              `⚠️ [ProviderInvocationRegistry] Force killing PID ${pid} for streamId: ${streamId}`
            );
            const killTarget = process.platform !== 'win32' ? -pid : pid;
            process.kill(killTarget, 'SIGKILL');
          } catch (killError) {
            console.warn(
              '⚠️ [ProviderInvocationRegistry] Failed to force kill process:',
              killError
            );
          }
        }
      }, 2000);
    }

    // Keep session in registry with 'stopped' status for replay purposes
    // DO NOT unregister - sessions should remain visible after stopping
    console.log(
      `✅ [ProviderInvocationRegistry] Session stopped but kept in registry for replay: ${streamId}`
    );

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

export function getProviderInvocationEntry(
  streamId: string
): ProviderInvocationRegistryEntry | undefined {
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
  console.log(
    `✅ [ProviderInvocationRegistry] Added subscriber to stream: ${streamId} (total: ${entry.subscribers.size})`
  );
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
    console.log(
      `🔌 [ProviderInvocationRegistry] Removed subscriber from stream: ${streamId} (remaining: ${entry.subscribers.size})`
    );
  }
  return removed;
}

/**
 * Broadcast event to ONLY subscribers (not the primary writeEvent)
 * Use this to avoid infinite loops when the caller IS the primary writeEvent
 */
export function broadcastToSubscribers(streamId: string, event: Record<string, unknown>): boolean {
  const entry = activeProviderInvocations.get(streamId);
  const eventType = event?.type;

  // Debug logging for session_stop events
  if (eventType === 'session_stop') {
    console.log(`📢 [ProviderInvocationRegistry] Broadcasting session_stop to stream: ${streamId}`);
    console.log(
      `📢 [ProviderInvocationRegistry] Entry exists: ${!!entry}, Subscribers: ${entry?.subscribers?.size ?? 0}`
    );
  }

  if (!entry?.subscribers || entry.subscribers.size === 0) {
    if (eventType === 'session_stop') {
      console.warn(
        `⚠️ [ProviderInvocationRegistry] No subscribers for session_stop on stream: ${streamId}`
      );
    }
    return false;
  }

  let emitted = false;
  for (const subscriber of entry.subscribers) {
    try {
      subscriber(event);
      emitted = true;
      if (eventType === 'session_stop') {
        console.log(
          `✅ [ProviderInvocationRegistry] Delivered session_stop to subscriber on stream: ${streamId}`
        );
      }
    } catch (error) {
      console.warn('⚠️ [ProviderInvocationRegistry] Failed to broadcast to subscriber:', error);
    }
  }

  return emitted;
}

export function emitEventToProcess(streamId: string, event: Record<string, unknown>): boolean {
  let entry = activeProviderInvocations.get(streamId);

  // If not found with direct key, try with provider-invocations: prefix
  // This handles backward compatibility where sessions may be registered with the prefix
  if (!entry && !streamId.startsWith('provider-invocations:')) {
    entry = activeProviderInvocations.get(`provider-invocations:${streamId}`);
  }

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
      console.warn(
        '⚠️ [ProviderInvocationRegistry] Failed to emit event to primary writeEvent:',
        error
      );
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

  // Try direct lookup by sessionId as key first
  const directEntry = activeProviderInvocations.get(sessionId);
  if (directEntry) {
    return emitEventToProcess(sessionId, event);
  }

  // Fallback: search by entry.sessionId field
  // Note: We return after the first match to avoid emitting the same event multiple times
  // if there are multiple stream entries for the same session
  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    if (entry.sessionId === sessionId) {
      return emitEventToProcess(streamId, event);
    }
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

export async function waitForSessionCompletion(
  sessionId: string | undefined,
  timeoutMs = 8000
): Promise<boolean> {
  if (!sessionId) {
    return true;
  }

  const start = Date.now();
  const describeActiveInvocations = () => {
    const matches: string[] = [];
    for (const [streamId, entry] of activeProviderInvocations.entries()) {
      if (entry.sessionId === sessionId) {
        const statusLabel =
          entry.status && entry.status.length > 0 ? ` status=${entry.status}` : '';
        const providerLabel = entry.provider ? ` (${entry.provider})` : '';
        const pidLabel = entry.pid ? ` pid=${entry.pid}` : '';
        matches.push(`${streamId}${providerLabel}${statusLabel}${pidLabel}`);
      }
    }
    return matches;
  };

  const initialMatches = describeActiveInvocations();
  if (initialMatches.length > 0) {
    console.log(
      `⏱️ [ProviderInvocationRegistry] Waiting up to ${timeoutMs}ms for session ${sessionId} to finish pending provider invocations: ${initialMatches.join(
        ', '
      )}`
    );
  }

  const hasActiveInvocation = () => {
    for (const entry of activeProviderInvocations.values()) {
      if (entry.sessionId !== sessionId) {
        continue;
      }

      if (entry.status === 'ended') {
        continue;
      }

      if (entry.pid && !isProcessAlive(entry.pid)) {
        continue;
      }

      return true;
    }
    return false;
  };

  while (Date.now() - start < timeoutMs) {
    if (!hasActiveInvocation()) {
      console.log(
        `✅ [ProviderInvocationRegistry] Session ${sessionId} finished all provider invocations during grace period`
      );
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }

  const stillActive = describeActiveInvocations();
  if (stillActive.length > 0) {
    console.log(
      `⚠️ [ProviderInvocationRegistry] Session ${sessionId} still has active provider invocations after ${timeoutMs}ms: ${stillActive.join(
        ', '
      )}`
    );
  }

  return stillActive.length === 0;
}

@singleton()
export class SessionOrchestratorService {
  private readonly codexAdapter: CodexAdapter;
  private readonly claudeAdapter: ClaudeAdapter;
  private readonly geminiAdapter: GeminiAdapter;
  private readonly qwenAdapter: QwenAdapter;
  private readonly mockAdapter: MockAdapter;
  private cachedMcpStandalonePath: string | null = null;
  private pendingMcpEnsure: Promise<string> | null = null;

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
    this.geminiAdapter = new GeminiAdapter();
    this.qwenAdapter = new QwenAdapter();
    this.mockAdapter = new MockAdapter();
  }

  private getProviderAdapter(provider: ProviderIdentifier): ProviderAdapter {
    switch (provider) {
      case 'claude':
        return this.claudeAdapter;
      case 'codex':
        return this.codexAdapter;
      case 'gemini':
        return this.geminiAdapter;
      case 'qwen':
        return this.qwenAdapter;
      case 'mock':
        return this.mockAdapter;
      default:
        throw new Error(`Unsupported provider: ${provider}`);
    }
  }

  getAdapter(provider: ProviderIdentifier): ProviderAdapter {
    return this.getProviderAdapter(provider);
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
    const effectiveProvider = request.provider || agentProvider || 'gemini';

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

    const baseEnv = this.buildBaseEnv(sessionPath, sessionId, additionalEnv);
    if (process.env.AGLIT_DEBUG_CLI === '1') {
      baseEnv.RUST_BACKTRACE = baseEnv.RUST_BACKTRACE || '1';
    }
    const nodeExecutable = PathManager.getNodeExecutablePath();
    const appPath = PathManager.getAppInstallationPath();
    const mcpStandalonePath = await this.ensureMCPStandalonePath();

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
    const requestedModel =
      typeof request.model === 'string' && request.model.trim().length > 0
        ? request.model.trim()
        : null;

    console.log(
      `🚀 [SessionOrchestratorService] Starting provider invocation for ${sessionId} using ${provider} (host execution)`
    );

    const hostHomeDir = os.homedir();
    const cleanupCallbacks: Array<() => Promise<void>> = [];
    const terminateCallbacks: Array<(signal?: NodeJS.Signals) => Promise<void>> = [];

    cleanupCallbacks.push(async () => {
      await this.finalizeLiveStreams(agentId, sessionId);
    });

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

      const containsSelfAutomation = rawSystemPrompt?.includes('aglit-self') ?? false;
      const versionLabel = agentConfig.version ? `v${agentConfig.version}` : 'v?';
      console.log(
        `📋 [SessionOrchestratorService] Built system prompt for agent ${agentConfig.id} (${versionLabel}) — self-automation hint: ${containsSelfAutomation ? 'present' : 'absent'}`
      );
    }

    rawSystemPrompt = appendSessionContext(rawSystemPrompt, sessionContext);

    let interactiveSystemPrefill: string | null = null;
    if (!prompt && rawSystemPrompt && rawSystemPrompt.trim().length > 0) {
      const systemMessage = `System: ${rawSystemPrompt.trim()}`;
      interactiveSystemPrefill =
        this.mergePromptWithTerminalSummary(systemMessage, terminalProfileSummary) ?? systemMessage;
    }

    const baseProviderArgs = request.providerArgs ?? [];
    const normalizedProviderArgs =
      requestedModel && !this.argsContainModel(baseProviderArgs)
        ? [...baseProviderArgs, '--model', requestedModel]
        : baseProviderArgs;

    let providerArgs = this.computeProviderArgs(provider, normalizedProviderArgs);

    if (provider === 'gemini') {
      const allowedServerName = this.geminiAdapter.generateServerName(agentId);
      const filteredArgs: string[] = [];
      for (let i = 0; i < providerArgs.length; i += 1) {
        const currentArg = providerArgs[i];
        if (currentArg === '--allowed-mcp-server-names') {
          // Skip the value that follows the flag
          i += 1;
          continue;
        }
        if (currentArg.startsWith('--allowed-mcp-server-names=')) {
          continue;
        }
        filteredArgs.push(currentArg);
      }
      filteredArgs.push('--allowed-mcp-server-names', allowedServerName);
      providerArgs = filteredArgs;
    }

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
    let sanitized = adapter.sanitizeArgs(providerArgs, effectivePrompt);

    // Handle image attachment if provided
    if (request.imageAttachment) {
      sanitized = adapter.attachImage(
        request.imageAttachment.path,
        request.imageAttachment.mimeType,
        sanitized
      );
    }

    const commandSpec = await adapter.getCommandSpec(nodeExecutable, sanitized);
    const { commandExecutable, commandArgs } = commandSpec;

    if (!sanitized.isInteractive) {
      interactiveSystemPrefill = null;
    }

    const invocationEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
    };

    const appNodeModules = path.join(appPath, 'node_modules');
    if (!invocationEnv.NODE_PATH && fsExistsSync(appNodeModules)) {
      invocationEnv.NODE_PATH = appNodeModules;
    }

    if (terminalProfileSummary) {
      invocationEnv.AGLIT_TERMINAL_PROFILE_SUMMARY = terminalProfileSummary;
    }

    if (requestedModel) {
      invocationEnv.AGLIT_MODEL = requestedModel;
      switch (provider) {
        case 'gemini':
          invocationEnv.GEMINI_MODEL = requestedModel;
          break;
        case 'claude':
          invocationEnv.ANTHROPIC_MODEL = requestedModel;
          break;
        case 'codex':
          invocationEnv.OPENAI_MODEL = requestedModel;
          break;
        case 'qwen':
          invocationEnv.QWEN_MODEL = requestedModel;
          break;
        default:
          break;
      }
    }

    const displayCommand = `${commandExecutable} ${this.stringifyArgs(commandArgs)}`;
    const hostEnv: NodeJS.ProcessEnv = {
      ...invocationEnv,
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_SESSION_PATH_OVERRIDE: sessionPath,
      AGLIT_SESSION_PATH_HOST: sessionPath,
      PWD: cwd,
      AGLIT_SUPPRESS_STDIO_LOGS: '1',
    };

    const nodeBinaryDir = path.dirname(nodeExecutable);
    if (nodeBinaryDir && nodeBinaryDir.length > 0) {
      const existingPathEntries = (hostEnv.PATH || '').split(path.delimiter).filter(Boolean);
      if (!existingPathEntries.includes(nodeBinaryDir)) {
        hostEnv.PATH = [nodeBinaryDir, ...existingPathEntries].filter(Boolean).join(path.delimiter);
      }
    }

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

    const configEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(providerEnv)) {
      if (typeof value === 'string') {
        configEnv[key] = value;
      }
    }
    if (terminalProfileSummary) {
      configEnv.AGLIT_TERMINAL_PROFILE_SUMMARY = terminalProfileSummary;
    }
    if (requestedModel) {
      configEnv.AGLIT_MODEL = requestedModel;
      switch (provider) {
        case 'gemini':
          configEnv.GEMINI_MODEL = requestedModel;
          break;
        case 'claude':
          configEnv.ANTHROPIC_MODEL = requestedModel;
          break;
        case 'codex':
          configEnv.OPENAI_MODEL = requestedModel;
          break;
        case 'qwen':
          configEnv.QWEN_MODEL = requestedModel;
          break;
        default:
          break;
      }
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

    // Build stdin content if image attachment is present
    const stdinContent = sanitized.imageAttachment
      ? adapter.buildStdinContent({
          ...sanitized.imageAttachment,
          prompt: sanitized.imageAttachment.prompt || effectivePrompt || undefined,
        })
      : null;

    if (stdinContent) {
      const attachmentPrompt = sanitized.imageAttachment?.prompt ?? effectivePrompt ?? undefined;
      console.log('[SessionOrchestrator] Built stdin content for image attachment:', {
        length: stdinContent.length,
        promptLength: attachmentPrompt ? attachmentPrompt.length : 0,
      });
    }

    const redactedArgsForLog = commandArgs.map(arg =>
      arg.length > 0 ? `[string:${arg.length} chars]` : '[string:empty]'
    );

    const promptLength = effectivePrompt ? effectivePrompt.length : 0;
    const promptSummary = promptLength > 0 ? `[suppressed:${promptLength} chars]` : null;

    console.log('[SessionOrchestrator] Spawning provider invocation:', {
      provider,
      command: commandExecutable,
      argsCount: commandArgs.length,
      argsPreview: redactedArgsForLog,
      hasStdinContent: !!stdinContent,
      stdinContentLength: stdinContent?.length,
      promptLength: promptLength || undefined,
      promptPreview: promptSummary,
    });

    const normalizedProvider = provider.toLowerCase();
    const keepStdinOpenForProvider =
      normalizedProvider.includes('gemini') || normalizedProvider.includes('google');
    const closeStdinImmediately = keepStdinOpenForProvider ? false : !sanitized.isInteractive;

    const handle = this.providerInvocationService.spawnInvocation({
      provider,
      command: commandExecutable,
      args: commandArgs,
      env: hostEnv,
      cwd,
      displayCommand,
      stdinContent,
      closeStdinImmediately,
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
        const versionLabel = agentConfig?.version ? `v${agentConfig.version}` : 'v?';
        console.log(
          `📝 [SessionOrchestratorService] Prefilling system prompt for session ${sessionId} (agent ${agentId} ${versionLabel}, ${interactiveSystemPrefill.length} chars)`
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

  private argsContainModel(args: string[]): boolean {
    for (let i = 0; i < args.length; i++) {
      const current = args[i];
      if (typeof current !== 'string') {
        continue;
      }
      if (current === '--model' || current === '-m') {
        return true;
      }
      if (current.startsWith('--model=') || current.startsWith('-m=')) {
        return true;
      }
    }
    return false;
  }

  private computeProviderArgs(provider: ProviderIdentifier, baseArgs: string[]): string[] {
    const args = [...baseArgs];
    const enforceMcpOnly = true;

    const hasFlag = (candidates: string[]): boolean =>
      args.some(arg => candidates.some(flag => arg === flag || arg.startsWith(`${flag}=`)));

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

    // Other providers manage their own flags inside their adapters.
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

  private resolveOptionalService<T>(
    token: string,
    ctor?: new (...args: any[]) => T
  ): T | undefined {
    try {
      return container.resolve<T>(token as any);
    } catch {
      if (ctor) {
        try {
          return container.resolve<T>(ctor as any);
        } catch {
          return undefined;
        }
      }
      return undefined;
    }
  }

  private async finalizeLiveStreams(agentId: string, sessionId: string): Promise<void> {
    let liveStreamController: LiveStreamControllerService | undefined;
    try {
      liveStreamController = container.resolve(LiveStreamControllerService);
    } catch (error) {
      console.warn(
        '⚠️ [SessionOrchestratorService] Unable to resolve LiveStreamControllerService:',
        error
      );
      return;
    }

    const storageManager =
      this.resolveOptionalService<FileStorageManager>('StorageManager') ??
      this.resolveOptionalService<FileStorageManager>('FileStorageManager', FileStorageManager);

    if (!storageManager) {
      console.warn(
        '⚠️ [SessionOrchestratorService] StorageManager unavailable; skipping stream finalization'
      );
      return;
    }

    const desktopService = this.resolveOptionalService<DesktopService>(
      'DesktopService',
      DesktopService
    );

    if (desktopService) {
      try {
        await desktopService.stopAllStreamsForSession(agentId, sessionId);
      } catch (error) {
        console.warn(
          `⚠️ [SessionOrchestratorService] Failed to stop desktop streams for session ${sessionId}:`,
          error
        );
      }
    }

    try {
      await liveStreamController.finalizeSessionBeforeCancel({
        sessionId,
        agentId,
        browserService: this.resolveOptionalService<BrowserService>(
          'BrowserService',
          BrowserService
        ),
        desktopService,
        desktopCapturerService: this.resolveOptionalService<DesktopCapturerService>(
          'DesktopCapturerService',
          DesktopCapturerService
        ),
        terminalService: this.resolveOptionalService<TerminalService>(
          'TerminalService',
          TerminalService
        ),
        storageManager,
      });
    } catch (error) {
      console.warn(
        `⚠️ [SessionOrchestratorService] Failed to finalize live streams for session ${sessionId}:`,
        error
      );
    }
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
    const logDir = PathManager.getDesktopLogDirectory();
    if (logDir) {
      base.AGLIT_DESKTOP_LOG_DIR = logDir;
    }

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

  private async ensureMCPStandalonePath(): Promise<string> {
    if (this.cachedMcpStandalonePath && fsExistsSync(this.cachedMcpStandalonePath)) {
      return this.cachedMcpStandalonePath;
    }

    if (!this.pendingMcpEnsure) {
      this.pendingMcpEnsure = (async () => {
        try {
          const resolved = PathManager.getMCPStandalonePath();
          this.cachedMcpStandalonePath = resolved;
          return resolved;
        } catch (resolveError) {
          console.warn(
            '⚠️ [SessionOrchestratorService] MCP standalone missing before provider invocation:',
            resolveError instanceof Error ? resolveError.message : resolveError
          );
        }

        await this.reinstallMCPStandalone();
        const resolvedAfterInstall = PathManager.getMCPStandalonePath();
        this.cachedMcpStandalonePath = resolvedAfterInstall;
        return resolvedAfterInstall;
      })()
        .catch(error => {
          console.error(
            '❌ [SessionOrchestratorService] Failed to ensure MCP standalone path:',
            error
          );
          throw error;
        })
        .finally(() => {
          this.pendingMcpEnsure = null;
        });
    }

    return this.pendingMcpEnsure;
  }

  private async reinstallMCPStandalone(): Promise<void> {
    let installerPath: string;
    try {
      installerPath = PathManager.getMCPServerInstallerPath();
    } catch (error) {
      console.error(
        '❌ [SessionOrchestratorService] Failed to resolve MCP server installer path:',
        error
      );
      throw error instanceof Error ? error : new Error(String(error));
    }

    type EnsureFn = (options?: Record<string, unknown>) => Promise<boolean>;
    let ensureFn: EnsureFn | undefined;
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const installerModule = require(installerPath);
      ensureFn = installerModule?.ensureMCPServer as EnsureFn | undefined;
    } catch (error) {
      console.error('❌ [SessionOrchestratorService] Failed to load MCP server installer:', error);
      throw error instanceof Error ? error : new Error(String(error));
    }

    if (typeof ensureFn !== 'function') {
      throw new Error(
        `MCP server installer at ${installerPath} is missing an ensureMCPServer export`
      );
    }

    const success = await ensureFn({
      logPrefix: '[SessionOrchestrator:MCP]',
    });

    if (!success) {
      throw new Error('[SessionOrchestratorService] MCP server installer reported failure');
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
