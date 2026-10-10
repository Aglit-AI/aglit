import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import type { SessionPausedAction, ToolPresentation } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { setSessionPendingApproval, wasSessionFinalized } from '../chat/chat-orchestrator-service';
import { resolveSessionPath } from '../chat/session-path-resolver';
import { readRecentSessionTimelineEntries } from '../chat/session-timeline-log';
import { FileStorageManager } from '../core/file-storage-manager';

export type PausedActionType = 'tool' | 'manual';
export type ApprovalDecisionActor = {
  manager_employee_id: string;
  source_device_id: string;
  origin_session_id: string;
  request_id: string;
  original_requester_email: string;
  task_id: string;
  employee_id: string;
  target_device_id: string;
  target_agent_id: string;
  target_session_id: string;
  reason: string;
};

export interface ManualActionChoice {
  id: string;
  label: string;
  payload?: Record<string, any>;
}

export interface PendingApprovalEntry {
  id: string;
  agentId: string;
  toolName: string;
  presentation: ToolPresentation;
  arguments: Record<string, any>;
  previewPayload?: Record<string, unknown>;
  preview?: Record<string, unknown>;
  sessionId?: string;
  sessionPath?: string;
  requestedAt: string;
  status: 'pending' | 'approved' | 'rejected';
  decisionActor?: ApprovalDecisionActor;
  resolvedAt?: string;
  message?: string;
  /** LLM-generated user-facing approval prompt aligned with the tool reason */
  approvalRequest?: string;
  /** LLM-provided risk score for Intelligent Approval mode (0-100) */
  riskScore?: number;
  approvalImage?: string;
  streamId?: string;
  appId?: string;
  appName?: string;
  windowId?: string;
  tabId?: string;
  tabName?: string;
  windowName?: string;
  isRemoteSession?: boolean;
  pausedType?: PausedActionType;
  manualActions?: ManualActionChoice[];
  chosenActionId?: string;
  /** Process owning the original paused execution; routing metadata, never authorization. */
  executionOwnerPid?: number;
  /** Existing terminal result recovered across a runtime handoff. */
  resolvedResult?: { content: any[]; isError?: boolean; [key: string]: unknown };
}

export interface PendingApprovalNotifier {
  notifyPendingApproval(entry: PendingApprovalEntry): Promise<void>;
}

const STORAGE_NAMESPACE = 'tool-approvals';
const MAX_PENDING_APPROVAL_AGE_MS = 1000 * 60 * 60 * 72; // 72 hours
const RESOLVED_APPROVAL_TOMBSTONE_TTL_MS = 1000 * 60 * 5;

interface ApprovalResolver {
  resolve: (value: PendingApprovalEntry) => void;
  reject: (reason?: any) => void;
}

interface ExactIdToolUseRecord {
  filePath: string;
  record: Record<string, any>;
}

interface ExactIdToolUseResolution {
  records: ExactIdToolUseRecord[];
  terminal: ExactIdToolUseRecord | null;
}

type ApprovalPollerKind = 'execution_owner' | 'dependency_waiter';

@singleton()
/**
 * PausedToolService
 *
 * Manages paused agent flows that require explicit user input:
 * - Tool approvals (standard allow/deny)
 * - User input requests (custom user actions like entering passwords, making choices, or approving risky steps)
 *
 * Entries are persisted on disk so they survive restarts, and resolution is signaled
 * to waiting callers via local callbacks or the same durable tool-use decision across generations.
 */
export class PausedToolService {
  private pendingApprovals = new Map<string, PendingApprovalEntry>();
  // Tool-use and storage persistence finish asynchronously after approval. Keep a short-lived
  // tombstone so a duplicate request cannot resurrect the just-consumed pending record.
  private resolvedApprovalTombstones = new Map<string, number>();
  // One approval can block both the original tool execution and later same-session calls.
  // Keep every waiter: replacing the original resolver with a dependency waiter leaves the
  // approved tool request hung forever even though the approval card has been cleared.
  private approvalResolvers = new Map<string, Set<ApprovalResolver>>();
  // Track active waiters by approval id. Multiple waiters may exist for the same id.
  private activePollerCounts = new Map<string, number>();
  // Track only pollers that own execution of the originally-paused tool call.
  private executionOwnerPollerCounts = new Map<string, number>();
  private emailApprovalNotificationsSent = new Set<string>();
  // Promise that resolves when storage loading is complete
  private storageLoadedPromise: Promise<void>;

  constructor(
    @inject('StorageManager') private storageManager: FileStorageManager,
    private approvalNotifier?: PendingApprovalNotifier
  ) {
    this.storageLoadedPromise = this.loadFromStorage();
  }

  private normalizeNonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  private isLegacyRespondToUserWait(entry: Pick<PendingApprovalEntry, 'pausedType' | 'arguments'>) {
    return entry.pausedType === 'manual' && entry.arguments?.action === 'respond_to_user';
  }
  private isPendingApprovalExpired(
    entry: Pick<PendingApprovalEntry, 'requestedAt'> & { pausedType?: PausedActionType }
  ): boolean {
    if (entry.pausedType === 'manual') {
      return false;
    }
    const requestedAtMs = Date.parse(entry.requestedAt || '');
    return (
      !Number.isFinite(requestedAtMs) || Date.now() - requestedAtMs > MAX_PENDING_APPROVAL_AGE_MS
    );
  }
  private async atomicWriteToolUseJson(
    toolUseFilePath: string,
    value: Record<string, any>
  ): Promise<void> {
    const directory = path.dirname(toolUseFilePath);
    const temporaryPath = path.join(
      directory,
      `.${path.basename(toolUseFilePath)}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`
    );
    let handle: fs.promises.FileHandle | null = null;
    try {
      handle = await fs.promises.open(temporaryPath, 'wx', 0o600);
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      await fs.promises.rename(temporaryPath, toolUseFilePath);
      let directoryHandle: fs.promises.FileHandle | null = null;
      try {
        directoryHandle = await fs.promises.open(directory, 'r');
        await directoryHandle.sync();
      } finally {
        await directoryHandle?.close().catch(() => undefined);
      }
    } finally {
      await handle?.close().catch(() => undefined);
      await fs.promises.unlink(temporaryPath).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn('[PausedToolService] Failed to clean approval temp file:', error);
        }
      });
    }
  }
  private async clearExpiredApprovalState(
    toolExecutionId: string,
    sessionId?: string
  ): Promise<void> {
    const existing = this.pendingApprovals.get(toolExecutionId);
    this.pendingApprovals.delete(toolExecutionId);
    await this.deleteFromStorage(toolExecutionId);
    this.syncSessionPendingApproval(sessionId ?? existing?.sessionId);
  }
  private async reconcileExpiredToolUseApproval(
    toolUseFilePath: string,
    parsed: Record<string, any>,
    toolExecutionId: string,
    sessionId?: string
  ): Promise<void> {
    const expiredAt = new Date().toISOString();
    const metadata =
      parsed.metadata && typeof parsed.metadata === 'object'
        ? (parsed.metadata as Record<string, any>)
        : {};
    parsed.metadata = {
      ...metadata,
      status: 'expired',
      approvalStatus: 'expired',
      isExecuting: false,
      expiredAt,
    };
    parsed.response = {
      status: 'expired',
      error: 'Approval expired before it was resolved.',
      expiredAt,
    };
    try {
      await this.atomicWriteToolUseJson(toolUseFilePath, parsed);
    } finally {
      await this.clearExpiredApprovalState(toolExecutionId, sessionId);
    }
  }

  private pruneResolvedDuplicateSessionApprovals(sessionId: string): boolean {
    const pendingEntries = Array.from(this.pendingApprovals.values()).filter(
      entry => entry.sessionId === sessionId && entry.status === 'pending'
    );
    let pruned = false;
    for (const entry of pendingEntries) {
      const resolution = this.findExactIdToolUseResolution(entry.id, sessionId);
      if (!resolution?.terminal) {
        continue;
      }
      this.pendingApprovals.delete(entry.id);
      pruned = true;
      void this.reconcileExactIdToolUseDuplicates(entry.id, sessionId, resolution);
    }
    if (pruned) {
      const remaining = Array.from(this.pendingApprovals.values()).some(
        entry => entry.sessionId === sessionId && entry.status === 'pending'
      );
      if (!remaining) {
        setSessionPendingApproval(sessionId, false, { pausedAction: null });
      }
    }
    return pruned;
  }

  private pruneLegacyRespondToUserWaits(sessionId: string): boolean {
    const staleEntries = Array.from(this.pendingApprovals.values()).filter(
      entry =>
        entry.sessionId === sessionId &&
        entry.status === 'pending' &&
        this.isLegacyRespondToUserWait(entry)
    );
    for (const entry of staleEntries) {
      this.resolvedApprovalTombstones.set(entry.id, Date.now());
      this.pendingApprovals.delete(entry.id);
      void this.deleteFromStorage(entry.id);
    }
    return staleEntries.length > 0;
  }

  private isValidPresentation(value: unknown): value is ToolPresentation {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return false;
    }
    const record = value as Record<string, unknown>;
    const resolvedToolId = this.normalizeNonEmptyString(record.resolvedToolId);
    const displayName = this.normalizeNonEmptyString(record.displayName);
    if (!resolvedToolId || !displayName) {
      return false;
    }
    if (
      record.actionLabel !== undefined &&
      record.actionLabel !== null &&
      typeof record.actionLabel !== 'string'
    ) {
      return false;
    }
    if (
      record.appIcon !== undefined &&
      record.appIcon !== null &&
      typeof record.appIcon !== 'string'
    ) {
      return false;
    }
    if (record.appId !== undefined && record.appId !== null && typeof record.appId !== 'string') {
      return false;
    }
    return true;
  }

  private isValidPendingApprovalEntry(value: unknown): value is PendingApprovalEntry {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return false;
    }
    const record = value as Record<string, unknown>;
    if (!this.normalizeNonEmptyString(record.id)) {
      return false;
    }
    if (!this.normalizeNonEmptyString(record.agentId)) {
      return false;
    }
    if (!this.normalizeNonEmptyString(record.toolName)) {
      return false;
    }
    if (!this.normalizeNonEmptyString(record.requestedAt)) {
      return false;
    }
    if (
      record.status !== 'pending' &&
      record.status !== 'approved' &&
      record.status !== 'rejected'
    ) {
      return false;
    }
    if (!this.isValidPresentation(record.presentation)) {
      return false;
    }
    if (
      !record.arguments ||
      typeof record.arguments !== 'object' ||
      Array.isArray(record.arguments)
    ) {
      return false;
    }
    return true;
  }

  private syncSessionPendingApproval(sessionId?: string): void {
    if (!sessionId) {
      return;
    }
    this.pruneFinalizedSessionApprovals(sessionId);
    const latestPendingEntry =
      Array.from(this.pendingApprovals.values())
        .filter(entry => entry.sessionId === sessionId && entry.status === 'pending')
        .sort((left, right) => Date.parse(right.requestedAt) - Date.parse(left.requestedAt))[0] ??
      null;
    const hasPending = latestPendingEntry !== null;
    setSessionPendingApproval(sessionId, hasPending, {
      pausedAction: latestPendingEntry ? this.toSessionPausedAction(latestPendingEntry) : null,
      agentId: latestPendingEntry?.agentId ?? null,
      startTime: latestPendingEntry ? Date.parse(latestPendingEntry.requestedAt) : undefined,
      lastActivity: latestPendingEntry ? Date.parse(latestPendingEntry.requestedAt) : undefined,
      title: latestPendingEntry?.presentation?.displayName ?? latestPendingEntry?.toolName ?? null,
    });
  }

  private toSessionPausedAction(entry: PendingApprovalEntry): SessionPausedAction {
    const createdAt = new Date(entry.requestedAt);
    const updatedAt =
      typeof entry.resolvedAt === 'string' && entry.resolvedAt.trim().length > 0
        ? new Date(entry.resolvedAt)
        : undefined;
    return {
      id: entry.id,
      type: entry.pausedType === 'manual' ? 'manual' : 'tool',
      status: entry.status,
      createdAt: Number.isNaN(createdAt.getTime()) ? new Date() : createdAt,
      ...(updatedAt && !Number.isNaN(updatedAt.getTime()) ? { updatedAt } : {}),
      agentId: entry.agentId,
      ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
      ...(entry.streamId ? { streamId: entry.streamId } : {}),
      ...(entry.message ? { message: entry.message } : {}),
      ...(entry.approvalRequest ? { approvalRequest: entry.approvalRequest } : {}),
      ...(typeof entry.riskScore === 'number' ? { riskScore: entry.riskScore } : {}),
      ...(entry.approvalImage ? { approvalImage: entry.approvalImage } : {}),
      ...(entry.appId ? { appId: entry.appId } : {}),
      ...(entry.appName ? { appName: entry.appName } : {}),
      ...(entry.windowId ? { windowId: entry.windowId } : {}),
      ...(entry.tabId ? { tabId: entry.tabId } : {}),
      ...(entry.windowName ? { windowName: entry.windowName } : {}),
      ...(entry.tabName ? { tabName: entry.tabName } : {}),
      ...(entry.presentation.appIcon ? { appIcon: entry.presentation.appIcon } : {}),
      ...(entry.pausedType === 'manual'
        ? {
            manualActions: entry.manualActions ?? [],
            ...(entry.chosenActionId ? { chosenActionId: entry.chosenActionId } : {}),
          }
        : {
            tool: {
              name: entry.toolName,
              presentation: entry.presentation,
              arguments: entry.arguments,
              metadata: {
                ...(entry.previewPayload
                  ? { previewPayload: entry.previewPayload }
                  : entry.preview
                    ? { previewPayload: entry.preview }
                    : {}),
              },
            },
          }),
    };
  }

  /**
   * Wait for storage to be loaded. Call this before operations that need
   * the full pending approvals list (like approve_all).
   */
  async ensureStorageLoaded(): Promise<void> {
    await this.storageLoadedPromise;
  }

  /**
   * Check if there's an active poller waiting for this tool execution
   * Used by approvePendingTool to avoid duplicate execution
   */
  hasActivePoller(toolExecutionId: string): boolean {
    return (this.activePollerCounts.get(toolExecutionId) ?? 0) > 0;
  }

  /**
   * Check if an active execution-owner poller exists for this tool execution.
   * If true, the approval requester will resume and execute the tool itself.
   */
  hasExecutionOwnerPoller(toolExecutionId: string): boolean {
    if ((this.executionOwnerPollerCounts.get(toolExecutionId) ?? 0) > 0) return true;
    const entry = this.pendingApprovals.get(toolExecutionId);
    const metadata = this.readApprovalToolUseRecord(entry)?.record.metadata;
    const ownerPid =
      metadata && Object.prototype.hasOwnProperty.call(metadata, 'executionOwnerPid')
        ? metadata.executionOwnerPid
        : entry?.executionOwnerPid;
    if (!Number.isSafeInteger(ownerPid) || ownerPid <= 0 || ownerPid === process.pid) return false;
    try {
      process.kill(ownerPid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  }

  private readApprovalToolUseRecord(
    entry: PendingApprovalEntry | undefined,
    knownFilePath?: string
  ): { filePath: string; record: Record<string, any> } | null {
    if (!entry) return null;
    const sessionPath = this.resolveSessionPath(entry);
    if (!sessionPath) return null;
    try {
      let filePath = knownFilePath;
      if (!filePath) {
        const directory = path.join(sessionPath, 'tool-use');
        const name = fs.readdirSync(directory).find(name => name.endsWith(`_${entry.id}.json`));
        if (!name) return null;
        filePath = path.join(directory, name);
      }
      return { filePath, record: JSON.parse(fs.readFileSync(filePath, 'utf8')) };
    } catch {
      // A partial or unavailable record proves neither approval nor ownership.
      return null;
    }
  }

  private async persistExecutionOwner(
    entry: PendingApprovalEntry,
    ownerPid: number | null
  ): Promise<void> {
    const persisted = this.readApprovalToolUseRecord(entry);
    if (!persisted) throw new Error(`Missing approval execution record: ${entry.id}`);
    persisted.record.metadata = { ...persisted.record.metadata, executionOwnerPid: ownerPid };
    await this.atomicWriteToolUseJson(persisted.filePath, persisted.record);
  }

  public resolvePendingApproval(
    toolExecutionId: string,
    resolution: {
      status: 'approved' | 'rejected';
      resolvedAt?: string;
      message?: string;
      chosenActionId?: string;
      decisionActor?: ApprovalDecisionActor;
    }
  ): void {
    const entry = this.pendingApprovals.get(toolExecutionId);
    if (!entry) {
      console.warn(
        `⚠️ [PausedToolService] Attempted to resolve unknown approval: ${toolExecutionId}`
      );
      return;
    }

    const resolvedEntry = {
      ...entry,
      status: resolution.status,
      resolvedAt: resolution.resolvedAt ?? new Date().toISOString(),
      message: resolution.message,
      ...(resolution.decisionActor ? { decisionActor: resolution.decisionActor } : {}),
      ...(resolution.chosenActionId ? { chosenActionId: resolution.chosenActionId } : {}),
    };
    // Manager decisions must be attributable on the original durable execution before
    // any resolver/poller can observe the terminal transition. Fail closed if unavailable.
    if (resolution.decisionActor) this.persistToolUseApprovalResolution(resolvedEntry, true);
    this.pendingApprovals.set(toolExecutionId, resolvedEntry);
    this.saveToStorage(resolvedEntry);
    // The tool-use record is also a rehydration source. Persist the terminal decision there
    // immediately; otherwise a later list/read after the in-memory tombstone expires can revive
    // the old pending_approval record and block every subsequent tool in the session again.
    try {
      if (!resolution.decisionActor) this.persistToolUseApprovalResolution(resolvedEntry);
    } catch (error) {
      console.warn('[PausedToolService] Failed to persist approval resolution to tool-use state', {
        toolExecutionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    // Clear the pending approval status on the active session
    if (entry.sessionId) {
      this.syncSessionPendingApproval(entry.sessionId);
    }

    const resolvers = this.approvalResolvers.get(toolExecutionId);
    if (resolvers && resolvers.size > 0) {
      for (const resolver of resolvers) {
        resolver.resolve(resolvedEntry);
      }
      this.approvalResolvers.delete(toolExecutionId);
    } else {
      console.log(`ℹ️ [PausedToolService] No active listener for approval: ${toolExecutionId}`);
    }
  }

  private persistToolUseApprovalResolution(
    entry: PendingApprovalEntry,
    requireRecord = false
  ): void {
    const sessionPath = this.resolveSessionPath(entry);
    if (!sessionPath) {
      if (requireRecord)
        throw new Error('Manager decision requires the original approval execution record.');
      return;
    }
    const toolUseDir = path.join(sessionPath, 'tool-use');
    let matchingFileName: string | undefined;
    try {
      matchingFileName = fs
        .readdirSync(toolUseDir)
        .find(fileName => fileName.endsWith(`_${entry.id}.json`));
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        if (requireRecord)
          throw new Error('Manager decision requires the original approval execution record.');
        return;
      }
      throw error;
    }
    if (!matchingFileName) {
      if (requireRecord)
        throw new Error('Manager decision requires the original approval execution record.');
      return;
    }
    const toolUseFilePath = path.join(toolUseDir, matchingFileName);

    const raw = fs.readFileSync(toolUseFilePath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, any>;
    if (
      requireRecord &&
      (parsed.metadata?.id !== entry.id ||
        parsed.metadata?.agentId !== entry.agentId ||
        parsed.metadata?.sessionId !== entry.sessionId ||
        parsed.metadata?.status !== 'pending' ||
        (parsed.metadata?.approvalStatus != null && parsed.metadata.approvalStatus !== 'pending') ||
        (parsed.response?.status != null && parsed.response.status !== 'pending_approval') ||
        parsed.metadata?.completedAt != null ||
        parsed.request?.toolName !== entry.toolName)
    )
      throw new Error('The original approval execution is resolved or has mismatched ownership.');
    const resolvedAt = entry.resolvedAt ?? new Date().toISOString();
    const metadata =
      parsed.metadata && typeof parsed.metadata === 'object'
        ? (parsed.metadata as Record<string, any>)
        : {};
    parsed.metadata = {
      ...metadata,
      status: entry.status,
      approvalStatus: entry.status,
      ...(entry.decisionActor ? { approvalDecisionActor: entry.decisionActor } : {}),
      ...(entry.chosenActionId ? { chosenActionId: entry.chosenActionId } : {}),
      isExecuting: entry.status === 'approved' && this.hasExecutionOwnerPoller(entry.id),
      resolvedAt,
    };
    parsed.response = {
      ...(parsed.response && typeof parsed.response === 'object' ? parsed.response : {}),
      status: entry.status,
      resolvedAt,
      ...(entry.message ? { message: entry.message } : {}),
    };
    const temporaryPath = path.join(
      toolUseDir,
      `.${path.basename(toolUseFilePath)}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`
    );
    let writeError: unknown;
    try {
      fs.writeFileSync(temporaryPath, `${JSON.stringify(parsed, null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600,
      });
      fs.renameSync(temporaryPath, toolUseFilePath);
    } catch (error) {
      writeError = error;
    }
    let cleanupError: unknown;
    try {
      fs.unlinkSync(temporaryPath);
    } catch (error: any) {
      if (error?.code !== 'ENOENT') {
        cleanupError = error;
      }
    }
    if (writeError) throw writeError;
    if (cleanupError) throw cleanupError;
  }

  private async loadFromStorage(): Promise<void> {
    try {
      // Restore pending approvals from storage on startup
      // This allows approvals to persist across app restarts
      const keys = await this.storageManager.list(STORAGE_NAMESPACE);
      if (keys.length > 0) {
        let restoredCount = 0;
        let clearedCount = 0;
        const restoredSessions = new Set<string>();
        for (const key of keys) {
          try {
            const entry = await this.storageManager.get<unknown>(STORAGE_NAMESPACE, key);
            if (!this.isValidPendingApprovalEntry(entry)) {
              console.warn(`⚠️ [PausedToolService] Dropping invalid approval payload: ${key}`);
              await this.storageManager.delete(STORAGE_NAMESPACE, key);
              clearedCount++;
              continue;
            }
            if (this.isLegacyRespondToUserWait(entry)) {
              await this.storageManager.delete(STORAGE_NAMESPACE, key);
              clearedCount++;
              continue;
            }
            if (
              entry &&
              entry.status === 'pending' &&
              this.shouldRestorePendingApproval(entry) &&
              !this.isSessionPersistedFinalized(
                entry.sessionId,
                this.resolveSessionPath(entry),
                entry.requestedAt
              )
            ) {
              // Restore pending approvals so they can be approved after restart
              this.pendingApprovals.set(key, entry);
              if (entry.sessionId) {
                restoredSessions.add(entry.sessionId);
              }
              restoredCount++;
            } else {
              // Clear resolved (approved/rejected) approvals
              await this.storageManager.delete(STORAGE_NAMESPACE, key);
              clearedCount++;
            }
          } catch (err) {
            console.warn(`⚠️ [PausedToolService] Failed to restore approval ${key}:`, err);
            await this.storageManager.delete(STORAGE_NAMESPACE, key);
            clearedCount++;
          }
        }
        for (const sessionId of restoredSessions) {
          this.syncSessionPendingApproval(sessionId);
        }
        if (restoredCount > 0) {
          console.log(
            `🔄 [PausedToolService] Restored ${restoredCount} pending approval(s) from storage`
          );
        }
        if (clearedCount > 0) {
          console.log(
            `🗑️ [PausedToolService] Cleared ${clearedCount} resolved/stale approval(s) from storage`
          );
        }
      }
      console.log('✅ [PausedToolService] Initialized approval state');
    } catch (error) {
      console.error('❌ [PausedToolService] Failed to load approvals from storage:', error);
    }
  }

  private shouldRestorePendingApproval(entry: PendingApprovalEntry): boolean {
    if (this.isPendingApprovalExpired(entry)) {
      return false;
    }

    const sessionPath = this.resolveSessionPath(entry);
    if (!sessionPath) {
      return false;
    }
    if (!fs.existsSync(sessionPath)) {
      return false;
    }
    if (this.hasPersistedApprovalResolution(sessionPath, entry.id, entry.requestedAt)) {
      return false;
    }

    const toolUseDir = path.join(sessionPath, 'tool-use');
    if (!fs.existsSync(toolUseDir)) {
      return true;
    }

    let matchingFiles: string[] = [];
    try {
      matchingFiles = fs
        .readdirSync(toolUseDir)
        .filter(fileName => fileName.endsWith(`_${entry.id}.json`));
    } catch {
      return true;
    }

    if (matchingFiles.length === 0) {
      return true;
    }

    for (const fileName of matchingFiles) {
      const filePath = path.join(toolUseDir, fileName);
      try {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (this.isResolvedApprovalRecord(parsed)) {
          return false;
        }
      } catch {
        // Keep restore permissive when evidence cannot be read.
      }
    }

    return true;
  }

  private hasPersistedApprovalResolution(
    sessionPath: string,
    toolExecutionId: string,
    requestedAt?: string
  ): boolean {
    const requestedAtMs = requestedAt ? Date.parse(requestedAt) : NaN;
    return (
      readRecentSessionTimelineEntries(sessionPath, {
        limit: 1,
        roles: ['tool'],
        predicate: entry => {
          const entryId =
            this.normalizeNonEmptyString(entry.tool_use_id) ??
            this.normalizeNonEmptyString(entry.toolUseId);
          if (entryId !== toolExecutionId) {
            return false;
          }
          const entryAtMs = Date.parse(entry.timestamp);
          if (
            Number.isFinite(requestedAtMs) &&
            Number.isFinite(entryAtMs) &&
            entryAtMs < requestedAtMs
          ) {
            return false;
          }
          const metadata =
            entry.metadata && typeof entry.metadata === 'object'
              ? (entry.metadata as Record<string, unknown>)
              : null;
          const approvalStatus = this.normalizeNonEmptyString(
            metadata?.approvalStatus
          )?.toLowerCase();
          return approvalStatus === 'approved' || approvalStatus === 'rejected';
        },
      }).length > 0
    );
  }

  private resolveSessionPath(entry: PendingApprovalEntry): string | null {
    const explicitPath = typeof entry.sessionPath === 'string' ? entry.sessionPath.trim() : '';
    if (explicitPath) {
      return explicitPath;
    }
    if (!entry.agentId || !entry.sessionId) {
      return null;
    }
    if (typeof (this.storageManager as any).getFullFilePath !== 'function') {
      return null;
    }
    try {
      const resolvedPath = resolveSessionPath(this.storageManager, { sessionId: entry.sessionId });
      return typeof resolvedPath === 'string' && resolvedPath.trim().length > 0
        ? resolvedPath
        : null;
    } catch {
      return null;
    }
  }

  private isResolvedApprovalRecord(record: Record<string, unknown>): boolean {
    const metadata =
      record.metadata && typeof record.metadata === 'object'
        ? (record.metadata as Record<string, unknown>)
        : null;
    const response =
      record.response && typeof record.response === 'object'
        ? (record.response as Record<string, unknown>)
        : null;

    const responseStatus =
      response && typeof response.status === 'string' ? response.status.toLowerCase() : null;
    if (responseStatus === 'pending_approval') {
      return false;
    }
    if (responseStatus) {
      return true;
    }

    const metadataStatus =
      metadata && typeof metadata.status === 'string' ? metadata.status.toLowerCase() : null;
    if (metadataStatus === 'pending') {
      return false;
    }
    if (
      metadataStatus === 'approved' ||
      metadataStatus === 'rejected' ||
      metadataStatus === 'completed' ||
      metadataStatus === 'expired' ||
      metadataStatus === 'cancelled' ||
      metadataStatus === 'failed'
    ) {
      return true;
    }

    const approvalStatus =
      metadata && typeof metadata.approvalStatus === 'string'
        ? metadata.approvalStatus.toLowerCase()
        : null;
    if (approvalStatus === 'pending') {
      return false;
    }
    if (
      approvalStatus === 'approved' ||
      approvalStatus === 'rejected' ||
      approvalStatus === 'not_required' ||
      approvalStatus === 'expired' ||
      approvalStatus === 'cancelled'
    ) {
      return true;
    }

    if (
      metadata &&
      typeof metadata.completedAt === 'string' &&
      metadata.completedAt.trim().length > 0
    ) {
      return true;
    }

    if (response && (Array.isArray(response.content) || typeof response.isError === 'boolean')) {
      return true;
    }

    return false;
  }

  private findExactIdToolUseResolution(
    toolExecutionId: string,
    sessionId?: string
  ): ExactIdToolUseResolution | null {
    const filePaths = this.findToolUseFilesForExactExecutionId(toolExecutionId, sessionId);
    if (filePaths.length === 0) {
      return null;
    }
    const records: ExactIdToolUseRecord[] = [];
    for (const filePath of filePaths) {
      try {
        const record = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, any>;
        records.push({ filePath, record });
      } catch {
        // An unreadable sibling cannot prove terminal state. Keep scanning exact-ID records.
      }
    }
    if (records.length === 0) {
      return null;
    }
    const terminal = [...records]
      .reverse()
      .find(({ record }) => this.isResolvedApprovalRecord(record));
    return { records, terminal: terminal ?? null };
  }

  private async reconcileExactIdToolUseDuplicates(
    toolExecutionId: string,
    sessionId: string | undefined,
    resolution: ExactIdToolUseResolution
  ): Promise<void> {
    const terminal = resolution.terminal;
    if (!terminal) {
      return;
    }
    const terminalMetadata =
      terminal.record.metadata && typeof terminal.record.metadata === 'object'
        ? (terminal.record.metadata as Record<string, any>)
        : {};
    const terminalResponse =
      terminal.record.response && typeof terminal.record.response === 'object'
        ? (terminal.record.response as Record<string, any>)
        : terminal.record.response;
    const terminalStatus =
      this.normalizeNonEmptyString(terminalMetadata.status) ??
      this.normalizeNonEmptyString(terminalResponse?.status) ??
      'completed';
    const terminalApprovalStatus =
      this.normalizeNonEmptyString(terminalMetadata.approvalStatus) ??
      (terminalStatus === 'rejected' || terminalStatus === 'expired' ? terminalStatus : 'approved');

    for (const sibling of resolution.records) {
      if (sibling.filePath === terminal.filePath || this.isResolvedApprovalRecord(sibling.record)) {
        continue;
      }
      const siblingMetadata =
        sibling.record.metadata && typeof sibling.record.metadata === 'object'
          ? (sibling.record.metadata as Record<string, any>)
          : {};
      const reconciled = {
        ...sibling.record,
        response: terminalResponse,
        isError: terminal.record.isError === true,
        metadata: {
          ...siblingMetadata,
          status: terminalStatus,
          approvalStatus: terminalApprovalStatus,
          isExecuting: false,
          ...(this.normalizeNonEmptyString(terminalMetadata.completedAt)
            ? { completedAt: terminalMetadata.completedAt }
            : {}),
          ...(this.normalizeNonEmptyString(terminalMetadata.resolvedAt)
            ? { resolvedAt: terminalMetadata.resolvedAt }
            : {}),
          resolutionSourceToolUseFile: path.basename(terminal.filePath),
        },
      };
      await this.atomicWriteToolUseJson(sibling.filePath, reconciled);
    }

    this.pendingApprovals.delete(toolExecutionId);
    await this.deleteFromStorage(toolExecutionId);
    this.resolvedApprovalTombstones.set(toolExecutionId, Date.now());
    this.syncSessionPendingApproval(sessionId);
  }

  private hasPersistedRespondToUser(sessionPath: string, afterRequestedAt?: string): boolean {
    const toolUseDir = path.join(sessionPath, 'tool-use');
    if (!fs.existsSync(toolUseDir)) {
      return false;
    }

    let fileNames: string[] = [];
    try {
      fileNames = fs
        .readdirSync(toolUseDir)
        .filter(fileName => fileName.endsWith('.json'))
        .sort()
        .slice(-80);
    } catch {
      return false;
    }

    for (let index = fileNames.length - 1; index >= 0; index -= 1) {
      const filePath = path.join(toolUseDir, fileNames[index]);
      try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
        const request =
          parsed.request && typeof parsed.request === 'object'
            ? (parsed.request as Record<string, unknown>)
            : null;
        const metadata =
          parsed.metadata && typeof parsed.metadata === 'object'
            ? (parsed.metadata as Record<string, unknown>)
            : null;
        const requestToolName =
          typeof request?.toolName === 'string'
            ? request.toolName
            : typeof request?.tool_name === 'string'
              ? request.tool_name
              : null;
        const requestArguments =
          request?.arguments && typeof request.arguments === 'object'
            ? (request.arguments as Record<string, unknown>)
            : null;
        if (requestToolName !== 'p1_system') {
          continue;
        }
        if (requestArguments?.action !== 'respond_to_user') {
          continue;
        }
        if (parsed.isError === true) {
          return false;
        }
        if (metadata?.status === 'completed' || typeof metadata?.completedAt === 'string') {
          if (afterRequestedAt) {
            const requestedAtMs = Date.parse(afterRequestedAt);
            const completedAtCandidate =
              typeof metadata?.completedAt === 'string'
                ? metadata.completedAt
                : typeof parsed.timestamp === 'string'
                  ? parsed.timestamp
                  : null;
            const completedAtMs = completedAtCandidate ? Date.parse(completedAtCandidate) : NaN;
            if (
              Number.isFinite(requestedAtMs) &&
              Number.isFinite(completedAtMs) &&
              completedAtMs < requestedAtMs
            ) {
              continue;
            }
          }
          return true;
        }
      } catch {
        continue;
      }
    }

    return false;
  }

  private hasPersistedCompletedTurn(sessionPath: string, afterRequestedAt?: string): boolean {
    const sessionConfigPath = path.join(sessionPath, 'session-config.json');
    if (!fs.existsSync(sessionConfigPath)) {
      return false;
    }

    try {
      const sessionConfig = JSON.parse(fs.readFileSync(sessionConfigPath, 'utf8')) as Record<
        string,
        unknown
      >;
      if (
        sessionConfig.awaitingUserMessage !== true ||
        typeof sessionConfig.respondedAt !== 'string'
      ) {
        return false;
      }

      const respondedAtMs = Date.parse(sessionConfig.respondedAt);
      if (!Number.isFinite(respondedAtMs)) {
        return false;
      }
      if (!afterRequestedAt) {
        return true;
      }

      const requestedAtMs = Date.parse(afterRequestedAt);
      return !Number.isFinite(requestedAtMs) || respondedAtMs >= requestedAtMs;
    } catch {
      return false;
    }
  }

  private isSessionPersistedFinalized(
    sessionId: string | undefined,
    sessionPath?: string | null,
    afterRequestedAt?: string
  ): boolean {
    if (!sessionId) {
      return false;
    }
    if (sessionPath && this.hasPersistedCompletedTurn(sessionPath, afterRequestedAt)) {
      return true;
    }
    if (sessionPath && afterRequestedAt) {
      return this.hasPersistedRespondToUser(sessionPath, afterRequestedAt);
    }
    if (wasSessionFinalized(sessionId)) {
      return true;
    }
    return sessionPath ? this.hasPersistedRespondToUser(sessionPath) : false;
  }

  private pruneFinalizedSessionApprovals(sessionId: string | undefined): boolean {
    if (!sessionId) {
      return false;
    }
    const entries = Array.from(this.pendingApprovals.values()).filter(
      entry => entry.sessionId === sessionId && entry.status === 'pending'
    );
    if (entries.length === 0) {
      return false;
    }
    const sessionPath =
      entries
        .map(entry => this.resolveSessionPath(entry))
        .find(
          (candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0
        ) ?? null;
    const newestRequestedAt = entries
      .map(entry => entry.requestedAt)
      .filter((value): value is string => typeof value === 'string' && value.length > 0)
      .sort()
      .at(-1);
    if (!this.isSessionPersistedFinalized(sessionId, sessionPath, newestRequestedAt)) {
      return false;
    }
    for (const entry of entries) {
      this.pendingApprovals.delete(entry.id);
      void this.deleteFromStorage(entry.id);
    }
    const remainingEntry =
      Array.from(this.pendingApprovals.values())
        .filter(entry => entry.sessionId === sessionId && entry.status === 'pending')
        .sort((left, right) => Date.parse(right.requestedAt) - Date.parse(left.requestedAt))[0] ??
      null;
    setSessionPendingApproval(sessionId, remainingEntry !== null, {
      pausedAction: remainingEntry ? this.toSessionPausedAction(remainingEntry) : null,
      agentId: remainingEntry?.agentId ?? entries[0]?.agentId ?? null,
      title: remainingEntry?.presentation?.displayName ?? remainingEntry?.toolName ?? null,
    });
    return true;
  }

  private async saveToStorage(entry: PendingApprovalEntry): Promise<void> {
    try {
      await this.storageManager.put(STORAGE_NAMESPACE, entry.id, entry);
    } catch (error) {
      console.error(`❌ [PausedToolService] Failed to save approval ${entry.id}:`, error);
    }
  }

  private async deleteFromStorage(toolExecutionId: string): Promise<void> {
    try {
      await this.storageManager.delete(STORAGE_NAMESPACE, toolExecutionId);
    } catch (error) {
      console.error(`❌ [PausedToolService] Failed to delete approval ${toolExecutionId}:`, error);
    }
  }

  private restorePendingApproval(entry: PendingApprovalEntry): void {
    if (this.hasRecentResolvedApprovalTombstone(entry.id)) {
      return;
    }
    const approvalEntry: PendingApprovalEntry = {
      pausedType: entry.pausedType ?? 'tool',
      ...entry,
      status: entry.status ?? 'pending',
    };
    if (!this.isValidPendingApprovalEntry(approvalEntry as unknown)) {
      return;
    }
    this.pendingApprovals.set(approvalEntry.id, approvalEntry);
    void this.saveToStorage(approvalEntry);
    if (approvalEntry.sessionId) {
      this.syncSessionPendingApproval(approvalEntry.sessionId);
    }
  }

  registerPendingApproval(entry: PendingApprovalEntry): void {
    this.resolvedApprovalTombstones.delete(entry.id);
    if (this.isLegacyRespondToUserWait(entry)) {
      console.log(
        `ℹ️ [PausedToolService] Ignoring obsolete respond_to_user wait ${entry.id} for ${entry.sessionId ?? 'unknown session'}`
      );
      void this.deleteFromStorage(entry.id);
      return;
    }
    if (
      entry.sessionId &&
      this.isSessionPersistedFinalized(
        entry.sessionId,
        this.resolveSessionPath(entry),
        entry.requestedAt
      )
    ) {
      console.log(
        `ℹ️ [PausedToolService] Ignoring approval for finalized session ${entry.sessionId}: ${entry.id}`
      );
      return;
    }

    const approvalEntry: PendingApprovalEntry = {
      pausedType: entry.pausedType ?? 'tool',
      ...entry,
      status: entry.status ?? 'pending',
    };
    if (!this.isValidPendingApprovalEntry(approvalEntry as unknown)) {
      console.error(
        '❌ [PausedToolService] Refusing to register invalid pending approval payload',
        {
          id: approvalEntry.id,
          toolName: approvalEntry.toolName,
        }
      );
      return;
    }
    this.pendingApprovals.set(entry.id, approvalEntry);
    this.saveToStorage(approvalEntry);
    console.log(`📝 [PausedToolService] Registered pending approval:`, {
      id: entry.id.slice(0, 8),
      sessionId: entry.sessionId,
      toolName: entry.toolName,
      totalInMemory: this.pendingApprovals.size,
    });

    if (entry.sessionId) {
      this.syncSessionPendingApproval(entry.sessionId);
    }
    if (approvalEntry.pausedType !== 'manual') {
      void this.notifyEmailRelayPendingApproval(approvalEntry);
    }
  }

  private async notifyEmailRelayPendingApproval(entry: PendingApprovalEntry): Promise<void> {
    if (
      entry.status !== 'pending' ||
      !entry.sessionId ||
      !this.approvalNotifier ||
      this.emailApprovalNotificationsSent.has(entry.id)
    ) {
      return;
    }
    this.emailApprovalNotificationsSent.add(entry.id);
    try {
      await this.approvalNotifier.notifyPendingApproval(entry);
    } catch (error) {
      console.warn('⚠️ [PausedToolService] Failed to notify email relay for pending approval:', {
        id: entry.id.slice(0, 8),
        sessionId: entry.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  registerUserInputRequest(entry: PendingApprovalEntry): void {
    if (entry.arguments?.action !== 'request_clarification') {
      console.warn(
        `[PausedToolService] Refusing non-clarification manual interaction ${entry.id}: ${String(entry.arguments?.action ?? 'unknown')}`
      );
      return;
    }
    this.registerPendingApproval({
      ...entry,
      pausedType: 'manual',
    });
  }

  getPendingApproval(toolExecutionId: string): PendingApprovalEntry | undefined {
    const entry = this.pendingApprovals.get(toolExecutionId);
    if (entry?.sessionId) {
      this.pruneResolvedDuplicateSessionApprovals(entry.sessionId);
      this.pruneFinalizedSessionApprovals(entry.sessionId);
    }
    return this.pendingApprovals.get(toolExecutionId);
  }

  private hasRecentResolvedApprovalTombstone(toolExecutionId: string): boolean {
    const resolvedAt = this.resolvedApprovalTombstones.get(toolExecutionId);
    if (resolvedAt === undefined) {
      return false;
    }
    if (Date.now() - resolvedAt < RESOLVED_APPROVAL_TOMBSTONE_TTL_MS) {
      return true;
    }
    this.resolvedApprovalTombstones.delete(toolExecutionId);
    return false;
  }

  async rehydratePendingApproval(
    toolExecutionId: string,
    options?: { sessionId?: string }
  ): Promise<PendingApprovalEntry | null> {
    if (this.hasRecentResolvedApprovalTombstone(toolExecutionId)) {
      return null;
    }
    const exactIdResolution = this.findExactIdToolUseResolution(
      toolExecutionId,
      options?.sessionId
    );
    if (exactIdResolution?.terminal) {
      const resolvedSessionId =
        options?.sessionId ??
        path.basename(path.dirname(path.dirname(exactIdResolution.terminal.filePath)));
      await this.reconcileExactIdToolUseDuplicates(
        toolExecutionId,
        resolvedSessionId,
        exactIdResolution
      );
      return null;
    }
    const existing = this.pendingApprovals.get(toolExecutionId);
    if (existing?.status === 'pending' && !this.isPendingApprovalExpired(existing)) {
      return existing;
    }

    if (existing?.status === 'pending' && this.isPendingApprovalExpired(existing)) {
      await this.clearExpiredApprovalState(toolExecutionId, existing.sessionId);
    }
    const toolUseFilePath = this.findPendingApprovalToolUseFile(
      toolExecutionId,
      options?.sessionId
    );
    if (!toolUseFilePath) {
      return null;
    }

    try {
      const raw = await fs.promises.readFile(toolUseFilePath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, any>;
      const metadata =
        parsed.metadata && typeof parsed.metadata === 'object'
          ? (parsed.metadata as Record<string, any>)
          : null;
      const request =
        parsed.request && typeof parsed.request === 'object'
          ? (parsed.request as Record<string, any>)
          : null;
      const requestArguments =
        request?.arguments && typeof request.arguments === 'object'
          ? (request.arguments as Record<string, any>)
          : null;
      const response =
        parsed.response && typeof parsed.response === 'object'
          ? (parsed.response as Record<string, any>)
          : null;

      const responseStatus = typeof response?.status === 'string' ? response.status : null;
      const metadataStatus = typeof metadata?.status === 'string' ? metadata.status : null;
      const approvalStatus =
        typeof metadata?.approvalStatus === 'string' ? metadata.approvalStatus : null;
      const isStillPending =
        responseStatus === 'pending_approval' ||
        metadataStatus === 'pending' ||
        approvalStatus === 'pending';
      if (!isStillPending) {
        return null;
      }

      const agentId =
        typeof metadata?.agentId === 'string' && metadata.agentId.trim().length > 0
          ? metadata.agentId.trim()
          : null;
      const toolName =
        typeof request?.toolName === 'string' && request.toolName.trim().length > 0
          ? request.toolName.trim()
          : null;
      const requestedAt =
        typeof metadata?.requestedAt === 'string' && metadata.requestedAt.trim().length > 0
          ? metadata.requestedAt
          : typeof parsed.timestamp === 'string' && parsed.timestamp.trim().length > 0
            ? parsed.timestamp
            : null;
      const sessionPath = path.dirname(path.dirname(toolUseFilePath));
      const sessionId = path.basename(sessionPath);

      if (
        this.hasPersistedApprovalResolution(sessionPath, toolExecutionId, requestedAt ?? undefined)
      ) {
        await this.clearExpiredApprovalState(toolExecutionId, sessionId);
        return null;
      }

      if (!agentId || !toolName || !requestedAt || !sessionId) {
        return null;
      }
      if (this.isPendingApprovalExpired({ requestedAt })) {
        await this.reconcileExpiredToolUseApproval(
          toolUseFilePath,
          parsed,
          toolExecutionId,
          sessionId
        );
        return null;
      }

      const presentationSource =
        metadata?.presentation && typeof metadata.presentation === 'object'
          ? (metadata.presentation as Record<string, any>)
          : metadata;
      const entry: PendingApprovalEntry = {
        id: toolExecutionId,
        agentId,
        toolName,
        presentation: {
          resolvedToolId:
            typeof presentationSource?.resolvedToolId === 'string' &&
            presentationSource.resolvedToolId.trim().length > 0
              ? presentationSource.resolvedToolId.trim()
              : toolName,
          displayName:
            typeof presentationSource?.displayName === 'string' &&
            presentationSource.displayName.trim().length > 0
              ? presentationSource.displayName.trim()
              : toolName,
          actionLabel:
            typeof presentationSource?.actionLabel === 'string'
              ? presentationSource.actionLabel
              : null,
          appIcon:
            typeof presentationSource?.appIcon === 'string' ? presentationSource.appIcon : null,
          appId: typeof presentationSource?.appId === 'string' ? presentationSource.appId : null,
        },
        arguments: requestArguments && typeof requestArguments === 'object' ? requestArguments : {},
        sessionId,
        sessionPath,
        requestedAt,
        status: 'pending',
        ...(typeof metadata?.message === 'string' ? { message: metadata.message } : {}),
        ...(typeof metadata?.approvalRequest === 'string'
          ? { approvalRequest: metadata.approvalRequest }
          : {}),
      };

      this.restorePendingApproval(entry);
      return entry;
    } catch {
      return null;
    }
  }

  async rehydratePendingApprovalsForSession(
    sessionId: string | undefined
  ): Promise<PendingApprovalEntry[]> {
    if (!sessionId) {
      return [];
    }

    const existing = this.listPendingApprovalsForSession(sessionId);
    if (existing.length > 0) {
      return existing;
    }

    try {
      const keys = await this.storageManager.list(STORAGE_NAMESPACE);
      const restored: PendingApprovalEntry[] = [];
      for (const key of keys) {
        const entry = await this.storageManager.get<unknown>(STORAGE_NAMESPACE, key);
        if (!this.isValidPendingApprovalEntry(entry)) {
          continue;
        }
        if (
          entry.status === 'pending' &&
          entry.sessionId === sessionId &&
          this.shouldRestorePendingApproval(entry)
        ) {
          this.pendingApprovals.set(entry.id, entry);
          restored.push(entry);
        }
      }

      if (restored.length > 0) {
        this.syncSessionPendingApproval(sessionId);
      }
    } catch (error) {
      console.warn(
        `⚠️ [PausedToolService] Failed to rehydrate pending approvals for session ${sessionId}:`,
        error
      );
    }

    const restoredFromStorage = this.listPendingApprovalsForSession(sessionId);
    if (restoredFromStorage.length > 0) {
      return restoredFromStorage;
    }

    const restoredFromToolUse =
      await this.rehydratePendingApprovalsFromToolUseForSession(sessionId);
    if (restoredFromToolUse.length > 0) {
      console.log('🔄 [PausedToolService] Rehydrated pending approvals from tool-use files', {
        sessionId,
        count: restoredFromToolUse.length,
      });
    }
    return restoredFromToolUse;
  }

  private async rehydratePendingApprovalsFromToolUseForSession(
    sessionId: string
  ): Promise<PendingApprovalEntry[]> {
    const userDataPath = this.normalizeNonEmptyString(
      (this.storageManager as unknown as { userDataPath?: unknown }).userDataPath
    );
    if (!userDataPath) {
      return [];
    }
    const toolUseDirs = [
      path.join(resolveSessionPath(this.storageManager, { sessionId }), 'tool-use'),
    ];
    const restored: PendingApprovalEntry[] = [];
    try {
      for (const toolUseDir of toolUseDirs) {
        if (!fs.existsSync(toolUseDir)) {
          continue;
        }
        const fileNames = fs
          .readdirSync(toolUseDir)
          .filter(fileName => fileName.endsWith('.json'))
          .sort();
        for (const fileName of fileNames) {
          const filePath = path.join(toolUseDir, fileName);
          let toolExecutionId: string | null = null;
          try {
            const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, any>;
            const response =
              parsed.response && typeof parsed.response === 'object'
                ? (parsed.response as Record<string, unknown>)
                : null;
            const metadata =
              parsed.metadata && typeof parsed.metadata === 'object'
                ? (parsed.metadata as Record<string, unknown>)
                : null;
            if (
              response?.status !== 'pending_approval' &&
              metadata?.status !== 'pending' &&
              metadata?.approvalStatus !== 'pending'
            ) {
              continue;
            }
            toolExecutionId =
              this.normalizeNonEmptyString(metadata?.id) ??
              this.normalizeNonEmptyString(fileName.replace(/^[^_]+_/, '').replace(/\.json$/, ''));
          } catch {
            continue;
          }
          if (!toolExecutionId || this.pendingApprovals.has(toolExecutionId)) {
            continue;
          }
          const entry = await this.rehydratePendingApproval(toolExecutionId, { sessionId });
          if (entry) {
            restored.push(entry);
          }
        }
      }
    } catch (error) {
      console.warn(
        `⚠️ [PausedToolService] Failed to scan tool-use approvals for session ${sessionId}:`,
        error
      );
    }
    return this.listPendingApprovalsForSession(sessionId).length > 0
      ? this.listPendingApprovalsForSession(sessionId)
      : restored;
  }

  consumePendingApproval(
    toolExecutionId: string,
    resolution?: {
      status: 'approved' | 'rejected';
      resolvedAt?: string;
      message?: string;
      chosenActionId?: string;
      decisionActor?: ApprovalDecisionActor;
    }
  ): PendingApprovalEntry | undefined {
    const entry = this.pendingApprovals.get(toolExecutionId);
    if (!entry) {
      return undefined;
    }

    if (resolution) {
      this.resolvePendingApproval(toolExecutionId, resolution);
    }

    // After potential resolution, explicitly delete the entry
    this.resolvedApprovalTombstones.set(toolExecutionId, Date.now());
    this.pendingApprovals.delete(toolExecutionId);
    void this.deleteFromStorage(toolExecutionId);
    if (entry.sessionId) {
      this.syncSessionPendingApproval(entry.sessionId);
    }

    // Return the (potentially updated) entry
    return entry ? { ...entry, ...(resolution || {}) } : undefined;
  }

  listPendingApprovalSessionIds(): string[] {
    const sessionIds = new Set<string>();
    for (const entry of this.pendingApprovals.values()) {
      if (entry.status !== 'pending') {
        continue;
      }
      const sessionId = typeof entry.sessionId === 'string' ? entry.sessionId.trim() : '';
      if (sessionId) {
        sessionIds.add(sessionId);
      }
    }
    return Array.from(sessionIds);
  }

  listPendingApprovalsForSession(sessionId: string | undefined): PendingApprovalEntry[] {
    if (!sessionId) {
      return [];
    }
    this.pruneLegacyRespondToUserWaits(sessionId);
    this.pruneResolvedDuplicateSessionApprovals(sessionId);
    this.pruneFinalizedSessionApprovals(sessionId);
    const all = Array.from(this.pendingApprovals.values());
    let filtered = all.filter(entry => entry.sessionId === sessionId && entry.status === 'pending');
    if (wasSessionFinalized(sessionId)) {
      filtered = filtered.filter(entry => entry.pausedType === 'manual');
    }
    if (process.env.AGLIT_DEBUG_APPROVALS === '1') {
      const sampleSessionIds = all.slice(0, 20).map(entry => entry.sessionId);
      console.log(`🔍 [PausedToolService] listPendingApprovalsForSession(${sessionId}):`, {
        totalInMemory: all.length,
        matchingSession: filtered.length,
        sampleSessionIds,
        sampleCount: sampleSessionIds.length,
      });
    }
    return filtered;
  }

  getSessionPendingApprovals(sessionId: string | undefined): SessionPausedAction[] {
    return this.listPendingApprovalsForSession(sessionId)
      .filter(entry => entry.pausedType !== 'manual')
      .sort((left, right) => Date.parse(left.requestedAt) - Date.parse(right.requestedAt))
      .map(entry => this.toSessionPausedAction(entry));
  }

  getSessionPausedAction(sessionId: string | undefined): SessionPausedAction | null {
    if (!sessionId) {
      return null;
    }
    this.pruneLegacyRespondToUserWaits(sessionId);
    this.pruneResolvedDuplicateSessionApprovals(sessionId);
    this.pruneFinalizedSessionApprovals(sessionId);
    const latestPendingEntry =
      Array.from(this.pendingApprovals.values())
        .filter(
          entry =>
            entry.sessionId === sessionId &&
            entry.status === 'pending' &&
            (!wasSessionFinalized(sessionId) || entry.pausedType === 'manual')
        )
        .sort((left, right) => Date.parse(right.requestedAt) - Date.parse(left.requestedAt))[0] ??
      null;
    return latestPendingEntry ? this.toSessionPausedAction(latestPendingEntry) : null;
  }

  /** Debug: list all pending approvals regardless of session */
  listAllPendingApprovals(): PendingApprovalEntry[] {
    return Array.from(this.pendingApprovals.values()).filter(entry => entry.status === 'pending');
  }

  clearPendingApprovals(): void {
    // Delete all from storage
    for (const toolExecutionId of this.pendingApprovals.keys()) {
      this.deleteFromStorage(toolExecutionId);
    }
    this.pendingApprovals.clear();
  }

  clearPendingApprovalsForSession(sessionId: string | undefined): void {
    if (!sessionId) {
      return;
    }
    for (const [toolExecutionId, entry] of Array.from(this.pendingApprovals.entries())) {
      if (entry.sessionId !== sessionId) {
        continue;
      }
      this.pendingApprovals.delete(toolExecutionId);
      this.deleteFromStorage(toolExecutionId);
    }
    this.syncSessionPendingApproval(sessionId);
  }

  /**
   * Wait for a pending approval to be resolved (approved or rejected).
   * Uses a resolver callback pattern to receive the actual resolution status,
   * avoiding race conditions where the entry might be consumed before polling sees it.
   *
   * @param toolExecutionId - The ID of the pending approval to wait for
   * @param options - Configuration options
   * @returns The resolved approval entry with actual status (approved/rejected/aborted)
   */
  async waitForApprovalResolution(
    toolExecutionId: string,
    options: {
      pollIntervalMs?: number;
      abortSignal?: AbortSignal;
      pollerKind?: ApprovalPollerKind;
    } = {}
  ): Promise<{ status: 'approved' | 'rejected' | 'aborted'; entry?: PendingApprovalEntry }> {
    if (options.abortSignal?.aborted) return { status: 'aborted' };
    const pollerKind = options.pollerKind ?? 'execution_owner';
    this.incrementPollerCount(this.activePollerCounts, toolExecutionId);
    if (pollerKind === 'execution_owner') {
      this.incrementPollerCount(this.executionOwnerPollerCounts, toolExecutionId);
    }

    let registeredResolver: ApprovalResolver | null = null;
    let abortListener: (() => void) | null = null;
    let durableResolutionTimer: NodeJS.Timeout | null = null;
    try {
      // Check if already resolved (entry consumed before we started waiting)
      const existingEntry = this.pendingApprovals.get(toolExecutionId);
      if (!existingEntry) {
        // Entry was already consumed - this shouldn't normally happen, but treat as aborted
        console.warn(
          `⚠️ [PausedToolService] waitForApprovalResolution called for non-existent entry: ${toolExecutionId}`
        );
        return { status: 'aborted' };
      }

      // If already resolved (shouldn't happen normally), return immediately
      if (existingEntry.status === 'approved') {
        return { status: 'approved', entry: existingEntry };
      }
      if (existingEntry.status === 'rejected') {
        return { status: 'rejected', entry: existingEntry };
      }

      const approvalFilePath = this.readApprovalToolUseRecord(existingEntry)?.filePath;
      if (
        pollerKind === 'execution_owner' &&
        approvalFilePath &&
        existingEntry.executionOwnerPid !== process.pid
      ) {
        // New requests publish ownership in their initial record; retain legacy recovery.
        await this.persistExecutionOwner(existingEntry, process.pid);
        existingEntry.executionOwnerPid = process.pid;
        void this.saveToStorage(existingEntry);
      }

      // Register a resolver to receive the actual resolution when it happens
      // This avoids the race condition where polling might miss the status change
      const resolutionPromise = new Promise<PendingApprovalEntry>((resolve, reject) => {
        registeredResolver = { resolve, reject };
        let resolvers = this.approvalResolvers.get(toolExecutionId);
        if (!resolvers) {
          resolvers = new Set<ApprovalResolver>();
          this.approvalResolvers.set(toolExecutionId, resolvers);
        }
        resolvers.add(registeredResolver);

        // Decisions are durable, while callbacks belong to one process. During handoff the
        // active generation records approval and the original owner alone resumes execution.
        durableResolutionTimer = setInterval(
          () => {
            const persisted = approvalFilePath
              ? this.readApprovalToolUseRecord(existingEntry, approvalFilePath)?.record
              : null;
            const status = persisted?.metadata?.approvalStatus;
            // Cancellation can be recorded by a different runtime generation. It must
            // release the original waiter without authorizing or replaying the command.
            if (
              status === 'cancelled' ||
              status === 'expired' ||
              persisted?.metadata?.status === 'cancelled' ||
              persisted?.metadata?.status === 'expired'
            ) {
              this.consumePendingApproval(toolExecutionId);
              reject(new Error('Approval execution cancelled or expired'));
              return;
            }
            if (status !== 'approved' && status !== 'rejected') return;
            const response = persisted?.response;
            const resolvedEntry: PendingApprovalEntry = {
              ...existingEntry,
              status,
              message: response?.message,
              chosenActionId: persisted?.metadata?.chosenActionId,
              ...(['completed', 'error', 'failed'].includes(persisted?.metadata?.status) &&
              Array.isArray(response?.content)
                ? { resolvedResult: response }
                : {}),
            };
            // Do not rewrite the tool result or replay the decision from the draining owner.
            this.consumePendingApproval(toolExecutionId);
            resolve(resolvedEntry);
          },
          Math.max(100, options.pollIntervalMs ?? 500)
        );
        durableResolutionTimer.unref();

        // Handle abort signal
        if (options.abortSignal) {
          abortListener = () => {
            const currentResolvers = this.approvalResolvers.get(toolExecutionId);
            if (registeredResolver && currentResolvers) {
              currentResolvers.delete(registeredResolver);
              if (currentResolvers.size === 0) {
                this.approvalResolvers.delete(toolExecutionId);
              }
            }
            reject(new Error('Aborted'));
          };
          options.abortSignal.addEventListener('abort', abortListener, { once: true });
          // The owner-persistence await above can race with caller cancellation.
          if (options.abortSignal.aborted) abortListener();
        }
      });

      try {
        const resolvedEntry = await resolutionPromise;
        return {
          status: resolvedEntry.status as 'approved' | 'rejected',
          entry: resolvedEntry,
        };
      } catch (error) {
        // Aborted via signal
        return { status: 'aborted' };
      }
    } finally {
      if (durableResolutionTimer) clearInterval(durableResolutionTimer);
      const pending = this.pendingApprovals.get(toolExecutionId);
      if (
        pollerKind === 'execution_owner' &&
        pending?.status === 'pending' &&
        (this.executionOwnerPollerCounts.get(toolExecutionId) ?? 0) === 1
      ) {
        try {
          await this.persistExecutionOwner(pending, null);
          delete pending.executionOwnerPid;
          void this.saveToStorage(pending);
        } catch (error) {
          console.warn('[PausedToolService] Failed to release approval execution ownership', error);
        }
      }
      // Always unregister when done
      this.decrementPollerCount(this.activePollerCounts, toolExecutionId);
      if (pollerKind === 'execution_owner') {
        this.decrementPollerCount(this.executionOwnerPollerCounts, toolExecutionId);
      }
      if (abortListener && options.abortSignal) {
        options.abortSignal.removeEventListener('abort', abortListener);
      }
      // Remove only this waiter. Another owner/dependency waiter for the same approval must
      // remain registered until it receives the same decision or its own abort signal fires.
      const currentResolvers = this.approvalResolvers.get(toolExecutionId);
      if (registeredResolver && currentResolvers) {
        currentResolvers.delete(registeredResolver);
        if (currentResolvers.size === 0) {
          this.approvalResolvers.delete(toolExecutionId);
        }
      }
      if (pollerKind === 'dependency_waiter' && options.abortSignal?.aborted) {
        console.info('[PausedToolService] Disconnected dependency waiter cleanup', {
          toolExecutionId,
          remainingWaiters: this.activePollerCounts.get(toolExecutionId) ?? 0,
          remainingExecutionOwners: this.executionOwnerPollerCounts.get(toolExecutionId) ?? 0,
          remainingResolvers: this.approvalResolvers.get(toolExecutionId)?.size ?? 0,
          approvalStatus: this.pendingApprovals.get(toolExecutionId)?.status,
        });
      }
    }
  }

  private incrementPollerCount(map: Map<string, number>, toolExecutionId: string): void {
    const current = map.get(toolExecutionId) ?? 0;
    map.set(toolExecutionId, current + 1);
  }

  private decrementPollerCount(map: Map<string, number>, toolExecutionId: string): void {
    const current = map.get(toolExecutionId) ?? 0;
    if (current <= 1) {
      map.delete(toolExecutionId);
      return;
    }
    map.set(toolExecutionId, current - 1);
  }

  private findPendingApprovalToolUseFile(
    toolExecutionId: string,
    sessionId?: string
  ): string | null {
    const resolution = this.findExactIdToolUseResolution(toolExecutionId, sessionId);
    if (!resolution || resolution.terminal) {
      return null;
    }
    return resolution.records[resolution.records.length - 1]?.filePath ?? null;
  }

  private findToolUseFilesForExactExecutionId(
    toolExecutionId: string,
    sessionId?: string
  ): string[] {
    const userDataPath = this.normalizeNonEmptyString(
      (this.storageManager as unknown as { userDataPath?: unknown }).userDataPath
    );
    if (!userDataPath) {
      return [];
    }
    const suffix = `_${toolExecutionId}.json`;
    try {
      const matches: string[] = [];
      const toolUseDirs = sessionId
        ? [path.join(resolveSessionPath(this.storageManager, { sessionId }), 'tool-use')]
        : [];
      for (const toolUseDir of toolUseDirs) {
        if (!fs.existsSync(toolUseDir)) {
          continue;
        }
        const files = fs
          .readdirSync(toolUseDir)
          .filter(fileName => fileName.endsWith(suffix))
          .sort();
        for (const fileName of files) {
          matches.push(path.join(toolUseDir, fileName));
        }
      }
      return matches.sort();
    } catch {
      return [];
    }
  }
}
